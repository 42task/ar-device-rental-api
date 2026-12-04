import type { Row } from '../core/contracts';
import type { Database } from '../core/database';
import { ApiError } from '../core/errors';
import type { MerchantRuntime } from '../merchants/context';

type ReportMerchant = Pick<MerchantRuntime, 'id' | 'appId' | 'name'>;
type VenueSelection = { merchantId: number; venueId: number | null };
const beijingOffsetMs = 8 * 60 * 60 * 1000;
const dayMs = 24 * 60 * 60 * 1000;
const pageSize = 20;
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

function groupedOrders(day: ReturnType<typeof reportDay>, merchant?: ReportMerchant, venue?: VenueSelection) {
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
  const grouping = venue ? 'device_id' : 'merchant_id,venue_id';
  // Order snapshots preserve historical ownership. A late successful payment
  // contributes to receipts even when the rental had no start time.
  const sql = `SELECT ${grouping},MAX(id) AS label_order_id,
      COALESCE(SUM(started_today),0) AS rentalCount,
      SUM(CASE WHEN paid_today THEN total_cents ELSE 0 END) AS receivedCents,
      SUM(CASE WHEN paid_today THEN use_fee_cents ELSE 0 END) AS rentReceivedCents,
      SUM(CASE WHEN paid_today THEN deposit_cents ELSE 0 END) AS depositReceivedCents,
      SUM(CASE WHEN refunded_today THEN refund_amount_cents ELSE 0 END) AS refundedCents
    FROM (
      SELECT id,merchant_id,venue_id,device_id,total_cents,use_fee_cents,deposit_cents,refund_amount_cents,
        started_ms>=? AND started_ms<? AS started_today,
        payment_status='SUCCESS' AND paid_ms>=? AND paid_ms<? AS paid_today,
        refund_status='SUCCESS' AND refund_amount_cents>0 AND settled_ms>=? AND settled_ms<? AS refunded_today
      FROM ar_rental_order${filters.length ? ' WHERE ' + filters.join(' AND ') : ''}
    ) AS daily_orders
    WHERE started_today OR paid_today OR refunded_today
    GROUP BY ${grouping}`;
  return { sql, values };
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
  const groups = groupedOrders(day, merchant, { merchantId, venueId });
  const rows = await db.query(`SELECT report.*,label.device_name AS deviceName,label.device_uuid AS deviceUuid
    FROM (${groups.sql}) AS report
    JOIN ar_rental_order label ON label.id=report.label_order_id
    ORDER BY report.device_id LIMIT ? OFFSET ?`, [...groups.values, pageSize + 1, (page - 1) * pageSize]);
  const items = rows.slice(0, pageSize).map(row => {
    const deviceId = Number(row.device_id);
    return { deviceId, deviceName: row.deviceName?.trim() || `设备 #${deviceId}`, deviceUuid: row.deviceUuid ?? null, ...withNet(readCounts(row)) };
  });
  return { date: day.date, merchantId, venueId, page, hasMore: rows.length > pageSize, items };
}
