import type { RentalAuth } from '../auth';
import type { Context, Row } from '../core/contracts';
import type { Database } from '../core/database';
import { ApiError } from '../core/errors';
import { requireManager } from '../core/roles';
import type { ApiRouter } from '../core/router';
import type { RentalService } from '../rentals/service';
import { currentMerchant } from '../merchants/context';
import { requireMerchantManagementScope } from '../auth/identity';

const statuses = new Set(['PENDING_PAYMENT', 'ACTIVE', 'ENDED', 'CANCELLED', 'COMPENSATING']);
const beijingOffsetMs = 8 * 60 * 60 * 1000;
const dayMs = 24 * 60 * 60 * 1000;

function beijingDate(ms: number): string {
  return new Date(ms + beijingOffsetMs).toISOString().slice(0, 10);
}

function reportDay(value: unknown) {
  const today = beijingDate(Date.now());
  const date = value === undefined ? today : value;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000') || date > today) {
    throw new ApiError(422, '请选择有效的查询日期（今天或更早）');
  }
  const start = Date.parse(`${date}T00:00:00+08:00`);
  if (!Number.isFinite(start) || beijingDate(start) !== date) throw new ApiError(422, '请选择有效的查询日期');
  return { date, start, end: start + dayMs };
}

/** Read-only management queries; financial transitions stay in RentalService. */
export function registerManagement(router: ApiRouter, db: Database, auth: RentalAuth, rentals: RentalService): void {
  const principal = async (ctx: Context) => {
    const identity = await auth.authenticate(ctx);
    requireManager(identity.user);
    requireMerchantManagementScope(identity.user);
    return identity;
  };
  router.add('GET', '/v2/rental/admin/daily-summary', async ctx => {
    const { user } = await principal(ctx);
    const all = user.role === 'root' && ctx.req.headers['x-merchant-id'] === undefined;
    const merchant = all ? undefined : currentMerchant();
    if (!all && !merchant) throw new ApiError(503, '缺少商户管理范围');
    const { date, start, end } = reportDay(ctx.query.date);

    // Order snapshots retain ownership and amounts when a device is moved.
    // A late payment affects receipts, but it has no start time if the rental never began.
    const totals = await db.one(`SELECT COALESCE(SUM(started_today),0) AS rentalCount,
      COALESCE(SUM(CASE WHEN paid_today THEN total_cents ELSE 0 END),0) AS receivedCents,
      COALESCE(SUM(CASE WHEN paid_today THEN use_fee_cents ELSE 0 END),0) AS rentReceivedCents,
      COALESCE(SUM(CASE WHEN paid_today THEN deposit_cents ELSE 0 END),0) AS depositReceivedCents,
      COALESCE(SUM(CASE WHEN refunded_today THEN refund_amount_cents ELSE 0 END),0) AS refundedCents
      FROM (
        SELECT total_cents,use_fee_cents,deposit_cents,refund_amount_cents,
          started_ms>=? AND started_ms<? AS started_today,
          payment_status='SUCCESS' AND paid_ms>=? AND paid_ms<? AS paid_today,
          refund_status='SUCCESS' AND settled_ms>=? AND settled_ms<? AS refunded_today
        FROM ar_rental_order${merchant ? ' WHERE merchant_id=? AND appid=?' : ''}
      ) AS daily_orders`, [start, end, start, end, start, end, ...(merchant ? [merchant.id, merchant.appId] : [])]);
    const receivedCents = Number(totals?.receivedCents ?? 0);
    const refundedCents = Number(totals?.refundedCents ?? 0);
    return {
      date, scope: all ? 'all' : 'merchant', ...(merchant ? { merchantName: merchant.name } : {}),
      rentalCount: Number(totals?.rentalCount ?? 0), receivedCents,
      rentReceivedCents: Number(totals?.rentReceivedCents ?? 0), depositReceivedCents: Number(totals?.depositReceivedCents ?? 0),
      refundedCents, netCents: receivedCents - refundedCents,
    };
  });
  router.add('GET', '/v2/rental/admin/overview', async ctx => {
    const identity = await principal(ctx);
    const merchant = currentMerchant();
    const [deviceCounts, orderCounts] = await Promise.all([
      db.one(`SELECT COUNT(*) AS total,
        COALESCE(SUM(s.device_id IS NULL AND COALESCE(c.enabled,0)=1 AND v.status='active'),0) AS available,
        COALESCE(SUM(s.device_id IS NULL AND (COALESCE(c.enabled,0)=0 OR v.status IS NULL OR v.status<>'active')),0) AS disabled,
        COALESCE(SUM(s.state='RESERVED'),0) AS reserved,
        COALESCE(SUM(s.state='RENTED'),0) AS rented,
        COALESCE(SUM(s.state='SETTLING'),0) AS settling
        FROM ar_device d LEFT JOIN ar_venue v ON v.id=d.venue_id AND v.merchant_id=d.merchant_id LEFT JOIN ar_rental_config c ON c.device_id=d.id LEFT JOIN ar_rental_slot s ON s.device_id=d.id
        WHERE d.deleted_ms IS NULL${merchant ? ' AND d.merchant_id=?' : ''}`, merchant ? [merchant.id] : []),
      db.one(`SELECT COUNT(*) AS total, COALESCE(SUM(status='ACTIVE'),0) AS active,
        COALESCE(SUM(refund_amount_cents>0 AND refund_status IS NOT NULL AND refund_status<>'SUCCESS'),0) AS refunding
        FROM ar_rental_order WHERE ${merchant ? 'merchant_id=? AND appid' : 'appid'}=?`, merchant ? [merchant.id, merchant.appId] : [identity.appid]),
    ]);
    const numbers = (row: Row | null, keys: string[]) => Object.fromEntries(keys.map(key => [key, Number(row?.[key] || 0)]));
    return { devices: numbers(deviceCounts, ['total', 'available', 'reserved', 'rented', 'settling', 'disabled']), orders: numbers(orderCounts, ['total', 'active', 'refunding']), paymentsEnabled: rentals.paymentReady() };
  });
  router.add('GET', '/v2/rental/admin/orders', async ctx => {
    const identity = await principal(ctx);
    const requested = Number(ctx.query.page);
    const page = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, 1000000) : 1;
    const pageSize = 20;
    const status = ctx.query.status;
    if (status !== undefined && status !== '' && (typeof status !== 'string' || !statuses.has(status))) throw new ApiError(422, '订单状态无效');
    const search = typeof ctx.query.search === 'string' ? ctx.query.search.trim().slice(0, 100) : '';
    const merchant = currentMerchant();
    const where = merchant ? ['merchant_id=?', 'appid=?'] : ['appid=?'];
    const values: unknown[] = merchant ? [merchant.id, merchant.appId] : [identity.appid];
    if (status) { where.push('status=?'); values.push(status); }
    if (search) {
      where.push('(device_uuid LIKE ? OR device_sn LIKE ? OR device_name LIKE ? OR CAST(id AS CHAR)=?)');
      const pattern = '%' + search.replace(/[\\%_]/g, '\\$&') + '%';
      values.push(pattern, pattern, pattern, search);
    }
    const filter = where.join(' AND ');
    const count = await db.one('SELECT COUNT(*) AS total FROM ar_rental_order WHERE ' + filter, values);
    const items = await db.query(`SELECT * FROM ar_rental_order WHERE ${filter} ORDER BY id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, values);
    return { items: items.map(row => rentals.view(row, identity)), page, pageSize, total: Number(count?.total || 0) };
  });
}
