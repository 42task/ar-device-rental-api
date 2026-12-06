import { generateKeyPairSync, randomBytes } from 'node:crypto';
import mysql from 'mysql2/promise';
import { describe, expect, it } from 'vitest';
import request from '../http-client';
import { Database } from '../../src/core/database';
import { migrate, SCHEMA_VERSION } from '../../src/core/migrations';
import { createApplication } from '../../src/application';
import { RentalAuth, bootstrapRoot } from '../../src/auth';
import { WeChatClient } from '../../src/payments/wechat';
import { MerchantRegistry } from '../../src/merchants/registry';
import { MerchantSecrets } from '../../src/merchants/secrets';
import type { Row } from '../../src/core/contracts';

function credentials() {
  const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const platform = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { privateKey: merchant.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), serialNo: 'A1B2',
    apiV3Key: 'a'.repeat(32), platformKeyId: 'PUB_KEY_ID_SYNTHETIC', platformPublicKey: platform.publicKey.export({ type: 'spki', format: 'pem' }).toString() };
}

describe.skipIf(process.env.RUN_INTEGRATION !== '1')('independent application identity and recoverable financial configuration', () => {
  it('keeps login, metadata and historical reads reachable while rejecting malformed activation and recovering the same account', async () => {
    if (!['127.0.0.1', 'localhost'].includes(process.env.MYSQL_HOST || '') || process.env.MYSQL_DATABASE !== 'ar_rental_test') throw Error('Use the dedicated localhost AR test instance.');
    const settings = { host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD };
    const control = await mysql.createConnection(settings), database = 'ar_architecture_' + randomBytes(10).toString('hex');
    let db: Database | undefined;
    try {
      await control.query(`CREATE DATABASE ${database} CHARACTER SET utf8mb4`);
      db = new Database(mysql.createPool({ ...settings, database, connectionLimit: 8 }));
      await migrate(db); await migrate(db);
      expect((await db.one('SELECT version FROM ar_schema_meta'))!.version).toBe(SCHEMA_VERSION);
      const journal = await db.query('SELECT version,checksum,applied_ms FROM ar_schema_migration ORDER BY version');
      expect(journal.map(row => row.version)).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28]);
      expect(await db.one('SELECT id,merchant_id,version FROM ar_wiki_owner')).toEqual({ id: 1, merchant_id: null, version: 0 });
      expect(await db.query('SELECT id FROM ar_wiki_share')).toEqual([]);
      expect(await db.query('SELECT project_id,merchant_id,version FROM ar_wiki_project_owner ORDER BY project_id')).toEqual([
        { project_id: 'yuefei', merchant_id: null, version: 0 }, { project_id: 'zhengding', merchant_id: null, version: 0 },
      ]);
      expect(await db.query('SELECT id FROM ar_wiki_project_share')).toEqual([]);
      expect(await db.one("SHOW COLUMNS FROM ar_device WHERE Field='remark_name'")).toBeNull();
      expect(await db.one("SHOW COLUMNS FROM ar_rental_config WHERE Field='use_fee_cents'")).toBeNull();
      const appId = 'wx03dbf50c15cac06f';
      const client = new WeChatClient({ appId, appSecret: 'synthetic-application-secret', payEnabled: false, allowEnvironmentFallback: false,
        fetch: async () => { throw Error('No real WeChat access in architecture tests.'); } });
      client.codeSession = async code => ({ openid: 'synthetic-' + code });
      client.phoneNumber = async () => ({ phoneE164: '+8613800138000', countryCode: '86' });
      const registry = new MerchantRegistry(db, client, new MerchantSecrets('a'.repeat(64)));
      registry.applications.createLoginClient = (row: Row, appSecret: string) => {
        const login = new WeChatClient({ appId: row.app_id, appSecret, payEnabled: false, allowEnvironmentFallback: false,
          fetch: async () => { throw Error('No real WeChat access in architecture tests.'); } });
        login.codeSession = client.codeSession;
        login.phoneNumber = client.phoneNumber;
        return login;
      };
      const auth = new RentalAuth(db, client, { jwtSecret: 'synthetic-architecture-signing-key-at-least-32-bytes', rootPhone: '' });
      const { app } = createApplication({ db, client, auth, merchants: registry });
      const login = async (code: string) => {
        const result = await request(app).post('/api/v2/rental/auth/login').send({ code });
        expect(result.status).toBe(200); return result.body.data;
      };
      const root = await login('root');
      await db.execute('INSERT INTO ar_user_phone (user_id,appid,phone_e164,country_code,verified_ms,code_hash) VALUES(?,?,?,?,?,?)', [root.user.id, appId, '+8613700137000', '86', Date.now(), 'f'.repeat(64)]);
      await bootstrapRoot(db, root.user.id, appId, '+8613700137000');
      const rootToken = 'Bearer ' + root.token.accessToken;
      const entrySettings = await request(app).patch('/api/v2/rental/admin/merchants/1').set('Authorization', rootToken).send({ entryName: 'Synthetic platform entry', entryStatus: 'paused' });
      expect(entrySettings.status).toBe(200);
      expect(entrySettings.body.merchant).toMatchObject({ status: 'active', entry: { name: 'Synthetic platform entry', status: 'paused' } });
      expect((await login('root')).user.id).toBe(root.user.id);
      expect((await request(app).post('/api/v2/rental/auth/login').send({ code: 'blocked-new-customer' })).status).toBe(403);
      expect((await request(app).patch('/api/v2/rental/admin/merchants/1').set('Authorization', rootToken).send({ name: 'Synthetic business name', entryStatus: 'active' })).body.merchant.entry.name).toBe('Synthetic platform entry');
      const unused = await request(app).post('/api/v2/rental/admin/merchants').set('Authorization', rootToken).send({ code: 'unused_entry', name: 'Synthetic unused independent merchant', miniappOwnerId: null, appId: 'wx2222222222222222', origin: 'https://unused.example.com' });
      expect(unused.status).toBe(200);
      expect((await registry.resolveHost('unused.example.com')).appId).toBe('wx2222222222222222');
      expect((await request(app).patch(`/api/v2/rental/admin/merchants/${unused.body.merchant.id}`).set('Authorization', rootToken).send({ miniappOwnerId: 1 })).status).toBe(200);
      await expect(registry.resolveHost('unused.example.com')).rejects.toMatchObject({ status: 404 });
      expect(await db.one('SELECT id FROM ar_application WHERE legacy_merchant_id=?', [unused.body.merchant.id])).toBeNull();
      expect((await request(app).post('/api/v2/rental/admin/merchants').set('Authorization', rootToken).send({ code: 'reused_entry', name: 'Synthetic replacement entry', miniappOwnerId: null, appId: 'wx2222222222222222', origin: 'https://unused.example.com' })).status).toBe(200);
      const material = credentials();
      const merchant = await request(app).post('/api/v2/rental/admin/merchants').set('Authorization', rootToken).send({
        code: 'synthetic_child', name: 'Synthetic child merchant', mchId: '2000000001', status: 'active', payEnabled: true, credentials: material });
      expect(merchant.status).toBe(200);
      const merchantId = merchant.body.merchant.id, configId = merchant.body.merchant.configId;
      expect(merchant.body.merchant).toMatchObject({ miniappOwnerId: 1, origin: 'https://d.4mr.cn', appId, paymentReady: true, configuration: { hasAppSecret: true } });
      const venue = await request(app).post('/api/v2/rental/admin/venues').set('Authorization', rootToken).set('X-Merchant-Id', String(merchantId)).send({ name: 'Synthetic venue', useFeeCents: 2000, depositCents: 8000 });
      expect(venue.status).toBe(200);
      const device = await request(app).post('/api/v2/rental/devices').set('Authorization', rootToken).set('X-Merchant-Id', String(merchantId)).send({ uuid: '00000000-0000-4000-8000-000000000301', venueId: venue.body.venue.id, name: '01 号机' });
      expect(device.status).toBe(200);
      expect(device.body.device.name).toBe('01 号机');
      const rename = await request(app).patch(`/api/v2/rental/devices/${device.body.device.id}`).set('Authorization', rootToken).set('X-Merchant-Id', String(merchantId)).send({ name: '02 号机' });
      expect(rename.status).toBe(200);
      expect(await db.one('SELECT name FROM ar_device WHERE id=?', [device.body.device.id])).toEqual({ name: '02 号机' });
      expect((await request(app).patch(`/api/v2/rental/devices/${device.body.device.id}/config`).set('Authorization', rootToken).set('X-Merchant-Id', String(merchantId)).send({ enabled: true, version: 0 })).status).toBe(200);
      const customer = await login('customer'), bearer = 'Bearer ' + customer.token.accessToken;
      expect(customer.user.merchantId).toBeNull();
      const customerContext = await request(app).get('/api/v2/rental/devices/context').set('Authorization', bearer).query({ uuid: '00000000-0000-4000-8000-000000000301' });
      expect(customerContext.status).toBe(200);
      expect(customerContext.body.device.name).toBe('02 号机');
      const reserve = () => request(app).post('/api/v2/rentals').set('Authorization', bearer).send({ deviceId: device.body.device.id, priceVersion: 1, venuePriceVersion: 1, idempotencyKey: 'synthetic-architecture-reservation' });
      const unverified = await reserve();
      expect(unverified.status).toBe(403);
      expect(unverified.body.code).toBe('PHONE_VERIFICATION_REQUIRED');
      expect(await db.one('SELECT * FROM ar_rental_slot WHERE device_id=?', [device.body.device.id])).toBeNull();
      const binding = await request(app).post('/api/v2/rental/auth/phone').set('Authorization', bearer).send({ code: 'synthetic-architecture-phone' });
      expect(binding.status).toBe(200);
      expect(binding.body.verified).toBe(true);
      const reservation = await reserve();
      expect(reservation.status).toBe(201);
      const stored = (await db.one('SELECT * FROM ar_rental_order WHERE id=?', [reservation.body.rental.id]))!;
      expect(stored).toMatchObject({ device_name: '02 号机', merchant_id: merchantId, payment_config_id: configId, mch_id: '2000000001', total_cents: 10000 });
      const invalid = await request(app).patch(`/api/v2/rental/admin/merchants/${merchantId}`).set('Authorization', rootToken).send({ credentials: { privateKey: 'malformed-synthetic-key' } });
      expect(invalid.status).toBe(422);
      expect((await registry.row(merchantId)).active_config_id).toBe(configId);
      expect((await registry.paymentForOrder(stored)).isPaymentReady()).toBe(true);
      await db.execute("UPDATE ar_merchant_wechat_config SET secret_ciphertext='synthetic-corrupt' WHERE id=?", [configId]);
      expect((await request(app).get(`/api/v2/rentals/${stored.id}`).set('Authorization', bearer)).status).toBe(200);
      expect((await request(app).get('/api/v2/rental/admin/merchants').set('Authorization', rootToken)).status).toBe(200);
      expect((await registry.runtime(merchantId)).client.isPaymentReady()).toBe(false);
      await db.execute("UPDATE ar_merchant_wechat_config SET source='managed',secret_ciphertext='synthetic-corrupt' WHERE id=1");
      expect((await login('another-customer')).user.merchantId).toBeNull();
      const repairedLogin = await request(app).patch('/api/v2/rental/admin/merchants/1').set('Authorization', rootToken).send({ credentials: { appSecret: 'synthetic-new-login-secret' } });
      expect(repairedLogin.status).toBe(200);
      expect((await registry.resolveHost('d.4mr.cn')).client.config.appSecret).toBe('synthetic-new-login-secret');
      const recovered = await request(app).patch(`/api/v2/rental/admin/merchants/${merchantId}`).set('Authorization', rootToken).send({ replaceCredentials: true, credentials: material });
      expect(recovered.status).toBe(200); expect(recovered.body.merchant.paymentReady).toBe(true);
      const restored = await registry.paymentForOrder(stored);
      expect(restored.config.mchId).toBe(stored.mch_id); expect(restored.isPaymentReady()).toBe(true);
      await migrate(db);
      expect(await db.query('SELECT version,checksum,applied_ms FROM ar_schema_migration ORDER BY version')).toEqual(journal);

      expect((await db.one('SELECT total_cents,mch_id,payment_config_id FROM ar_rental_order WHERE id=?', [stored.id]))!).toMatchObject({ total_cents: 10000, mch_id: '2000000001', payment_config_id: configId });

      // Simulate an interrupted schema-28 upgrade without rewriting any live Kiev owner or share rows.
      await db.execute('UPDATE ar_wiki_owner SET merchant_id=1,version=3 WHERE id=1');
      await db.execute('INSERT INTO ar_wiki_share (token_hash,owner_version,created_by,creator_role,creator_auth_version,created_ms,expires_ms) VALUES (?,?,?,?,?,?,?)',
        ['0'.repeat(64), 3, root.user.id, 'root', 0, 1000, 2000]);
      const legacyShare = await db.one('SELECT * FROM ar_wiki_share WHERE token_hash=?', ['0'.repeat(64)]);
      await db.execute('DROP TABLE ar_wiki_project_share');
      await db.execute('DELETE FROM ar_schema_migration WHERE version=28');
      await db.execute('UPDATE ar_schema_meta SET version=27');
      await migrate(db);
      expect(await db.one('SELECT id,merchant_id,version FROM ar_wiki_owner')).toEqual({ id: 1, merchant_id: 1, version: 3 });
      expect(await db.one('SELECT * FROM ar_wiki_share WHERE token_hash=?', ['0'.repeat(64)])).toEqual(legacyShare);
      expect((await db.query('SELECT version,checksum,applied_ms FROM ar_schema_migration WHERE version<28 ORDER BY version')))
        .toEqual(journal.filter(row => Number(row.version) < 28));
      expect(await db.query('SELECT id FROM ar_wiki_project_share')).toEqual([]);

      // Recreate the previous schema with a real device, private remark and historical order.
      await db.execute("ALTER TABLE ar_device ADD COLUMN remark_name varchar(255) NOT NULL DEFAULT ''");
      await db.execute('UPDATE ar_device SET remark_name=? WHERE id=?', ['内部设备备注', device.body.device.id]);
      await db.execute('DELETE FROM ar_schema_migration WHERE version>=25');
      await db.execute('UPDATE ar_schema_meta SET version=24');
      await migrate(db);
      expect(await db.one("SHOW COLUMNS FROM ar_device WHERE Field='remark_name'")).toBeNull();
      expect(await db.one('SELECT name FROM ar_device WHERE id=?', [device.body.device.id])).toEqual({ name: '02 号机' });
      expect(await db.one('SELECT * FROM ar_rental_order WHERE id=?', [stored.id])).toEqual(stored);
      expect(await db.query('SELECT version,checksum,applied_ms FROM ar_schema_migration WHERE version<25 ORDER BY version')).toEqual(journal.filter(row => Number(row.version) < 25));

      // MySQL can commit the column drop before the migration journal is written.
      await db.execute('DELETE FROM ar_schema_migration WHERE version>=25');
      await db.execute('UPDATE ar_schema_meta SET version=24');
      await migrate(db);
      expect(await db.one('SELECT version FROM ar_schema_meta')).toEqual({ version: SCHEMA_VERSION });
      expect(await db.one('SELECT checksum FROM ar_schema_migration WHERE version=25')).toEqual({ checksum: journal.find(row => Number(row.version) === 25)?.checksum });
      await db.execute('UPDATE ar_schema_migration SET checksum=? WHERE version=13', ['0'.repeat(64)]);
      await expect(migrate(db)).rejects.toThrow('was modified');
    } finally { await db?.close(); await control.query(`DROP DATABASE IF EXISTS ${database}`); await control.end(); }
  }, 30_000);
});
