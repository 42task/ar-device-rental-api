import { randomBytes } from 'node:crypto';
import mysql from 'mysql2/promise';
import { describe, expect, it } from 'vitest';
import request from '../http-client';
import { createApplication } from '../../src/application';
import { RentalAuth } from '../../src/auth';
import type { Row } from '../../src/core/contracts';
import { Database } from '../../src/core/database';
import { migrate } from '../../src/core/migrations';
import { MerchantRegistry } from '../../src/merchants/registry';
import { MerchantSecrets } from '../../src/merchants/secrets';
import { WeChatClient } from '../../src/payments/wechat';
import { seedVenue } from './venue-fixtures';

const appId = 'wx03dbf50c15cac06f';
const base = '/api/v2/rental';
const start = Date.UTC(2026, 0, 1, 16);
const end = start + 86_400_000;

async function withDatabase(run: (db: Database) => Promise<void>) {
  if (!['127.0.0.1', 'localhost'].includes(process.env.MYSQL_HOST || '') || process.env.MYSQL_DATABASE !== 'ar_rental_test') {
    throw Error('Use the dedicated loopback AR rental test MySQL instance.');
  }
  const settings = { host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT || 3306), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD };
  const control = await mysql.createConnection(settings);
  const name = 'ar_daily_summary_' + randomBytes(10).toString('hex');
  let db: Database | undefined;
  let created = false;
  try {
    await control.query(`CREATE DATABASE ${name} CHARACTER SET utf8mb4`);
    created = true;
    db = new Database(mysql.createPool({ ...settings, database: name, connectionLimit: 4 }));
    await migrate(db);
    await run(db);
  } finally {
    await db?.close();
    if (created) await control.query(`DROP DATABASE ${name}`);
    await control.end();
  }
}

describe.skipIf(process.env.RUN_INTEGRATION !== '1')('daily rental and cash movement summary', () => {
  it('uses Beijing day boundaries and original merchant, venue and device snapshots', async () => withDatabase(async db => {
    const client = new WeChatClient({ appId, appSecret: 'synthetic-summary-secret', mchId: '1000000001', payEnabled: false,
      allowEnvironmentFallback: false, fetch: async () => { throw Error('The daily summary test must use synthetic local records.'); } });
    client.codeSession = async code => ({ openid: 'synthetic-summary-' + code });
    const merchants = new MerchantRegistry(db, client, new MerchantSecrets('d'.repeat(64)));
    const auth = new RentalAuth(db, client, { jwtSecret: 'synthetic-summary-signing-key-at-least-32-bytes', rootPhone: '' });
    const { app } = createApplication({ db, client, auth, merchants });
    const http = (method: 'get' | 'post', path: string, bearer?: string, merchantId?: number) => {
      const operation = request(app)[method](base + path).set('Host', 'd.4mr.cn');
      if (bearer) operation.set('Authorization', bearer);
      if (merchantId !== undefined) operation.set('X-Merchant-Id', String(merchantId));
      return operation;
    };
    const login = async (code: string, role?: 'manager' | 'adminer' | 'root', merchantId = 1) => {
      const signIn = () => http('post', '/auth/login').send({ code });
      const initial = await signIn();
      expect(initial.status).toBe(200);
      const id = Number(initial.body.data.user.id);
      if (role === 'root') await db.execute("UPDATE ar_user SET role='root' WHERE id=?", [id]);
      else if (role) await db.insert('ar_merchant_membership', { user_id: id, merchant_id: merchantId, role, status: 'active', authorization_version: 1, updated_ms: start });
      const response = role ? await signIn() : initial;
      expect(response.status).toBe(200);
      expect(response.body.data.user.role).toBe(role ?? 'user');
      return { id, bearer: 'Bearer ' + response.body.data.token.accessToken };
    };
    const root = await login('root', 'root');
    const created = await http('post', '/admin/merchants', root.bearer).send({ code: 'summary-child', name: 'Synthetic child',
      miniappOwnerId: 1, status: 'active', mchId: '2000000001', payEnabled: false });
    expect(created.status).toBe(200);
    const childMerchant = Number(created.body.merchant.id);
    const manager = await login('manager', 'manager');
    const adminer = await login('adminer', 'adminer');
    const childManager = await login('child-manager', 'manager', childMerchant);
    const renter = await login('renter');
    const venue = await seedVenue(db);
    const otherVenue = await seedVenue(db);
    const childVenue = await seedVenue(db, childMerchant);
    const initialVenueName = 'Original venue snapshot';
    const otherVenueName = 'Second venue snapshot';
    const childVenueName = 'Child venue snapshot';
    const initialDeviceName = 'Original device snapshot';
    const otherDeviceName = 'Device at second venue';
    const childDeviceName = 'Device at child venue';
    const device = await db.insert('ar_device', { uuid: 'ce97187a-31cc-4bb3-9502-dd0554fcb17e', sn: 'SUMMARY-DEVICE',
      name: initialDeviceName, merchant_id: 1, venue_id: venue.id });

    const order = (rent: number, deposit: number, paidMs: number | null, overrides: Row = {}) => {
      const reference = randomBytes(16).toString('hex');
      const createdMs = (paidMs ?? start) - 5_000;
      return db.insert('ar_rental_order', { device_id: device.id, device_uuid: device.uuid, device_sn: device.sn, device_name: device.name, user_id: renter.id,
        appid: appId, mch_id: '1000000001', payer_openid: 'synthetic-summary-renter', use_fee_cents: rent, deposit_cents: deposit,
        total_cents: rent + deposit, price_version: 1, status: 'ENDED', payment_status: paidMs === null ? 'NOTPAY' : 'SUCCESS',
        transaction_id: paidMs === null ? null : reference, out_trade_no: reference, idempotency_key: reference,
        paid_ms: paidMs, started_ms: paidMs, created_ms: createdMs, updated_ms: start, expires_ms: createdMs + 60_000,
        merchant_id: 1, venue_id: venue.id, venue_name: initialVenueName, ...overrides });
    };

    await order(1_000, 3_000, start - 1, { venue_name: 'Previous venue name', device_name: 'Previous device name',
      started_ms: start, refund_mode: 'deposit', refund_status: 'SUCCESS', refund_amount_cents: 3_000, settled_ms: start + 3_000 });
    await db.update('ar_device', device.id, { venue_id: otherVenue.id, name: otherDeviceName });
    await order(200, 800, start, { venue_id: otherVenue.id, venue_name: otherVenueName, device_name: otherDeviceName,
      started_ms: end - 1, refund_mode: 'full', refund_status: 'SUCCESS', refund_amount_cents: 1_000, settled_ms: end });
    await order(100, 500, start + 100, { venue_id: null, venue_name: null, status: 'COMPENSATING',
      started_ms: null, ended_ms: start + 2_000, refund_mode: 'full', refund_status: 'PROCESSING', refund_amount_cents: 600 });
    await order(700, 300, end, { status: 'ACTIVE' });
    await order(499, 501, null, { status: 'PENDING_PAYMENT' });
    await order(50, 100, start - 1_000, { refund_mode: 'deposit', refund_status: 'ABNORMAL', refund_amount_cents: 100, ended_ms: start + 200 });
    await order(400, 500, start - 1_000, { status: 'COMPENSATING', started_ms: null, refund_mode: 'full', refund_status: 'SUCCESS', refund_amount_cents: 900, settled_ms: start + 1_000 });
    await db.update('ar_device', device.id, { merchant_id: childMerchant, venue_id: childVenue.id, name: childDeviceName });
    await order(111, 222, start + 100, { merchant_id: childMerchant, venue_id: childVenue.id, venue_name: childVenueName, device_name: childDeviceName, mch_id: '2000000001',
      refund_mode: 'deposit', refund_status: 'SUCCESS', refund_amount_cents: 222, settled_ms: start + 100 });
    await db.update('ar_venue', venue.id, { name: 'Renamed current venue' });
    await db.update('ar_device', device.id, { name: 'Renamed current device', deleted_ms: end + 10_000 });

    const daily = (date?: string, bearer?: string, merchantId?: number) => http('get', '/admin/daily-summary', bearer, merchantId)
      .query(date === undefined ? {} : { date });
    const report = async (date: string | undefined, bearer: string, merchantId?: number) => {
      const response = await daily(date, bearer, merchantId);
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      return response.body;
    };
    const details = (query: Row, bearer?: string, merchantId?: number) => http('get', '/admin/daily-summary/devices', bearer, merchantId).query(query);
    const deviceReport = async (query: Row, bearer: string, merchantId?: number) => {
      const response = await details(query, bearer, merchantId);
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      return response.body;
    };
    const date = '2026-01-02';
    const merchantTotals = { date, scope: 'merchant', merchantName: '默认商户', rentalCount: 2,
      receivedCents: 1_600, rentReceivedCents: 300, depositReceivedCents: 1_300, refundedCents: 3_900, netCents: -2_300 };
    const ownReport = await report(date, manager.bearer, 1);
    expect(ownReport).toMatchObject(merchantTotals);
    expect(await report(date, adminer.bearer, 1)).toMatchObject(merchantTotals);
    expect(await report(date, root.bearer, 1)).toMatchObject(merchantTotals);
    expect(await report(date, childManager.bearer, childMerchant)).toMatchObject({ date, scope: 'merchant', merchantName: 'Synthetic child', rentalCount: 1,
      receivedCents: 333, rentReceivedCents: 111, depositReceivedCents: 222, refundedCents: 222, netCents: 111 });
    const platformReport = await report(date, root.bearer);
    expect(platformReport).toMatchObject({ date, scope: 'all', rentalCount: 3,
      receivedCents: 1_933, rentReceivedCents: 411, depositReceivedCents: 1_522, refundedCents: 4_122, netCents: -2_189 });
    expect(await report('2026-01-01', manager.bearer, 1)).toMatchObject({ date: '2026-01-01', rentalCount: 1,
      receivedCents: 5_050, rentReceivedCents: 1_450, depositReceivedCents: 3_600, refundedCents: 0, netCents: 5_050 });
    expect(await report('2026-01-03', manager.bearer, 1)).toMatchObject({ date: '2026-01-03', rentalCount: 1,
      receivedCents: 1_000, rentReceivedCents: 700, depositReceivedCents: 300, refundedCents: 1_000, netCents: 0 });
    expect(await report('2026-01-04', manager.bearer, 1)).toMatchObject({ date: '2026-01-04', rentalCount: 0,
      receivedCents: 0, rentReceivedCents: 0, depositReceivedCents: 0, refundedCents: 0, netCents: 0, venues: [] });

    const firstTotals = { rentalCount: 1, receivedCents: 0, rentReceivedCents: 0, depositReceivedCents: 0, refundedCents: 3_900, netCents: -3_900 };
    const secondTotals = { rentalCount: 1, receivedCents: 1_000, rentReceivedCents: 200, depositReceivedCents: 800, refundedCents: 0, netCents: 1_000 };
    const unassignedTotals = { rentalCount: 0, receivedCents: 600, rentReceivedCents: 100, depositReceivedCents: 500, refundedCents: 0, netCents: 600 };
    const childTotals = { rentalCount: 1, receivedCents: 333, rentReceivedCents: 111, depositReceivedCents: 222, refundedCents: 222, netCents: 111 };
    const expectedVenues = [
      { merchantId: 1, merchantName: '默认商户', venueId: venue.id, venueName: initialVenueName, ...firstTotals },
      { merchantId: 1, merchantName: '默认商户', venueId: otherVenue.id, venueName: otherVenueName, ...secondTotals },
      { merchantId: 1, merchantName: '默认商户', venueId: null, venueName: '未记录场地', ...unassignedTotals },
      { merchantId: childMerchant, merchantName: 'Synthetic child', venueId: childVenue.id, venueName: childVenueName, ...childTotals },
    ];
    expect(ownReport.venues).toHaveLength(3);
    expect(ownReport.venues).toEqual(expect.arrayContaining(expectedVenues.slice(0, 3).map(item => expect.objectContaining(item))));
    expect(platformReport.venues).toHaveLength(4);
    expect(platformReport.venues).toEqual(expect.arrayContaining(expectedVenues.map(item => expect.objectContaining(item))));
    for (const field of Object.keys(firstTotals)) {
      expect(platformReport.venues.reduce((sum: number, item: Row) => sum + item[field], 0)).toBe(platformReport[field]);
    }

    const query = { date, merchantId: 1, venueId: venue.id };
    const firstDevices = await deviceReport(query, manager.bearer, 1);
    expect(firstDevices).toMatchObject({ ...query, page: 1, order: 'desc', hasMore: false,
      items: [{ deviceId: device.id, deviceName: initialDeviceName, ...firstTotals,
        latestActivityAt: new Date(start + 3_000).toISOString(), latestActivity: 'refund_confirmed' }] });
    expect(await deviceReport({ ...query, venueId: otherVenue.id }, adminer.bearer, 1)).toMatchObject({
      venueId: otherVenue.id, hasMore: false, items: [{ deviceId: device.id, deviceName: otherDeviceName, ...secondTotals,
        latestActivityAt: new Date(end - 1).toISOString(), latestActivity: 'rental_started' }] });
    expect(await deviceReport({ ...query, venueId: 'unassigned' }, manager.bearer, 1)).toMatchObject({
      venueId: null, page: 1, hasMore: false, items: [{ deviceId: device.id, deviceName: initialDeviceName, ...unassignedTotals,
        latestActivityAt: new Date(start + 100).toISOString(), latestActivity: 'payment_received' }] });
    const childQuery = { date, merchantId: childMerchant, venueId: childVenue.id };
    expect(await deviceReport(childQuery, root.bearer)).toMatchObject({ ...childQuery, page: 1, hasMore: false,
      items: [{ deviceId: device.id, deviceName: childDeviceName, ...childTotals,
        latestActivityAt: new Date(start + 100).toISOString(), latestActivity: 'refund_confirmed' }] });
    expect(await deviceReport({ ...query, date: '2026-01-03', venueId: otherVenue.id }, manager.bearer, 1)).toMatchObject({
      date: '2026-01-03', items: [{ deviceId: device.id, deviceName: otherDeviceName, rentalCount: 0,
        receivedCents: 0, refundedCents: 1_000, netCents: -1_000,
        latestActivityAt: new Date(end).toISOString(), latestActivity: 'refund_confirmed' }] });
    expect(await deviceReport({ ...query, date: '2026-01-04' }, manager.bearer, 1)).toMatchObject({ items: [], hasMore: false });

    const beijingDate = () => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    const before = beijingDate();
    const today = await report(undefined, root.bearer);
    expect([before, beijingDate()]).toContain(today.date);
    expect((await daily('2026-02-30', root.bearer)).status).toBe(422);
    expect((await daily('2026-1-02', root.bearer)).status).toBe(422);
    expect((await daily(date)).status).toBe(401);
    expect((await daily(date, renter.bearer)).status).toBe(403);
    expect((await daily(date, manager.bearer, childMerchant)).status).toBe(403);
    expect((await daily(date, adminer.bearer, childMerchant)).status).toBe(403);
    expect((await daily(date, childManager.bearer, 1)).status).toBe(403);
    expect((await details(query)).status).toBe(401);
    expect((await details(query, renter.bearer)).status).toBe(403);
    expect((await details(childQuery, manager.bearer, 1)).status).toBe(403);
    expect((await details(childQuery, root.bearer, 1)).status).toBe(403);
    expect((await details({ ...query, venueId: 'garbage' }, manager.bearer, 1)).status).toBe(422);
    expect((await details({ ...query, order: 'sideways' }, manager.bearer, 1)).status).toBe(422);
    expect(await deviceReport({ ...query, venueId: childVenue.id }, manager.bearer, 1)).toMatchObject({ items: [], hasMore: false });

    const pageDate = '2026-01-05';
    const pageStart = Date.parse(pageDate + 'T00:00:00+08:00');
    const activityOffsets = new Map([[3, 1_000], [15, 1_000], [7, 3_000], [12, 3_000]]);
    const expectedDevices: Array<{ deviceId: number; activityMs: number }> = [];
    for (let index = 1; index <= 21; index++) {
      const uuid = 'ce97187a-31cc-4bb3-9502-' + index.toString(16).padStart(12, '0');
      const name = `Pagination device ${index}`;
      const listedDevice = await db.insert('ar_device', { uuid, sn: `SUMMARY-PAGE-${index}`, name, merchant_id: 1, venue_id: venue.id });
      const activityMs = pageStart + (activityOffsets.get(index) ?? 2_000);
      expectedDevices.push({ deviceId: listedDevice.id, activityMs });
      await order(200, 300, activityMs, { device_id: listedDevice.id, device_uuid: uuid,
        device_sn: listedDevice.sn, device_name: name });
    }
    for (const direction of ['asc', 'desc'] as const) {
      const sortedQuery = { ...query, date: pageDate, order: direction };
      const pageOne = await deviceReport(sortedQuery, manager.bearer, 1);
      const pageTwo = await deviceReport({ ...sortedQuery, page: 2 }, manager.bearer, 1);
      expect(pageOne).toMatchObject({ date: pageDate, page: 1, order: direction, hasMore: true });
      expect(pageTwo).toMatchObject({ date: pageDate, page: 2, order: direction, hasMore: false });
      expect(pageOne.items).toHaveLength(20);
      expect(pageTwo.items).toHaveLength(1);
      const multiplier = direction === 'asc' ? 1 : -1;
      const expected = [...expectedDevices].sort((a, b) => multiplier * (a.activityMs - b.activityMs) || a.deviceId - b.deviceId);
      const items = [...pageOne.items, ...pageTwo.items];
      expect(items).toMatchObject(expected.map(({ deviceId, activityMs }) => ({
        deviceId, latestActivityAt: new Date(activityMs).toISOString(), latestActivity: 'rental_started',
      })));
      expect(items[19].latestActivityAt).toBe(items[20].latestActivityAt);
      expect(items[19].deviceId).toBeLessThan(items[20].deviceId);
    }

    const contactDate = '2026-01-06';
    const contactStart = Date.parse(contactDate + 'T00:00:00+08:00');
    const otherAppId = 'wx1111111111111111';
    const phone = (number: number) => '+120255501' + String(number).padStart(2, '0');
    const bindPhone = (userId: number, number: number, overrides: Row = {}) => db.insert('ar_user_phone', {
      user_id: userId, appid: appId, phone_e164: phone(number), country_code: '1', verified_ms: start,
      code_hash: randomBytes(32).toString('hex'), ...overrides,
    });
    const identityFor = async (userId: number) => (await db.one('SELECT id,openid FROM ar_user_wechat_identity WHERE user_id=? AND appid=?', [userId, appId]))!;
    const contactOrder = async (userId: number, overrides: Row = {}) => order(100, 200, contactStart + 1_000, {
      user_id: userId, payer_openid: (await identityFor(userId)).openid, ...overrides,
    });

    const secondRenter = await login('contact-second');
    const renterIdentity = await identityFor(renter.id);
    await bindPhone(renter.id, 1, { identity_id: renterIdentity.id });
    await bindPhone(secondRenter.id, 2);
    await contactOrder(renter.id);
    await contactOrder(renter.id);
    await order(100, 200, contactStart - 1, { user_id: secondRenter.id, payer_openid: (await identityFor(secondRenter.id)).openid,
      ended_ms: contactStart + 1_500, refund_mode: 'deposit', refund_status: 'SUCCESS', refund_amount_cents: 200, settled_ms: contactStart + 2_000 });

    const unverified = await login('contact-unverified');
    await bindPhone(unverified.id, 3, { verified_ms: 0 });
    await contactOrder(unverified.id);
    const wrongApp = await login('contact-other-app');
    const otherIdentity = await db.insert('ar_user_wechat_identity', { user_id: wrongApp.id, appid: otherAppId,
      openid: 'synthetic-contact-other-app', status: 'active' });
    await bindPhone(wrongApp.id, 4, { appid: otherAppId, identity_id: otherIdentity.id });
    await contactOrder(wrongApp.id);
    const revoked = await login('contact-revoked');
    const revokedIdentity = await identityFor(revoked.id);
    await bindPhone(revoked.id, 5, { identity_id: revokedIdentity.id });
    await db.update('ar_user_wechat_identity', revokedIdentity.id, { status: 'revoked' });
    await contactOrder(revoked.id);
    const wrongIdentity = await login('contact-other-identity');
    await bindPhone(wrongIdentity.id, 6, { identity_id: renterIdentity.id });
    await contactOrder(wrongIdentity.id);

    const olderRenter = await login('contact-older');
    await bindPhone(olderRenter.id, 7);
    await order(100, 200, contactStart - 1, { user_id: olderRenter.id, payer_openid: (await identityFor(olderRenter.id)).openid });
    const elsewhereRenter = await login('contact-elsewhere');
    await bindPhone(elsewhereRenter.id, 8);
    await contactOrder(elsewhereRenter.id, { venue_id: otherVenue.id });
    const childRenter = await login('contact-child');
    await bindPhone(childRenter.id, 9);
    await contactOrder(childRenter.id, { merchant_id: childMerchant, venue_id: childVenue.id });
    const alternateRenter = await login('contact-alternate');
    const alternate = await db.insert('ar_device', { uuid: 'ce97187a-31cc-4bb3-9502-000000000022', sn: 'SUMMARY-CONTACT-DEVICE',
      name: 'Synthetic contact device', merchant_id: 1, venue_id: venue.id });
    await bindPhone(alternateRenter.id, 10);
    await contactOrder(alternateRenter.id, { device_id: alternate.id, device_uuid: alternate.uuid, device_sn: alternate.sn });

    const contactQuery = { ...query, date: contactDate, includePhones: '1' };
    const contactItems = [
      { deviceId: device.id, renterPhones: [phone(1), phone(2)] },
      { deviceId: alternate.id, renterPhones: [phone(10)] },
    ];
    for (const staff of [manager, adminer]) {
      expect((await deviceReport(contactQuery, staff.bearer, 1)).items).toMatchObject(contactItems);
    }
    expect((await deviceReport(contactQuery, root.bearer)).items).toMatchObject(contactItems);
    const withoutContacts = await deviceReport({ ...query, date: contactDate }, manager.bearer, 1);
    for (const item of withoutContacts.items) expect(item).not.toHaveProperty('renterPhones');
    expect(JSON.stringify(await report(contactDate, root.bearer))).not.toContain(phone(1));
    expect((await deviceReport({ ...contactQuery, venueId: otherVenue.id }, manager.bearer, 1)).items).toMatchObject([
      { deviceId: device.id, renterPhones: [phone(8)] },
    ]);
    expect((await deviceReport({ ...contactQuery, venueId: childVenue.id }, manager.bearer, 1)).items).toEqual([]);
    expect((await details(contactQuery)).status).toBe(401);
    expect((await details({ ...contactQuery, merchantId: childMerchant, venueId: childVenue.id }, manager.bearer, 1)).status).toBe(403);
    expect((await details(contactQuery, renter.bearer)).status).toBe(403);

    const returnedCard = (await deviceReport(contactQuery, manager.bearer, 1)).items[0];
    expect(returnedCard.rental).toMatchObject({ state: 'RETURNED', startedAt: new Date(contactStart - 1).toISOString(),
      endedAt: new Date(contactStart + 1_500).toISOString(), phone: phone(2) });
    expect(withoutContacts.items[0].rental).not.toHaveProperty('phone');

    const liveStart = contactStart + 500;
    const active = await contactOrder(renter.id, { device_id: alternate.id, device_uuid: alternate.uuid, device_sn: alternate.sn,
      status: 'ACTIVE', paid_ms: liveStart, started_ms: liveStart });
    await db.insert('ar_rental_slot', { device_id: alternate.id, rental_id: active.id, merchant_id: 1, state: 'RENTED' });
    for (const staff of [root, adminer, manager]) {
      const card = (await deviceReport(contactQuery, staff.bearer, staff === root ? undefined : 1)).items.find((item: Row) => item.deviceId === alternate.id);
      expect(card).toMatchObject({ deviceId: alternate.id, rental: { state: 'RENTED',
        startedAt: new Date(liveStart).toISOString(), endedAt: null, phone: phone(1) } });
    }

    // A slot with a device's old venue must not color a historical card as rented.
    await db.update('ar_device', alternate.id, { venue_id: otherVenue.id });
    const moved = (await deviceReport(contactQuery, manager.bearer, 1)).items.find((item: Row) => item.deviceId === alternate.id);
    expect(moved.rental).toMatchObject({ state: 'RETURNED', startedAt: new Date(contactStart + 1_000).toISOString(), phone: phone(10) });

    await db.update('ar_device', alternate.id, { venue_id: venue.id });
    await db.execute('DELETE FROM ar_rental_slot WHERE device_id=?', [alternate.id]);
    const stale = (await deviceReport(contactQuery, manager.bearer, 1)).items.find((item: Row) => item.deviceId === alternate.id);
    expect(stale.rental).toMatchObject({ state: 'RETURNED', phone: phone(10) });
  }), 30_000);
});
