import { execFileSync } from 'child_process';
import path from 'path';
import { expect, Page, Locator } from '@playwright/test';

export const API = 'http://localhost:3001/api';
// 後端限流 1000 次／15 分鐘／IP（trust proxy=1 → 看 X-Forwarded-For）。
// 測試的 API 輔助呼叫與每個瀏覽器 context 各用一個假 IP，避免共用同一個桶子而被 429。
export const fakeIp = () =>
  `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
// 輔助呼叫的來源位址每個測試換一個（見 fixtures 的 rotateApiIp）：整個 worker 共用同一個位址時，
// 整套（約 16 分鐘、數千次輔助呼叫）會被同一個桶子 429。
let API_IP = fakeIp();
export const rotateApiIp = () => {
  API_IP = fakeIp();
};
// 只在要統計請求量時（E2E_COUNT_FILE）才計數
export const reqStats = {
  helper: 0,
  browser: 0,
  maxHelperPerTest: 0,
  maxBrowserPerTest: 0,
  thisHelper: 0,
  thisBrowser: 0,
};
let apiCalls = 0;
if (process.env.E2E_COUNT_FILE) {
  process.on('exit', () => {
    require('fs').appendFileSync(
      process.env.E2E_COUNT_FILE as string,
      `helperCalls=${reqStats.helper} browserApiRequests=${reqStats.browser} maxHelperPerTest=${reqStats.maxHelperPerTest} maxBrowserPerTest=${reqStats.maxBrowserPerTest}
`
    );
  });
}
export const REPO =
  process.env.TASKFLOW_REPO || 'C:/Users/canri/Projects/Migrated_From_USB/公司內部';
export const TEST_DB = process.env.TASKFLOW_TEST_DB || 'C:/tmp/taskflow-test-data/taskflow.db';

let cachedBoss: string | null = null;
/** 用後端自己的 .env 簽一顆老闆 JWT（密鑰不印出、不落檔）。 */
export function bossToken(): string {
  if (process.env.E2E_BOSS_TOKEN) return process.env.E2E_BOSS_TOKEN;
  if (cachedBoss) return cachedBoss;
  cachedBoss = execFileSync(
    process.execPath,
    [
      '-e',
      "require('dotenv').config();const j=require('jsonwebtoken');process.stdout.write(j.sign({id:'admin-1773377695379',username:'canris',role:'BOSS'},process.env.JWT_SECRET||'your-secret-key-change-in-production',{expiresIn:'2h'}))",
    ],
    { cwd: path.join(REPO, 'backend'), encoding: 'utf8' }
  );
  return cachedBoss;
}

export async function call(method: string, p: string, token: string, body?: unknown) {
  apiCalls++;
  reqStats.helper++;
  reqStats.thisHelper++;
  const res = await fetch(API + p, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'x-forwarded-for': API_IP,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: res.status, json };
}

let seq = 0;
export const uid = () =>
  `${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export interface TestUser {
  id: string;
  name: string;
  username: string;
  password: string;
  role: string;
  department: string;
  token: string;
}

export async function createDept(): Promise<{ id: string; name: string }> {
  const name = `E2E部門-${uid()}`;
  const r = await call('POST', '/departments', bossToken(), { name, theme: 'blue', icon: '🏢' });
  const id = r.json?.department?.id ?? r.json?.id;
  if (!id) throw new Error(`建部門失敗 ${r.status} ${JSON.stringify(r.json)}`);
  return { id, name };
}

export async function createUser(opts: {
  role: 'BOSS' | 'MANAGER' | 'SUPERVISOR' | 'EMPLOYEE';
  department: string;
  label?: string;
  permissions?: string[];
}): Promise<TestUser> {
  const s = uid();
  const username = `e2e_${s}`;
  const password = `Pw-${s}-9x`;
  const name = `${opts.label ?? opts.role}-${s}`;
  const r = await call('POST', '/users', bossToken(), {
    name,
    username,
    password,
    role: opts.role,
    department: opts.department,
    ...(opts.permissions ? { permissions: opts.permissions } : {}),
  });
  if (r.status >= 300) throw new Error(`建使用者失敗 ${r.status} ${JSON.stringify(r.json)}`);
  const l = await call('POST', '/auth/login', '', { username, password });
  if (!l.json?.token) throw new Error(`登入失敗 ${l.status} ${JSON.stringify(l.json)}`);
  return {
    id: l.json.user.id,
    name,
    username,
    password,
    role: opts.role,
    department: opts.department,
    token: l.json.token,
  };
}

const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** 距今 n 天的日期字串（本機時區，與 Asia/Taipei 一致）。 */
export const dayOffset = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return ymd(d);
};
/** 每個呼叫拿到不同的、互不重疊的日期窗（同一使用者內避免意外重疊）。 */
let win = 20;
export const nextWindow = (len = 1) => {
  const start = dayOffset(win);
  const end = dayOffset(win + len - 1);
  win += len + 3;
  return { start, end };
};

export async function createLeave(
  u: TestUser,
  o: { start: string; end?: string; type?: string; reason?: string }
): Promise<string> {
  const r = await call('POST', '/leaves', u.token, {
    leave_type: o.type ?? 'ANNUAL',
    start_date: o.start,
    end_date: o.end ?? o.start,
    reason: o.reason ?? 'e2e',
  });
  const id = r.json?.leave?.id ?? r.json?.id;
  if (r.status >= 300 || !id) throw new Error(`建假單失敗 ${r.status} ${JSON.stringify(r.json)}`);
  return id;
}

export async function leavesOf(u: TestUser): Promise<any[]> {
  const r = await call('GET', '/leaves', u.token);
  const list = Array.isArray(r.json) ? r.json : (r.json?.leaves ?? []);
  return list.filter((l: any) => l.user_id === u.id);
}

/** 下個月（排假預設月份）。 */
export function nextMonth() {
  const t = new Date();
  const d = new Date(t.getFullYear(), t.getMonth() + 1, 1);
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

export async function createSchedule(u: TestUser, days = [3, 10, 17]) {
  const { year, month } = nextMonth();
  const r = await call('POST', '/schedules', u.token, { year, month, selectedDays: days });
  if (r.status >= 300) throw new Error(`建排假失敗 ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
}

/** 直接寫測試副本（API 建不出的舊資料）。 */
export function insertLegacyLeave(row: {
  user_id: string;
  department_id: string;
  leave_type: string;
  start_date: string;
  end_date?: string;
  status: string;
  has_conflict?: number;
  conflict_details?: string | null;
  reason?: string;
}): string {
  const Database = require(path.join(REPO, 'backend', 'node_modules', 'better-sqlite3'));
  const db = new Database(TEST_DB, { timeout: 10_000 });
  const id = `legacy-${uid()}`;
  const now = new Date().toISOString();
  try {
    db.prepare(
      `INSERT INTO leave_requests (id, user_id, department_id, leave_type, start_date, end_date,
        start_period, end_period, days, reason, status, has_conflict, conflict_details,
        conflict_override, created_at, updated_at)
       VALUES (?,?,?,?,?,?, 'FULL','FULL', 1, ?, ?, ?, ?, 0, ?, ?)`
    ).run(
      id,
      row.user_id,
      row.department_id,
      row.leave_type,
      row.start_date,
      row.end_date ?? row.start_date,
      row.reason ?? 'legacy',
      row.status,
      row.has_conflict ?? 0,
      row.conflict_details ?? null,
      now,
      now
    );
  } finally {
    db.close();
  }
  return id;
}

// ---- UI helpers ----
/**
 * 登入送出，並等到登入後那批資料（含假單）全部回來、前端把它們放進 state 為止。
 * handleLogin 是先 setCurrentUser、再非同步抓資料；若在資料到齊前就點進假表頁，預設分頁會停在排班（見回報「觀察」）。
 */
export async function submitLogin(page: Page, username: string, password: string, mobile = false) {
  // 只追蹤「掛上監聽之後才開始」的請求：登入頁載入時前端會先打一輪未登入請求（回 401），
  // 若那些請求在監聽掛上後才結束，直接扣數會讓計數變負、永遠等不到 0。
  const pending = new Set<any>();
  const onReq = (r: any) => {
    if (r.url().includes('/api/')) pending.add(r);
  };
  const onEnd = (r: any) => {
    pending.delete(r);
  };
  page.on('request', onReq);
  page.on('requestfinished', onEnd);
  page.on('requestfailed', onEnd);
  const leavesDone = page.waitForResponse(
    (r) => /\/api\/leaves$/.test(r.url()) && r.request().method() === 'GET'
  );
  await page.getByPlaceholder('請輸入您的員工帳號').fill(username);
  await page.getByPlaceholder('請輸入登入密碼').fill(password);
  await page.getByRole('button', { name: '登入系統' }).click();
  // 手機版側邊欄預設收在畫面外，改用底部導航的「更多」當登入完成訊號
  await expect(page.getByRole('button', { name: mobile ? '更多' : '登出系統' })).toBeVisible();
  await leavesDone;
  await expect.poll(() => pending.size, { timeout: 15_000 }).toBe(0);
  await page.waitForTimeout(300); // 讓 React 把最後一批 state 套上（只是收尾，不是主要等待）
  page.off('request', onReq);
  page.off('requestfinished', onEnd);
  page.off('requestfailed', onEnd);
}

export async function uiLogin(page: Page, u: TestUser) {
  await page.goto('/');
  await submitLogin(page, u.username, u.password);
}

export async function openLeaves(page: Page, mobile = false) {
  if (mobile) {
    // 底部「更多」被右下角浮動聊天鈕蓋住，改點頂部漢堡選單
    await page.locator('header button.md\\:hidden').first().click();
  }
  // 側欄數字籤會改變按鈕的可及名稱，所以用 testid 而不是名稱
  await page.getByTestId('nav-leaves').click();
  await expect(page.locator('h1', { hasText: '假表管理' })).toBeVisible();
}

export type LeaveTab = 'mine' | 'review' | 'team';
/** 切分頁（點 tab-<名稱>，並等它變成選取狀態）。spec 內的分頁點擊一律走這裡。 */
export async function gotoTab(page: Page, tab: LeaveTab) {
  const t = page.getByTestId(`tab-${tab}`);
  await t.click();
  await expect(t).toHaveAttribute('aria-selected', 'true');
}

/** 收件匣：切到 tab-review，再選類型籤（all／leave／schedule）。 */
export async function openInbox(page: Page, kind: 'all' | 'leave' | 'schedule' = 'all') {
  await gotoTab(page, 'review');
  await page.getByTestId(`inbox-filter-${kind}`).click();
}

/** 收件匣卡片（只在 tab-review）。 */
export const card = (page: Page, id: string): Locator =>
  page.locator(`[data-testid="leave-card"][data-leave-id="${id}"]`);
export const scheduleCard = (page: Page, id: string): Locator =>
  page.locator(`[data-testid="schedule-card"][data-schedule-id="${id}"]`);
/** 我的紀錄列（只在 tab-mine）。 */
export const myLeaveRow = (page: Page, id: string): Locator =>
  page.locator(`[data-testid="my-leave-row"][data-leave-id="${id}"]`);
export const myScheduleRow = (page: Page, id: string): Locator =>
  page.locator(`[data-testid="my-schedule-row"][data-schedule-id="${id}"]`);

/** API 查某人的排休單。 */
export async function schedulesOf(u: TestUser): Promise<any[]> {
  const r = await call('GET', '/schedules', u.token);
  const list = Array.isArray(r.json) ? r.json : (r.json?.schedules ?? []);
  return list.filter((s: any) => s.user_id === u.id);
}

/** 'YYYY-MM' 鍵（對應 data-year-month）。 */
export const ymKey = (year: number, month: number) => `${year}-${pad(month)}`;

export async function noHorizontalScroll(page: Page) {
  const r = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
  }));
  expect(r.sw, `scrollWidth ${r.sw} > clientWidth ${r.cw}`).toBeLessThanOrEqual(r.cw);
}

/** 直接寫測試副本：API 建不出的過去月份排假／指定使用者（含不存在的使用者）的排假。 */
export function insertSchedule(row: {
  user_id: string;
  department_id: string;
  year: number;
  month: number;
  days: number[];
  status: string;
}): string {
  const Database = require(path.join(REPO, 'backend', 'node_modules', 'better-sqlite3'));
  const db = new Database(TEST_DB, { timeout: 10_000 });
  const id = `legacy-sch-${uid()}`;
  const now = new Date().toISOString();
  try {
    db.pragma('foreign_keys = OFF'); // 允許寫入已不存在的使用者（模擬已刪除的帳號）
    db.prepare(
      `INSERT INTO schedules (id, user_id, department_id, year, month, selected_days, total_days,
        status, submitted_at, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      id,
      row.user_id,
      row.department_id,
      row.year,
      row.month,
      JSON.stringify(row.days),
      row.days.length,
      row.status,
      now,
      now,
      now
    );
  } finally {
    db.close();
  }
  return id;
}

// ---- 出勤（attendance-*.spec.ts 用）----
const TW_MS = 8 * 3600 * 1000;
/** 營業日（UTC+8）YYYY-MM-DD；與瀏覽器／容器時區無關。 */
export const twDate = (ms: number = Date.now()) => new Date(ms + TW_MS).toISOString().slice(0, 10);
export const twToday = () => twDate();
/** 距今 n 天的營業日。 */
export const twDayOffset = (n: number) => twDate(Date.now() + n * 86400000);
/** 營業日＋'HH:mm'（+8）→ UTC ISO，與後端新寫入格式相同。 */
export const twIso = (date: string, hm: string) => new Date(`${date}T${hm}:00+08:00`).toISOString();

/**
 * 直接寫測試副本的打卡紀錄：API 建不出「待補登」「過去日期」「同日兩班」。
 * 只寫新資料，不改、不刪任何既有列。
 */
export function insertAttendance(row: {
  user_id: string;
  date: string;
  clock_in: string;
  clock_out?: string | null;
  duration_minutes?: number;
  clockout_missing?: number;
  is_manual?: number;
  manual_reason?: string | null;
}): string {
  const Database = require(path.join(REPO, 'backend', 'node_modules', 'better-sqlite3'));
  const db = new Database(TEST_DB, { timeout: 10_000 });
  const id = `att-e2e-${uid()}`;
  try {
    db.prepare(
      `INSERT INTO attendance_records (id, user_id, date, clock_in, clock_out, duration_minutes, status,
        is_manual, manual_reason, clockout_missing)
       VALUES (?,?,?,?,?,?,?,?,?,?)`
    ).run(
      id,
      row.user_id,
      row.date,
      row.clock_in,
      row.clock_out ?? null,
      row.duration_minutes ?? 0,
      row.clock_out ? 'OFFLINE' : 'ONLINE',
      row.is_manual ?? 0,
      row.manual_reason ?? null,
      row.clockout_missing ?? 0
    );
  } finally {
    db.close();
  }
  return id;
}

/**
 * 補登 e2e 用：直接寫一筆打卡紀錄，上班時間以「現在往回推」或「台灣日期＋時間」指定。
 *  - 上班：startedHoursAgo（小時，可小數）或 twDate＋twTime（HH:mm，+8）二選一
 *  - out：上班後幾分鐘下班（有下班才有工時）；沒給＝還在上班中
 *  - missing：標成「待補登」（下班時間複製上班時間、工時 0，與後端標記的樣子一致）
 * 回傳紀錄編號。只寫測試資料庫。
 */
export function insertPunch(
  user: { id: string },
  opts: {
    startedHoursAgo?: number;
    twDate?: string;
    twTime?: string;
    out?: number;
    missing?: boolean;
  }
): string {
  let inIso: string;
  if (opts.twDate && opts.twTime) inIso = twIso(opts.twDate, opts.twTime);
  else if (typeof opts.startedHoursAgo === 'number')
    inIso = new Date(Date.now() - opts.startedHoursAgo * 3600000).toISOString();
  else throw new Error('insertPunch 要給 startedHoursAgo，或 twDate＋twTime');
  const date = opts.twDate ?? twDate(Date.parse(inIso));
  if (opts.missing) {
    return insertAttendance({
      user_id: user.id,
      date,
      clock_in: inIso,
      clock_out: inIso,
      duration_minutes: 0,
      clockout_missing: 1,
    });
  }
  const out = typeof opts.out === 'number' ? opts.out : null;
  return insertAttendance({
    user_id: user.id,
    date,
    clock_in: inIso,
    clock_out: out === null ? null : new Date(Date.parse(inIso) + out * 60000).toISOString(),
    duration_minutes: out === null ? 0 : out,
  });
}

/** 老闆設定／取消部門上班時間（startTime=null＝取消）。 */
export async function setShiftRuleApi(deptId: string, startTime: string | null, grace = 0) {
  const r = await call('PUT', `/attendance/shift-rules/${deptId}`, bossToken(), {
    startTime,
    graceMinutes: grace,
  });
  if (r.status >= 300) throw new Error(`設定上班時間失敗 ${r.status} ${JSON.stringify(r.json)}`);
}

export const clockInApi = (u: TestUser, body: Record<string, unknown> = {}) =>
  call('POST', '/attendance/clock-in', u.token, body);
export const clockOutApi = (u: TestUser) => call('POST', '/attendance/clock-out', u.token, {});

/** 某人的全部打卡紀錄（直接讀測試副本，snake_case）。 */
export function attendanceOf(u: { id: string }): any[] {
  const Database = require(path.join(REPO, 'backend', 'node_modules', 'better-sqlite3'));
  const db = new Database(TEST_DB, { readonly: true, timeout: 10_000 });
  try {
    return db
      .prepare('SELECT * FROM attendance_records WHERE user_id = ? ORDER BY clock_in')
      .all(u.id);
  } finally {
    db.close();
  }
}

/** 進「部門數據中心」（出勤分頁是預設分頁）。 */
export async function openDataCenter(page: Page, mobile = false) {
  if (mobile) await page.getByRole('button', { name: '📥 數據', exact: true }).click();
  else await page.getByRole('button', { name: '部門數據中心' }).click();
  await expect(page.getByTestId('att-tab')).toBeVisible();
}

/** 只刪 users 那一列（模擬 BOSS 強制刪除員工；出勤紀錄刻意保留）。只動測試資料庫。 */
export function deleteUserRowOnly(userId: string) {
  const Database = require(path.join(REPO, 'backend', 'node_modules', 'better-sqlite3'));
  const db = new Database(TEST_DB, { timeout: 10_000 });
  try {
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  } finally {
    db.close();
  }
}

/** 把某個帳號的建立日改成 n 天前（UTC，SQLite 的 'YYYY-MM-DD HH:MM:SS' 格式）。只動測試資料庫。 */
export function setUserCreatedAt(userId: string, daysAgo: number) {
  const Database = require(path.join(REPO, 'backend', 'node_modules', 'better-sqlite3'));
  const db = new Database(TEST_DB, { timeout: 10_000 });
  try {
    db.prepare("UPDATE users SET created_at = datetime('now', ?) WHERE id = ?").run(
      `-${daysAgo} days`,
      userId
    );
  } finally {
    db.close();
  }
}

/**
 * 「整天沒打卡」e2e 用的世界：一個部門（09:00 上班）、主管與員工各一、建立日 40 天前、
 * 回看視窗（昨天往前 14 天）跨到的每個月都有核准的空排休；主管在視窗內每天都有打卡，
 * 所以每天應到 2、實到 1（員工是整天沒打卡），不會被當成休息日。
 * 休息日保險看全公司的到班比例，所以請用當天新建的乾淨測試庫。
 */
export async function seedAbsentWorld(): Promise<{
  dept: { id: string; name: string };
  sup: TestUser;
  emp: TestUser;
}> {
  const dept = await createDept();
  await setShiftRuleApi(dept.id, '09:00', 0);
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  for (const u of [sup, emp]) setUserCreatedAt(u.id, 40);
  const months = new Set<string>();
  for (let n = 1; n <= 14; n++) months.add(twDayOffset(-n).slice(0, 7));
  for (const ym of months) {
    const [year, month] = ym.split('-').map(Number);
    for (const u of [sup, emp]) {
      insertSchedule({
        user_id: u.id,
        department_id: dept.id,
        year,
        month,
        days: [],
        status: 'APPROVED',
      });
    }
  }
  for (let n = 1; n <= 14; n++)
    insertPunch(sup, { twDate: twDayOffset(-n), twTime: '09:00', out: 540 });
  return { dept, sup, emp };
}

/** 今日總覽的待補登橫幅預設收成一行；要點補登鈕或看明細列前先展開（已展開就不動）。 */
export async function openFixBanner(page: Page) {
  const toggle = page.getByTestId('att-fix-toggle');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

/** 手機底部導覽列上緣（y）；找不到（桌面）回 null。 */
export async function bottomNavTop(page: Page): Promise<number | null> {
  const nav = page.locator('nav.fixed.bottom-0');
  if (!(await nav.count())) return null;
  const box = await nav.first().boundingBox();
  return box ? box.y : null;
}

// ---- 部門數據中心（datacenter-*.spec.ts 用）----
function withDb<T>(fn: (db: any) => T, readonly = false): T {
  const Database = require(path.join(REPO, 'backend', 'node_modules', 'better-sqlite3'));
  const db = new Database(TEST_DB, { readonly, timeout: 10_000 });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** 建子部門：用 API 建好部門後直接設定上層（只動這次自己建的部門）。 */
export function setDeptParent(childId: string, parentId: string | null) {
  withDb((db) =>
    db
      .prepare('UPDATE departments SET parent_department_id = ? WHERE id = ?')
      .run(parentId, childId)
  );
}

export async function createChildDept(parentId: string) {
  const d = await createDept();
  setDeptParent(d.id, parentId);
  return d;
}

/** 直接寫一筆工作日誌（API 建不出指定日期；images 只用來讓「附圖張數」有值）。 */
export function insertWorkLogRow(row: {
  user_id: string;
  department_id: string;
  date?: string;
  today?: string;
  tomorrow?: string;
  notes?: string;
  imageCount?: number;
  created_at?: string;
}): string {
  const id = `wl-e2e-${uid()}`;
  const date = row.date ?? twToday();
  const at = row.created_at ?? new Date().toISOString();
  const images =
    row.imageCount && row.imageCount > 0
      ? JSON.stringify({
          today: Array.from({ length: row.imageCount }, (_, i) => ({
            hash: `h${i}`,
            filename: `f${i}.png`,
          })),
          tomorrow: [],
          notes: [],
        })
      : null;
  withDb((db) =>
    db
      .prepare(
        'INSERT INTO work_logs (id,user_id,department_id,date,today_tasks,tomorrow_tasks,notes,created_at,updated_at,images) VALUES (?,?,?,?,?,?,?,?,?,?)'
      )
      .run(
        id,
        row.user_id,
        row.department_id,
        date,
        row.today ?? '今日工作',
        row.tomorrow ?? '明日計畫',
        row.notes ?? null,
        at,
        at,
        images
      )
  );
  return id;
}

/** 大量寫工作日誌（一個交易）；回 id 清單。 */
export function insertWorkLogRows(
  user_id: string,
  department_id: string,
  n: number,
  isoAt: (i: number) => string
): string[] {
  const ids: string[] = [];
  const date = twToday();
  withDb((db) => {
    const st = db.prepare(
      'INSERT INTO work_logs (id,user_id,department_id,date,today_tasks,tomorrow_tasks,notes,created_at,updated_at,images) VALUES (?,?,?,?,?,?,?,?,?,NULL)'
    );
    db.transaction(() => {
      for (let i = 0; i < n; i++) {
        const id = `wl-e2e-${uid()}`;
        ids.push(id);
        st.run(
          id,
          user_id,
          department_id,
          date,
          `第${i}筆今日工作`,
          '明日計畫',
          null,
          isoAt(i),
          isoAt(i)
        );
      }
    })();
  });
  return ids;
}

export function deleteRowsByIds(
  table: 'work_logs' | 'tasks' | 'finance_records' | 'performance_reviews',
  ids: string[]
) {
  withDb((db) => {
    const st = db.prepare(`DELETE FROM ${table} WHERE id = ?`);
    db.transaction(() => ids.forEach((i) => st.run(i)))();
  });
}

export function insertTaskRow(row: {
  created_by: string;
  title?: string;
  status?: string;
  urgency?: string;
  created_at?: string;
  deadline?: string | null;
  target_department?: string | null;
  assigned_to_user_id?: string | null;
  assigned_to_department?: string | null;
  progress?: number;
  is_archived?: number;
  description?: string;
}): string {
  const id = `task-e2e-${uid()}`;
  withDb((db) =>
    db
      .prepare(
        `INSERT INTO tasks (id,title,description,urgency,deadline,created_at,status,target_department,
          assigned_to_user_id,assigned_to_department,progress,created_by,is_archived)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        id,
        row.title ?? `任務-${id}`,
        row.description ?? '',
        row.urgency ?? 'low',
        row.deadline ?? null,
        row.created_at ?? new Date().toISOString(),
        row.status ?? '待接取',
        row.target_department ?? null,
        row.assigned_to_user_id ?? null,
        row.assigned_to_department ?? null,
        row.progress ?? 0,
        row.created_by,
        row.is_archived ?? 0
      )
  );
  return id;
}

export function insertTaskRows(
  created_by: string,
  n: number,
  make: (i: number) => Parameters<typeof insertTaskRow>[0]
): string[] {
  return Array.from({ length: n }, (_, i) => insertTaskRow({ ...make(i), created_by }));
}

export function insertFinanceRow(row: {
  date: string;
  amount: number;
  type: 'INCOME' | 'EXPENSE';
  status?: string;
  scope?: 'DEPARTMENT' | 'PERSONAL';
  department_id: string | null;
  user_id: string;
  owner_id?: string | null;
  category?: string;
  description?: string;
}): string {
  const id = `fin-e2e-${uid()}`;
  const now = new Date().toISOString();
  withDb((db) =>
    db
      .prepare(
        `INSERT INTO finance_records (id,date,amount,type,status,category,description,scope,department_id,user_id,owner_id,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        id,
        row.date,
        row.amount,
        row.type,
        row.status ?? 'PENDING',
        row.category ?? '雜支',
        row.description ?? `說明-${id}`,
        row.scope ?? 'DEPARTMENT',
        row.department_id,
        row.user_id,
        row.owner_id ?? null,
        now,
        now
      )
  );
  return id;
}

export function insertReviewRow(row: {
  target_user_id: string;
  period: string;
  reviewer_id: string | null;
  updated_at: string;
  total_score?: number;
  grade?: string;
  status?: string;
  comment?: string;
}): string {
  const id = `perf-e2e-${uid()}`;
  withDb((db) =>
    db
      .prepare(
        `INSERT INTO performance_reviews (id,target_user_id,period,reviewer_id,updated_at,
          task_completion_rate,sop_completion_rate,attendance_rate,rating_work_attitude,rating_professionalism,
          rating_teamwork,manager_comment,total_score,grade,status)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        id,
        row.target_user_id,
        row.period,
        row.reviewer_id,
        row.updated_at,
        90,
        80,
        100,
        4,
        4,
        4,
        row.comment ?? '',
        row.total_score ?? 88,
        row.grade ?? 'A',
        row.status ?? 'PUBLISHED'
      )
  );
  return id;
}

/** 某人的全部考核列（直接讀測試副本，snake_case）。 */
export function reviewsOf(userId: string): any[] {
  return withDb(
    (db) =>
      db
        .prepare('SELECT * FROM performance_reviews WHERE target_user_id = ? ORDER BY rowid')
        .all(userId),
    true
  );
}

/** 營業日（UTC+8）本月 YYYY-MM。 */
export const twMonth = (offset = 0) => {
  const [y, m] = twToday().split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + offset, 1)).toISOString().slice(0, 7);
};

/** 進數據中心後切到某個新分頁。 */
export async function openDcTab(page: Page, tab: 'reports' | 'tasks' | 'finance' | 'performance') {
  await page.getByTestId(`dc-tab-${tab}`).click();
}

/** 老闆標記／復原「不用設時間」（直接送 body，回狀態碼與內容；不丟錯，讓測試自己斷言）。 */
export async function setNoFixedApi(deptId: string, body: Record<string, unknown>) {
  return call('PUT', `/attendance/shift-rules/${deptId}`, bossToken(), body);
}

/** 老闆讀目前的規則與標記（GET /attendance/shift-rules）。 */
export async function shiftRulesApi(): Promise<{ rules: any[]; noFixedDepartments: string[] }> {
  const r = await call('GET', '/attendance/shift-rules', bossToken());
  if (r.status !== 200) throw new Error(`讀上班時間設定失敗 ${r.status}`);
  return r.json;
}
