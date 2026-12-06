import { randomBytes } from 'node:crypto';
import mysql from 'mysql2/promise';
import { describe, expect, it, vi } from 'vitest';
import { AdminAuth } from '../../src/admin/auth';
import { RentalAuth } from '../../src/auth';
import { Database } from '../../src/core/database';
import { migrate, SCHEMA_VERSION } from '../../src/core/migrations';
import { ApiRouter } from '../../src/core/router';
import type { Row } from '../../src/core/contracts';
import { runWithMerchant, type MerchantRuntime } from '../../src/merchants/context';

describe.skipIf(process.env.RUN_INTEGRATION !== '1')('real MySQL admin challenge concurrency', () => {
  it('shares images across nodes and consumes exactly once under concurrent browsers', async () => {
    if (!['127.0.0.1', 'localhost'].includes(process.env.MYSQL_HOST || '') || process.env.MYSQL_DATABASE !== 'ar_rental_test') throw new Error('Use the dedicated localhost AR rental test environment.');
    const database = 'ar_admin_test_' + randomBytes(10).toString('hex');
    const settings = { host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT || 3306), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD };
    const control = await mysql.createConnection(settings);
    let db: Database | undefined, created = false;
    try {
      await control.query(`CREATE DATABASE ${database} CHARACTER SET utf8mb4`); created = true;
      db = new Database(mysql.createPool({ ...settings, database, connectionLimit: 12 }));
      await migrate(db); await migrate(db);
      expect(Number((await db.one('SELECT version FROM ar_schema_meta'))!.version)).toBe(SCHEMA_VERSION);
      const appId = 'wx03dbf50c15cac06f', origin = 'https://admin.integration.test';
      for (const [id, role] of [[1, 'manager'], [2, 'user'], [3, 'root'], [4, 'adminer'], [5, 'adminer']] as const) await db.insert('ar_user', { id, role, appid: appId, openid: 'synthetic-admin-' + id });
      for (const [id, role] of [[1, 'manager'], [4, 'adminer'], [5, 'adminer']] as const) await db.insert('ar_merchant_membership', { user_id: id, merchant_id: 1, role, status: 'active', authorization_version: 1, updated_ms: Date.now() });
      const prospectPhone = '+8613400134000';
      for (const [id, phone] of [[1, '+8613800138000'], [2, prospectPhone], [3, '+8613900139000'], [4, '+8613600136000'], [5, '+8613500135000']] as const) await db.execute('INSERT INTO ar_user_phone (user_id,appid,phone_e164,country_code,verified_ms,code_hash) VALUES (?,?,?,?,?,?)', [id, appId, phone, '86', Date.now(), String(id).repeat(64)]);
      let providerCalls = 0;
      const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
      const client = { config: { appId }, codeSession: async (code: string) => ({ openid: 'synthetic-admin-' + code }), unlimitedCode: async () => { providerCalls++; return image; } };
      const merchant: MerchantRuntime = { id: 1, code: 'default', name: 'Synthetic admin merchant', status: 'active', appId, origin, configId: 1, client: client as any };
      const scoped = <T>(operation: () => Promise<T>) => runWithMerchant(merchant, operation);
      const context = (input: { id?: string; cookie?: string; token?: string; body?: Row; method?: string; query?: Row } = {}) => ({
        req: { method: input.method || 'POST', protocol: 'https', socket: { remoteAddress: '127.0.0.1' }, headers: { origin, host: 'admin.integration.test', ...(input.cookie ? { cookie: input.cookie } : {}), ...(input.token ? { authorization: 'Bearer ' + input.token } : {}) } },
        res: { setHeader: vi.fn(), append: vi.fn(), type: vi.fn().mockReturnThis(), end: vi.fn() }, params: { id: input.id }, body: input.body || {}, query: input.query || {},
      } as any);
      const nodes = [0, 1].map(() => {
        const auth = new RentalAuth(db!, client as any, { jwtSecret: 'synthetic-admin-integration-signing-key-32-bytes' });
        const originalLogin = auth.login.bind(auth), originalAuthenticate = auth.authenticateBearer;
        auth.login = (code, token) => scoped(() => originalLogin(code, token));
        (auth as any).authenticateBearer = (ctx: any) => scoped(() => originalAuthenticate(ctx));
        const admin = new AdminAuth(db!, client as any, auth, { publicOrigin: origin }); auth.webAuthenticate = admin.authenticate;
        const router = new ApiRouter(); admin.register(router); auth.registerAuth(router);
        const route = (method: string, path: string) => (ctx: any) => scoped(() => Promise.resolve(router.routes.find(row => row.method === method && row.path === '/v2/rental/admin/auth' + path)!.handler(ctx)));
        const call = (method: string, path: string, input: Parameters<typeof context>[0] = {}) => route(method, path)(context({ ...input, method })) as Promise<Row>;
        const changeRole = (input: Parameters<typeof context>[0]) => scoped(() => router.routes.find(row => row.method === 'PUT' && row.path === '/v2/rental/admin/users/:id/role')!.handler(context({ ...input, method: 'PUT' })) as Promise<Row>);
        const lookupPhone = (input: Parameters<typeof context>[0]) => scoped(() => router.routes.find(row => row.method === 'POST' && row.path === '/v2/rental/admin/users/lookup-phone')!.handler(context({ ...input, method: 'POST' })) as Promise<Row>);
        const users = (input: Parameters<typeof context>[0]) => scoped(() => router.routes.find(row => row.method === 'GET' && row.path === '/v2/rental/admin/users')!.handler(context({ ...input, method: 'GET' })) as Promise<Row>);
        return { auth, admin, route, call, changeRole, lookupPhone, users };
      });
      const tokens = [await nodes[0].auth.login('1'), await nodes[1].auth.login('3')].map(value => value.token.accessToken);
      let userToken = (await nodes[0].auth.login('2')).token.accessToken;
      const createCtx = context(), challenge = await nodes[0].route('POST', '/challenges')(createCtx) as Row;
      const browserCookie = createCtx.res.append.mock.calls[0][1].split(';')[0];
      const images = await Promise.all(Array.from({ length: 6 }, (_, index) => {
        const ctx = context({ id: challenge.id, cookie: browserCookie, method: 'GET' });
        return Promise.resolve(nodes[index % 2].route('GET', '/challenges/:id/qrcode')(ctx)).then(() => ctx.res.end.mock.calls[0][0]);
      }));
      expect(images).toEqual(Array.from({ length: 6 }, () => image)); expect(providerCalls).toBe(1);
      await expect(nodes[0].call('POST', '/challenges/:id/scan', { id: challenge.id, token: userToken })).rejects.toMatchObject({ status: 403 });
      const scans = await Promise.allSettled(nodes.map((node, index) => node.call('POST', '/challenges/:id/scan', { id: challenge.id, token: tokens[index] })));
      expect(scans.filter(value => value.status === 'fulfilled')).toHaveLength(1);
      expect((scans.find(value => value.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
      const winner = scans.findIndex(value => value.status === 'fulfilled');
      await nodes[winner].call('POST', '/challenges/:id/confirm', { id: challenge.id, token: tokens[winner], body: { approved: true } });
      const consumeContexts = Array.from({ length: 8 }, () => context({ id: challenge.id, cookie: browserCookie }));
      const consumes = await Promise.allSettled(consumeContexts.map((ctx, index) => nodes[index % 2].route('POST', '/challenges/:id/consume')(ctx)));
      expect(consumes.filter(value => value.status === 'fulfilled')).toHaveLength(1);
      for (const value of consumes.filter(value => value.status === 'rejected') as PromiseRejectedResult[]) expect(value.reason).toMatchObject({ status: 409 });
      expect(Number((await db.one('SELECT COUNT(*) AS total FROM ar_admin_session'))!.total)).toBe(1);
      expect((await db.one('SELECT * FROM ar_admin_login_challenge WHERE id=?', [challenge.id]))!.status).toBe('consumed');
      const successIndex = consumes.findIndex(value => value.status === 'fulfilled');
      const sessionCookie = consumeContexts[successIndex].res.append.mock.calls[0][1].split(';')[0];
      expect((await db.one('SELECT id FROM ar_admin_session'))!.id).not.toBe(sessionCookie.split('=')[1]);
      const session = await nodes[1].call('GET', '/session', { cookie: sessionCookie });
      expect(session.user.id).toBe(winner === 0 ? 1 : 3);

      const adminToken = (await nodes[0].auth.login('4')).token.accessToken;
      const createAdminCtx = context(), adminChallenge = await nodes[0].route('POST', '/challenges')(createAdminCtx) as Row;
      const adminBrowserCookie = createAdminCtx.res.append.mock.calls[0][1].split(';')[0];
      await nodes[0].call('POST', '/challenges/:id/scan', { id: adminChallenge.id, token: adminToken });
      await nodes[1].call('POST', '/challenges/:id/confirm', { id: adminChallenge.id, token: adminToken, body: { approved: true } });
      const consumeAdminCtx = context({ id: adminChallenge.id, cookie: adminBrowserCookie });
      expect(await nodes[1].route('POST', '/challenges/:id/consume')(consumeAdminCtx)).toMatchObject({ user: { id: 4, role: 'adminer' } });
      const adminSessionCookie = consumeAdminCtx.res.append.mock.calls[0][1].split(';')[0];
      expect(await nodes[0].lookupPhone({ cookie: adminSessionCookie, body: { phone: prospectPhone } })).toMatchObject({
        items: [{ id: 2, role: 'user', allowedRoles: ['manager', 'adminer'] }],
      });
      await nodes[0].changeRole({ cookie: adminSessionCookie, id: '2', body: { role: 'manager', phone: prospectPhone } });
      await expect(nodes[1].auth.authenticateBearer(context({ token: userToken }))).rejects.toMatchObject({ status: 401 });
      userToken = (await nodes[0].auth.login('2')).token.accessToken;
      await nodes[0].auth.login('5');
      const userList = await nodes[0].users({ cookie: adminSessionCookie });
      expect(userList.items.find((user: Row) => user.id === 2).allowedRoles).toEqual(['user', 'manager']);
      expect(userList.items.some((user: Row) => user.id === 3)).toBe(false);
      expect(userList.items.find((user: Row) => user.id === 5).allowedRoles).toEqual([]);
      expect(await nodes[0].changeRole({ cookie: adminSessionCookie, id: '2', body: { role: 'manager' } })).toMatchObject({ role: 'manager' });
      expect((await nodes[1].auth.authenticateBearer(context({ token: userToken }))).user.role).toBe('manager');
      for (const [id, role] of [['4', 'user'], ['5', 'manager'], ['3', 'user'], ['2', 'adminer']]) await expect(nodes[1].changeRole({ cookie: adminSessionCookie, id, body: { role } })).rejects.toMatchObject({ status: 403 });
      await expect(nodes[0].changeRole({ cookie: adminSessionCookie, id: '2', body: { role: 'root' } })).rejects.toMatchObject({ status: 422 });
      await expect(nodes[0].changeRole({ cookie: adminSessionCookie, id: '2', body: { role: 'developer' } })).rejects.toMatchObject({ status: 403 });
      await nodes[0].changeRole({ cookie: adminSessionCookie, id: '2', body: { role: 'user' } });
      // An adminer can grant their role to an ordinary user after verifying the phone.
      // Root can then demote an existing adminer, invalidating their old credentials.
      await nodes[0].changeRole({ cookie: adminSessionCookie, id: '2', body: { role: 'adminer', phone: prospectPhone } });
      await expect(nodes[0].auth.authenticateBearer(context({ token: userToken }))).rejects.toMatchObject({ status: 401 });
      expect((await nodes[0].auth.login('2')).user.role).toBe('adminer');
      await nodes[0].changeRole({ token: tokens[1], id: '4', body: { role: 'manager' } });
      await expect(nodes[1].call('GET', '/session', { cookie: adminSessionCookie })).rejects.toMatchObject({ status: 401 });
      await expect(nodes[0].users({ cookie: adminSessionCookie })).rejects.toMatchObject({ status: 401 });
      await expect(nodes[1].changeRole({ token: adminToken, id: '1', body: { role: 'user' } })).rejects.toMatchObject({ status: 401 });
      expect(Number((await db.one("SELECT COUNT(*) AS total FROM ar_user WHERE role='root'"))!.total)).toBe(1);

      await expect(nodes[0].changeRole({ token: tokens[1], id: '2', body: { role: 'developer', reason: 'Synthetic global Wiki assignment' } })).resolves.toMatchObject({ role: 'developer' });
      expect(await db.one('SELECT role,merchant_id FROM ar_user WHERE id=2')).toEqual({ role: 'developer', merchant_id: null });
      expect(await db.one("SELECT role FROM ar_merchant_membership WHERE user_id=2 AND status='active'")).toBeNull();
      const platformUsers = await nodes[0].users({ token: tokens[1], query: { scope: 'platform' } });
      expect(platformUsers.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: 2, role: 'developer', merchantId: null })]));
      const developerLogin = await nodes[0].auth.login('2');
      expect(developerLogin.user).toMatchObject({ role: 'developer', merchantId: null });
      expect(developerLogin.merchant).toBeUndefined();
      expect(developerLogin.managementMerchant).toBeUndefined();
      const developerToken = developerLogin.token.accessToken;
      const developerBrowser = context(), developerChallenge = await nodes[0].route('POST', '/challenges')(developerBrowser) as Row;
      const developerBrowserCookie = developerBrowser.res.append.mock.calls[0][1].split(';')[0];
      await nodes[1].call('POST', '/challenges/:id/scan', { id: developerChallenge.id, token: developerToken });
      await nodes[1].call('POST', '/challenges/:id/confirm', { id: developerChallenge.id, token: developerToken, body: { approved: true } });
      const consumeDeveloper = context({ id: developerChallenge.id, cookie: developerBrowserCookie });
      expect(await nodes[0].route('POST', '/challenges/:id/consume')(consumeDeveloper)).toMatchObject({ user: { id: 2, role: 'developer' } });
      const developerSession = consumeDeveloper.res.append.mock.calls[0][1].split(';')[0];
      const developerView = await nodes[1].call('GET', '/session', { cookie: developerSession });
      expect(developerView.user).toMatchObject({ role: 'developer', merchantId: null });
      expect(await db.one('SELECT merchant_id FROM ar_admin_session WHERE user_id=2 AND revoked_ms IS NULL')).toEqual({ merchant_id: null });
      expect(developerView.merchant).toBeUndefined();
      await expect(scoped(() => nodes[1].auth.authenticate(context({ token: developerToken, method: 'GET' })))).rejects.toMatchObject({ status: 403 });
      await expect(scoped(() => nodes[1].auth.authenticate(context({ cookie: developerSession, method: 'GET' })))).rejects.toMatchObject({ status: 403 });
      await nodes[0].changeRole({ token: tokens[1], id: '2', body: { role: 'user' } });
      await expect(nodes[1].call('GET', '/session', { cookie: developerSession })).rejects.toMatchObject({ status: 401 });

      await db.execute("UPDATE ar_user SET role='user',auth_version=auth_version+1 WHERE id=?", [session.user.id]);
      await db.execute("UPDATE ar_merchant_membership SET status='revoked',authorization_version=authorization_version+1 WHERE user_id=?", [session.user.id]);
      await expect(nodes[0].call('GET', '/session', { cookie: sessionCookie })).rejects.toMatchObject({ status: 401 });
      await nodes[0].call('POST', '/logout', { cookie: sessionCookie });
      expect((await db.one('SELECT revoked_ms FROM ar_admin_session WHERE user_id=?', [session.user.id]))!.revoked_ms).not.toBeNull();
    } finally {
      await db?.close();
      if (created) await control.query(`DROP DATABASE ${database}`);
      await control.end();
    }
  });
});
