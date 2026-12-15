# 整天沒打卡的主動提醒（補登第二期）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 員工過完一天卻整天沒有打卡紀錄時，打卡卡片的橫幅會主動問他；他可以補登，或回報「不是漏打」並選原因，主管在今日總覽看得到。

**Architecture:** 「哪些天算整天沒打卡」只有一份定義，是 `attendance-calc.js` 的純函式 `findAbsentDays`。新模組 `absent-day-store.js` 負責查資料、標狀態、存回覆；員工端 `GET /fixes/mine` 與主管端 `GET /today` 都用它，兩邊不會算出不同結果。補登沿用第一期的整天申請。第二期有自己的表、自己的建表保險與自己的錯誤處理，壞掉時第一期照常運作。

**Tech Stack:** 與第一期相同，不新增套件。

**Spec:** `docs/superpowers/specs/2026-12-15-punch-fix-requests-design.md` 第 10 節（2026-12-15 依程式現況修訂）

**分支：** 接在 `feat/punch-fix-requests` 上。兩期一次部署（老闆決定）。

## Global Constraints

- 出勤寫入一律用 `attendanceStore.getRawDb(db).prepare(sql).run()` 同步寫法；交易函式內不得有 `await`；建表只能在交易外。
- 時間一律 UTC+8，只用 `attendance-calc.js` 的函式；不得用 `getHours`、`toLocale*`。
- 回看 14 天，從今天的前 14 天到昨天。只用橫幅，不彈窗、不推播。
- 資料不足就不問：寧可漏提醒，不可誤報。
- 第二期的查詢或資料表壞掉時，打卡、第一期補登、`/fixes/mine` 與 `/today` 的既有欄位都必須照常。
- 不改 `attendance_records`、假單、排休表。
- 文字用繁體中文、不用 emoji、不只靠顏色表達；觸控至少 44px；375px 可操作。
- 不 push、不部署。每個 Task 結束都 commit。
- 「全過」指與開工前基線相比沒有新的失敗；tsc 錯誤數不得比開工前多。開工前先各跑一次記下數字。

## Review Focus

1. 國定假日、颱風假、停電或系統當機那天，幾乎沒人打卡：不能問全公司。→ Task 1
2. 夜班連續兩晚，第二晚沒打卡：要問；前一晚的下班時間落在當天，不能當成當天有打卡。→ Task 1
3. 第二期的表壞掉：第一期的補登不能跟著停。→ Task 2
4. 員工看著舊畫面，對主管剛補好的那天回覆「不是漏打」：回 409 並重新整理，不留下矛盾的回覆。→ Task 2
5. 上線第一天一個人可能有多筆：橫幅只展開一筆，其餘收在「還有 N 筆」。→ Task 3

## 檔案結構

| 檔案 | 責任 |
|---|---|
| `backend/dist/utils/attendance-calc.js`（改） | 純函式 `belongsToDay`、`findAbsentDays` |
| `backend/dist/utils/attendance-schema.js`（改） | `ABSENCE_REPLIES_TABLE`、`CREATE_ABSENCE_REPLIES_SQL`，不加進 `FIX_REQUESTS_STATEMENTS` |
| `backend/migrations/20261216000000_create_attendance_absence_replies.js`（新） | 建表；第一期的 migration 不動 |
| `backend/dist/utils/absent-day-store.js`（新） | 查詢、狀態、回覆、開關 |
| `backend/dist/routes/punch-fixes.js`、`routes/attendance.js`（改） | `/mine` 加 `absent`、回覆 API、`/today` 加 `absentDays` |
| `components/attendance/attendanceModel.ts`（改） | 回覆代碼與文字、主管端型別與組字。它不引用其他檔，`punchFixModel.ts` 已引用它，所以共用的東西放這裡 |
| `components/attendance/{punchFixModel.ts,usePunchFixes.ts,PunchFixBanner.tsx,PunchFixSheet.tsx}`、`services/api.ts`（改） | 員工端 |
| `components/attendance/AbsentReplySheet.tsx`（新） | 選「不是漏打」原因的面板 |
| `components/attendance/AbsentDaysPanel.tsx`（新）、`TodayBoard.tsx`（改） | 主管端 |
| `backend/scripts/absent-day-preview.mjs`（新） | 唯讀預覽：上線時會問幾個人、幾天 |
| `deploy/deploy.sh`（改） | 把開關環境變數傳進容器 |

---

### Task 1: 判定規則（純函式）

**Files:**
- Modify: `backend/dist/utils/attendance-calc.js`
- Test: `backend/tests/absent-days-calc.test.js`（新）、`backend/tests/helpers/attendance-calc-tz-probe.js`（加三個鍵）、`backend/tests/attendance-calc.test.js`（寫死的 `expected` 物件同步加三個鍵）

**Interfaces:**
- Produces（都要 export）：
  - `belongsToDay({ date, clockInMs }, day, startTime) => boolean`：`date === day`，或 `clockInMs` 與「`day` 的 `startTime`（HH:mm，台灣時間）」相差**小於** 12 小時。`clockInMs` 為 `null` 時只看 `date`。
  - `findAbsentDays({ users, records, leaves, schedules, rules, nowMs, windowDays = 14 }) => [{ userId, date }]`，依日期、`userId` 排序，舊的在前。`rules` 是 `{ [departmentId]: { startTime, graceMinutes } }`，與 `buildRoster` 相同。`users` 是**全公司**名單，不是只有要查的人，因為規則 8 需要。

**規則：** 對每個人、視窗內每個日期 D：

1. `is_active` 不是 0、`exclude_from_attendance` 不是 1。角色不限。
2. D 晚於帳號建立日（台灣日期）。`created_at` 沒有時區標記時是 SQLite 的 UTC 時間，先補 `Z` 再用 `parseStored`，否則會被當成台灣時間。空值視為舊帳號，通過；有值但解析不出來，不問。
3. 部門有規則且 `normalizeRule` 不是 `null`。令 S＝D 的上班時間。
4. 現在 ≥ S＋12 小時（夜班不會一過午夜就被問）。
5. D 所屬年月有 `APPROVED` 排休列，且 `selected_days` 可解析成陣列、不含 D 的日。空陣列有效；壞掉的 JSON 或不是陣列視為沒有排休表，不問。`parseSelectedDays` 對壞資料也回 `[]`，要另外判斷。
6. 沒有涵蓋 D 的 `APPROVED`、`PENDING`、`CONFLICT` 假單（含半天、多天的中間日）。
7. 沒有任何打卡紀錄 `belongsToDay`。只看上班時間，不看下班時間。
8. **休息日保險：** 通過 1–6 的人是「那天應到」。令 E＝應到人數，P＝應到的人之中有打卡的人數。E ≥ 3 且 P × 5 ≤ E（到的人不超過兩成）時，視為休息日或系統異常，不問。先用部門的人數判斷；再用全公司的人數判斷一次。任一成立就不問。E 與 P 只算同一批人：排休或請假的人即使來打卡也不算進 P。E、P 在看申請與回覆之前就算好，`REQUESTED`、`REJECTED`、`NOT_MISSED` 的人仍在 E 裡。被判為休息日的日期不會出現在任何清單，包括已經回覆過的；回覆仍留在資料表與稽核裡。

規則 8 的理由：系統沒有國定假日或公司休息日資料。人數不到 3 人的部門只靠全公司那一次判斷。代價是全部門真的一起忘打時不會被提醒，主管仍可從每日總覽發現。

先把紀錄、假單、排休各建成以 `userId` 為鍵的 Map，不要對每個人每一天掃整份清單。

- [ ] **Step 1: 寫失敗測試。** 現在固定為 2026-12-15 10:00 台灣時間。共用的小工具：

```js
const NOW = '2026-12-15T10:00:00+08:00';
const user = (id, o = {}) => ({ id, department: 'A', role: 'EMPLOYEE', is_active: 1, exclude_from_attendance: 0, created_at: '2026-01-01 00:00:00', ...o });
const rec = (userId, day, hm, o = {}) => ({ id: `${userId}-${day}-${hm}`, user_id: userId, date: day, clock_in: calc.toStoredIso(day, hm), clock_out: null, ...o });
const sched = (userId, year, month, days = '[]', status = 'APPROVED') => ({ user_id: userId, year, month, selected_days: days, status });
const leave = (userId, from, to, status, period = 'FULL') => ({ user_id: userId, start_date: from, end_date: to, status, start_period: period, end_period: period });
const range = (from, to) => { const out = []; for (let d = from; d <= to; d = calc.addDaysStr(d, 1)) out.push(d); return out; };
// 預設只有 u1 一人，所以規則 8 不會成立；回 u1 的日期
function datesOf({ u = {}, records = [], leaves = [], schedules = [sched('u1', 2026, 12)], rules = { A: { startTime: '09:00', graceMinutes: 0 } }, now = NOW, others = [], who = 'u1' } = {}) {
  return calc.findAbsentDays({ users: [user('u1', u), ...others], records, leaves, schedules, rules, nowMs: Date.parse(now) })
    .filter((x) => x.userId === who).map((x) => x.date);
}
const NIGHT = { A: { startTime: '20:00', graceMinutes: 0 } };
```

```js
test('回看 14 天、不含今天、舊的在前', () => expect(datesOf()).toEqual(range('2026-12-01', '2026-12-14')));
test.each([
  ['沒有上班時間規則', { rules: {} }],
  ['上班時間格式壞掉', { rules: { A: { startTime: '25:00', graceMinutes: 0 } } }],
  ['沒有排休表', { schedules: [] }],
  ['排休表待審', { schedules: [sched('u1', 2026, 12, '[]', 'PENDING')] }],
  ['排休表 JSON 壞掉', { schedules: [sched('u1', 2026, 12, '{bad')] }],
  ['排休表不是陣列', { schedules: [sched('u1', 2026, 12, '{}')] }],
  ['不列入出勤', { u: { exclude_from_attendance: 1 } }],
  ['停用', { u: { is_active: 0 } }],
  ['建立日解析不出來', { u: { created_at: 'abc' } }],
])('%s：不問', (_, o) => expect(datesOf(o)).toEqual([]));
test('建立日空值：視為舊帳號', () => expect(datesOf({ u: { created_at: null } })).toHaveLength(14));
test.each(['2026-12-09 17:00:00', '2026-12-09T17:00:00.000Z'])('建立日 %s 是台灣 12/10，從 12/11 開始問', (created_at) => {
  expect(datesOf({ u: { created_at } })[0]).toBe('2026-12-11');
});
test.each(['APPROVED', 'PENDING', 'CONFLICT'])('%s 半天假：不問', (s) => {
  expect(datesOf({ leaves: [leave('u1', '2026-12-14', '2026-12-14', s, 'AM')] })).not.toContain('2026-12-14');
});
test('多天假單：首日、中間日、末日都不問，隔天要問', () => {
  const r = datesOf({ leaves: [leave('u1', '2026-12-08', '2026-12-10', 'APPROVED')] });
  for (const d of ['2026-12-08', '2026-12-09', '2026-12-10']) expect(r).not.toContain(d);
  expect(r).toContain('2026-12-11');
});
test.each(['REJECTED', 'CANCELLED'])('%s 假單不算', (s) => {
  expect(datesOf({ leaves: [leave('u1', '2026-12-14', '2026-12-14', s)] })).toContain('2026-12-14');
});
test('跨月：各月用各月的排休表', () => {
  const r = datesOf({ now: '2026-12-05T10:00:00+08:00', schedules: [sched('u1', 2026, 11, '[25]'), sched('u1', 2026, 12, '[2]')] });
  expect(r).toEqual(range('2026-11-21', '2026-12-04').filter((d) => d !== '2026-11-25' && d !== '2026-12-02'));
});
test('跨月但上月沒有排休表：只問本月', () => {
  expect(datesOf({ now: '2026-12-05T10:00:00+08:00' })).toEqual(range('2026-12-01', '2026-12-04'));
});
test('跨年：1 月回看到去年 12 月', () => {
  const r = datesOf({ now: '2027-01-05T10:00:00+08:00', schedules: [sched('u1', 2026, 12, '[25]'), sched('u1', 2027, 1, '[2]')] });
  expect(r).toEqual(range('2026-12-22', '2027-01-04').filter((d) => d !== '2026-12-25' && d !== '2027-01-02'));
});
test('夜班：前一晚的班不算今天', () => {
  const r = datesOf({ rules: NIGHT, records: [rec('u1', '2026-12-12', '20:00', { clock_out: calc.toStoredIso('2026-12-13', '08:00') })] });
  expect(r).not.toContain('2026-12-12');
  expect(r).toContain('2026-12-13');
});
test('夜班：上班時間滿 12 小時才問', () => {
  expect(datesOf({ rules: NIGHT, now: '2026-12-15T07:59:00+08:00' })).not.toContain('2026-12-14');
  expect(datesOf({ rules: NIGHT, now: '2026-12-15T08:00:00+08:00' })).toContain('2026-12-14');
});
test('00:00 上班、前一天 23:55 打卡：當天不問', () => {
  const rules = { A: { startTime: '00:00', graceMinutes: 0 } };
  expect(datesOf({ rules, records: [rec('u1', '2026-12-13', '23:55')] })).not.toContain('2026-12-14');
});
test('相差剛好 12 小時不屬於，11 小時 59 分屬於', () => {
  expect(datesOf({ records: [rec('u1', '2026-12-13', '21:00')] })).toContain('2026-12-14');
  expect(datesOf({ records: [rec('u1', '2026-12-13', '21:01')] })).not.toContain('2026-12-14');
});
test('離線補卡：date 是同步那天，上班時間是前一天，兩天都不問', () => {
  const r = datesOf({ records: [rec('u1', '2026-12-13', '09:00', { date: '2026-12-14' })] });
  expect(r).not.toContain('2026-12-13');
  expect(r).not.toContain('2026-12-14');
});
test('上班時間損毀或漏下班卡的紀錄：那天不問，也不丟錯', () => {
  expect(datesOf({ records: [rec('u1', '2026-12-14', '09:00', { clock_in: 'xx' })] })).not.toContain('2026-12-14');
  expect(datesOf({ records: [rec('u1', '2026-12-14', '09:00', { clockout_missing: 1 })] })).not.toContain('2026-12-14');
});
test('多人多部門互不影響', () => {
  const o = {
    others: [user('u2', { department: 'B' })],
    rules: { A: { startTime: '09:00' }, B: { startTime: '20:00' } },
    schedules: [sched('u1', 2026, 12), sched('u2', 2026, 12, '[10]')],
    records: [rec('u1', '2026-12-13', '09:00')],
    now: '2026-12-15T07:00:00+08:00',
  };
  // u1 的 12/13 打卡不能擋掉 u2 的 12/13；u2 是夜班，07:00 時還不問 12/14
  expect(datesOf(o)).toEqual(range('2026-12-01', '2026-12-14').filter((d) => d !== '2026-12-13'));
  expect(datesOf({ ...o, who: 'u2' })).toEqual(range('2026-12-01', '2026-12-13').filter((d) => d !== '2026-12-10'));
});

describe('休息日保險（規則 8）', () => {
  // n 人部門，12/14 當天有 p 人打卡；u1 沒打卡
  const team = (n, p, dept = 'A') => {
    const ids = Array.from({ length: n - 1 }, (_, i) => `m${i + 2}`);
    return {
      others: ids.map((id) => user(id, { department: dept })),
      schedules: ['u1', ...ids].map((id) => sched(id, 2026, 12)),
      records: ids.slice(0, p).map((id) => rec(id, '2026-12-14', '09:00')),
    };
  };
  test.each([
    [2, 0, true], [3, 0, false], [3, 1, true], [5, 1, false], [4, 1, true], [10, 2, false], [10, 3, true],
  ])('應到 %i 人、到 %i 人：要不要問＝%s', (n, p, asked) => {
    expect(datesOf(team(n, p)).includes('2026-12-14')).toBe(asked);
  });
  test('排休或請假的人不算應到', () => {
    const o = team(3, 0);
    o.schedules[2] = sched('m3', 2026, 12, '[14]');
    expect(datesOf(o)).toContain('2026-12-14');
  });
  test('各部門都只有 1 人、全公司 3 人都沒打卡：不問', () => {
    const rules = { A: { startTime: '09:00' }, B: { startTime: '09:00' }, C: { startTime: '09:00' } };
    const others = [user('m2', { department: 'B' }), user('m3', { department: 'C' })];
    const schedules = ['u1', 'm2', 'm3'].map((id) => sched(id, 2026, 12));
    expect(datesOf({ rules, others, schedules })).toEqual([]);
  });
  test('先看部門：A 部門 5 人到 1 人不問，即使全公司到班很高', () => {
    const o = team(5, 1);
    const b = Array.from({ length: 20 }, (_, i) => `b${i}`);
    o.others.push(...b.map((id) => user(id, { department: 'B' })));
    o.schedules.push(...b.map((id) => sched(id, 2026, 12)));
    o.records.push(...b.map((id) => rec(id, '2026-12-14', '09:00')));
    o.rules = { A: { startTime: '09:00' }, B: { startTime: '09:00' } };
    expect(datesOf(o)).not.toContain('2026-12-14');
  });
  test.each(['PENDING', 'CONFLICT', 'APPROVED'])('%s 假單的人不算應到', (s) => {
    expect(datesOf({ ...team(3, 0), leaves: [leave('m3', '2026-12-14', '2026-12-14', s)] })).toContain('2026-12-14');
  });
  test.each([{ is_active: 0 }, { exclude_from_attendance: 1 }])('%j 的人不算應到', (flag) => {
    const o = team(3, 0);
    o.others[1] = user('m3', flag);
    expect(datesOf(o)).toContain('2026-12-14');
  });
  test('排休的人來打卡不算實到：應到 3 人、實到 0 人，不問', () => {
    const o = team(4, 0);
    o.schedules[3] = sched('m4', 2026, 12, '[14]');
    o.records = [rec('m4', '2026-12-14', '09:00')];
    expect(datesOf(o)).not.toContain('2026-12-14');
  });
  test('日夜班混合：夜班滿 12 小時後才算進應到與實到', () => {
    const night = ['n1', 'n2', 'n3'];
    const o = {
      rules: { A: { startTime: '09:00' }, C: { startTime: '09:00' }, B: { startTime: '20:00' } },
      others: [user('m2'), user('m3', { department: 'C' }), ...night.map((id) => user(id, { department: 'B' }))],
      schedules: ['u1', 'm2', 'm3', ...night].map((id) => sched(id, 2026, 12)),
      records: night.map((id) => rec(id, '2026-12-14', '20:00')),
    };
    expect(datesOf({ ...o, now: '2026-12-15T07:59:00+08:00' })).not.toContain('2026-12-14');
    expect(datesOf({ ...o, now: '2026-12-15T08:00:00+08:00' })).toContain('2026-12-14');
  });
});
test('100 人只有一人漏一天：只回那一筆', () => {
  const ids = Array.from({ length: 100 }, (_, i) => `p${i}`);
  const records = ids.flatMap((id) => range('2026-12-01', '2026-12-14').map((d) => rec(id, d, '09:00')))
    .filter((r) => r.id !== 'p7-2026-12-14-09:00');
  expect(calc.findAbsentDays({
    users: ids.map((id) => user(id)), schedules: ids.map((id) => sched(id, 2026, 12)), leaves: [], records,
    rules: { A: { startTime: '09:00' } }, nowMs: Date.parse(NOW),
  })).toEqual([{ userId: 'p7', date: '2026-12-14' }]);
});
```

- [ ] **Step 2:** `cd backend && npx jest absent-days-calc`，預期失敗：`calc.findAbsentDays is not a function`。
- [ ] **Step 3: 實作兩個函式。** 同一指令，預期通過。
- [ ] **Step 4:** 時區探針加三個鍵，並在 `attendance-calc.test.js` 的 `expected` 補上寫死的值：`absent_createdAt`（無時區建立日 `2026-12-09 17:00:00`，回第一個日期）＝`'2026-12-11'`；`absent_night`（12/12 20:00 夜班一筆，回 12/13 在不在清單）＝`true`；`absent_midnight`（00:00 上班、12/13 23:55 打卡，回 12/14 在不在清單）＝`false`。跑 `npx jest attendance-calc absent-days-calc`，預期各時區全過。
- [ ] **Step 5: Commit** `feat(attendance): 判定哪些天整天沒打卡`

---

### Task 2: 資料表、狀態與 API

**Files:**
- Create: `backend/dist/utils/absent-day-store.js`、`backend/migrations/20261216000000_create_attendance_absence_replies.js`、`backend/scripts/absent-day-preview.mjs`
- Modify: `backend/dist/utils/attendance-schema.js`、`backend/dist/routes/punch-fixes.js`、`backend/dist/routes/attendance.js`（`GET /today`）、`deploy/deploy.sh`（兩處 `docker run`）、`deploy/.env.deploy.example`、`backend/tests/helpers/testApp.js`（`makeUser` 加選用參數 `createdAt`，沒給時行為不變）
- Test: `backend/tests/absent-days-api.test.js`（新）、`backend/tests/attendance-today.test.js`（「回應形狀」的預期欄位加 `absentDays`）

**Interfaces:**
- Consumes: Task 1 的兩個函式；`attendanceStore.{getRawDb,audit,getShiftRules,checkManagePermission}`。`getShiftRules` 回陣列，本模組轉成 `{ [departmentId]: rule }`，一律讀全部部門。
- Produces（`absent-day-store.js`）：
  - `listAbsentDays(db, { userIds, nowMs }) => [{ userId, date, status, reply, note }]`。`status`：`'WAITING' | 'REQUESTED' | 'REJECTED' | 'NOT_MISSED'`。`userIds` 省略表示全部；計算時一律載入全公司，最後才篩選。
  - `replyAbsence(db, { actor, date, reply, note, nowMs }) => { ok: true, date, reply } | { ok: false, status, error }`。
  - `loadAbsentInputs(raw, nowMs) => { users, records, leaves, schedules, rules }`：只讀，不建表。`listAbsentDays` 與預覽腳本共用，兩邊讀到的資料才會一致。
  - `listAbsentDays`、`replyAbsence` 一進來先呼叫 `ensureReplyTable`（在交易外）。兩者查詢失敗時直接丟例外，由呼叫端處理。
- Produces（HTTP）：
  - `GET /api/attendance/fixes/mine` 多回 `absent: string[]`，只含本人 `WAITING` 的日期，舊的在前。`listMine` 不改；由路由另外呼叫，包在自己的 `try/catch`，失敗時 `console.error` 並回 `absent: []`。
  - `POST /api/attendance/fixes/absent-reply`，body `{ date, reply, note? }`，成功 `{ success: true }`。只用 `req.user`，忽略 body 裡其他欄位。丟例外時回 503「暫時無法回覆，請稍後再試」。
  - `GET /today` 多回 `absentDays: [{ userId, name, department, date, daysAgo, status, reply, note }]`。查詢成功時一定有這一欄，沒有資料是 `[]`；失敗時省略整欄，其他欄位照常，用自己的 `try/catch`。只列 `checkManagePermission(登入者, 該人)` 通過的人，並套用既有的部門篩選；所以主管看不到同部門其他主管與經理的回覆。

**開關 `ABSENT_REMINDER`（環境變數，每次呼叫時讀）：** `off`＝`listAbsentDays` 回 `[]`，`replyAbsence` 回 409；`YYYY-MM-DD`＝只問這天（含）之後；沒設、空字串或其他值＝正常回看 14 天。`deploy.sh` 有兩處 `docker run`（rollback 與 `deploy_one`），都加 `-e ABSENT_REMINDER=${ABSENT_REMINDER:-}`；它們在 `ssh "…"` 的雙引號字串裡，**不可加內層雙引號**，寫法比照同段的 `GEMINI_API_KEY`。值來自既有的 `.env.deploy`（`deploy.sh` 第 42 行已 `source` 它），`.env.deploy.example` 補一行說明。改完跑 `bash -n deploy/deploy.sh`。上線後誤報太多時不必改程式，但要改 `.env.deploy` 再重跑部署腳本重建容器，不是即時生效。

**狀態：** 由高到低 `REQUESTED`（有 `PENDING` 的 `FULL_DAY` 申請屬於那天）→ `REJECTED` → `NOT_MISSED` → `WAITING`。申請屬於哪一天用 `belongsToDay` 判斷；`WITHDRAWN`、`APPROVED`、`SUPERSEDED` 忽略。讀取申請表用 `SELECT`，不呼叫第一期的 `ensureTables`。

**查詢範圍：** 紀錄與申請取視窗前後各多 1 天，排休取視窗跨到的年月，每種資料只查一次。

**建表：** `ensureReplyTable(db)` 用本模組自己的 `WeakSet`，寫法比照 `punch-fix-store.ensureTables`，但失敗時丟例外。只有一句：

```sql
CREATE TABLE IF NOT EXISTS attendance_absence_replies (
  user_id TEXT NOT NULL,
  date TEXT NOT NULL,
  reply TEXT NOT NULL CHECK (reply IN ('LEAVE', 'OFF', 'OTHER')),
  note TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, date)
)
```

**回覆規則：** `reply` 不合法 400「請選擇原因」；`OTHER` 時 `note` 去頭尾空白後必填，否則 400「請寫下原因」；超過 200 字 400「原因最多 200 字」；`LEAVE`、`OFF` 的 `note` 存 `NULL`；日期不合法 400「日期不正確」。同一個同步交易內重算本人清單：`WAITING` 才寫入；已是 `NOT_MISSED` 回成功並保留第一次的回覆；其他 409「這一天已經不需要回覆，請重新整理」。寫稽核 `ATTENDANCE_ABSENCE_REPLY`，內容為日期、回覆、原因。

**預覽腳本：** `node backend/scripts/absent-day-preview.mjs <資料庫檔路徑>`，用 better-sqlite3 的 `readonly: true, fileMustExist: true` 開檔，印出「應到條件齊全的人數、會被問的人數、總天數、每人天數分布、缺上班時間的部門數、當月缺核准排休表的人數、被問人數最多的前 5 個日期與人數（人數多的在前，同人數時日期新的在前）」。支援 `--now=<ISO>` 指定現在時間，沒給用系統時間。最後一項用來看有沒有漏掉的休息日、要不要設起算日。只印日期與數字，不印姓名。沒有回覆表也要能跑，所以只呼叫 `loadAbsentInputs` 與 `findAbsentDays`。

- [ ] **Step 1: 寫失敗測試。** 固定做法：`jest.spyOn(Date, 'now')` 回 `2026-12-15T14:00:00+08:00`；`makeUser` 帶 `createdAt: '2026-01-01 00:00:00'`；`beforeEach` 重設 A、B、M 三部門 09:00 規則、每人 2026 年 12 月核准空排休。只 spy `Date.now`，不換掉計時器。人員固定如下，讓規則 8 不會成立：

| 部門（都設 09:00） | 全勤（12/01–12/14 每天有打卡） | 全部沒打卡 | 應到／實到 |
|---|---|---|---|
| A | supA（主管）、wA | empA、supA2（主管） | 4／2 |
| B | wB | empB | 2／1 |
| M | mgr（經理）、boss | mgr2（經理） | 3／2 |

全公司應到 9、實到 5。依此，`/today` 的 `absentDays`：supA 只看到 empA；mgr 看到 empA、supA2、empB；boss 看到四位。

```js
test('申請 → 撤回：狀態與 mine.absent 跟著變', async () => {
  expect((await mine(U.empA)).absent).toContain('2026-12-14');
  const r = await submitDay(U.empA, '2026-12-14'); // 既有 POST /fixes，FULL_DAY 09:00–18:00
  expect((await mine(U.empA)).absent).not.toContain('2026-12-14');
  expect(await statusOn(U.empA, '2026-12-14')).toBe('REQUESTED');
  await withdraw(U.empA, r.request);
  expect((await mine(U.empA)).absent).toContain('2026-12-14');
});
test('主管先直接補登，員工再回覆：409 且不寫入', async () => {
  await manualFullDay(U.boss, U.empA, '2026-12-14'); // 既有 POST /manual
  const r = await replyAbsent(U.empA, { date: '2026-12-14', reply: 'LEAVE' });
  expect(r.status).toBe(409);
  expect(r.body.error).toBe('這一天已經不需要回覆，請重新整理');
  expect(raw.prepare('SELECT COUNT(*) n FROM attendance_absence_replies').get().n).toBe(0);
});
test('回覆表壞掉：第一期照常', async () => {
  await mine(U.empA); // 讓連線先標記為已建表
  raw.prepare('DROP TABLE attendance_absence_replies').run();
  const m = await mine(U.empA);
  expect(m.status).toBe(200);
  expect(m.absent).toEqual([]);
  expect((await submitDay(U.empA, '2026-12-13')).status).toBe(200);
  const td = await today(U.boss);
  expect(td.status).toBe(200);
  expect('absentDays' in td.body).toBe(false);
  expect(td.body.rows.length).toBeGreaterThan(0);
});
```

  測試結束要重建被刪的表。其餘案例，名稱即斷言：
  - `退回後 REJECTED，不在 mine.absent`
  - `回覆後 NOT_MISSED，attendance_records 筆數不變，有一筆 ATTENDANCE_ABSENCE_REPLY`
  - `回覆後送申請是 REQUESTED，撤回後回到 NOT_MISSED`
  - `重複回覆 200，保留第一次的 reply`
  - `今天、15 天前、排休日 → 409`
  - `reply 不合法、OTHER 沒寫原因、201 字、日期 2026-02-30 → 400 與各自的訊息`
  - `body 帶別人的 userId：仍只寫自己的`
  - `/today：主管只看到同部門一般員工；經理看不到經理與老闆；老闆看到全部；?department=B 只回 B；員工 403`
  - `?department=B 時，休息日保險仍用全公司人數`：另建 C、D 兩個各 1 人的部門（各設 09:00 規則與 12 月核准空排休）並刪掉全部 12/14 紀錄，B 的 12/14 不在清單
  - `休息日當天已有回覆：該日不出現在 absentDays，回覆仍在資料表`
  - `回覆時查詢丟例外 → 503「暫時無法回覆，請稍後再試」`（連線已建過表之後 DROP 回覆表，讓真正的 SQL 失敗；路由用 `absentStore.replyAbsence(...)` 的形式呼叫，不解構）
  - `已申請補登的人仍算應到`：另建 C 部門 3 人都沒打卡，其中 2 人已對 12/14 送出申請，第 3 人的 12/14 不在清單
  - `主管補登會讓休息日變成要問`：上一條的 C 部門，主管替 1 人補登 12/14 後，第 3 人的 12/14 出現在清單（已知缺口，鎖定行為）
  - `預覽腳本：對這份測試資料印出會被問 4 人、56 天，前 5 個日期各 4 人；輸出不含任何姓名；資料庫檔雜湊不變`（先 `raw.backup` 到暫存檔，用子行程執行，帶 `--now`）
  - `ABSENT_REMINDER=off：absent 與 absentDays 都是 []，回覆 409；設 2026-12-10：最早是 12/10；設亂字串：照常 14 天`
  - `查詢次數不隨人數增加`：spy `raw.prepare`，2 人與 20 人時呼叫次數相同
  - `migration up 跑兩次不出錯；第一期 migration 已跑過的庫再跑這支，表存在；down 的 dropTableIfExists 收到這張表`
- [ ] **Step 2:** `cd backend && npx jest absent-days-api`，預期失敗。
- [ ] **Step 3: 實作**，同一指令，預期通過。
- [ ] **Step 4:** `npx jest` 全部與 `bash -n deploy/deploy.sh`，預期全過。
- [ ] **Step 5: Commit** `feat(attendance): 整天沒打卡的狀態、回覆與開關`

---

### Task 3: 員工端橫幅

**Files:**
- Modify: `components/attendance/attendanceModel.ts`、`punchFixModel.ts`、`usePunchFixes.ts`、`PunchFixBanner.tsx`、`PunchFixSheet.tsx`、`services/api.ts`
- Create: `components/attendance/AbsentReplySheet.tsx`
- Test: `backend/tests/punch-fix-model.test.js`、`backend/tests/punch-fix-client.test.js`（`mine()` 的預期值加 `absent: []`，方法數改為十個）、`tests/e2e-leave/tests/helpers.ts`、`tests/e2e-leave/tests/absent-day.spec.ts`（新）

**Interfaces:**
- Consumes: Task 2 的 `absent` 與 `POST /fixes/absent-reply`。
- Produces:
  - `attendanceModel.ts`：`type AbsenceReply = 'LEAVE' | 'OFF' | 'OTHER'`；`ABSENCE_REPLY_LABEL`＝`那天請假`、`那天沒有班`、`其他`。
  - `punchFixModel.ts`：`MyFixes.absent: string[]`；`BannerKind` 加 `'absent'`；`BannerItem` 加 `date?: string`，`key` 為 `absent:<日期>`；`initialDayChoice(date: string | undefined, nowMs: number) => { dayChoice: 'yesterday' | 'other' | null; otherDate: string }`。
  - `PunchFixSheet.tsx`：`PunchFixTarget` 的 `{ mode: 'day'; date?: string }`。
  - `api.attendance.fixes.absentReply(date: string, reply: AbsenceReply, note?: string): Promise<void>`。
  - e2e helper：`setUserCreatedAt(userId, daysAgo)`，寫法比照 `deleteUserRowOnly`；`seedAbsentWorld()` 建一個部門、09:00 規則、主管與員工各一、建立日 40 天前、回看視窗跨到的每個月都有核准空排休；主管在視窗內每天都有打卡。回 `{ dept, sup, emp }`。

**接線：**
- `api.ts` 的 `mine()` 與 `usePunchFixes` 的整理都加 `absent: Array.isArray(res.absent) ? res.absent : []`。
- `AbsentReplySheet` 由 `PunchFixBanner` 自己用 `useState<string | null>`（日期）開關，送出成功或遇到 409 時呼叫既有的 `onChanged`；`AttendanceWidget.tsx` 不用改。橫幅因資料更新而沒有項目時，開著的面板要留到使用者關閉，所以 `items.length === 0` 的提早返回要排除面板開著的情況。
- `PunchFixSheet` 的 `useState` 初始表單：`mode: 'day'` 且有 `date` 時，用 `{ ...emptyForm(), ...initialDayChoice(date, Date.now()) }`。
- `pickPromptTarget` 不改：整天沒打卡永遠不彈窗。

**畫面：**
- 橫幅順序：已退回 → 漏下班卡 → 整天沒打卡（舊的在前）→ 等確認 → 結果。琥珀色，與漏下班卡同色。
- 文字：「12/14（一）沒有打卡紀錄」；下方小字「忘了打卡請補登；那天請假或沒有班，請按「不是漏打」告訴主管」。
- 兩顆並排按鈕：`補登`（`data-testid="absent-fix"`）、`不是漏打`（`data-testid="absent-not-missed"`）。
- `補登`：開既有面板並先選好日期，上下班時間空白，員工可改日期。
- `不是漏打`：`AbsentReplySheet`（沿用 `BottomSheet`），標題「12/14（一）不是漏打」，說明「主管會看到你的回覆，送出後不再提醒這一天。這不會建立假單。」，三個選項（`absent-reply-LEAVE` 等），選「其他」出現必填文字欄（200 字內），按鈕 `送出`（`absent-reply-submit`）。沒選或「其他」沒寫字時不能送出。送出走 `withSlowGuard`，期間停用；成功關閉並提示「已告訴主管」；失敗在面板內顯示訊息並保留已填內容。

- [ ] **Step 1: 寫失敗測試**

```js
test('整天沒打卡排在漏下班卡之後、等確認之前，舊的在前', () => {
  const m = mine({ missing: [miss('r1')], requests: [req({ id: 'q1', status: 'PENDING' })], absent: ['2026-12-14', '2026-12-10'] });
  expect(P.bannerItems(m).map((b) => b.key)).toEqual(['r1', 'absent:2026-12-10', 'absent:2026-12-14', 'q1']);
});
test('舊版後端沒有 absent：不出錯，也不多項目', () => {
  const m = mine({});
  delete m.absent;
  expect(P.bannerItems(m)).toEqual([]);
});
test('只有整天沒打卡時不彈窗', () => expect(P.pickPromptTarget(mine({ absent: ['2026-12-14'] }))).toBeNull());
test('預選日期：昨天、更早、沒給', () => {
  const now = Date.parse('2026-12-15T01:00:00+08:00');
  expect(P.initialDayChoice('2026-12-14', now)).toEqual({ dayChoice: 'yesterday', otherDate: '' });
  expect(P.initialDayChoice('2026-12-10', now)).toEqual({ dayChoice: 'other', otherDate: '2026-12-10' });
  expect(P.initialDayChoice(undefined, now)).toEqual({ dayChoice: null, otherDate: '' });
});
```

  `mine`、`miss`、`req` 依該測試檔既有的小工具調整呼叫方式，預期值不變。
- [ ] **Step 2:** `cd backend && npx jest punch-fix-model punch-fix-client`，預期失敗；改好 model、hook、api 後通過。
- [ ] **Step 3: 實作橫幅、預選日期與 `AbsentReplySheet`。**
- [ ] **Step 4: 寫並執行 e2e**（每條都先 `seedAbsentWorld()`；台灣時間 23:30–00:15 不跑；**一律用當天新建的乾淨測試庫**，因為休息日保險看全公司到班比例，幾天前殘留的帳號會影響結果。每個 world 是應到 2、實到 1，全公司比例維持五成）
  - 補登較早的一天：橫幅第一筆是最舊的那天，按 `absent-fix`，日期已選好、時間空白；填 09:00–18:00 與原因送出，那天改成「等主管確認」。
  - 補登昨天：其他日子先塞打卡紀錄，只剩昨天，按 `absent-fix` 後「昨天」是選取狀態。
  - 回覆：未選時送出鈕停用；選「其他」未填字仍停用；填字送出後該日消失，重新整理仍不出現，資料庫有原因。
  - 舊畫面回覆：面板開著時直接在測試庫塞入那天的紀錄，送出後面板顯示「這一天已經不需要回覆，請重新整理」。
  - 舊畫面補登：橫幅還在時塞入那天的紀錄，按 `absent-fix` 填重疊時間送出，面板顯示重疊說明，資料庫沒有新申請。
  - 多筆與手機：375×812，橫幅只展開一筆並有「還有 N 筆」；沒有橫向捲軸；兩顆按鈕高至少 44px；［上班打卡］可以點，且點了不會跳出補登面板。
- [ ] **Step 5:** tsc、build、`punch-fix-*` 與 `absent-day` spec，預期全過。
- [ ] **Step 6: Commit** `feat(attendance): 員工端提醒整天沒打卡`

---

### Task 4: 主管端清單

**Files:**
- Create: `components/attendance/AbsentDaysPanel.tsx`
- Modify: `components/attendance/attendanceModel.ts`、`components/attendance/TodayBoard.tsx`
- Test: `backend/tests/attendance-model.test.js`、`tests/e2e-leave/tests/absent-day.spec.ts`

**Interfaces:**
- Consumes: `/today` 的 `absentDays?`（Task 2）、`ABSENCE_REPLY_LABEL`、`seedAbsentWorld`（Task 3）。
- Produces（`attendanceModel.ts`）：`interface AbsentDay`；`TodayResponse.absentDays?: AbsentDay[]`；`absentBannerTitle(list) => string | null`；`absentStatusText(day) => string`。`AbsentDaysPanel` 的 props 是 `{ days: AbsentDay[]; getDeptName: (id: string) => string }`，自己定義預覽筆數 5。

**畫面：** 放在「待補登」橫幅下方，預設收合成單行，樣式沿用；測試編號 `att-absent-banner`、`att-absent-title`、`att-absent-toggle`、`att-absent-<userId>-<date>`。
- 標題：`WAITING`＋`REJECTED` 為 N、`NOT_MISSED` 為 M。兩者都有：「N 筆整天沒打卡，等員工處理；M 筆員工回報非漏打（近 14 天）」。只有 N：「N 筆整天沒打卡，等員工處理（近 14 天）」。只有 M：「M 筆員工回報非漏打（近 14 天）」。都是 0（含只有 `REQUESTED`，它已在「等你確認」計數）回 `null`，整塊不顯示。
- 列：姓名、部門、日期、狀態，日期新的在前。`WAITING`「等員工回覆（已 N 天）」、`REJECTED`「補登已退回，等員工重送」、`REQUESTED`「已申請補登」、`NOT_MISSED`「員工回報：那天請假」；`OTHER` 寫「員工回報：其他（原因）」，長文字換行不截斷。
- 超過 5 筆用「顯示全部 N 筆」。不放按鈕；要代補用既有的直接補登。
- `absentDays` 缺欄位或為空：不顯示。

- [ ] **Step 1: 寫失敗測試**：`absentBannerTitle` 的空清單、只有 `REQUESTED`、只有 N（含一筆 `REJECTED`）、只有 M、兩者都有，共五條；`absentStatusText` 的四種狀態與 `OTHER` 原因。斷言完整字串。執行確認失敗，實作後通過。
- [ ] **Step 2: 實作面板並接上 `TodayBoard`。**
- [ ] **Step 3: e2e**（用自己部門的主管帳號斷言筆數，不用老闆，避免其他測試的殘留資料）：看到等回覆的筆數；員工回覆後重新整理，標題與列文字改變；另一部門主管看不到；375×812 沒有橫向捲軸、展開鈕高至少 44px。
- [ ] **Step 4:** 全部 jest、tsc、build、`absent-day`、`attendance-*`、`punch-fix-*` spec，預期全過。
- [ ] **Step 5: Commit** `feat(attendance): 主管端看得到整天沒打卡與員工回報`

---

### Task 5: 整體驗證與上線說明

**Files:** Modify: `docs/2026-12-15-補登打卡-上線說明.md`

- [ ] **Step 1:** 乾淨測試庫跑全部 jest、tsc、build、完整 e2e。
- [ ] **Step 2: 升級／退回實測**，兩種起點：`master` 的舊庫、已跑過第一期 migration 的庫。各做新版 → 送一筆回覆 → 舊版（`master`）→ 新版；三張新表都在、回覆還在、打卡紀錄逐欄不變。
- [ ] **Step 3: 更新上線說明**，包含：
  - 兩期一次上線的完整範圍；三張新表、兩支 migration；「第一期不會提醒整天沒打卡」改成現在的條件。
  - **上線前先準備：** 各部門上班時間；當月與上月已核准的排休表；外勤等不用打卡的人先標「不列入出勤」。缺前兩項的人不會被提醒。
  - **上線前預覽：** 部署前用當天的備份副本跑預覽腳本，看會問幾個人、幾天，給老闆決定照 14 天或設起算日。取用正式站備份要老闆先同意。
  - **關閉方法：** 在 `.env.deploy` 設 `ABSENT_REMINDER=off` 再重跑部署腳本；會重建容器，需要幾分鐘，也算一次部署。
  - 休息日保險的規則與代價；第一天最多一次出現 14 天份；回報是員工自述，不會產生假單，也不進請假統計；主管要追問就當面處理。
  - 員工與主管的試用清單各加對應項目。
- [ ] **Step 4: Commit** `docs(attendance): 補登第二期上線說明`

## 已知缺口（請評審表態）

- 沒有核准排休表或部門沒設上班時間的人不會被提醒（設計定案）。
- 回看時用「目前」的部門與上班時間判斷，調動後 14 天內的舊日期可能判斷不同。
- 「不是漏打」沒有復原鈕；誤按後仍可用「補登打卡」申請，申請狀態優先顯示。
- 回報請假不會產生假單；系統不收過去日期的假單，這次不改。
- 部門只有一兩人上班的假日，且全公司到班超過兩成時，其他人仍會被問一次。
- 前一晚很晚才打卡（與隔天上班時間相差不到 12 小時）的人，隔天整天沒打卡不會被問。
- 全公司應到不足 3 人時，休息日保險不會啟動。
- 兩成是固定門檻。同一天的結果可能改變：夜班滿 12 小時後才計入，主管補登也會讓實到人數增加，原本不問的日子可能開始問。
- `/fixes/mine` 每次都讀全公司 16 天的資料。目前每台 2 到 15 人，不加快取。
