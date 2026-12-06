import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import express, { type Express, type RequestHandler } from 'express';
import type { AdminAuth } from './auth';
import type { Context, Row } from '../core/contracts';
import type { Database } from '../core/database';
import { ApiError } from '../core/errors';
import { requireRoot } from '../core/roles';
import type { ApiRouter } from '../core/router';
import { merchantId } from '../merchants/registry';

const ADMIN_AUTH = '/v2/rental/admin/auth';
const ADMIN_WIKI_PROJECTS = ADMIN_AUTH + '/wiki-projects';
const PRIVATE_WIKI = '/api/v2/rental/admin/wiki';
const PRIVATE_WIKI_PROJECTS = '/api/v2/rental/admin/wiki-projects';
const SHARED_WIKI = '/api/v2/rental/wiki-share';
const LINK_LIFETIME_MS = 24 * 60 * 60 * 1000;
const SHARE_VIEW_FILES = new Set(['/', '/index.html', '/app.css', '/app.js', '/data.js', '/favicon.svg']);
const LEGACY_PREVIEW = /^\/media\/(?:assets|stills)\/[0-9A-Za-z][0-9A-Za-z_-]*\.jpg$/;
const PROJECT_PREVIEW = /^\/media\/(?:[0-9A-Za-z][0-9A-Za-z_-]*\/)*[0-9A-Za-z][0-9A-Za-z_-]*\.(?:jpg|jpeg|png|webp|gif|avif)$/;
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

const PROJECTS = [
  { id: 'kiev', title: '基辅号 AR', subtitle: '天津泰达航母主题公园', directory: 'kiev-project-wiki' },
  { id: 'zhengding', title: '正定南门 AR', subtitle: '河北正定古城南门', directory: 'zhengding-wiki' },
  { id: 'yuefei', title: '汤阴岳飞庙 AR', subtitle: '河南汤阴岳飞庙', directory: 'yuefei-wiki' },
] as const;
type Project = typeof PROJECTS[number];

function scope(project: Project) {
  return project.id === 'kiev'
    ? { ownerTable: 'ar_wiki_owner', ownerKey: 'id', keyValue: 1, shareTable: 'ar_wiki_share', shareScope: '', shareKey: [] }
    : { ownerTable: 'ar_wiki_project_owner', ownerKey: 'project_id', keyValue: project.id, shareTable: 'ar_wiki_project_share',
      shareScope: ' AND project_id=?', shareKey: [project.id] };
}

async function readOwner(db: Database, project: Project, lock = false) {
  const { ownerTable, ownerKey, keyValue } = scope(project);
  const owner = await db.one(
    `SELECT w.merchant_id,w.version,m.status FROM ${ownerTable} w LEFT JOIN ar_merchant m ON m.id=w.merchant_id WHERE w.${ownerKey}=?` +
    (lock ? ' FOR UPDATE' : ''), [keyValue],
  );
  if (!owner) throw new ApiError(503, 'Wiki 归属配置暂不可用');
  return owner;
}

function hasGlobalWikiAccess(user: Row): boolean {
  return user.role === 'root' || user.role === 'developer';
}

function canReadWiki(user: Row, owner: Row): boolean {
  return hasGlobalWikiAccess(user) || (user.role === 'adminer' && owner.status === 'active' &&
    owner.merchant_id != null && Number(user.merchant_id) === Number(owner.merchant_id));
}

function requireWikiAccess(user: Row, owner: Row): void {
  if (!canReadWiki(user, owner)) throw new ApiError(403, '当前账号无权查看该项目 Wiki');
}

function requireWikiSharer(user: Row): void {
  if (!['root', 'adminer'].includes(user.role)) throw new ApiError(403, '仅获授权的商户管理员和 root 可以管理 Wiki 分享链接');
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

const staticFiles = (directory: string) => express.static(directory, {
  index: 'index.html', dotfiles: 'deny', cacheControl: false, etag: false, lastModified: false,
});
const notFound: RequestHandler = (_req, _res, next) => next(new ApiError(404, 'Wiki 资料不存在'));

export function registerWiki(app: Express, router: ApiRouter, db: Database, admin: AdminAuth,
  legacyDirectory = resolve(process.env.WIKI_ROOT || 'private-content/kiev-wiki'),
  projectDirectory = resolve(process.env.WIKI_PROJECT_ROOT ||
    (process.env.WIKI_ROOT ? resolve(process.env.WIKI_ROOT, '.projects') : 'private-content'))): void {
  router.add('GET', ADMIN_WIKI_PROJECTS, async ctx => {
    const { user } = await admin.authenticate(ctx);
    if (!hasGlobalWikiAccess(user) && user.role !== 'adminer') throw new ApiError(403, '当前账号无权查看项目 Wiki');
    const items = await Promise.all(PROJECTS.map(async project => {
      if (!hasGlobalWikiAccess(user) && !canReadWiki(user, await readOwner(db, project))) return null;
      return { id: project.id, title: project.title, subtitle: project.subtitle };
    }));
    return { items: items.filter(project => project !== null) };
  });

  let mountLegacyShare: (() => void) | undefined;
  for (const project of PROJECTS) {
    const legacy = project.id === 'kiev';
    const { ownerTable, ownerKey, keyValue, shareTable, shareScope, shareKey } = scope(project);
    const shareBase = legacy ? SHARED_WIKI : SHARED_WIKI + '/' + project.id;
    const accessPath = ADMIN_WIKI_PROJECTS + '/' + project.id + '/access';
    const linksPath = ADMIN_WIKI_PROJECTS + '/' + project.id + '/links';
    const register = (method: string, path: string, legacyPath: string, handler: (ctx: Context) => Promise<unknown>) => {
      router.add(method, path, handler);
      if (legacy) router.add(method, ADMIN_AUTH + legacyPath, handler);
    };

    register('GET', accessPath, '/wiki-access', async ctx => {
      const { user } = await admin.authenticate(ctx);
      if (user.role === 'developer') return { canRead: true };
      if (!['root', 'adminer'].includes(user.role)) return { canRead: false };
      const owner = await readOwner(db, project);
      if (user.role !== 'root') return { canRead: canReadWiki(user, owner) };
      const merchants = await db.query('SELECT id,name,code,status FROM ar_merchant ORDER BY name,id');
      return { canRead: true, merchantId: owner.merchant_id, merchants };
    });
    register('PUT', accessPath, '/wiki-access', async ctx => {
      const { user } = await admin.authenticate(ctx);
      requireRoot(user);
      const id = ctx.body.merchantId === null ? null : merchantId(ctx.body.merchantId);
      await db.transaction(async tx => {
        const owner = await readOwner(tx, project, true);
        if (owner.merchant_id === id) return;
        if (id !== null) {
          const merchant = await tx.one('SELECT id,status FROM ar_merchant WHERE id=? FOR UPDATE', [id]);
          if (!merchant || merchant.status !== 'active') throw new ApiError(422, '请选择已启用的商户');
        }
        await tx.execute(`UPDATE ${ownerTable} SET merchant_id=?,version=version+1,updated_by=?,updated_ms=? WHERE ${ownerKey}=?`,
          [id, user.id, Date.now(), keyValue]);
      });
      return { merchantId: id };
    });

    register('GET', linksPath, '/wiki-links', async ctx => {
      const { user } = await admin.authenticate(ctx);
      requireWikiSharer(user);
      const owner = await readOwner(db, project);
      requireWikiAccess(user, owner);
      const ownLinks = user.role === 'root' ? '' : ' AND created_by=?';
      const params = [owner.version, Date.now(), ...shareKey, ...(ownLinks ? [user.id] : [])];
      const links = await db.query(`SELECT id,created_ms,expires_ms FROM ${shareTable} WHERE owner_version=? AND expires_ms>? AND revoked_ms IS NULL` +
        shareScope + ownLinks + ' ORDER BY created_ms DESC,id DESC', params);
      return { items: links.map(link => ({
        id: Number(link.id),
        createdAt: new Date(Number(link.created_ms)).toISOString(),
        expiresAt: new Date(Number(link.expires_ms)).toISOString(),
      })) };
    });
    register('POST', linksPath, '/wiki-links', async ctx => {
      const { user } = await admin.authenticate(ctx);
      requireWikiSharer(user);
      const token = randomBytes(32).toString('hex');
      const now = Date.now(), expires = now + LINK_LIFETIME_MS;
      const id = await db.transaction(async tx => {
        const owner = await readOwner(tx, project, true);
        requireWikiAccess(user, owner);
        const values = [hashToken(token), owner.version, user.id, user.role, Number(user.auth_version ?? 0), now, expires, ...shareKey];
        const result = await tx.execute(
          `INSERT INTO ${shareTable} (token_hash,owner_version,created_by,creator_role,creator_auth_version,created_ms,expires_ms${legacy ? '' : ',project_id'}) VALUES (${values.map(() => '?').join(',')})`,
          values,
        );
        return Number(result.insertId);
      });
      return { id, urlPath: shareBase + '/' + token + '/', expiresAt: new Date(expires).toISOString() };
    });
    register('DELETE', linksPath + '/:id', '/wiki-links/:id', async ctx => {
      const { user } = await admin.authenticate(ctx);
      requireWikiSharer(user);
      const owner = await readOwner(db, project);
      requireWikiAccess(user, owner);
      const ownLinks = user.role === 'root' ? '' : ' AND created_by=?';
      await db.execute(`UPDATE ${shareTable} SET revoked_ms=? WHERE id=? AND owner_version=? AND revoked_ms IS NULL` + shareScope + ownLinks,
        [Date.now(), shareId(ctx.params.id), owner.version, ...shareKey, ...(ownLinks ? [user.id] : [])]);
      return { success: true };
    });

    const projectFiles = [staticFiles(resolve(projectDirectory, project.directory)), staticFiles(resolve(projectDirectory, 'wiki-template'))];
    const legacyFiles = legacy ? [staticFiles(legacyDirectory)] : [];
    const authenticated: RequestHandler = async (req, res, next) => {
      const { user } = await admin.authenticate({ req, res, body: {}, query: req.query, params: {} });
      if (!hasGlobalWikiAccess(user)) requireWikiAccess(user, await readOwner(db, project));
      next();
    };
    app.use(PRIVATE_WIKI_PROJECTS + '/' + project.id, fileHeaders, authenticated, ...projectFiles, notFound);
    if (legacy) app.use(PRIVATE_WIKI, fileHeaders, authenticated, ...legacyFiles, notFound);

    const mountShare = () => app.use(shareBase + '/:token', fileHeaders, async (req, res, next) => {
      const { token } = req.params;
      if (!['GET', 'HEAD'].includes(req.method) || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
        throw new ApiError(404, '分享链接无效或已过期');
      }
      const share = await db.one(`SELECT s.id FROM ${shareTable} s
        JOIN ${ownerTable} w ON w.version=s.owner_version AND w.${ownerKey}=${legacy ? '1' : 's.project_id'}
        JOIN ar_user u ON u.id=s.created_by AND u.auth_version=s.creator_auth_version
        LEFT JOIN ar_merchant m ON m.id=w.merchant_id
        LEFT JOIN ar_merchant_membership a ON a.user_id=u.id AND a.merchant_id=w.merchant_id AND a.role='adminer' AND a.status='active'
        WHERE s.token_hash=? AND s.revoked_ms IS NULL AND s.expires_ms>?${legacy ? '' : ' AND s.project_id=?'}
          AND ((s.creator_role='root' AND u.role='root')
            OR (s.creator_role='adminer' AND a.user_id IS NOT NULL AND m.status='active'))`, [hashToken(token), Date.now(), ...shareKey]);
      if (!share) throw new ApiError(404, '分享链接无效或已过期');
      const preview = legacy ? req.path === '/media/carrier.jpg' || LEGACY_PREVIEW.test(req.path) : PROJECT_PREVIEW.test(req.path);
      if (!SHARE_VIEW_FILES.has(req.path) && !preview) return notFound(req, res, next);
      next();
    }, ...(legacy ? legacyFiles : projectFiles), notFound);
    if (legacy) mountLegacyShare = mountShare;
    else mountShare();
  }
  // The legacy token segment also matches project IDs, so mount it last.
  mountLegacyShare?.();
}
