# 整天沒打卡的主動提醒（補登第二期）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 員工過完一天卻整天沒有打卡紀錄時，打卡卡片的橫幅會主動問他；他可以補登，或回報「不是漏打」並選原因，主管在今日總覽看得到。

**Architecture:** 「哪些天算整天沒打卡」只有一份定義，是 `attendance-calc.js` 的純函式 `findAbsentDays`。員工端 `GET /fixes/mine` 與主管端 `GET /today` 都透過 `punch-fix-store.js` 的 `listAbsentDays` 取得，兩邊不會算出不同結果。補登沿用第一期的整天申請；新增的寫入只有「不是漏打」的回覆，存在新表，不碰打卡紀錄。

**Tech Stack:** 與第一期相同，不新增套件。

**Spec:** `docs/superpowers/specs/2026-12-15-punch-fix-requests-design.md` 第 10 節（2026-12-15 依程式現況修訂）

**分支：** 接在 `feat/punch-fix-requests` 上。第一期還沒部署，老闆決定兩期一次上線，所以新表併進第一期的同一個 migration。

## Global Constraints

- 沿用第一期計畫 `2026-12-15-punch-fix-requests.md` 的 Global Constraints：同步寫入、交易內不得 `await`、建表在交易外、時間只用 `attendance-calc.js`（UTC+8）、繁體中文、不用 emoji、不只靠顏色、觸控至少 44px、375px 可操作、不 push、不部署、每個 Task 結束都 commit。
- 回看 14 天（`BANNER_WINDOW_DAYS`），不含今天。
- 只用橫幅，不彈窗，不推播。
- 資料不足就不問：寧可漏提醒，不可誤報。
- 新功能的查詢失敗時，`/fixes/mine` 的既有欄位、`/today` 的既有欄位、打卡都必須照常。
- 不改 `attendance_records`、假單、排休表。

## Review Focus

1. 夜班 20:00 上班、隔天早上下班：連續兩晚的第二晚沒打卡要問；前一晚的下班時間落在當天，不能當成當天有打卡。→ Task 1
2. 00:00 上班的部門，前一天 23:55 打卡：不能說他當天沒打卡。→ Task 1
3. 員工按「不是漏打」的同時，主管剛好替他直接補登：回 409 並重新整理，不留下矛盾的回覆。→ Task 1
4. 員工看著舊畫面，對已經不在清單的那天按「補登」：面板照常開啟，由既有的重疊檢查擋下。→ Task 2
5. 第一天上線時一個人可能有十幾天要回覆：橫幅只展開一筆，其餘收在「還有 N 筆」，不會把打卡按鈕推出畫面。→ Task 2

## 檔案結構

| 檔案 | 責任 |
|---|---|
| `backend/dist/utils/attendance-calc.js`（改） | 純函式 `findAbsentDays` |
| `backend/dist/utils/attendance-schema.js`、第一期 migration（改） | 新表 `attendance_absence_replies` |
| `backend/dist/utils/punch-fix-store.js`（改） | `listAbsentDays`、`replyAbsence`；`listMine` 加 `absent` |
| `backend/dist/routes/punch-fixes.js`、`routes/attendance.js`（改） | 回覆 API；`/today` 加 `absentDays` |
| `components/attendance/{punchFixModel.ts,usePunchFixes.ts,PunchFixBanner.tsx,PunchFixSheet.tsx}`、`services/api.ts`（改） | 員工端 |
| `components/attendance/AbsentReplySheet.tsx`（新） | 選「不是漏打」原因的面板 |
| `components/attendance/{AbsentDaysPanel.tsx（新）,TodayBoard.tsx,attendanceModel.ts}` | 主管端 |

---

### Task 1: 後端規則、資料表與 API

**Files:**
- Modify: `backend/dist/utils/attendance-calc.js`、`attendance-schema.js`、`punch-fix-store.js`、`backend/migrations/20261215000000_create_attendance_fix_requests.js`、`backend/dist/routes/punch-fixes.js`、`backend/dist/routes/attendance.js`（`GET /today`）
- Test: `backend/tests/absent-days.test.js`（新）、`backend/tests/punch-fix-store.test.js`（migration 段補新表）

**Interfaces:**
- Consumes: 第一期的 `ensureTables`、`runTx`、`getRawDb`、`audit`、`fail`、`attendanceStore.getShiftRules`。
- Produces:
  - `calc.findAbsentDays({ users, records, requests, leaves, schedules, rules, nowMs, windowDays }) => [{ userId, date }]`，日期舊的在前。純函式，不查資料庫。
  - `store.listAbsentDays(db, { userIds, nowMs }) => [{ userId, date, status, reply }]`。`status`：`'WAITING' | 'REQUESTED' | 'REJECTED' | 'NOT_MISSED'`；`reply`：回覆代碼，沒有為 `null`。
  - `store.replyAbsence(db, { actor, date, reply, nowMs }) => { ok:true, date, reply } | { ok:false, status, error }`。
  - `store.listMine` 多回 `absent: string[]`，只含 `WAITING` 的日期。
  - `POST /api/attendance/fixes/absent-reply`，body `{ date, reply }`；放在 `/:id` 路由之前。
  - `GET /today` 多回 `absentDays: [{ userId, name, department, date, daysAgo, status, reply }]`；查詢失敗時整欄省略。

**規則（`findAbsentDays`）：** 對每個人、每個日期 D（今天的前 14 天到昨天），以下全部成立才算：

1. `is_active` 不是 0、`exclude_from_attendance` 不是 1。
2. D 晚於帳號建立日。`created_at` 沒有時區標記時是 SQLite 的 UTC 時間，要先補 `Z` 再取台灣日期，不能直接用 `parseStored`（它會當成台灣時間）。`created_at` 是空值視為舊帳號，通過；有值但解析不出來，不問。
3. 部門有上班時間規則且格式正確。令 S＝D 當天的上班時間。
4. 現在已晚於或等於 S＋12 小時（夜班不會一過午夜就被問）。
5. D 所屬年月有 `APPROVED` 的排休列，`selected_days` 是可解析的陣列，且不含 D 的日。空陣列 `[]` 是有效的排休表；壞掉的 JSON 視為沒有排休表，不問。注意 `parseSelectedDays` 對兩者都回 `[]`，要另外判斷。
6. 沒有涵蓋 D 的 `APPROVED`、`PENDING`、`CONFLICT` 假單（含半天）。
7. 沒有屬於 D 的打卡紀錄。「屬於」＝`recordDay(rec) === D`，或上班時間與 S 相差小於 12 小時。只看上班時間，不看下班時間。
8. 同樣的「屬於」判斷套用到整天補登申請；`PENDING`、`REJECTED` 的申請不從清單移除，由 `listAbsentDays` 標成 `REQUESTED`、`REJECTED`，所以第 7 點只用打卡紀錄。`WITHDRAWN` 忽略，會再問。

`listAbsentDays` 狀態優先順序：`REQUESTED` > `REJECTED` > `NOT_MISSED` > `WAITING`。查詢範圍：打卡紀錄與申請取視窗前後各多 1 天，排休取視窗跨到的年月，每種資料一次查完，不逐人查。

`replyAbsence`：`reply` 只收 `LEAVE`（那天請假）、`OFF`（那天沒有班）、`OTHER`（其他），其他值 400「請選擇原因」；日期格式錯 400「日期不正確」。交易內重算本人的清單：該日狀態是 `WAITING` 才寫入；已是 `NOT_MISSED` 直接回成功並保留原本的回覆；其他情況 409「這一天已經不需要回覆，請重新整理」。寫稽核 `ATTENDANCE_ABSENCE_REPLY`，內容為日期與回覆。只能回覆自己的。

新表（加進 `FIX_REQUESTS_STATEMENTS`，migration 的 `down` 一併刪除）：

```sql
CREATE TABLE IF NOT EXISTS attendance_absence_replies (
  user_id TEXT NOT NULL,
  date TEXT NOT NULL,
  reply TEXT NOT NULL CHECK (reply IN ('LEAVE', 'OFF', 'OTHER')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, date)
)
```

- [ ] **Step 1: 寫 `findAbsentDays` 的失敗測試**（現在固定為 2026-12-15 10:00 台灣時間；預設情境：09:00 上班、12 月已核准排休 `[]`、帳號 11 月建立、沒有紀錄）

```js
test('基本情況：回看 14 天、不含今天、舊的在前', () => {
  expect(datesOf({})).toEqual(range('2026-12-01', '2026-12-14'));
});
test.each([
  ['沒有上班時間規則', { rules: {} }],
  ['沒有已核准的排休表', { schedules: [] }],
  ['排休表待審', { schedules: [sched('[]', 'PENDING')] }],
  ['排休表內容壞掉', { schedules: [sched('{bad')] }],
  ['不列入出勤', { user: { exclude_from_attendance: 1 } }],
  ['帳號停用', { user: { is_active: 0 } }],
])('%s：完全不問', (_, o) => expect(datesOf(o)).toEqual([]));
test('帳號建立日當天不問，隔天開始問（無時區的 created_at 是 UTC）', () => {
  // UTC 12/09 17:00 ＝ 台灣 12/10 01:00
  expect(datesOf({ user: { created_at: '2026-12-09 17:00:00' } })[0]).toBe('2026-12-11');
});
test.each(['APPROVED', 'PENDING', 'CONFLICT'])('%s 的半天假也不問', (status) => {
  expect(datesOf({ leaves: [leave('2026-12-14', '2026-12-14', status, 'AM')] })).not.toContain('2026-12-14');
});
test.each(['REJECTED', 'CANCELLED'])('%s 的假單不算', (status) => {
  expect(datesOf({ leaves: [leave('2026-12-14', '2026-12-14', status)] })).toContain('2026-12-14');
});
test('排休日不問', () => expect(datesOf({ schedules: [sched('[14]')] })).not.toContain('2026-12-14'));
test('夜班：前一晚的班不算今天有打卡', () => {
  const r = datesOf({ start: '20:00', records: [rec('2026-12-12', '20:00', '2026-12-13', '08:00')] });
  expect(r).not.toContain('2026-12-12');
  expect(r).toContain('2026-12-13');
});
test('夜班：上班時間過 12 小時後才問', () => {
  expect(datesOf({ start: '20:00', now: '2026-12-15T07:59:00+08:00' })).not.toContain('2026-12-14');
  expect(datesOf({ start: '20:00', now: '2026-12-15T08:00:00+08:00' })).toContain('2026-12-14');
});
test('00:00 上班、前一天 23:55 打卡：當天不問', () => {
  expect(datesOf({ start: '00:00', records: [rec('2026-12-13', '23:55', '2026-12-14', '08:00')] })).not.toContain('2026-12-14');
});
test('當天只有漏下班卡的紀錄：不問（走第一期流程）', () => {
  expect(datesOf({ records: [rec('2026-12-14', '09:00', null)] })).not.toContain('2026-12-14');
});
```

跨月情境另寫一條：現在是 2026-12-05，11 月沒有核准排休表、12 月有，只回 12/01–12/04。

- [ ] **Step 2: 執行** `cd backend && npx jest absent-days`，預期失敗：`calc.findAbsentDays is not a function`。
- [ ] **Step 3: 實作 `findAbsentDays`**，執行同一指令，預期通過。
- [ ] **Step 4: 寫資料表、store 與 API 的失敗測試**（同檔，用 `createTestApp`；測試名稱即斷言內容）
  - `送出整天申請後變 REQUESTED，mine.absent 不再含那天；撤回後回到 WAITING`
  - `申請被退回是 REJECTED，mine.absent 不含那天（橫幅已顯示退回）`
  - `回覆後 status 為 NOT_MISSED、reply 為 LEAVE，attendance_records 筆數不變，system_logs 有 ATTENDANCE_ABSENCE_REPLY`
  - `重複回覆回 200，並保留第一次的 reply`
  - `回覆後仍可送出整天申請，狀態變 REQUESTED`
  - `主管先直接補登那天，再回覆 → 409，不寫入`
  - `回覆清單以外的日期（今天、15 天前、排休日）→ 409`
  - `reply 不合法或沒給 → 400「請選擇原因」；日期 2026-02-30 → 400「日期不正確」`
  - `GET /today：主管只看到同部門；經理、老闆看到全部；帶 ?department= 只回該部門；員工 403`
  - `DROP TABLE attendance_absence_replies 後讓 ensureTables 失敗：/today 仍 200 且沒有 absentDays 欄位、/fixes/mine 仍 200 且 missing 與 requests 照常`
  - `migration up 兩次不出錯，且三張表都在`
- [ ] **Step 5: 執行**，預期新增測試失敗。
- [ ] **Step 6: 實作資料表、`listAbsentDays`、`replyAbsence`、`listMine.absent`、兩個路由**。`listMine` 與 `/today` 取清單各自包 `try/catch`：失敗只 `console.error`，`absent` 回 `[]`，`/today` 省略欄位。`listMine` 對不列入出勤的人沿用既有判斷，`absent` 為 `[]`。
- [ ] **Step 7: 執行** `cd backend && npx jest`，預期全過（既有 1307 條加新增）。
- [ ] **Step 8: Commit** `feat(attendance): 整天沒打卡的判定與回覆 API`

---

### Task 2: 員工端橫幅

**Files:**
- Modify: `components/attendance/punchFixModel.ts`、`usePunchFixes.ts`、`PunchFixBanner.tsx`、`PunchFixSheet.tsx`、`services/api.ts`
- Create: `components/attendance/AbsentReplySheet.tsx`
- Test: `backend/tests/punch-fix-model.test.js`、`tests/e2e-leave/tests/absent-day.spec.ts`（新）

**Interfaces:**
- Consumes: `GET /fixes/mine` 的 `absent`；`POST /fixes/absent-reply`。
- Produces:
  - `MyFixes.absent: string[]`。`api.ts` 與 `usePunchFixes` 兩處整理資料時都要帶上，缺欄位時為 `[]`。
  - `BannerKind` 加 `'absent'`；`BannerItem` 加 `date?: string`，`key` 為 `absent:<日期>`。
  - `PunchFixTarget` 的 `{ mode: 'day'; date?: string }`。
  - `type AbsenceReply = 'LEAVE' | 'OFF' | 'OTHER'` 與 `ABSENCE_REPLY_LABEL`：`那天請假`、`那天沒有班`、`其他`。
  - `api.attendance.fixes.absentReply(date, reply): Promise<void>`。

**畫面：**
- 橫幅順序：已退回 → 漏下班卡 → 整天沒打卡（舊的在前）→ 等確認 → 結果。琥珀色，與漏下班卡同一組色。
- 文字：「12/14（一）沒有打卡紀錄」；下方小字「忘了打卡請補登；那天請假或沒有班，請按「不是漏打」告訴主管」。
- 兩顆並排按鈕：`補登`（`data-testid="absent-fix"`）、`不是漏打`（`data-testid="absent-not-missed"`）。
- `補登` 開既有補登面板並先選好日期：昨天用「昨天」，更早用「其他日期」填入該日。上下班時間仍然空白。員工可以改日期。
- `不是漏打` 開 `AbsentReplySheet`（沿用 `BottomSheet`）：標題「12/14（一）不是漏打」、說明「主管會看到你的回覆，送出後不再提醒這一天。這不會建立假單。」、三個選項、`送出`。沒選不能送出。送出走 `withSlowGuard`，期間按鈕停用；成功顯示「已告訴主管」並重抓；失敗在面板內顯示訊息，409 另外重抓資料。

- [ ] **Step 1: 寫 `bannerItems` 的失敗測試**

```js
test('整天沒打卡排在漏下班卡之後、等確認之前，舊的在前', () => {
  const m = mine({ missing: [miss('r1')], requests: [req('q1', 'PENDING')], absent: ['2026-12-14', '2026-12-10'] });
  expect(bannerItems(m).map((b) => b.key)).toEqual(['r1', 'absent:2026-12-10', 'absent:2026-12-14', 'q1']);
});
test('舊版後端沒有 absent 欄位：不出錯，也不多項目', () => {
  const m = mine({});
  delete m.absent;
  expect(bannerItems(m)).toEqual([]);
});
```

- [ ] **Step 2: 執行** `cd backend && npx jest punch-fix-model`，預期失敗；實作 model、hook、api 後通過。
- [ ] **Step 3: 實作橫幅、面板預選日期、`AbsentReplySheet`。**
- [ ] **Step 4: 寫並執行 e2e**（`absent-day.spec.ts`；前置：部門上班時間 `setShiftRuleApi`、`insertSchedule` 當月與上月核准空排休、帳號建立日改為 40 天前；建立資料只動測試庫）
  - 補登：按 `absent-fix`，日期已選好、時間空白，填 09:00–18:00 送出，橫幅變「等主管確認」，那天不再出現在 `mine.absent`。
  - 回覆：按 `absent-not-missed`，未選時送出鈕停用；選「那天請假」送出後該日消失，重新整理仍不出現。
  - 多天：橫幅只展開一筆，顯示「還有 N 筆」；375px 下不需捲動就看得到［上班打卡］，沒有橫向捲軸，按鈕高至少 44px。
  - 舊畫面：開著面板時資料庫已補上那天的紀錄，送出回覆顯示「這一天已經不需要回覆，請重新整理」。
- [ ] **Step 5:** 跑 `npx tsc --noEmit`（仍 15 個）、`npm run build`、三個 `punch-fix-*` spec 與本檔，預期全過。
- [ ] **Step 6: Commit** `feat(attendance): 員工端提醒整天沒打卡`

---

### Task 3: 主管端清單

**Files:**
- Create: `components/attendance/AbsentDaysPanel.tsx`
- Modify: `components/attendance/TodayBoard.tsx`、`components/attendance/attendanceModel.ts`
- Test: `backend/tests/attendance-model.test.js`、`tests/e2e-leave/tests/absent-day.spec.ts`

**Interfaces:**
- Consumes: `/today` 的 `absentDays?`（Task 1）、`ABSENCE_REPLY_LABEL`（Task 2）。
- Produces: `TodayResponse.absentDays?: AbsentDay[]`；`absentSummary(list) => { waiting, requested, notMissed }`，`REJECTED` 併入 `waiting`；`absentStatusText(day) => string`。

**畫面：** 放在「待補登」橫幅下方，同樣預設收合成單行，樣式沿用，測試編號 `att-absent-banner`、`att-absent-toggle`、`att-absent-<userId>-<date>`。
- 標題：「N 筆整天沒打卡，等員工處理（近 14 天）」；有回報時加「，M 筆員工回報非漏打」。只有回報時寫「M 筆員工回報非漏打（近 14 天）」。`REQUESTED` 已經在「等你確認」計數，不算進標題；清單只有 `REQUESTED` 時整塊不顯示。
- 展開後每列：姓名、部門、日期、狀態。文字：`WAITING`「等員工回覆（已 N 天）」、`REJECTED`「補登已退回，等員工重送」、`REQUESTED`「已申請補登」、`NOT_MISSED`「員工回報非漏打：那天請假」。新的日期在前；超過 `BANNER_PREVIEW` 筆用「顯示全部」。
- 這裡不放按鈕；要代補用既有的直接補登。
- `absentDays` 缺欄位或為空：整塊不顯示。

- [ ] **Step 1: 寫 `absentSummary`、`absentStatusText` 的失敗測試**，四種狀態各一條，加上 `daysAgo: 1` 寫「已 1 天」；執行確認失敗，實作後通過。
- [ ] **Step 2: 實作面板並接上 `TodayBoard`。**
- [ ] **Step 3: e2e：** 主管看到等回覆的一筆；員工回覆「那天請假」後重新整理，標題與列文字改變；另一部門主管看不到；375px 沒有橫向捲軸。
- [ ] **Step 4:** 跑全部 jest、tsc、build、`absent-day`、`attendance*`、`punch-fix-*` spec，預期全過。
- [ ] **Step 5: Commit** `feat(attendance): 主管端看得到整天沒打卡與員工回報`

---

### Task 4: 整體驗證與上線說明

**Files:** Modify: `docs/2026-12-15-補登打卡-上線說明.md`

- [ ] **Step 1:** 乾淨測試庫跑全部 jest、tsc、build、完整 e2e。出勤 e2e 不在台灣時間 23:30–00:15 跑。
- [ ] **Step 2:** 重做升級／退回／再升回實測：`master` 舊庫 → 新版 → 舊版 → 新版；三張表都在、打卡紀錄逐欄不變。
- [ ] **Step 3:** 更新上線說明：一次上線的完整範圍；「第一期不會提醒整天沒打卡」改成現在的條件；新增**上線前必須先設好**的兩件事：各部門上班時間、當月已核准的排休表，缺一項那個人就不會被提醒；上線第一天可能一次出現最多 14 天份；表格數改成三張；員工與主管的試用清單各加對應項目。
- [ ] **Step 4: Commit** `docs(attendance): 補登第二期上線說明`

## 已知缺口（請評審表態）

- 沒有排休表或部門沒設上班時間的人不會被提醒，這是設計定案。
- 回看期間用「目前」的部門與上班時間判斷，調部門或改時間後，舊日期可能判斷不同。
- 「不是漏打」沒有復原鈕；誤按後仍可用「補登打卡」申請。
- 員工回報請假不會產生假單；系統不收過去日期的假單，這次不改。
