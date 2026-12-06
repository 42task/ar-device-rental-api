import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import express, { type Express, type RequestHandler } from 'express';
import type { AdminAuth } from './auth';
import type { Row } from '../core/contracts';
import type { Database } from '../core/database';
import { ApiError } from '../core/errors';
import { requireRoot } from '../core/roles';
import type { ApiRouter } from '../core/router';
import { merchantId } from '../merchants/registry';

const ADMIN_AUTH = '/v2/rental/admin/auth';
const PRIVATE_WIKI = '/api/v2/rental/admin/wiki';
const SHARED_WIKI = '/api/v2/rental/wiki-share';
const LINK_LIFETIME_MS = 24 * 60 * 60 * 1000;
const SHARE_VIEW_FILES = new Set(['/', '/index.html', '/app.css', '/app.js', '/data.js', '/favicon.svg', '/media/carrier.jpg']);
const SHARE_PREVIEW = /^\/media\/(?:assets|stills)\/[0-9A-Za-z][0-9A-Za-z_-]*\.jpg$/;
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

async function readOwner(db: Database, lock = false) {
  const owner = await db.one(
    'SELECT w.merchant_id,w.version,m.status FROM ar_wiki_owner w LEFT JOIN ar_merchant m ON m.id=w.merchant_id WHERE w.id=1' +
    (lock ? ' FOR UPDATE' : ''),
  );
  if (!owner) throw new ApiError(503, 'Wiki 归属配置暂不可用');
  return owner;
}

function canReadWiki(user: Row, owner: Row): boolean {
  return user.role === 'root' || (user.role === 'adminer' && owner.status === 'active' &&
    owner.merchant_id != null && Number(user.merchant_id) === Number(owner.merchant_id));
}

function requireWikiAccess(user: Row, owner: Row): void {
  if (!canReadWiki(user, owner)) throw new ApiError(403, '当前账号无权查看基辅号 AR Wiki');
}

function shareId(value: string): number {
  const id = Number(value);
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(id)) throw new ApiError(422, '分享编号无效');
  return id;
}

const fileHeaders: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; object-src 'none'");
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  next();
};

export function registerWiki(app: Express, router: ApiRouter, db: Database, admin: AdminAuth,
  directory = resolve(process.env.WIKI_ROOT || 'private-content/kiev-wiki')): void {
  router.add('GET', ADMIN_AUTH + '/wiki-access', async ctx => {
    const { user } = await admin.authenticate(ctx);
    if (!['root', 'adminer'].includes(user.role)) return { canRead: false };
    const owner = await readOwner(db);
    if (user.role !== 'root') return { canRead: canReadWiki(user, owner) };
    const merchants = await db.query('SELECT id,name,code,status FROM ar_merchant ORDER BY name,id');
    return { canRead: true, merchantId: owner.merchant_id, merchants };
  });
  router.add('PUT', ADMIN_AUTH + '/wiki-access', async ctx => {
    const { user } = await admin.authenticate(ctx);
    requireRoot(user);
    const id = ctx.body.merchantId === null ? null : merchantId(ctx.body.merchantId);
    await db.transaction(async tx => {
      const owner = await readOwner(tx, true);
      if (owner.merchant_id === id) return;
      if (id !== null) {
        const merchant = await tx.one('SELECT id,status FROM ar_merchant WHERE id=? FOR UPDATE', [id]);
        if (!merchant || merchant.status !== 'active') throw new ApiError(422, '请选择已启用的商户');
      }
      await tx.execute('UPDATE ar_wiki_owner SET merchant_id=?,version=version+1,updated_by=?,updated_ms=? WHERE id=1',
        [id, user.id, Date.now()]);
    });
    return { merchantId: id };
  });

  router.add('GET', ADMIN_AUTH + '/wiki-links', async ctx => {
    const { user } = await admin.authenticate(ctx);
    const owner = await readOwner(db);
    requireWikiAccess(user, owner);
    const ownLinks = user.role === 'root' ? '' : ' AND created_by=?';
    const params = [owner.version, Date.now(), ...(ownLinks ? [user.id] : [])];
    const links = await db.query('SELECT id,created_ms,expires_ms FROM ar_wiki_share WHERE owner_version=? AND expires_ms>? AND revoked_ms IS NULL' +
      ownLinks + ' ORDER BY created_ms DESC,id DESC', params);
    return { items: links.map(link => ({
      id: Number(link.id),
      createdAt: new Date(Number(link.created_ms)).toISOString(),
      expiresAt: new Date(Number(link.expires_ms)).toISOString(),
    })) };
  });
  router.add('POST', ADMIN_AUTH + '/wiki-links', async ctx => {
    const { user } = await admin.authenticate(ctx);
    const token = randomBytes(32).toString('hex');
    const now = Date.now(), expires = now + LINK_LIFETIME_MS;
    const id = await db.transaction(async tx => {
      const owner = await readOwner(tx, true);
      requireWikiAccess(user, owner);
      const result = await tx.execute(
        'INSERT INTO ar_wiki_share (token_hash,owner_version,created_by,creator_role,creator_auth_version,created_ms,expires_ms) VALUES (?,?,?,?,?,?,?)',
        [hashToken(token), owner.version, user.id, user.role, Number(user.auth_version ?? 0), now, expires],
      );
      return Number(result.insertId);
    });
    return { id, urlPath: SHARED_WIKI + '/' + token + '/', expiresAt: new Date(expires).toISOString() };
  });
  router.add('DELETE', ADMIN_AUTH + '/wiki-links/:id', async ctx => {
    const { user } = await admin.authenticate(ctx);
    const owner = await readOwner(db);
    requireWikiAccess(user, owner);
    const ownLinks = user.role === 'root' ? '' : ' AND created_by=?';
    await db.execute('UPDATE ar_wiki_share SET revoked_ms=? WHERE id=? AND owner_version=? AND revoked_ms IS NULL' + ownLinks,
      [Date.now(), shareId(ctx.params.id), owner.version, ...(ownLinks ? [user.id] : [])]);
    return { success: true };
  });

  const files = express.static(directory, {
    index: 'index.html', dotfiles: 'deny', cacheControl: false, etag: false, lastModified: false,
  });
  const notFound: RequestHandler = (_req, _res, next) => next(new ApiError(404, 'Wiki 资料不存在'));
  app.use(PRIVATE_WIKI, fileHeaders, async (req, res, next) => {
    const { user } = await admin.authenticate({ req, res, body: {}, query: req.query, params: {} });
    if (user.role !== 'root') requireWikiAccess(user, await readOwner(db));
    next();
  }, files, notFound);
  app.use(SHARED_WIKI + '/:token', fileHeaders, async (req, _res, next) => {
    const { token } = req.params;
    if (!['GET', 'HEAD'].includes(req.method) || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
      throw new ApiError(404, '分享链接无效或已过期');
    }
    const share = await db.one(`SELECT s.id FROM ar_wiki_share s
      JOIN ar_wiki_owner w ON w.id=1 AND w.version=s.owner_version
      JOIN ar_user u ON u.id=s.created_by AND u.auth_version=s.creator_auth_version
      LEFT JOIN ar_merchant m ON m.id=w.merchant_id
      LEFT JOIN ar_merchant_membership a ON a.user_id=u.id AND a.merchant_id=w.merchant_id AND a.role='adminer' AND a.status='active'
      WHERE s.token_hash=? AND s.revoked_ms IS NULL AND s.expires_ms>?
        AND ((s.creator_role='root' AND u.role='root')
          OR (s.creator_role='adminer' AND a.user_id IS NOT NULL AND m.status='active'))`, [hashToken(token), Date.now()]);
    if (!share) throw new ApiError(404, '分享链接无效或已过期');
    if (!SHARE_VIEW_FILES.has(req.path) && !SHARE_PREVIEW.test(req.path)) return notFound(req, _res, next);
    next();
  }, files, notFound);
}
