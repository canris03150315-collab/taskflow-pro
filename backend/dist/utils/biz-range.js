"use strict";
// 數據中心的營業日與區間工具（計畫 3.2）。純函式，不依賴機器時區。
//
// 營業時區固定 UTC+8。時間字串有三套規則，不可混用：
//  - tasks.created_at、reports.created_at：可能是 …Z、…+08:00、或 'YYYY-MM-DD HH:MM:SS'
//    （空格、沒有時區＝UTC）。SQL 一律用 julianday() 比較，不得用字串比較。
//  - finance_records.date：'YYYY-MM-DD' 營業日字串，直接比字串。
//  - 出勤的「沒有時區＝+8」是出勤自己的規則，不得拿來解讀任務或報表的時間。

const { todayTaipei } = require('./leave-policy');

const BIZ_OFFSET_MS = 8 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const MAX_RANGE_DAYS = 366;

class BizRangeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BizRangeError';
  }
}

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

// 是不是真實存在的日期（含閏年）
function isRealDate(ymd) {
  const m = YMD_RE.exec(String(ymd || ''));
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

const ymdToUtcMs = (ymd) => {
  const m = YMD_RE.exec(ymd);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
};

// 驗 YYYY-MM-DD 為真實日期、from <= to、最長 366 天。
// 回 { from, to, fromUtc, toUtcExclusive }：後兩者是 UTC+8 當日 00:00 與迄日隔天 00:00 的 …Z 字串（供 julianday() 用）。
function parseBizRange(from, to) {
  if (!isRealDate(from) || !isRealDate(to)) {
    throw new BizRangeError('日期格式必須是 YYYY-MM-DD，且須為存在的日期');
  }
  if (from > to) throw new BizRangeError('起始日期不能晚於結束日期');
  const days = Math.round((ymdToUtcMs(to) - ymdToUtcMs(from)) / DAY_MS) + 1;
  if (days > MAX_RANGE_DAYS) throw new BizRangeError(`日期區間最長 ${MAX_RANGE_DAYS} 天`);
  return {
    from,
    to,
    fromUtc: new Date(ymdToUtcMs(from) - BIZ_OFFSET_MS).toISOString(),
    toUtcExclusive: new Date(ymdToUtcMs(to) + DAY_MS - BIZ_OFFSET_MS).toISOString(),
  };
}

// 與 SQLite julianday() 認得的格式一致：
//   YYYY-MM-DD，或 YYYY-MM-DD[ T]HH:MM[:SS[.fff]] 後面可接 Z／z 或 ±HH:MM。
// 其他（+0800、斜線日期、數字、空字串…）回 null。
const STAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(?:([Zz])|([+-])(\d{2}):(\d{2}))?)?\s*$/;

// 把 stamp 解成 UTC 毫秒；沒有時區一律當 UTC（自己算，絕不用 Date.parse／new Date 解讀字串）。
// 解析不出來回 null。
function stampToUtcMs(s) {
  if (typeof s !== 'string') return null;
  const m = STAMP_RE.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const hh = m[4] === undefined ? 0 : Number(m[4]);
  const mi = m[5] === undefined ? 0 : Number(m[5]);
  const ss = m[6] === undefined ? 0 : Number(m[6]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 24 || mi > 59 || ss > 59) return null;
  let offsetMin = 0;
  if (m[8]) {
    const th = Number(m[9]);
    const tm = Number(m[10]);
    if (th > 14 || tm > 59) return null;
    offsetMin = (m[8] === '-' ? -1 : 1) * (th * 60 + tm);
  }
  // Date.UTC 遇到 2 月 30 日之類會順延到下個月，與 SQLite julianday() 的處理一致
  return Date.UTC(y, mo - 1, d, hh, mi, ss) - offsetMin * 60000;
}

const ymdOfUtcMsPlus8 = (utcMs) => new Date(utcMs + BIZ_OFFSET_MS).toISOString().slice(0, 10);

// tasks／reports 的時間字串 → 營業日 YYYY-MM-DD（UTC+8）；解析不出來回 null
function bizDateOfStamp(s) {
  const ms = stampToUtcMs(s);
  return ms === null ? null : ymdOfUtcMsPlus8(ms);
}

const DEADLINE_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|z|[+-]\d{2}:\d{2})?)?\s*$/;

// 期限 → 營業日：有時區就換算成營業日；只有日期就原樣；
// 沒有時區的 YYYY-MM-DDTHH:mm 取它的日期部分（使用者輸入的牆上時間）；其餘 null
function bizDateOfDeadline(s) {
  if (typeof s !== 'string') return null;
  const m = DEADLINE_RE.exec(s);
  if (!m) return null;
  if (m[7]) return bizDateOfStamp(s);
  const ymd = `${m[1]}-${m[2]}-${m[3]}`;
  return isRealDate(ymd) ? ymd : null;
}

module.exports = {
  MAX_RANGE_DAYS,
  BizRangeError,
  isRealDate,
  parseBizRange,
  bizDateOfStamp,
  bizDateOfDeadline,
  todayTaipei,
};
