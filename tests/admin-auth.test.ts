import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminAuth } from '../src/admin/auth';
import { RentalAuth } from '../src/auth';
import { ApiRouter } from '../src/core/router';
import type { Database } from '../src/core/database';
import type { Row } from '../src/core/contracts';
import { WeChatClient } from '../src/payments/wechat';
import { DeviceService } from '../src/devices/service';
import { createApplication } from '../src/application';
import request from './http-client';

const appId = 'wx03dbf50c15cac06f', origin = 'https://admin.example.test';
const opened: DatabaseSync[] = [];
const wikiRoots: string[] = [];
afterEach(() => {
  opened.splice(0).forEach(db => db.close());
  wikiRoots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true }));
  vi.unstubAllEnvs();
});

async function fixture(start = 1_800_000_000_000) {
  const sqlite = new DatabaseSync(':memory:'); opened.push(sqlite);
  sqlite.exec(`CREATE TABLE ar_user(id INTEGER PRIMARY KEY,appid TEXT,openid TEXT,role TEXT,nickname TEXT,avatar TEXT,tel TEXT,unionid TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO ar_user(id,appid,openid,role) VALUES(1,'${appId}','manager-openid','manager'),(2,'${appId}','ordinary-openid','user'),(3,'${appId}','other-openid','manager'),(4,'${appId}','root-openid','root'),(5,'${appId}','adminer-openid','adminer'),(6,'${appId}','peer-openid','adminer'),(7,'${appId}','developer-openid','developer'),(8,'${appId}','developer-peer-openid','developer');
    CREATE UNIQUE INDEX uq_ar_user_single_root ON ar_user((CASE WHEN role='root' THEN 1 ELSE NULL END));
    CREATE TABLE ar_admin_guard(id INTEGER PRIMARY KEY); INSERT INTO ar_admin_guard VALUES(1);
    CREATE TABLE ar_role_audit(id INTEGER PRIMARY KEY,actor_user_id INTEGER,target_user_id INTEGER,previous_role TEXT,next_role TEXT,source TEXT,reason TEXT);
    CREATE TABLE ar_user_phone(user_id INTEGER PRIMARY KEY,appid TEXT,phone_e164 TEXT,country_code TEXT,verified_ms INTEGER,code_hash TEXT UNIQUE,UNIQUE(appid,phone_e164));
    INSERT INTO ar_user_phone VALUES(1,'${appId}','+8613800138000','86',1800000000000,'${'a'.repeat(64)}'),(2,'${appId}','+8613400134000','86',1800000000000,'${'f'.repeat(64)}'),(3,'${appId}','+8613900139000','86',1800000000000,'${'b'.repeat(64)}'),(4,'${appId}','+8613700137000','86',1800000000000,'${'c'.repeat(64)}'),(5,'${appId}','+8613600136000','86',1800000000000,'${'d'.repeat(64)}'),(6,'${appId}','+8613500135000','86',1800000000000,'${'e'.repeat(64)}'),(7,'${appId}','+8613200132000','86',1800000000000,'${'7'.repeat(64)}'),(8,'${appId}','+8613300133000','86',1800000000000,'${'8'.repeat(64)}');
    CREATE TABLE ar_admin_login_challenge(id TEXT PRIMARY KEY,browser_hash TEXT,origin TEXT,confirmation_code TEXT,status TEXT,scanned_user_id INTEGER,created_ms INTEGER,expires_ms INTEGER,consumed_ms INTEGER,qrcode_image BLOB);
    CREATE TABLE ar_admin_session(id TEXT PRIMARY KEY,user_id INTEGER,appid TEXT,created_ms INTEGER,expires_ms INTEGER,revoked_ms INTEGER);`);
  const sql = (value: string) => value.replace(/ FOR UPDATE/g, '').replace(/CURRENT_TIMESTAMP\(3\)/g, 'CURRENT_TIMESTAMP').replace(/^(DELETE FROM .*?) LIMIT 100$/, '$1');
  const db = {
    async query(query: string, values: any[] = []) { return sqlite.prepare(sql(query)).all(...values) as Row[]; },
    async one(query: string, values: any[] = []) { return (await this.query(query, values))[0] ?? null; },
    async execute(query: string, values: any[] = []) { const result = sqlite.prepare(sql(query)).run(...values); return { affectedRows: Number(result.changes), insertId: Number(result.lastInsertRowid) }; },
    async insert(table: string, data: Row) { const entries = Object.entries(data); const result = await this.execute(`INSERT INTO ${table} (${entries.map(([name]) => name)}) VALUES (${entries.map(() => '?')})`, entries.map(([, value]) => value)); return (await this.one(`SELECT * FROM ${table} WHERE id=?`, [result.insertId]))!; },
    async transaction<T>(operation: (tx: any) => Promise<T>): Promise<T> { sqlite.exec('BEGIN'); try { const result = await operation(this); sqlite.exec('COMMIT'); return result; } catch (error) { sqlite.exec('ROLLBACK'); throw error; } },
  };
  let now = start;
  const client = { config: { appId }, codeSession: vi.fn(async (code: string): Promise<Row> => ({ openid: code + '-openid' })), unlimitedCode: vi.fn(async () => Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0])) };
  const auth = new RentalAuth(db as unknown as Database, client as any, { jwtSecret: 'admin-test-signing-key-at-least-32-bytes', now: () => now });
  const admin = new AdminAuth(db as unknown as Database, client as any, auth, { publicOrigin: origin, now: () => now });
  auth.webAuthenticate = admin.authenticate;
  const router = new ApiRouter(); admin.register(router); auth.registerAuth(router);
  const tokens: Record<string, string> = {};
  for (const name of ['manager', 'ordinary', 'other', 'root', 'adminer', 'peer', 'developer', 'developer-peer']) tokens[name] = (await auth.login(name)).token.accessToken;
  const ctx = (input: { cookie?: string; token?: string; source?: string | null; body?: Row; id?: string; method?: string } = {}) => ({
    req: { method: input.method || 'POST', protocol: 'https', socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'admin.example.test', ...(input.source === null ? {} : { origin: input.source ?? origin }), ...(input.cookie ? { cookie: input.cookie } : {}), ...(input.token ? { authorization: 'Bearer ' + input.token } : {}) } },
    res: { setHeader: vi.fn(), append: vi.fn(), type: vi.fn().mockReturnThis(), end: vi.fn() }, body: input.body || {}, params: { id: input.id }, query: {},
  } as any);
  const route = (method: string, path: string) => router.routes.find(item => item.method === method && item.path === '/v2/rental/admin/auth' + path)!.handler;
  const invoke = (method: string, path: string, input: Parameters<typeof ctx>[0] = {}) => route(method, path)(ctx({ ...input, method })) as Promise<Row>;
  const cookieFrom = (context: ReturnType<typeof ctx>, name: string) => context.res.append.mock.calls.find((call: string[]) => call[1].startsWith(name + '='))[1].split(';')[0];
  const create = async () => {
    const context = ctx(); const challenge = await route('POST', '/challenges')(context) as Row;
    return { ...challenge, cookie: cookieFrom(context, 'ar_admin_browser'), context };
  };
  const approve = async (challenge: Row, name = 'manager') => {
    await invoke('POST', '/challenges/:id/scan', { id: challenge.id, token: tokens[name] });
    return invoke('POST', '/challenges/:id/confirm', { id: challenge.id, token: tokens[name], body: { approved: true } });
  };
  const consume = async (challenge: Row) => {
    const context = ctx({ id: challenge.id, cookie: challenge.cookie });
    const result = await route('POST', '/challenges/:id/consume')(context) as Row;
    return { result, context, cookie: cookieFrom(context, 'ar_admin_session') };
  };
  const changeRole = (input: Parameters<typeof ctx>[0]) => router.routes.find(item => item.method === 'PUT' && item.path === '/v2/rental/admin/users/:id/role')!.handler(ctx({ ...input, method: 'PUT' })) as Promise<Row>;
  return { db, sqlite, client, auth, admin, tokens, ctx, route, invoke, create, approve, consume, changeRole, advance: (ms: number) => { now += ms; } };
}

describe('durable admin scan login', () => {
  it('requires browser Origin and binds status, image and consumption to an HttpOnly browser secret', async () => {
    const f = await fixture();
    for (const source of [null, 'https://evil.example.test', 'null']) await expect(f.invoke('POST', '/challenges', { source })).rejects.toMatchObject({ status: 403 });
    const c = await f.create();
    expect(c.id).toMatch(/^[a-f0-9]{32}$/); expect(c.confirmationCode).toMatch(/^\d{6}$/);
    expect(c.qrcodeUrl).toBe('/api/v2/rental/admin/auth/challenges/' + c.id + '/qrcode');
    expect(c.context.res.append.mock.calls[0][1]).toContain('HttpOnly; SameSite=Strict; Max-Age=300; Secure');
    expect((await f.db.one('SELECT * FROM ar_admin_login_challenge'))!.browser_hash).not.toBe(c.cookie.split('=')[1]);
    for (const path of ['/challenges/:id', '/challenges/:id/qrcode']) await expect(f.invoke('GET', path, { id: c.id })).rejects.toMatchObject({ status: 401 });
    await expect(f.invoke('GET', '/challenges/:id', { id: c.id, cookie: 'ar_admin_browser=' + 'a'.repeat(64) })).rejects.toMatchObject({ status: 401 });
    await f.invoke('GET', '/challenges/:id/qrcode', { id: c.id, cookie: c.cookie });
    await f.invoke('GET', '/challenges/:id/qrcode', { id: c.id, cookie: c.cookie });
    expect(f.client.unlimitedCode).toHaveBeenCalledTimes(1);
    expect(f.client.unlimitedCode).toHaveBeenCalledWith(c.id, 'release');
    await f.approve(c);
    await expect(f.invoke('POST', '/challenges/:id/consume', { id: c.id, cookie: c.cookie, source: null })).rejects.toMatchObject({ status: 403 });
    await expect(f.invoke('POST', '/challenges/:id/consume', { id: c.id })).rejects.toMatchObject({ status: 401 });
    const consumed = await f.consume(c);
    expect(consumed.result).toMatchObject({ user: { id: 1, role: 'manager' } });
    expect(JSON.stringify(consumed.result)).not.toMatch(/openid|token|secret/i);
    expect(consumed.context.res.append.mock.calls[0][1]).toContain('Max-Age=28800; Secure');
    expect(await f.invoke('GET', '/session', { cookie: consumed.cookie })).toEqual(consumed.result);
    await expect(f.consume(c)).rejects.toMatchObject({ status: 409 });
    expect(await f.db.query('SELECT * FROM ar_admin_session')).toHaveLength(1);
  });
  it('requires a manager Bearer, binds the scanner and requires explicit confirmation', async () => {
    const f = await fixture(), c = await f.create();
    await expect(f.invoke('POST', '/challenges/:id/scan', { id: c.id, token: f.tokens.ordinary })).rejects.toMatchObject({ status: 403 });
    await expect(f.invoke('POST', '/challenges/:id/confirm', { id: c.id, token: f.tokens.manager, body: { approved: true } })).rejects.toMatchObject({ status: 403 });
    const scanned = await f.invoke('POST', '/challenges/:id/scan', { id: c.id, token: f.tokens.manager });
    expect(scanned).toMatchObject({ status: 'scanned', origin, confirmationCode: c.confirmationCode });
    await expect(f.consume(c)).rejects.toMatchObject({ status: 409 });
    await expect(f.invoke('POST', '/challenges/:id/scan', { id: c.id, token: f.tokens.other })).rejects.toMatchObject({ status: 409 });
    await expect(f.invoke('POST', '/challenges/:id/confirm', { id: c.id, token: f.tokens.other, body: { approved: true } })).rejects.toMatchObject({ status: 403 });
    await expect(f.invoke('POST', '/challenges/:id/confirm', { id: c.id, token: f.tokens.manager, body: { approved: 'true' } })).rejects.toMatchObject({ status: 422 });
    await f.approve(c);
    expect(await f.approve(c)).toMatchObject({ status: 'confirmed' });
    const session = await f.consume(c);
    await expect(f.invoke('POST', '/challenges/:id/scan', { id: c.id, cookie: session.cookie })).rejects.toMatchObject({ status: 401 });
    expect(await f.invoke('POST', '/challenges/:id/scan', { id: c.id, token: f.tokens.manager })).toMatchObject({ status: 'consumed' });
    await expect(f.auth.authenticate(f.ctx({ cookie: session.cookie, token: 'invalid', method: 'GET' }))).rejects.toMatchObject({ status: 401 });
  });
  it('never grants a session for cancelled, expired or revoked-role challenges', async () => {
    const f = await fixture(), cancelled = await f.create();
    await f.invoke('POST', '/challenges/:id/scan', { id: cancelled.id, token: f.tokens.manager });
    await f.invoke('POST', '/challenges/:id/confirm', { id: cancelled.id, token: f.tokens.manager, body: { approved: false } });
    await expect(f.consume(cancelled)).rejects.toMatchObject({ status: 409 });
    const expired = await f.create(); await f.approve(expired); f.advance(300_000);
    expect(await f.invoke('GET', '/challenges/:id', { id: expired.id, cookie: expired.cookie })).toMatchObject({ status: 'expired' });
    await expect(f.consume(expired)).rejects.toMatchObject({ status: 410 });
    const revoked = await f.create(); await f.approve(revoked);
    await f.db.execute("UPDATE ar_user SET role='user' WHERE id=1");
    await expect(f.consume(revoked)).rejects.toMatchObject({ status: 403 });
    expect(await f.db.query('SELECT * FROM ar_admin_session')).toHaveLength(0);
  });
  it('rechecks roles on each session request and protects writes and logout with Origin', async () => {
    const f = await fixture(), c = await f.create(); await f.approve(c); const session = await f.consume(c);
    expect((await f.auth.authenticate(f.ctx({ cookie: session.cookie, method: 'GET', source: null }))).user.role).toBe('manager');
    await expect(f.auth.authenticate(f.ctx({ cookie: session.cookie, source: 'https://evil.example.test' }))).rejects.toMatchObject({ status: 403 });
    await expect(f.invoke('POST', '/logout', { cookie: session.cookie, source: null })).rejects.toMatchObject({ status: 403 });
    await f.db.execute("UPDATE ar_user SET role='user' WHERE id=1");
    await expect(f.invoke('GET', '/session', { cookie: session.cookie })).rejects.toMatchObject({ status: 403 });
    await f.db.execute("UPDATE ar_user SET role='adminer' WHERE id=1");
    expect((await f.invoke('GET', '/session', { cookie: session.cookie })).user.role).toBe('adminer');
    await f.invoke('POST', '/logout', { cookie: session.cookie });
    await expect(f.invoke('GET', '/session', { cookie: session.cookie })).rejects.toMatchObject({ status: 401 });
    const c2 = await f.create(); await f.approve(c2); const s2 = await f.consume(c2); f.advance(28_800_000);
    await expect(f.invoke('GET', '/session', { cookie: s2.cookie })).rejects.toMatchObject({ status: 401 });
  });
  it('rejects ordinary and device-manager role changes and applies root revocation to existing credentials', async () => {
    const f = await fixture();
    const managerChallenge = await f.create(); await f.approve(managerChallenge);
    const managerSession = await f.consume(managerChallenge);
    const rootChallenge = await f.create(); await f.approve(rootChallenge, 'root');
    const rootSession = await f.consume(rootChallenge);
    const grant = { id: '2', body: { role: 'manager', reason: '授权现场设备归还与退款' } };

    for (const credentials of [{ token: f.tokens.ordinary }, { token: f.tokens.manager }, { cookie: managerSession.cookie }]) {
      await expect(f.changeRole({ ...grant, ...credentials })).rejects.toMatchObject({ status: 403 });
    }
    await expect(f.changeRole({ cookie: managerSession.cookie, id: '1', body: { role: 'manager' } })).rejects.toMatchObject({ status: 403 });
    await expect(f.changeRole({ ...grant, cookie: rootSession.cookie, source: null })).rejects.toMatchObject({ status: 403 });
    await expect(f.changeRole({ cookie: rootSession.cookie, id: '2', body: { role: 'root' } })).rejects.toMatchObject({ status: 422 });
    await expect(f.changeRole({ cookie: rootSession.cookie, id: '4', body: { role: 'user' } })).rejects.toMatchObject({ status: 403 });
    expect(await f.changeRole({ ...grant, cookie: rootSession.cookie })).toMatchObject({ id: 2, role: 'manager' });
    // The user keeps the token issued before being promoted; its claims do not own a role.
    expect((await f.auth.authenticateBearer(f.ctx({ token: f.tokens.ordinary }))).user.role).toBe('manager');

    expect(await f.changeRole({ cookie: rootSession.cookie, id: '1', body: { role: 'user', reason: '撤销管理员' } })).toMatchObject({ role: 'user' });
    const demoted = await f.auth.authenticateBearer(f.ctx({ token: f.tokens.manager }));
    expect(demoted.user.role).toBe('user');
    // A real privileged service refuses the existing mini-program JWT after demotion.
    await expect(new DeviceService({ db: f.db as any }).create(demoted.user, { uuid: 'must-not-create' })).rejects.toMatchObject({ status: 403 });
    await expect(f.invoke('GET', '/session', { cookie: managerSession.cookie })).rejects.toMatchObject({ status: 403 });
    await expect(f.changeRole({ ...grant, cookie: managerSession.cookie })).rejects.toMatchObject({ status: 403 });
    await f.changeRole({ cookie: rootSession.cookie, id: '2', body: { role: 'user', reason: '撤销临时授权' } });
    expect((await f.auth.authenticateBearer(f.ctx({ token: f.tokens.ordinary }))).user.role).toBe('user');
    expect(await f.db.query('SELECT actor_user_id,target_user_id,previous_role,next_role,source,reason FROM ar_role_audit ORDER BY id')).toEqual([
      { actor_user_id: 4, target_user_id: 2, previous_role: 'user', next_role: 'manager', source: 'api', reason: '授权现场设备归还与退款' },
      { actor_user_id: 4, target_user_id: 1, previous_role: 'manager', next_role: 'user', source: 'api', reason: '撤销管理员' },
      { actor_user_id: 4, target_user_id: 2, previous_role: 'manager', next_role: 'user', source: 'api', reason: '撤销临时授权' },
    ]);
  });
  it('allows a verified adminer browser session to enroll ordinary users and protect existing administrators', async () => {
    const f = await fixture(), challenge = await f.create();
    await f.approve(challenge, 'adminer'); const session = await f.consume(challenge);
    expect(session.result.user).toMatchObject({ id: 5, role: 'adminer' });
    expect((await f.auth.authenticate(f.ctx({ cookie: session.cookie, method: 'GET' }))).user.role).toBe('adminer');
    expect(await f.changeRole({ cookie: session.cookie, id: '2', body: { role: 'manager', phone: '13400134000' } })).toMatchObject({ role: 'manager', allowedRoles: ['user', 'manager'] });
    for (const [id, role] of [['5', 'user'], ['6', 'manager'], ['4', 'user'], ['2', 'adminer']]) {
      await expect(f.changeRole({ cookie: session.cookie, id, body: { role } })).rejects.toMatchObject({ status: 403 });
    }
    await expect(f.changeRole({ cookie: session.cookie, id: '2', body: { role: 'root' } })).rejects.toMatchObject({ status: 422 });
    await expect(f.changeRole({ cookie: session.cookie, id: '2', source: null, body: { role: 'manager' } })).rejects.toMatchObject({ status: 403 });
    expect(await f.changeRole({ cookie: session.cookie, id: '2', body: { role: 'user' } })).toMatchObject({ role: 'user' });
    expect(await f.changeRole({ cookie: session.cookie, id: '2', body: { role: 'adminer', phone: '+8613400134000' } })).toMatchObject({ role: 'adminer', allowedRoles: [] });
    await f.changeRole({ token: f.tokens.root, id: '5', body: { role: 'manager' } });
    expect((await f.invoke('GET', '/session', { cookie: session.cookie })).user.role).toBe('manager');
    await expect(f.changeRole({ cookie: session.cookie, id: '2', body: { role: 'manager' } })).rejects.toMatchObject({ status: 403 });
    expect((await f.auth.authenticateBearer(f.ctx({ token: f.tokens.adminer }))).user.role).toBe('manager');
    expect(await f.db.query("SELECT * FROM ar_user WHERE role='root'")).toHaveLength(1);
  });
  it('allows only direct loopback origins when PUBLIC_ORIGIN is absent', async () => {
    const f = await fixture(); vi.stubEnv('PUBLIC_ORIGIN', '');
    const router = new ApiRouter(); new AdminAuth(f.db as any, f.client as any, f.auth).register(router);
    const create = router.routes.find(row => row.method === 'POST' && row.path.endsWith('/challenges'))!.handler;
    const local = f.ctx(); local.req.protocol = 'http'; local.req.headers.host = 'localhost:3200'; local.req.headers.origin = 'http://localhost:3200';
    expect(await create(local)).toHaveProperty('id');
    local.req.socket.remoteAddress = '192.0.2.1';
    await expect(create(local)).rejects.toMatchObject({ status: 503 });
  });
  it('cleans up old persisted image challenges and sessions while keeping recent status', async () => {
    const f = await fixture(), recent = await f.create(); await f.approve(recent); await f.consume(recent);
    await f.db.execute('UPDATE ar_admin_login_challenge SET expires_ms=? WHERE id=?', [1, recent.id]);
    await f.db.execute('UPDATE ar_admin_session SET expires_ms=?', [1]);
    const current = await f.create();
    expect(await f.db.query('SELECT * FROM ar_admin_login_challenge')).toMatchObject([{ id: current.id }]);
    expect(await f.db.query('SELECT * FROM ar_admin_session')).toHaveLength(0);
  });
  it('serves and persists the actual JPEG content type from the provider', async () => {
    const f = await fixture(), c = await f.create(), jpeg = Buffer.from([255, 216, 255, 224, 0, 255, 217]);
    f.client.unlimitedCode.mockResolvedValueOnce(jpeg);
    for (let attempt = 0; attempt < 2; attempt++) {
      const context = f.ctx({ id: c.id, cookie: c.cookie, method: 'GET' });
      await f.route('GET', '/challenges/:id/qrcode')(context);
      expect(context.res.type).toHaveBeenCalledWith('image/jpeg');
      expect(context.res.end).toHaveBeenCalledWith(jpeg);
    }
    expect(f.client.unlimitedCode).toHaveBeenCalledTimes(1);
  });
  it('requires verified phone provenance for scan, confirmation, consumption and existing sessions', async () => {
    const f = await fixture(), c = await f.create();
    await f.db.execute('DELETE FROM ar_user_phone WHERE user_id=1');
    await expect(f.invoke('POST', '/challenges/:id/scan', { id: c.id, token: f.tokens.manager })).rejects.toMatchObject({ status: 403, code: 'PHONE_VERIFICATION_REQUIRED' });
    await f.db.execute('INSERT INTO ar_user_phone VALUES(?,?,?,?,?,?)', [1, appId, '+8613800138000', '86', 1800000000000, 'a'.repeat(64)]);
    await f.invoke('POST', '/challenges/:id/scan', { id: c.id, token: f.tokens.manager });
    await f.db.execute('DELETE FROM ar_user_phone WHERE user_id=1');
    await expect(f.invoke('POST', '/challenges/:id/confirm', { id: c.id, token: f.tokens.manager, body: { approved: true } })).rejects.toMatchObject({ status: 403, code: 'PHONE_VERIFICATION_REQUIRED' });
    await f.db.execute('INSERT INTO ar_user_phone VALUES(?,?,?,?,?,?)', [1, appId, '+8613800138000', '86', 1800000000000, 'a'.repeat(64)]);
    await f.approve(c); await f.db.execute('DELETE FROM ar_user_phone WHERE user_id=1');
    await expect(f.consume(c)).rejects.toMatchObject({ status: 403, code: 'PHONE_VERIFICATION_REQUIRED' });
    await f.db.execute('INSERT INTO ar_user_phone VALUES(?,?,?,?,?,?)', [1, appId, '+8613800138000', '86', 1800000000000, 'a'.repeat(64)]);
    const session = await f.consume(c); await f.db.execute('DELETE FROM ar_user_phone WHERE user_id=1');
    await expect(f.invoke('GET', '/session', { cookie: session.cookie })).rejects.toMatchObject({ status: 403, code: 'PHONE_VERIFICATION_REQUIRED' });
  });
});

describe('WeChat admin login codes', () => {
  it('caches stable_token, shares concurrent requests and fixes page/version/check_path parameters', async () => {
    const calls: { url: string; body: Row }[] = [], png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
    const client = new WeChatClient({ appId, appSecret: 'synthetic-test-secret', fetch: async (input, init) => {
      const url = String(input), body = JSON.parse(init!.body as string); calls.push({ url, body });
      return url.endsWith('/stable_token') ? new Response(JSON.stringify({ access_token: 'synthetic-token-at-least-16-characters', expires_in: 7200 })) : new Response(png, { headers: { 'Content-Type': 'image/png' } });
    } });
    await Promise.all([client.unlimitedCode('a'.repeat(32)), client.unlimitedCode('b'.repeat(32), 'trial')]);
    expect(calls.filter(row => row.url.endsWith('/stable_token'))).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ appid: appId, grant_type: 'client_credential', force_refresh: false });
    expect(calls.filter(row => row.url.includes('/wxa/')).map(row => row.body)).toMatchObject([
      { scene: 'a'.repeat(32), page: 'pages/admin/login', check_path: true, env_version: 'release' },
      { scene: 'b'.repeat(32), page: 'pages/admin/login', check_path: false, env_version: 'trial' },
    ]);
    await expect(client.unlimitedCode('../bad')).rejects.toMatchObject({ status: 422 });
  });
  it('refreshes an invalid cached token once and never forwards provider errors', async () => {
    let tokens = 0, codes = 0;
    const client = new WeChatClient({ appId, appSecret: 'synthetic-test-secret', fetch: async input => {
      if (String(input).endsWith('/stable_token')) return new Response(JSON.stringify({ access_token: 'synthetic-test-token-' + ++tokens, expires_in: 7200 }));
      codes++; return new Response(JSON.stringify({ errcode: codes === 1 ? 40001 : 41030, errmsg: 'secret-provider-content' }));
    } });
    await expect(client.unlimitedCode('a'.repeat(32))).rejects.toMatchObject({ status: 503, message: '微信登录二维码生成失败，请确认小程序确认页已发布及版本配置' });
    expect(tokens).toBe(2); expect(codes).toBe(2);
  });
  it('accepts JPEG image bytes from WeChat as well as PNG bytes', async () => {
    const jpeg = Buffer.from([255, 216, 255, 224, 0, 255, 217]);
    const client = new WeChatClient({ appId, appSecret: 'synthetic-test-secret', fetch: async input => String(input).endsWith('/stable_token')
      ? new Response(JSON.stringify({ access_token: 'synthetic-test-token-12345', expires_in: 7200 }))
      : new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg' } }) });
    expect(await client.unlimitedCode('a'.repeat(32), 'develop')).toEqual(jpeg);
  });
});

const wikiAuthPath = '/api/v2/rental/admin/auth';
const wikiPath = '/api/v2/rental/admin/wiki/';
const wikiFixtureFile = 'files/docs/fixture.txt';
const wikiFixtureImage = 'media/assets/preview.jpg';

async function wikiFixture() {
  const f = await fixture(Date.now());
  vi.stubEnv('PUBLIC_ORIGIN', origin);
  const cookies: Record<string, string> = {};
  for (const name of ['root', 'adminer', 'peer', 'manager', 'developer', 'developer-peer']) {
    const challenge = await f.create();
    await f.approve(challenge, name);
    cookies[name] = (await f.consume(challenge)).cookie;
  }

  // Let the existing fixture issue real browser sessions before adding the merchant schema.
  f.sqlite.exec(`
    ALTER TABLE ar_user ADD COLUMN merchant_id INTEGER;
    ALTER TABLE ar_user ADD COLUMN auth_version INTEGER NOT NULL DEFAULT 0;
    UPDATE ar_user SET merchant_id=11 WHERE id IN (1,5);
    UPDATE ar_user SET merchant_id=22 WHERE id=6;
    CREATE TABLE ar_merchant(id INTEGER PRIMARY KEY,code TEXT,name TEXT,status TEXT,app_id TEXT);
    INSERT INTO ar_merchant VALUES(11,'alpha','Alpha','active','${appId}'),(22,'beta','Beta','active','${appId}');
    CREATE TABLE ar_merchant_membership(
      user_id INTEGER PRIMARY KEY,merchant_id INTEGER,role TEXT,status TEXT,authorization_version INTEGER DEFAULT 0);
    INSERT INTO ar_merchant_membership(user_id,merchant_id,role,status)
      VALUES(1,11,'manager','active'),(5,11,'adminer','active'),(6,22,'adminer','active');
    CREATE TABLE ar_wiki_owner(
      id INTEGER PRIMARY KEY CHECK(id=1),merchant_id INTEGER,version INTEGER NOT NULL,updated_by INTEGER,updated_ms INTEGER);
    INSERT INTO ar_wiki_owner VALUES(1,NULL,0,NULL,0);
    CREATE TABLE ar_wiki_share(
      id INTEGER PRIMARY KEY AUTOINCREMENT,token_hash TEXT NOT NULL UNIQUE,owner_version INTEGER NOT NULL,
      created_by INTEGER NOT NULL,creator_role TEXT NOT NULL,creator_auth_version INTEGER NOT NULL,
      created_ms INTEGER NOT NULL,expires_ms INTEGER NOT NULL,revoked_ms INTEGER);
    CREATE TABLE ar_wiki_project_owner(
      project_id TEXT PRIMARY KEY,merchant_id INTEGER,version INTEGER NOT NULL,updated_by INTEGER,updated_ms INTEGER);
    INSERT INTO ar_wiki_project_owner VALUES('zhengding',NULL,0,NULL,0),('yuefei',NULL,0,NULL,0);
    CREATE TABLE ar_wiki_project_share(
      id INTEGER PRIMARY KEY AUTOINCREMENT,project_id TEXT NOT NULL,token_hash TEXT NOT NULL UNIQUE,owner_version INTEGER NOT NULL,
      created_by INTEGER NOT NULL,creator_role TEXT NOT NULL,creator_auth_version INTEGER NOT NULL,
      created_ms INTEGER NOT NULL,expires_ms INTEGER NOT NULL,revoked_ms INTEGER);
  `);
  const wikiRoot = mkdtempSync(join(tmpdir(), 'rental-wiki-http-test-'));
  wikiRoots.push(wikiRoot);
  mkdirSync(join(wikiRoot, 'files', 'docs'), { recursive: true });
  writeFileSync(join(wikiRoot, 'index.html'), '<!doctype html><title>Wiki HTTP fixture</title>');
  writeFileSync(join(wikiRoot, 'data.js'), 'window.WIKI_DATA = { fixture: true };');
  writeFileSync(join(wikiRoot, wikiFixtureFile), 'Wiki fixture attachment');
  mkdirSync(join(wikiRoot, 'media', 'assets'), { recursive: true });
  writeFileSync(join(wikiRoot, wikiFixtureImage), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  writeFileSync(join(wikiRoot, 'media', 'unlisted.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const projectWikiRoot = join(wikiRoot, '.projects');
  const template = join(projectWikiRoot, 'wiki-template');
  mkdirSync(template, { recursive: true });
  writeFileSync(join(template, 'index.html'), '<!doctype html><title>Project Wiki template</title>');
  writeFileSync(join(template, 'app.js'), 'window.projectWikiTemplate = true;');
  for (const id of ['kiev-project', 'zhengding', 'yuefei']) {
    const directory = join(projectWikiRoot, id + '-wiki');
    mkdirSync(join(directory, 'files', 'docs'), { recursive: true });
    mkdirSync(join(directory, 'media', 'assets'), { recursive: true });
    writeFileSync(join(directory, 'data.js'), 'window.PROJECT = ' + JSON.stringify(id) + ';');
    writeFileSync(join(directory, wikiFixtureFile), id + ' private project document');
    writeFileSync(join(directory, wikiFixtureImage), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  }
  const runtime = createApplication({
    db: f.db as unknown as Database,
    client: f.client as unknown as WeChatClient,
    auth: f.auth,
    merchants: false,
    wikiRoot,
    projectWikiRoot,
  });
  return { db: f.db, cookies, tokens: f.tokens, http: request(runtime.app) };
}

describe('rental Wiki HTTP authorization', () => {
  it('limits private pages and direct assets to root or the current owner merchant adminer', async () => {
    const { http, cookies, tokens, db } = await wikiFixture();
    const accessPath = wikiAuthPath + '/wiki-access';
    await http.get(accessPath).expect(401);
    await http.get(accessPath).set('Cookie', cookies.root).expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({ canRead: true, merchantId: null });
        expect(body.merchants).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: 11 }), expect.objectContaining({ id: 22 }),
        ]));
      });
    await http.get(wikiPath).set('Cookie', cookies.root).expect(200).expect(/Wiki HTTP fixture/);
    await http.get(accessPath).set('Cookie', cookies.adminer).expect(200)
      .expect(({ body }) => expect(body.canRead).toBe(false));
    await http.get(wikiPath).set('Cookie', cookies.adminer).expect(403);

    await http.put(accessPath).set('Cookie', cookies.root)
      .set('Origin', 'https://untrusted.example.test').send({ merchantId: 11 }).expect(403);
    await http.put(accessPath).set('Cookie', cookies.adminer).set('Origin', origin)
      .send({ merchantId: 11 }).expect(403);
    await http.put(accessPath).set('Cookie', cookies.root).set('Origin', origin)
      .send({ merchantId: 11 }).expect(200)
      .expect(({ body }) => expect(body.merchantId).toBe(11));

    await http.get(accessPath).set('Cookie', cookies.adminer).expect(200)
      .expect(({ body }) => expect(body.canRead).toBe(true));
    for (const role of ['peer', 'manager']) {
      await http.get(accessPath).set('Cookie', cookies[role]).set('X-Merchant-Id', '11').expect(200)
        .expect(({ body }) => expect(body.canRead).toBe(false));
      await http.get(wikiPath + wikiFixtureFile).set('Cookie', cookies[role])
        .set('X-Merchant-Id', '11').expect(403);
    }
    await http.get(wikiPath).set('Authorization', 'Bearer ' + tokens.ordinary).expect(401);
    await http.get(wikiPath + 'data.js').expect(401);
    await http.head(wikiPath + wikiFixtureFile).set('Range', 'bytes=0-3').expect(401);
    await http.get(wikiPath + 'data.js').set('Cookie', cookies.adminer)
      .expect('Cache-Control', /no-store/).expect(200).expect(/WIKI_DATA/);
    await http.head(wikiPath + wikiFixtureFile).set('Cookie', cookies.adminer)
      .expect('Cache-Control', /no-store/).expect(200);
    await http.get(wikiPath + wikiFixtureFile).set('Cookie', cookies.adminer)
      .expect('Cache-Control', /no-store/).expect(200).expect('Wiki fixture attachment');

    await http.put(accessPath).set('Cookie', cookies.root).set('Origin', origin)
      .send({ merchantId: 22 }).expect(200);
    await http.get(wikiPath).set('Cookie', cookies.adminer).expect(403);
    await http.get(wikiPath).set('Cookie', cookies.peer).expect(200);

    await db.execute("UPDATE ar_user SET role='manager' WHERE id=6");
    await http.get(wikiPath).set('Cookie', cookies.peer).expect(403);
    await http.put(accessPath).set('Cookie', cookies.root).set('Origin', origin)
      .send({ merchantId: null }).expect(200)
      .expect(({ body }) => expect(body.merchantId).toBeNull());
    await http.post(wikiAuthPath + '/logout').set('Cookie', cookies.root)
      .set('Origin', origin).send({}).expect(200);
    await http.get(wikiPath).set('Cookie', cookies.root).expect(401);
  });

  it('allows global developer Wiki reads without a merchant and denies rentals over both credentials', async () => {
    const { http, cookies, tokens, db } = await wikiFixture();
    const accessPath = wikiAuthPath + '/wiki-access';
    const linksPath = wikiAuthPath + '/wiki-links';
    await http.get(wikiAuthPath + '/session').set('Cookie', cookies.developer).expect(200)
      .expect(({ body }) => expect(body.user).toMatchObject({ role: 'developer', merchantId: null }));
    await http.get(accessPath).set('Cookie', cookies.developer).expect(200)
      .expect(({ body }) => expect(body).toEqual({ canRead: true }));
    await http.get(wikiPath).set('Cookie', cookies.developer).expect(200).expect(/Wiki HTTP fixture/);
    await http.get(wikiPath + wikiFixtureFile).set('Cookie', cookies.developer).expect(200);
    await http.get(wikiPath).set('Cookie', cookies.adminer).expect(403);
    await http.put(accessPath).set('Cookie', cookies.root).set('Origin', origin).send({ merchantId: 11 }).expect(200);
    await http.get(wikiPath).set('Cookie', cookies['developer-peer']).expect(200);
    await http.get(wikiPath).set('Cookie', cookies.adminer).expect(200);
    await http.get(wikiPath).set('Authorization', 'Bearer ' + tokens.developer).expect(401);
    await http.put(accessPath).set('Cookie', cookies.developer).set('Origin', origin).send({ merchantId: 22 }).expect(403);
    await http.get(linksPath).set('Cookie', cookies.developer).expect(403);
    await http.post(linksPath).set('Cookie', cookies.developer).set('Origin', origin).send({}).expect(403);
    await http.delete(linksPath + '/1').set('Cookie', cookies.developer).set('Origin', origin).expect(403);
    for (const route of ['/api/v2/rental/admin/overview', '/api/v2/rental/admin/devices', '/api/v2/rentals', '/api/v2/rentals/1']) {
      await http.get(route).set('Cookie', cookies.developer).expect(403);
      await http.get(route).set('Authorization', 'Bearer ' + tokens.developer).expect(403);
    }
    await http.post('/api/v2/rentals').set('Cookie', cookies.developer).set('Origin', origin).send({}).expect(403);
    await http.put(accessPath).set('Cookie', cookies.root).set('Origin', origin).send({ merchantId: 22 }).expect(200);
    await http.get(wikiPath).set('Cookie', cookies.adminer).expect(403);
    await http.get(wikiPath).set('Cookie', cookies.peer).expect(200);
    await http.get(wikiPath).set('Cookie', cookies.developer).expect(200);
    await db.execute("UPDATE ar_merchant SET status='paused' WHERE id=22");
    await http.get(wikiPath).set('Cookie', cookies.peer).expect(403);
    await http.get(wikiPath).set('Cookie', cookies.developer).expect(200);
    await db.execute("UPDATE ar_user SET role='user' WHERE id=7");
    await http.get(wikiPath).set('Cookie', cookies.developer).expect(403);
  });

  it('serves read-only guest pages and previews across expiry, revocation and merchant changes', async () => {
    const { http, cookies, db } = await wikiFixture();
    const accessPath = wikiAuthPath + '/wiki-access';
    const linksPath = wikiAuthPath + '/wiki-links';
    const setOwner = async (merchantId: number | null) => {
      await http.put(accessPath).set('Cookie', cookies.root).set('Origin', origin)
        .send({ merchantId }).expect(200);
    };
    const createLink = async (cookie: string) => {
      const { body } = await http.post(linksPath).set('Cookie', cookie)
        .set('Origin', origin).send({}).expect('Cache-Control', /no-store/).expect(200);
      expect(body.urlPath).toMatch(/^\/api\/v2\/rental\/wiki-share\/[0-9a-f]{64}\/$/);
      expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now());
      return body as { id: number; urlPath: string; expiresAt: string };
    };

    await http.get(linksPath).expect(401);
    await http.post(linksPath).set('Cookie', cookies.root).send({}).expect(403);
    await http.post(linksPath).set('Cookie', cookies.adminer).set('Origin', origin)
      .send({}).expect(403);
    const initial = await createLink(cookies.root);
    await http.get(initial.urlPath).expect(200).expect(/Wiki HTTP fixture/);
    await setOwner(11);
    await http.get(initial.urlPath + 'data.js').expect(404);

    const issued = await createLink(cookies.adminer);
    const token = issued.urlPath.split('/').at(-2)!;
    const stored = await db.one('SELECT token_hash FROM ar_wiki_share WHERE id=?', [issued.id]);
    expect(stored?.token_hash).toBe(createHash('sha256').update(token).digest('hex'));
    const list = await http.get(linksPath).set('Cookie', cookies.adminer)
      .expect('Cache-Control', /no-store/).expect(200);
    expect(JSON.stringify(list.body)).not.toContain(token);
    await http.get(issued.urlPath).expect('Cache-Control', /no-store/).expect(200)
      .expect(/Wiki HTTP fixture/);
    await http.get(issued.urlPath + wikiFixtureImage).expect('Content-Type', /image\/jpeg/)
      .expect('Cache-Control', /no-store/).expect(200);
    await http.head(issued.urlPath + wikiFixtureImage).expect('Content-Type', /image\/jpeg/).expect(200);
    await http.get(issued.urlPath + wikiFixtureFile).expect(404);
    await http.head(issued.urlPath + wikiFixtureFile).set('Range', 'bytes=0-3').expect(404);
    await http.get(issued.urlPath + 'media/unlisted.jpg').expect(404);
    await http.post(issued.urlPath).send({}).expect(404);
    await http.post(linksPath).set('Origin', origin).set('Authorization', 'Bearer ' + token).send({}).expect(401);
    await http.head(issued.urlPath + 'data.js').expect('Cache-Control', /no-store/).expect(200);
    await http.get(issued.urlPath.replace(token, 'f'.repeat(64)) + 'data.js').expect(404);
    await http.delete(linksPath + '/' + issued.id).set('Cookie', cookies.peer)
      .set('Origin', origin).expect(403);
    await http.delete(linksPath + '/' + issued.id).set('Cookie', cookies.adminer)
      .set('Origin', origin).expect(200);
    await http.get(issued.urlPath).expect(404);
    await http.head(issued.urlPath + 'data.js').set('Range', 'bytes=0-3').expect(404);

    const expired = await createLink(cookies.root);
    await db.execute('UPDATE ar_wiki_share SET expires_ms=? WHERE id=?', [Date.now() - 1000, expired.id]);
    await http.get(expired.urlPath + wikiFixtureImage).expect(404);

    const changedIssuer = await createLink(cookies.adminer);
    await db.execute('UPDATE ar_user SET auth_version=auth_version+1 WHERE id=5');
    await http.get(changedIssuer.urlPath + 'data.js').expect(404);
    const removedMember = await createLink(cookies.adminer);
    await db.execute("UPDATE ar_merchant_membership SET status='revoked' WHERE user_id=5");
    await http.get(removedMember.urlPath + 'data.js').expect(404);
    await db.execute("UPDATE ar_merchant_membership SET status='active' WHERE user_id=5");

    const reassigned = await createLink(cookies.adminer);
    await setOwner(22);
    await http.get(reassigned.urlPath + wikiFixtureImage).expect(404);
    const newOwner = await createLink(cookies.peer);
    await http.get(newOwner.urlPath).expect(200);
    await setOwner(11);
    await http.get(reassigned.urlPath).expect(404);
    await http.get(newOwner.urlPath).expect(404);
  });
});


describe('project Wiki HTTP authorization', () => {
  const projectsPath = wikiAuthPath + '/wiki-projects';
  const privateProject = (id: string) => '/api/v2/rental/admin/wiki-projects/' + id + '/';
  const accessPath = (id: string) => projectsPath + '/' + id + '/access';
  const linksPath = (id: string) => projectsPath + '/' + id + '/links';

  it('lists only authorized projects and verifies direct assets independently of the menu', async () => {
    const { http, cookies, tokens, db } = await wikiFixture();
    const list = async (role: string) => (await http.get(projectsPath).set('Cookie', cookies[role]).expect(200)).body.items;
    const assign = async (id: string, merchantId: number | null) => http.put(accessPath(id))
      .set('Cookie', cookies.root).set('Origin', origin).send({ merchantId }).expect(200);
    await http.get(projectsPath).expect(401);
    await http.get(projectsPath).set('Cookie', cookies.manager).expect(403);
    await http.get(projectsPath).set('Authorization', 'Bearer ' + tokens.developer).expect(401);
    await http.get(privateProject('unknown')).set('Cookie', cookies.developer).expect(404);
    expect(await list('adminer')).toEqual([]);
    expect(await list('peer')).toEqual([]);
    const globalProjects = await list('developer');
    expect(globalProjects.map((project: Row) => project.id)).toEqual(['kiev', 'zhengding', 'yuefei']);
    expect(await list('root')).toEqual(globalProjects);

    await assign('kiev', 11);
    await assign('zhengding', 22);
    expect((await list('adminer')).map((project: Row) => project.id)).toEqual(['kiev']);
    expect((await list('peer')).map((project: Row) => project.id)).toEqual(['zhengding']);
    for (const project of globalProjects) {
      const path = privateProject(project.id);
      await http.get(path).set('Cookie', cookies.developer).expect(200).expect(/Project Wiki template/);
      await http.get(path + 'data.js').set('Cookie', cookies.developer).expect('Cache-Control', /no-store/).expect(200)
        .expect(new RegExp(project.id));
      await http.get(accessPath(project.id)).set('Cookie', cookies.developer).expect(200, { canRead: true });
      await http.post(linksPath(project.id)).set('Cookie', cookies.developer).set('Origin', origin).send({}).expect(403);
      await http.get(path).expect(401);
    }
    await http.get(wikiPath).set('Cookie', cookies.adminer).expect(200).expect(/Wiki HTTP fixture/);
    for (const hiddenDir of ['.projects', '%2eprojects']) {
      await http.get(wikiPath + hiddenDir + '/zhengding-wiki/' + wikiFixtureFile)
        .set('Cookie', cookies.adminer).expect(404);
    }
    await http.get(privateProject('zhengding') + wikiFixtureImage).set('Cookie', cookies.adminer).set('X-Merchant-Id', '22').expect(403);
    await http.head(privateProject('zhengding') + wikiFixtureFile).set('Cookie', cookies.peer).expect(200);
    await http.get(privateProject('yuefei') + 'data.js').set('Cookie', cookies.peer).expect(403);
    await http.put(accessPath('yuefei')).set('Cookie', cookies.peer).set('Origin', origin).send({ merchantId: 22 }).expect(403);
    await db.execute("UPDATE ar_merchant SET status='paused' WHERE id=22");
    expect(await list('peer')).toEqual([]);
    expect(await list('developer')).toEqual(globalProjects);
    await http.get(privateProject('zhengding') + 'data.js').set('Cookie', cookies.peer).expect(403);
  });

  it('scopes share links to one project and allows templates and previews with no original downloads', async () => {
    const { http, cookies, db } = await wikiFixture();
    const assign = (id: string, merchantId: number) => http.put(accessPath(id))
      .set('Cookie', cookies.root).set('Origin', origin).send({ merchantId }).expect(200);
    const share = async (project: string, role: string) => (await http.post(linksPath(project))
      .set('Cookie', cookies[role]).set('Origin', origin).send({}).expect(200)).body;
    await assign('zhengding', 11);
    await assign('yuefei', 22);
    const zhengding = await share('zhengding', 'adminer');
    const yuefei = await share('yuefei', 'peer');
    const kiev = await share('kiev', 'root');
    expect(zhengding.urlPath).toMatch(/^\/api\/v2\/rental\/wiki-share\/zhengding\/[a-f0-9]{64}\/$/);
    expect(yuefei.urlPath).toMatch(/^\/api\/v2\/rental\/wiki-share\/yuefei\/[a-f0-9]{64}\/$/);
    expect(kiev.urlPath).toMatch(/^\/api\/v2\/rental\/wiki-share\/[a-f0-9]{64}\/$/);
    await http.get(kiev.urlPath).expect(200).expect(/Wiki HTTP fixture/);
    await http.get(zhengding.urlPath).expect('Cache-Control', /no-store/).expect(200).expect(/Project Wiki template/);
    await http.get(zhengding.urlPath + 'app.js').expect(200).expect(/projectWikiTemplate/);
    await http.get(zhengding.urlPath + 'data.js').expect(200).expect(/zhengding/);
    await http.get(zhengding.urlPath + wikiFixtureImage).expect('Content-Type', /image\/jpeg/).expect(200);
    await http.head(zhengding.urlPath + wikiFixtureImage).expect(200);
    await http.get(zhengding.urlPath + wikiFixtureFile).set('Cookie', cookies.root).expect(404);
    await http.head(zhengding.urlPath + wikiFixtureFile).set('Range', 'bytes=0-3').expect(404);
    await http.get(zhengding.urlPath.replace('/zhengding/', '/yuefei/') + 'data.js').expect(404);
    await http.get(zhengding.urlPath.replace('/zhengding/', '/') + 'data.js').expect(404);
    await http.get('/api/v2/rental/wiki-share/zhengding/').expect(404);
    await http.post(zhengding.urlPath).send({}).expect(404);
    await http.get(linksPath('yuefei')).set('Cookie', cookies.adminer).expect(403);
    const list = await http.get(linksPath('yuefei')).set('Cookie', cookies.root).expect(200);
    expect(list.body.items.map((link: Row) => link.id)).toEqual([yuefei.id]);
    await http.delete(linksPath('yuefei') + '/' + zhengding.id).set('Cookie', cookies.root).set('Origin', origin).expect(200);
    await http.get(zhengding.urlPath + 'data.js').expect(200);
    await assign('zhengding', 22);
    await http.get(zhengding.urlPath).expect(404);
    await http.get(yuefei.urlPath + 'data.js').expect(200).expect(/yuefei/);
    await db.execute('UPDATE ar_wiki_project_share SET expires_ms=? WHERE id=?', [Date.now() - 1, yuefei.id]);
    await http.get(yuefei.urlPath + wikiFixtureImage).expect(404);
    await http.get(kiev.urlPath).expect(200);
  });
});
