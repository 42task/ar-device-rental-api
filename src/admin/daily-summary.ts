import { verifiedOrderPhoneBinding } from '../auth/phone';
import type { Row } from '../core/contracts';
import type { Database } from '../core/database';
import { ApiError } from '../core/errors';
import type { MerchantRuntime } from '../merchants/context';

type ReportMerchant = Pick<MerchantRuntime, 'id' | 'appId' | 'name'>;
type VenueSelection = { merchantId: number; venueId: number | null };
const beijingOffsetMs = 8 * 60 * 60 * 1000;
const dayMs = 24 * 60 * 60 * 1000;
const pageSize = 20;
const dailyActivity = 'started_today OR paid_today OR refunded_today';
const countFields = ['rentalCount', 'receivedCents', 'rentReceivedCents', 'depositReceivedCents', 'refundedCents'] as const;
type Counts = Record<(typeof countFields)[number], number>;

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

function reportId(value: unknown, message: string): number {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new ApiError(422, message);
  }
  return Number(value);
}

function readCounts(row?: Row): Counts {
  return Object.fromEntries(countFields.map(key => [key, Number(row?.[key] ?? 0)])) as Counts;
}

function withNet(counts: Counts) {
  return { ...counts, netCents: counts.receivedCents - counts.refundedCents };
}

function dailyOrders(day: ReturnType<typeof reportDay>, columns: string, merchant?: ReportMerchant, venue?: VenueSelection, deviceIds: number[] = []) {
  const { start, end } = day;
  const filters: string[] = [];
  const values: unknown[] = [start, end, start, end, start, end];
  if (merchant) {
    filters.push('merchant_id=?', 'appid=?');
    values.push(merchant.id, merchant.appId);
  } else if (venue) {
    filters.push('merchant_id=?');
    values.push(venue.merchantId);
  }
  if (venue) {
    filters.push('venue_id <=> ?');
    values.push(venue.venueId);
  }
  if (deviceIds.length) {
    filters.push(`device_id IN (${deviceIds.map(() => '?').join(',')})`);
    values.push(...deviceIds);
  }
  const sql = `SELECT ${columns},
      started_ms>=? AND started_ms<? AS started_today,
      payment_status='SUCCESS' AND paid_ms>=? AND paid_ms<? AS paid_today,
      refund_status='SUCCESS' AND refund_amount_cents>0 AND settled_ms>=? AND settled_ms<? AS refunded_today
    FROM ar_rental_order${filters.length ? ' WHERE ' + filters.join(' AND ') : ''}`;
  return { sql, values };
}

function groupedOrders(day: ReturnType<typeof reportDay>, merchant?: ReportMerchant, venue?: VenueSelection) {
  const grouping = venue ? 'device_id' : 'merchant_id,venue_id';
  const columns = 'id,merchant_id,venue_id,device_id,total_cents,use_fee_cents,deposit_cents,refund_amount_cents';
  const orders = dailyOrders(day, columns + (venue ? ',started_ms,paid_ms,settled_ms' : ''), merchant, venue);
  const deviceTimes = venue ? `,
      MAX(CASE WHEN started_today THEN started_ms END) AS latestStartMs,
      MAX(CASE WHEN paid_today THEN paid_ms END) AS latestPaymentMs,
      MAX(CASE WHEN refunded_today THEN settled_ms END) AS latestRefundMs` : '';
  // Order snapshots preserve historical ownership. A late successful payment
  // contributes to receipts even when the rental had no start time.
  const sql = `SELECT ${grouping},MAX(id) AS label_order_id,
      COALESCE(SUM(started_today),0) AS rentalCount,
      SUM(CASE WHEN paid_today THEN total_cents ELSE 0 END) AS receivedCents,
      SUM(CASE WHEN paid_today THEN use_fee_cents ELSE 0 END) AS rentReceivedCents,
      SUM(CASE WHEN paid_today THEN deposit_cents ELSE 0 END) AS depositReceivedCents,
      SUM(CASE WHEN refunded_today THEN refund_amount_cents ELSE 0 END) AS refundedCents${deviceTimes}
    FROM (${orders.sql}) AS daily_orders
    WHERE ${dailyActivity}
    GROUP BY ${grouping}`;
  return { sql, values: orders.values };
}

async function readDevicePhones(db: Database, day: ReturnType<typeof reportDay>, deviceIds: number[], venue: VenueSelection, merchant?: ReportMerchant) {
  const phones = new Map<number, string[]>();
  if (!deviceIds.length) return phones;
  // Match the orders behind this page of device totals, including their original venue and AppID.
  const orders = dailyOrders(day, 'device_id,user_id,appid', merchant, venue, deviceIds);
  const rows = await db.query(`SELECT DISTINCT o.device_id,p.phone_e164
    FROM (${orders.sql}) AS o JOIN ${verifiedOrderPhoneBinding}
    WHERE ${dailyActivity} ORDER BY o.device_id,p.phone_e164`, orders.values);
  for (const row of rows) {
    const deviceId = Number(row.device_id);
    const numbers = phones.get(deviceId) ?? [];
    numbers.push(row.phone_e164);
    phones.set(deviceId, numbers);
  }
  return phones;
}

function cardRentalState(row?: Row) {
  if (Number(row?.isRenting) === 1) return 'RENTED';
  if (row?.status === 'CANCELLED') return 'CANCELLED';
  if (row?.status === 'COMPENSATING') return row.refund_status === 'SUCCESS' ? 'REFUNDED' : 'SETTLING';
  if (row?.status !== 'ENDED') return 'UNKNOWN';
  if (Number(row.refund_amount_cents) > 0 && row.refund_status !== 'SUCCESS') return 'SETTLING';
  return 'RETURNED';
}

function rentalTime(ms: unknown) {
  return ms == null ? null : new Date(Number(ms)).toISOString();
}

async function readDeviceCardRentals(db: Database, day: ReturnType<typeof reportDay>, deviceIds: number[], venue: VenueSelection,
  merchant: ReportMerchant | undefined, includePhones: boolean) {
  const rentals = new Map<number, Row>();
  if (!deviceIds.length) return rentals;
  const orders = dailyOrders(day, 'id,device_id,merchant_id,venue_id,user_id,appid,status,payment_status,started_ms,paid_ms,ended_ms,settled_ms,refund_amount_cents,refund_status',
    merchant, venue, deviceIds);
  const beforeDay = day.start - 1;
  // Prefer a confirmed rental occupying this device. Otherwise show the last business event for the selected day.
  const rows = await db.query(`SELECT o.device_id,o.status,o.isRenting,o.started_ms,o.ended_ms,o.refund_amount_cents,o.refund_status
      ${includePhones ? ',p.phone_e164 AS renterPhone' : ''}
    FROM (
      SELECT o.*,s.rental_id IS NOT NULL AS isRenting,
        ROW_NUMBER() OVER (PARTITION BY o.device_id ORDER BY (s.rental_id IS NOT NULL) DESC,
          GREATEST(CASE WHEN o.started_today THEN o.started_ms ELSE ? END,
            CASE WHEN o.paid_today THEN o.paid_ms ELSE ? END,
            CASE WHEN o.refunded_today THEN o.settled_ms ELSE ? END) DESC,o.id DESC) AS card_rank
      FROM (${orders.sql}) AS o
      LEFT JOIN ar_device d ON d.id=o.device_id AND d.merchant_id=o.merchant_id AND d.venue_id=o.venue_id AND d.deleted_ms IS NULL
      LEFT JOIN ar_rental_slot s ON s.device_id=d.id AND s.merchant_id=o.merchant_id AND s.rental_id=o.id AND s.state='RENTED'
        AND o.status='ACTIVE' AND o.payment_status='SUCCESS' AND o.started_ms IS NOT NULL AND o.ended_ms IS NULL
      WHERE ${dailyActivity}
    ) AS o
    ${includePhones ? 'LEFT JOIN ' + verifiedOrderPhoneBinding : ''} WHERE o.card_rank=1`,
    [beforeDay, beforeDay, beforeDay, ...orders.values]);
  for (const row of rows) rentals.set(Number(row.device_id), row);
  return rentals;
}

export async function readDailySummary(db: Database, query: Row, merchant?: ReportMerchant) {
  const day = reportDay(query.date);
  const groups = groupedOrders(day, merchant);
  const rows = await db.query(`SELECT report.*,label.venue_name AS snapshotVenueName,v.name AS currentVenueName,m.name AS merchantName
    FROM (${groups.sql}) AS report
    JOIN ar_rental_order label ON label.id=report.label_order_id
    LEFT JOIN ar_venue v ON v.id=report.venue_id AND v.merchant_id=report.merchant_id
    LEFT JOIN ar_merchant m ON m.id=report.merchant_id
    ORDER BY report.merchant_id,report.venue_id`, groups.values);
  const total = readCounts();
  const venues = rows.map(row => {
    const merchantId = Number(row.merchant_id);
    const venueId = row.venue_id == null ? null : Number(row.venue_id);
    const counts = readCounts(row);
    for (const key of countFields) total[key] += counts[key];
    return {
      merchantId, merchantName: row.merchantName || `商户 #${merchantId}`, venueId,
      venueName: venueId === null ? '未记录场地' : row.snapshotVenueName?.trim() || row.currentVenueName?.trim() || `场地 #${venueId}`,
      ...withNet(counts),
    };
  });
  return { date: day.date, scope: merchant ? 'merchant' : 'all', ...(merchant ? { merchantName: merchant.name } : {}), ...withNet(total), venues };
}

export async function readDailyDevices(db: Database, query: Row, merchant?: ReportMerchant) {
  const day = reportDay(query.date);
  const merchantId = reportId(query.merchantId, '商户编号无效');
  if (merchant && merchant.id !== merchantId) throw new ApiError(403, '当前账号无权管理此商户');
  const venueId = query.venueId === 'unassigned' ? null : reportId(query.venueId, '场地编号无效');
  const requested = query.page === undefined ? 1 : reportId(query.page, '页码无效');
  const page = Math.min(requested, 1000000);
  const order = query.order ?? 'desc';
  if (order !== 'asc' && order !== 'desc') throw new ApiError(422, '设备排序方向无效');
  const direction = order === 'asc' ? 'ASC' : 'DESC';
  const venue = { merchantId, venueId };
  const groups = groupedOrders(day, merchant, venue);
  // Each group has activity within the day. Missing event types sort below that day.
  const beforeDay = day.start - 1;
  const rows = await db.query(`SELECT report.*,label.device_name AS deviceName,label.device_uuid AS deviceUuid,
      GREATEST(COALESCE(report.latestStartMs,?),COALESCE(report.latestPaymentMs,?),COALESCE(report.latestRefundMs,?)) AS latestActivityMs
    FROM (${groups.sql}) AS report
    JOIN ar_rental_order label ON label.id=report.label_order_id
    ORDER BY latestActivityMs ${direction},report.device_id ASC LIMIT ? OFFSET ?`,
    [beforeDay, beforeDay, beforeDay, ...groups.values, pageSize + 1, (page - 1) * pageSize]);
  const deviceRows = rows.slice(0, pageSize);
  const deviceIds = deviceRows.map(row => Number(row.device_id));
  const includePhones = query.includePhones === '1';
  const [rentals, phones] = await Promise.all([
    readDeviceCardRentals(db, day, deviceIds, venue, merchant, includePhones),
    includePhones ? readDevicePhones(db, day, deviceIds, venue, merchant) : undefined,
  ]);
  const items = deviceRows.map(row => {
    const deviceId = Number(row.device_id);
    const rental = rentals.get(deviceId);
    const activityMs = Number(row.latestActivityMs);
    let latestActivity = 'payment_received';
    if (row.latestStartMs != null && Number(row.latestStartMs) === activityMs) latestActivity = 'rental_started';
    if (row.latestRefundMs != null && Number(row.latestRefundMs) === activityMs) latestActivity = 'refund_confirmed';
    return { deviceId, deviceName: row.deviceName?.trim() || `设备 #${deviceId}`, deviceUuid: row.deviceUuid ?? null,
      latestActivityAt: new Date(activityMs).toISOString(), latestActivity, ...withNet(readCounts(row)),
      rental: { state: cardRentalState(rental), startedAt: rentalTime(rental?.started_ms), endedAt: rentalTime(rental?.ended_ms),
        ...(includePhones ? { phone: rental?.renterPhone ?? null } : {}) },
      ...(phones ? { renterPhones: phones.get(deviceId) ?? [] } : {}) };
  });
  return { date: day.date, merchantId, venueId, page, order, hasMore: rows.length > pageSize, items };
}
