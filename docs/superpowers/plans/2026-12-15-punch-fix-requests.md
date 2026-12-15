# 補登打卡（員工申請、主管確認）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 員工會知道自己漏打下班卡並自行申請補登，主管在既有收件匣確認後才寫進打卡紀錄；並先堵住經理可處理自己打卡的漏洞。

**Architecture:** 申請存獨立的表，所有寫入集中在新的同步模組 `punch-fix-store.js`，打卡紀錄的補登寫入收斂成 `attendance-store.js` 內兩個吃毫秒的函式，主管直接補登、確認申請、老闆自己補登都走同一條路，並在同一個 better-sqlite3 交易內結案相關申請。前端把可測的判斷放進純函式檔 `punchFixModel.ts`，員工端掛在既有打卡卡片，主管端掛在既有「待我審核」。

**Tech Stack:** Express（手寫 JS，`backend/dist` 就是原始碼）、better-sqlite3、knex migration、React + TypeScript + Tailwind、jest、Playwright。不新增任何套件。

**Spec:** `docs/superpowers/specs/2026-12-15-punch-fix-requests-design.md`

**範圍：** Task 1 是獨立的前置修正（自己一條分支、可單獨上線）。Task 2–8 是第一期。第二期（整天沒打卡主動提醒）不在本計畫。

## Global Constraints

- 出勤寫入一律用 `attendanceStore.getRawDb(db).prepare(sql).run()` 同步寫法；禁止 `dbCall('run')`、`db.run` 寫入。
- 時間一律 UTC+8，只用 `attendance-calc.js` 的函式；不得用 `getHours`、`toLocale*`。
- 一班上限 16 小時（`MAX_SHIFT_MINUTES`，不改）；漏下班卡定義只用 `calc.isPendingFix`（超過 13 小時，剛好 13 小時不算）。
- 回看：橫幅 14 天；員工可申請 31 天內；主動跳出最多 2 次；橘色提醒 690 分鐘；黃標超過 840 分鐘；積單超過 3 天。
- 下班時間欄一律空白，不得代填或給預設。唯一例外：員工自己點「用剛才按下班的時間」按鈕（Task 6）。
- 申請未確認前，`attendance_records` 不得有任何變動。
- 面向使用者的文字用繁體中文、不用 emoji、不只靠顏色表達；觸控目標至少 44px；375px 可操作。
- 推播只送申請編號與狀態。
- 交易函式必須同步，檢查與寫入之間不得有 `await`；建表（DDL）只能在交易外執行。整個後端只有一條 better-sqlite3 連線（`database-v2.js:87`），所以同步交易不會交錯，也不會有 SQLITE_BUSY。
- 比對時間一律先 `calc.parseStored` 轉毫秒，不比字串（舊資料有無時區格式）。
- 不 push、不部署。每個 Task 結束都要 commit。
- 測試指令：後端 `cd backend && npx jest <檔名>`；型別 `npx tsc --noEmit`（既有 15 個錯誤，不得增加）；`npm run build`。

## Review Focus

1. 員工送出後 13 小時仍開著的舊分頁再按一次送出：應回「已經送出過了」，不多一筆。→ Task 2
2. 兩位主管先後處理同一張（單一行程同步執行，「同時」等於一前一後）：後到的用舊版本號確認或退回都被擋，當天工時合計只有一班。→ Task 3
3. 上班 08:30:45 打卡、補昨天下班填 08:30：同一分鐘不算重疊。→ Task 2
4. 員工送出後被停用或被刪除：主管清單不出錯；停用的仍可處理，已刪除的不列出。→ Task 4
5. `fixes/mine` 讀取失敗（斷線、伺服器舊版）：打卡功能照常，橫幅不顯示，不跳錯誤。→ Task 6

## 檔案結構

| 檔案 | 責任 |
|---|---|
| `backend/dist/utils/attendance-schema.js`（改） | 加兩張表與索引的建表語句常數 |
| `backend/migrations/20261215000000_create_attendance_fix_requests.js`（新） | 建表 |
| `backend/dist/utils/punch-fix-store.js`（新） | 申請的所有讀寫與規則，同步函式 |
| `backend/dist/routes/punch-fixes.js`（新） | HTTP 層與推播，不含規則 |
| `backend/dist/utils/attendance-store.js`（改） | 權限修正；共用寫入函式；寫入後結案申請 |
| `backend/dist/routes/attendance.js`（改） | 掛子路由、入口權限一致、`/today` 加欄位 |
| `components/attendance/punchFixModel.ts`（新） | 型別與純函式，零 React |
| `components/attendance/usePunchFixes.ts`（新） | 員工端資料讀取 |
| `components/attendance/PunchFixSheet.tsx`（新） | 補登面板（漏下班／其他天共用） |
| `components/attendance/PunchFixBanner.tsx`（新） | 打卡卡片上方橫幅 |
| `components/attendance/PunchFixReviewCard.tsx`（新） | 主管卡片與退回面板 |
| `components/attendance/PunchStatusChip.tsx`（新） | 補登五種狀態的中文標籤 |
| `AttendanceWidget.tsx`、`TodayBoard.tsx`、`ReviewInboxTab.tsx`、`LeavePage.tsx`、`DepartmentDataView.tsx`、`App.tsx`、`services/api.ts`（改） | 接線 |

---

### Task 1: 經理只能處理一般員工與主管的打卡（獨立分支 `fix/manager-attendance-scope`，自 `master` 分出）

**Files:**
- Modify: `backend/dist/utils/attendance-store.js`（`checkManagePermission`）
- Modify: `backend/dist/routes/attendance.js`（`POST /manual`、`PUT /manual/:id`、`DELETE /:id`）
- Modify: `components/attendance/attendanceModel.ts`（`manualCandidates`）、`components/attendance/AttendanceSection.tsx:45`（`blockedUserId`）。這些檔案在 `master` 與 `feat/datacenter-upgrade` 上內容相同（2026-12-15 已比對），合併不會衝突。
- Test: `backend/tests/attendance-resolve.test.js`、`backend/tests/attendance-model.test.js`

**Interfaces:**
- Produces: `checkManagePermission(actor, target) => { ok: true } | { ok: false, status, error }`，簽名不變。

規則：BOSS 一律可。MANAGER：`target.id === actor.id` → 403「不能處理自己的打卡紀錄」；`target.role` 是 `MANAGER` 或 `BOSS` → 403「請由老闆處理」；其餘可；`target` 查不到（帳號已刪）仍可，維持現況。SUPERVISOR 與其他角色不變。

- [ ] **Step 1: 寫失敗測試**（`describe('經理的處理範圍')`，建 `mgr2`）

```js
test.each([
  ['自己', () => U.mgr, '不能處理自己的打卡紀錄'],
  ['另一位經理', () => U.mgr2, '請由老闆處理'],
  ['老闆', () => U.boss, '請由老闆處理'],
])('經理對%s：四個入口都回 403 且資料不變', async (_n, who, msg) => {
  // 各建一筆待補登與一筆 is_manual=1 的完整紀錄，依序打
  // POST /:id/resolve、POST /manual、PUT /manual/:id、DELETE /:id
  // 每個：status 403、body.error === msg、rec(id) 與操作前完全相同
});
test('經理仍可處理一般員工與主管', /* empA、supA 的 resolve 皆 200 */);
test('老闆可處理自己與經理', /* 皆 200 */);
test('經理可刪除已刪帳號者留下的紀錄', /* 200 */);
test('AI 補登 createManual：經理補自己 → success false「不能處理自己的打卡紀錄」');
// attendance-model.test.js
test('manualCandidates：MANAGER 看不到自己、其他經理、老闆');
test('blockedUserIdFor：SUPERVISOR、MANAGER 回自己的 id；BOSS、EMPLOYEE 回 undefined');
```

- [ ] **Step 2: 執行確認失敗**：`cd backend && npx jest attendance-resolve attendance-model` → 新測試 FAIL
- [ ] **Step 3: 實作**：規則只寫在 `checkManagePermission`。三個路由刪掉各自的角色細則，改成對所有角色呼叫它；`POST /manual` 先確認用戶存在（404 不變）再檢查權限。`manualCandidates` 的 MANAGER 分支改成 `u.role !== 'BOSS' && u.role !== 'MANAGER'`。`blockedUserId` 改成 SUPERVISOR 與 MANAGER 都給自己的 id，並抽成 `attendanceModel.ts` 的 `blockedUserIdFor(user): string | undefined` 來測。`/today` 與 `/days` 的 `canManage` 已由 `checkManagePermission` 算出，不用改。
- [ ] **Step 4: 全部後端測試通過**：`cd backend && npx jest`。既有測試逐一檢查 `attendance-characterization.test.js` 308、632、812、826 行、`attendance-ai.test.js` 216 行、`attendance-model.test.js` 830 行附近：只有「經理處理自己、其他經理、老闆」與 SUPERVISOR 舊錯誤文字這兩類斷言可以改，改了哪幾條寫進 commit 說明；其他測試變紅代表改錯了。再跑既有出勤 e2e。
- [ ] **Step 5: Commit** `fix(attendance): 經理不能處理自己、其他經理與老闆的打卡`；這條分支到此可單獨驗收與上線。切回 `feat/punch-fix-requests` 並 merge。

---

### Task 2: 申請的資料表與員工端規則

**Files:**
- Modify: `backend/dist/utils/attendance-schema.js`
- Create: `backend/migrations/20261215000000_create_attendance_fix_requests.js`、`backend/dist/utils/punch-fix-store.js`
- Test: `backend/tests/punch-fix-store.test.js`

**Interfaces:**
- Consumes: `attendance-store`（`getRawDb`、`audit`、`validateTimes`、`snapshot`）、`attendance-calc`
- Produces（全部同步；失敗一律 `{ ok:false, status, error, code? }`）：
  - `ensureTables(db) => boolean`：在交易外建表；成功後用 WeakSet 記住該連線；失敗只 `console.error` 並回 false，下次再試
  - `submit(db, { actor, kind, recordId, date, clockIn, clockOut, clockOutDate, reason, nowMs }) => { ok:true, request }`
  - `edit(db, { actor, id, version, clockIn, clockOut, clockOutDate, reason, nowMs }) => { ok:true, request }`
  - `withdraw(db, { actor, id, version, nowMs }) => { ok:true, request }`
  - `markSeen(db, { actor, id, nowMs })`、`countPrompt(db, { actor, recordId, nowMs }) => { ok:true, count }`
  - `listMine(db, { actor, nowMs }) => { missing: MissingItem[], requests: PunchFix[] }`
  - `findOverlap(raw, { userId, inMs, outMs, excludeRecordId }) => record | null`

**資料表** `attendance_fix_requests`：`id` PK、`user_id`、`kind`（`CLOCK_OUT`｜`FULL_DAY`）、`record_id`、`date`、`orig_clock_in`、`clock_in`、`clock_out`（皆 UTC ISO）、`reason`、`status`（`PENDING`｜`APPROVED`｜`REJECTED`｜`WITHDRAWN`｜`SUPERSEDED`）、`version` INTEGER 預設 1、`created_at`、`updated_at`、`decided_by`、`decided_at`、`decision_note`、`result_record_id`、`self_handled` 預設 0、`seen_at`。
部分唯一索引：`(record_id) WHERE status='PENDING' AND kind='CLOCK_OUT'`；`(user_id, clock_in) WHERE status='PENDING' AND kind='FULL_DAY'`。
`attendance_fix_prompts`：`record_id` PK、`user_id`、`count`。
每個公開函式第一行先呼叫 `ensureTables`；回 false 時回 `{ ok:false, status:503, error:'補登申請暫時無法使用，請稍後再試' }`，`listMine` 則回空的 `missing` 與 `requests`。

**規則：**
- `CLOCK_OUT`：紀錄須是本人的、`isPendingFix` 為真、`date >= 今天-31`。`clockOutDate` 只能是當天或隔天，預設當天。上班時間解析不出來 → 400「上班時間損毀，請找老闆處理」。
- 對外的 `clockIn`／`clockOut` 是台灣時間 `HH:mm`，用 `calc.toStoredIso(日期, HH:mm)` 轉成 UTC ISO 存表。
- `CLOCK_OUT` 忽略傳入的 `clockIn`，一律用紀錄當下的上班時間寫入 `orig_clock_in` 與 `clock_in`；`submit` 重用列與 `edit` 都要重新取，否則老闆改過上班時間後會永遠無法確認。
- `FULL_DAY`：`今天-31 <= date <= 今天`（今天也可以，`validateTimes` 會擋未來時間）。該日有 `isPendingFix` 的本人紀錄 → 409、`code:'HAS_MISSING'`、附完整 `item: MissingItem`（15–31 天前的漏卡不在 `listMine` 裡，前端要靠它開面板）。
- `reason` 去空白後 1–200 字，空的 → 400「請填寫補登原因」。
- 時間檢查用 `validateTimes(inMs, outMs, nowMs, { tooLongMessage })`：新增選用參數，申請傳「一班最多 16 小時，請確認日期與時間」，沒傳時文字與現在相同。
- `findOverlap`：查本人 `date` 在前後 2 天內的全部紀錄，`parseStored` 解析不出上班時間的略過；時間先取到分鐘；已簽退＝`[in, out)`；進行中＝`[in, ∞)`；待補登＝單一時間點 `in`。重疊 → 400：撞到的班晚於申請的上班時間時寫「12/15 12:00 已有上班卡，下班時間請填 12:00 或更早」，否則寫「和 12/15 08:30 的班重疊，請確認時間」。送出與修改時也比對本人其他 `PENDING` 申請。
- 已有 `PENDING` → 409「這筆已經送出過了」。`CLOCK_OUT` 的同一 `record_id` 已有 `REJECTED`／`WITHDRAWN` 的列就重用該列（回 `PENDING`、`version+1`、清空處理欄位與 `seen_at`），稽核的 before 帶完整舊列（含退回理由與處理人）。`FULL_DAY` 的 `submit` 一律新增一列。
- `edit` 限本人、狀態 `PENDING` 或 `REJECTED`，之後為 `PENDING`、`version+1`。`withdraw` 限本人、同樣兩種狀態。`version` 不符或狀態不對 → 409「這筆已變更，請重新整理」。
- 稽核動作：`ATTENDANCE_FIX_SUBMIT`／`_EDIT`／`_WITHDRAW`，details 含 before、after。
- `listMine.missing`：本人 14 天內的 `isPendingFix` 紀錄，新到舊，`{ recordId, date, clockIn, promptCount, request }`（`request` 為該筆 `PENDING`／`REJECTED` 申請或 null）；`exclude_from_attendance=1` 回空陣列。`listMine.requests`：`PENDING`、`REJECTED`，加上 `seen_at` 為空且非 `self_handled` 的 `APPROVED`、`SUPERSEDED`。建表以外不得寫入資料庫。

- [ ] **Step 1: 寫失敗測試**

```js
test('migration 與 ensureTables 建出相同結構；重複執行不報錯');
test('送出漏下班卡：12/14 20:00 → 隔天 08:10，minutes 730、PENDING、打卡紀錄逐欄不變');
test('下班早於上班／晚於現在／超過 16 小時：400，各自文字');           // 16 小時整可以，16:01 不行
test('剛好 13 小時未簽退不能申請；13 小時又 1 毫秒可以');
test('別人的紀錄 404；32 天前 400；31 天前可以');
test('重複送出 409「這筆已經送出過了」，資料表仍一筆');              // Review Focus 1
test('重疊：今天 08:30:45 進行中，昨天下班填 08:30 可以、08:31 不行');  // Review Focus 3
test('重疊：另一筆待補登的佔位值不擋整段之外的時間');
test('重疊：前一天跨午夜仍進行中的班算得到；clock_in 損毀的列略過不拋錯；無時區的舊格式解析正確');
test('整天補登：夜班 20:00→隔天 08:00 可以，存成正確的 UTC；明天的日期 400');
test('今天 12:00 才上班：當天補 08:30–12:00 可以；補到 12:01 回「已有上班卡，下班時間請填 12:00 或更早」');
test('20 天前有漏卡：FULL_DAY 回 HAS_MISSING，item 含 clockIn，接著用它送 CLOCK_OUT 成功');
test('同日已有完整的一班，不重疊的第二班可以送');
test('退回後 edit：同一列、version 加 1、回 PENDING；version 不符 409');
test('撤回後重新 submit 重用同一列，稽核 before 含退回理由與處理人');
test.each(['edit', 'withdraw', 'markSeen', 'countPrompt'])('%s：非本人 404 且資料不變');
test('countPrompt 累加');
test('建表失敗（模擬 exec 拋錯）：submit 回 503、listMine 回空，不拋例外');
test('listMine：14 天內、不列入出勤回空、執行前後資料庫 total_changes 相同');
```

- [ ] **Step 2: 確認失敗** `npx jest punch-fix-store` → FAIL（找不到模組）
- [ ] **Step 3: 實作** schema 常數、migration（比照 `20261208000000_...`）、`punch-fix-store.js`。`submit`／`edit`／`withdraw` 的檢查與寫入包在同一個 `raw.transaction`；唯一索引衝突（`SQLITE_CONSTRAINT_UNIQUE`）轉成 409。
- [ ] **Step 4: 通過** `npx jest punch-fix-store`
- [ ] **Step 5: Commit** `feat(attendance): 補登申請資料表與員工端規則`

---

### Task 3: 共用寫入、確認、退回與自動結案

**Files:**
- Modify: `backend/dist/utils/attendance-store.js`、`backend/dist/utils/punch-fix-store.js`、`backend/dist/routes/attendance.js`（`PUT /manual/:id`、`PUT /:id`、`DELETE /:id`）
- Test: `backend/tests/punch-fix-decide.test.js`

**Interfaces:**
- Produces（`attendance-store`）：
  - `writeClockOut(raw, { rec, outMs, reason, actor, nowMs }) => { ok:true, row, before } | fail(409)`：`resolveMissing` 現有的 UPDATE、稽核，加上 `afterRecordWrite`
  - `insertShift(raw, { userId, date, inMs, outMs, reason, actor, nowMs }) => { ok:true, row }`：`insertManual` 現有的 INSERT、稽核，加上 `afterRecordWrite`
  - `resolveMissing`、`insertManual`、`createManual` 對外簽名、回傳與錯誤文字都不變，內部改為驗證後呼叫上面兩個
- Produces（`punch-fix-store`）：
  - `canReview(actor, owner) => boolean`：owner 存在、不是自己、`checkManagePermission(actor, owner).ok`
  - `approve(db, { actor, id, version, nowMs }) => { ok:true, request, record }`
  - `reject(db, { actor, id, version, reason, nowMs }) => { ok:true, request }`
  - `afterRecordWrite(raw, { recordId, userId, actor, nowMs }) => string[]`（被結案的申請 id）

**規則：**
- **`afterRecordWrite` 是唯一的結案入口**，與打卡紀錄的寫入在同一個 `raw.transaction`。呼叫點：`writeClockOut`、`insertShift`、`PUT /manual/:id`、`PUT /:id`、`DELETE /:id`。這三個路由的「寫入＋稽核＋結案」改成一個同步交易區塊。它做兩件事：
  1. 該紀錄已不存在，或 `calc.isPendingFix(row, nowMs)` 為否 → 對應的 `PENDING`、`REJECTED` 改 `SUPERSEDED`。
  2. 該紀錄已有完整上下班 → 該紀錄時段**完整涵蓋**（取到分鐘後 `上班 <= 申請上班` 且 `下班 >= 申請下班`）的同一員工 `PENDING`、`REJECTED` `FULL_DAY` 申請改 `SUPERSEDED`；只重疊一部分的不動，避免沒涵蓋到的工時消失。
- 呼叫端在開交易前先 `ensureTables`；回 false 時略過結案，其餘照常。既有打卡、補登、刪除不得因新表不存在而失敗。
- `approve` 在一個 `raw.transaction` 內。會把申請改成 `SUPERSEDED` 的兩條路（第 1、4 步）用 `return` 正常結束交易，讓狀態真的存下來；只有第 6 步寫入失敗才丟例外回復：
  1. 申請不存在 → 404。申請人帳號已刪除 → 申請改 `SUPERSEDED`，回 404「申請人帳號已不存在」。
  2. `canReview` 不通過 → 403「沒有權限處理這筆」。
  3. 狀態不是 `PENDING` 或 `version` 不符 → 409「這筆已變更，請重新整理」。
  4. `CLOCK_OUT`：紀錄已不存在或已不是 `isPendingFix` → 申請改 `SUPERSEDED`，回 409「這筆已由主管直接處理」（回滾到舊版再升級時留下的單也靠這條清掉）。上班時間與 `orig_clock_in` 換成毫秒後不同 → 409、`code:'CLOCK_IN_CHANGED'`「上班時間已被修改，請退回讓員工重送」，申請保持 `PENDING`。
  5. 重跑時間與重疊檢查，不通過就回該檢查的文字，申請保持 `PENDING`。
  6. 申請改 `APPROVED` → 呼叫 `writeClockOut` 或 `insertShift` → 存 `result_record_id` → 稽核 `ATTENDANCE_FIX_APPROVE`。寫入函式回 `ok:false` 時丟出哨兵物件（比照 `SELF_FLAG_ABORT`）讓整個交易回復。先改狀態再寫入，`afterRecordWrite` 才不會把自己結案。
- `manual_by` 是確認人，`manual_reason` 是員工填的原因。
- 老闆 `submit` 自己的申請：同一交易直接套用，`APPROVED`、`self_handled=1`、`decided_by` 為自己，稽核 `ATTENDANCE_FIX_SELF`。
- `reject`：理由去空白後 1–200 字必填；狀態與 `version` 檢查同上；稽核 `ATTENDANCE_FIX_REJECT`；不碰打卡紀錄。自動結案稽核 `ATTENDANCE_FIX_SUPERSEDE`。
- 既有 `audit()` 失敗時吞掉錯誤、不影響主流程；這點不變，所以處理人、時間、結果一定要存在申請表。
- 循環引用：`punch-fix-store` 頂端引用 `attendance-store`；`attendance-store` 與 `attendance.js` 只在函式內引用 `punch-fix-store`。

- [ ] **Step 1: 寫失敗測試**

```js
test.each(/* 申請人 × 確認人 */)('權限表：員工←同部門主管/經理/老闆；主管←經理/老闆；經理←老闆；其餘 403');  // 必含一列：別部門主管 → 403
test('有「審核假期」權限的一般員工不能確認補登');
test('確認漏下班卡：clock_out、duration_minutes 730、clockout_missing 0、manual_by 為確認人、manual_reason 為員工原因、申請為 APPROVED 而非 SUPERSEDED');
test('確認整天夜班 20:00→隔天 08:10：clock_in、clock_out 的 UTC 值與 730 分鐘都正確，date 為上班日');
test('早上補 08:30–12:00 確認後：/today 的首次打卡為 08:30，遲到判斷改變');
test('先後確認兩次：第二次 409；該員工當天 SUM(duration_minutes) 只有一班');      // Review Focus 2
test('A 確認後 B 用舊 version 退回：409，申請仍 APPROVED');
test('員工修改後用舊 version 確認：409，打卡紀錄不變');
test('老闆改上班時間 → 確認回 CLOCK_IN_CHANGED → 退回 → 員工重送 → 可以確認');
test('上班時間是無時區舊格式的紀錄可以確認');
test('送出後開了會重疊的班：確認 400，申請仍 PENDING、打卡紀錄不變');
test.each(['writeClockOut', 'insertShift'])('%s 途中失敗：申請狀態一併回復');
test.each(['resolve', 'manual', 'PUT /manual/:id', 'PUT /:id', 'DELETE', 'createManual'])('%s 處理後對應申請變 SUPERSEDED');
test('主管用 /manual 直接補了整天：被完整涵蓋的 FULL_DAY 申請（待確認與已退回）變 SUPERSEDED，部分重疊與不重疊的狀態不變');
test('老闆只改上班時間（仍待補登）：申請保持 PENDING');
test('模擬舊版後端直接改紀錄（不結案）：確認回 409，重新查資料庫申請確實是 SUPERSEDED');
test('申請人帳號已刪除：確認回 404，重新查資料庫申請確實是 SUPERSEDED');
test('老闆自己送出立即生效且 self_handled=1；經理送出為 PENDING');
test.each(['resolve', 'manual', 'DELETE', 'PUT /:id', 'clock-in', 'today'])('新表不存在且建表失敗：%s 照常成功');
test('確認、退回、自動結案都有對應稽核列，且申請表有處理人與時間');
test('退回必填理由；退回不改打卡紀錄；APPROVED／WITHDRAWN 的單不能再確認或退回');
```

- [ ] **Step 2: 確認失敗** `npx jest punch-fix-decide`
- [ ] **Step 3: 先重構、跑全部既有測試**：抽出 `writeClockOut`、`insertShift`，還不加結案；`npx jest` 必須全綠才往下
- [ ] **Step 4: 實作**其餘規則
- [ ] **Step 5: 通過** `npx jest`（全部）
- [ ] **Step 6: Commit** `feat(attendance): 補登申請的確認、退回與自動結案`

---

### Task 4: API、今日總覽欄位、推播

**Files:**
- Create: `backend/dist/routes/punch-fixes.js`
- Modify: `backend/dist/routes/attendance.js`（在檔案前段、所有帶參數的路由之前 `router.use('/fixes', punchFixRoutes)`；`GET /today`）、`backend/dist/utils/punch-fix-store.js`
- Test: `backend/tests/punch-fix-api.test.js`

**Interfaces:**
- Produces（前綴 `/api/attendance/fixes`，全部需登入；成功皆含 `success:true`，失敗 `{ success:false, error, code?, item? }`）：

| 方法與路徑 | 輸入 | 回傳 |
|---|---|---|
| `GET /mine` | | `{ nowIso, missing, requests }` |
| `POST /` | `kind, recordId?, date?, clockIn?, clockOut, clockOutDate?, reason` | `{ request }` |
| `PUT /:id` | `version, clockIn?, clockOut, clockOutDate?, reason` | `{ request }` |
| `POST /:id/withdraw`、`POST /:id/seen`、`POST /prompt` | `version`／無／`recordId` | `{ request }`／`{}`／`{ count }` |
| `GET /review?status=pending\|done` | | `{ requests }`，只含 `canReview` 的；EMPLOYEE 403；`done` 取近 60 天最多 100 筆 |
| `POST /:id/approve`、`POST /:id/reject` | `version`／`version, reason` | `{ request }` |

`PunchFix` 形狀（camelCase）：`id, userId, userName, department`（部門 **id**，同 `users.department`）`, kind, recordId, date, clockIn, clockOut, minutes, reason, status, version, createdAt, updatedAt, decidedByName, decidedAt, decisionNote, selfHandled`；`/review` 另加 `waitingDays`（自 `updatedAt` 起的整天數）、`overdue`（超過 3×24 小時）、`recentCount`（近 30 天 `is_manual=1` 且已簽退的筆數）、`dayInfo`（`LEAVE_FULL`｜`LEAVE_HALF`｜`OFF_DUTY`｜null）、`flags`（`LONG`：超過 840 分鐘；`DAY_CONFLICT`：`LEAVE_FULL` 或 `OFF_DUTY`）。半天假只顯示、不標黃。`sameDayShifts`：同一天其他紀錄的上班時間 ISO 陣列。

`GET /today` 新增欄位，既有欄位不動：`fixReview: { pending, overdue }`（目前登入者可確認的筆數）；`pendingFixes[]` 各加 `requestStatus`（`'PENDING'|null`）與 `daysAgo`；BOSS／MANAGER 另有 `bossSelfCount`：本月（依 `manual_at` 的台灣日期）`is_manual=1`、`manual_by` 等於 `user_id` 且該人角色為 BOSS 的紀錄數，申請與直接補登都涵蓋。新欄位的查詢包在 try/catch，失敗時 `fixReview` 回 `{ pending:0, overdue:0 }`、其餘省略，不得讓 `/today` 變成 500。

`POST /clock-out` 因超過 13 小時而標記待補登時，回應多帶 `attemptedAt`（ISO）；`message`（`attendance.js:240`）改為「已超過 13 小時沒有下班卡，請補上下班時間」。改之前先搜尋舊文字；前端 `AttendanceWidget.tsx:503` 的備用文字在 Task 6 一起改成同一句。

推播：送出、修改、撤回、確認、退回、自動結案後 `broadcastToAll('ATTENDANCE_FIX_UPDATED', { requestId, status })`，寫法比照 `notifySchedule`，失敗不影響請求。

- [ ] **Step 1: 寫失敗測試**

```js
test('送出→主管 review 看得到→確認→員工 mine 出現 APPROVED→seen 後消失');
test('未確認不影響數字：送出、修改、退回、撤回前後，/today 既有欄位、/days、GET /、/status 的 week 完全相同');
test('/:id/resolve 與 /fixes/:id/approve 各自走到正確的處理');
test('review：主管只看到同部門一般員工；經理看不到經理與老闆；員工 403');
test('flags：14 小時整無 LONG，14:01 有；全天假、排休有 DAY_CONFLICT，半天假沒有');
test('recentCount 含主管直接補登，不含退回與撤回');
test('bossSelfCount：老闆走申請與直接補登各一筆 → 2；替別人補的不算；員工看不到此欄');
test('申請人停用：仍列出且可確認；申請人已刪除：不列出且不報錯');     // Review Focus 4
test('today：既有欄位與修改前相同；新欄位正確；overdue 在滿 3 天整時為否、超過 1 毫秒為是');
test('推播內容只有 requestId 與 status');
test('超過 13 小時才按下班：回應有 attemptedAt 與新的 message');
test('未登入 401；缺 version 400');
```

測試用 `createTestApp({ mount })` 掛 `attendanceRoutes`，並在 `mount` 內用中介層塞一個記錄呼叫的假 `req.wsServer`。

- [ ] **Step 2: 確認失敗** → **Step 3: 實作**（排休與請假判斷重用 `attendance-calc` 既有的 `parseSelectedDays`、`isFullPeriod`，未匯出就補匯出）→ **Step 4: 通過** `npx jest`
- [ ] **Step 5: Commit** `feat(attendance): 補登申請 API、今日總覽欄位與即時通知`

---

### Task 5: 前端純函式與 API client

**Files:**
- Create: `components/attendance/punchFixModel.ts`
- Modify: `services/api.ts`（`attendance.fixes`）、`components/attendance/attendanceModel.ts`（`TodayResponse` 型別、`forgotPrevConfirmText`）
- Test: `backend/tests/punch-fix-model.test.js`（沿用 `attendance-model.test.js` 的轉譯方式）

**Interfaces:**
- Produces：
  - 型別 `PunchFix`、`MissingItem`、`MyFixes`，欄位同 Task 4
  - `PUNCH_STATUS: Record<status, { label, color }>`：等主管確認／已確認／已退回／已撤回／主管已直接處理
  - `fmtFixDateTime(iso): string`（`12/14（一）20:00`，UTC+8，用 `attendanceModel` 既有函式）；補登相關畫面不得用 `ReviewInboxTab` 的 `fmtSent`（它用瀏覽器時區）
  - `attemptSuggestion({ clockInIso, date, attemptedAt }): { hhmm: string; nextDay: boolean } | null`（超過 16 小時或跨超過隔天回 null）
  - `resolveTarget(target, mine): 最新的 item 或 request｜null`（用 id 從最新資料取）
  - `submitOutcome(err, latest, target): 'sent' | 'retry' | 'error'`（網路失敗後重抓，該筆已是 `PENDING` 就是 `sent`）
  - `FIX_REASON_CHIPS = ['忘了打', '手機沒電', '系統或網路問題', '其他']`、`REJECT_REASON_CHIPS = ['時間不對', '那天是休假', '請當面說明', '其他']`
  - `autoNextDay(clockInIso: string, date: string, hhmm: string): boolean`（選的時間早於或等於上班時分就是隔天）
  - `previewFix({ clockInIso, date, hhmm, nextDay }): { text: string; minutes: number } | null`，文字格式 `12/14 20:00 → 12/15 08:10，共 12 小時 10 分`
  - `pickPromptTarget(mine: MyFixes): MissingItem | null`（最新一筆、`request` 為 null、`promptCount < 2`）
  - `bannerItems(mine: MyFixes): BannerItem[]`（設計 6.1 的順序：已退回 → 未申請，最舊在前 → 等確認 → 結果通知；同一筆不重複）
  - `shouldWarnClockOut(elapsedMinutes: number): boolean`（`>= 690`）
  - `resolveReason(chip: string, other: string): string`（「其他」用輸入文字，其餘用 chip）
  - `api.attendance.fixes.{ mine, submit, edit, withdraw, seen, prompt, review, approve, reject }`，錯誤沿用既有 `request` 的例外，並把 `code`、`item` 帶在例外上

- [ ] **Step 1: 寫失敗測試**

```js
test('autoNextDay：20:00 上班選 08:10 → true；08:32 上班選 21:00 → false；同一分鐘 → true');
test('previewFix：跨月 12/31 20:00 → 1/1 08:10；沒填時間 → null');
test('pickPromptTarget：跳過已申請與已跳 2 次的，取最新');
test('bannerItems：排序與去重；空資料回 []');
test('shouldWarnClockOut：689 否、690 是');
test('resolveReason：其他＋空白 → 空字串');
test('PUNCH_STATUS 涵蓋五種狀態且都是中文');
test('attemptSuggestion：20:00 上班、隔天 09:30 按下班 → 09:30 隔天；超過 16 小時 → null');
test('submitOutcome：逾時但最新資料已 PENDING → sent；仍未申請 → retry；400 → error');
test('resolveTarget：該筆已被處理 → null');
test('各函式在 TZ=America/New_York 下結果相同');
```

- [ ] **Step 2: 確認失敗** → **Step 3: 實作**（`forgotPrevConfirmText` 的「交給主管補登」改成「接著請你補上下班時間」）→ **Step 4: 通過** `npx jest punch-fix-model attendance-model` 與 `npx tsc --noEmit`
- [ ] **Step 5: Commit** `feat(attendance): 補登前端模型與 API client`

---

### Task 6: 員工端畫面

**Files:**
- Create: `components/attendance/usePunchFixes.ts`、`PunchFixSheet.tsx`、`PunchFixBanner.tsx`、`PunchStatusChip.tsx`
- Modify: `components/AttendanceWidget.tsx`、`App.tsx`（收到 `ATTENDANCE_FIX_UPDATED` 時 `window.dispatchEvent(new Event('punch-fix-updated'))`，500ms 去抖）
- Test: `tests/e2e-leave/tests/punch-fix-employee.spec.ts`（同步到 `C:/tmp/e2e-taskflow-local/tests/`）

**Interfaces:**
- Produces：
  - `usePunchFixes(userId): { mine: MyFixes | null; refresh: () => Promise<MyFixes | null> }`：載入、回前景、`punch-fix-updated` 時更新；失敗回 null 且只 `console.error`。用 ref 記住 userId，回應回來時帳號已換就丟棄；userId 變動時立刻清空（比照 `App.tsx` 的 `isStaleResponse`）
  - `PunchFixSheet({ target, justClockedInAt?, onClose, onSubmitted })`，`target` 只存 id：`{ mode:'record', recordId, item?, attemptedAt? }`、`{ mode:'edit', requestId }` 或 `{ mode:'day' }`；每次用 `resolveTarget` 取最新內容與 `version`（`item` 只給 `HAS_MISSING` 回來、不在清單內的用）

**行為：**
- 打卡成功（非 `alreadyClockedIn`）後 `refresh()`，`pickPromptTarget` 有值就開面板，最上面顯示「✓ 今天 08:30 已上班」的文字與圖示。補登資料讀取不得延後或擋住打卡成功的顯示。
- 「上一班忘了打下班？」開新班後走同一條路。下班時被判定超過 13 小時也開面板（不計次），帶 `attemptedAt`，`attemptSuggestion` 有值時顯示「用剛才按下班的時間 09:30」，點了才填入。
- 按［晚點再補］、關閉鈕、Esc、點背景才呼叫 `prompt`；從橫幅打開的面板不計次。
- 面板：上班時間唯讀；［當天］［隔天］切換；時間欄空白；「現在台灣時間 HH:mm」；原因 chip；預覽列；送出鈕在未填完時停用；伺服器錯誤顯示在面板內（`role="alert"`）並保留已填內容。`HAS_MISSING` → 直接切到那一筆的面板。送出中不可關閉。網路失敗依 `submitOutcome`：`sent` 當成功；`retry` 顯示「網路不穩，尚未送出，請再試一次」並保留內容。
- 面板開著時該筆已被處理（`resolveTarget` 為 null）：停用送出，顯示「這筆已經處理完成」與關閉鈕，不清掉畫面。只是 `version` 變了就沿用使用者已填的內容、改用新 `version`。
- 自動跳出的面板關閉後，焦點移到打卡主按鈕（原本的上班鈕已換成下班鈕）。橫幅用 `role="status"`。
- 視窗跨過寬版斷點時打卡卡片會重新掛載、面板會關掉（`DashboardView.tsx:293、450`）；可接受，橫幅仍在。
- 卡片底部文字按鈕「補登打卡」，小字「早上忘了打上班卡、或整天忘了打，都從這裡補」。面板多日期（［今天］［昨天］［其他日期］，不預選）與上班時間欄，下方一行「超過 14 天不再提醒，31 天內仍可補登；更早的請找主管」。
- 橫幅只顯示第一項加「還有 N 筆」，橫幅內所有按鈕（含關閉鈕）至少 44px。等確認：［修改］［撤回］；已退回：理由與［改完重送］；已確認：「已確認，工時 12 小時 10 分」與關閉鈕；主管已直接處理：同樣可關閉。
- 上班中且 `shouldWarnClockOut`：狀態區改橘色，文字「已上班 11 小時 30 分，下班記得打卡」。
- 沿用 `components/leave/parts/BottomSheet`；狀態用新的 `PunchStatusChip`（外觀同 `StatusChip`）。
- 舊的「請聯絡主管補登」文字移除；`data-state="pending"` 保留，狀態區改寫「上一班沒有下班卡」。
- testid：`fix-banner`、`fix-banner-more`、`fix-open`、`fix-sheet`、`fix-nextday`、`fix-time`、`fix-reason-*`、`fix-preview`、`fix-submit`、`fix-later`、`fix-day-open`（卡片底部的「補登打卡」）。

**測試資料（先做、自己一個 commit：`test(attendance): e2e 打卡資料 helper`）：** 在 `tests/e2e-leave/tests/helpers.ts` 加 `insertPunch(user, { startedHoursAgo | twDate+twTime, out?, missing? })`，把各 spec 內重複的 `insertAttendance` 寫法收進來，直接寫測試資料庫、以現在時間往回推。換瀏覽器環境＝開新 context 重新登入；讀取失敗與斷線用 `page.route`。

- [ ] **Step 1: 寫 e2e**

```ts
test('昨天忘打下班卡：按上班打卡 → 卡先成立 → 面板跳出 → 送出 → 橫幅變「等主管確認」');
test('晚點再補兩次後不再跳出，橫幅仍在；換一個瀏覽器環境也不再跳');
test('夜班預覽文字為 12 小時 10 分，自動切到隔天');
test('被退回：看到理由，改完重送');
test('GET fixes/mine 回 500：打卡照常成功、沒有橫幅、沒有錯誤提示');   // Review Focus 5
test('補登打卡選到 20 天前有漏卡的日期：切到那一筆並可送出');
test('中午才打上班卡：當天從補登打卡補 08:30–12:00 並送出');
test('上班 14 小時後按下班：出現「用剛才按下班的時間」，不點時欄位是空白');
test('送出時連線中斷但伺服器已收到：顯示已送出，不會多一筆');
test('面板開著時主管直接處理：顯示已處理完成，不能送出');
test('A 登出換 B 登入：B 看不到 A 的橫幅');
test('375px：面板可捲動、按鈕高度都至少 44px、沒有水平捲軸');
```

- [ ] **Step 2: 確認失敗** → **Step 3: 實作** → **Step 4: 通過**上述 e2e、既有打卡 e2e、`npx tsc --noEmit`、`npm run build`。預期要改的既有測試只有：`attendance-fixes.spec.ts:131`、`attendance-widget.spec.ts:97-123`（面板會跳出，先按晚點再補）與 `:129-151`、`attendance-widget-ux.spec.ts:245`、`attendance-model.test.js:781`；其他變紅代表改壞了。
- [ ] **Step 5: Commit** `feat(attendance): 員工漏打卡提醒與自助補登`

---

### Task 7: 主管端畫面

**Files:**
- Create: `components/attendance/PunchFixReviewCard.tsx`（含退回面板）
- Modify: `components/leave/ReviewInboxTab.tsx`、`components/leave/LeavePage.tsx`、`App.tsx`、`components/attendance/TodayBoard.tsx`、`components/DepartmentDataView.tsx`
- Test: `tests/e2e-leave/tests/punch-fix-review.spec.ts`

**Interfaces:**
- Consumes: `api.attendance.fixes.review/approve/reject`、`PunchFix`、`REJECT_REASON_CHIPS`
- `App.tsx` 持有 `pendingPunchFixes: PunchFix[]`，角色為 BOSS／MANAGER／SUPERVISOR 才抓；更新時機併入既有的 60 秒與回前景 `tick()`，以及 `ATTENDANCE_FIX_UPDATED`。`pendingReviewTotal` 加上它的筆數。失敗保留舊值。
- `ReviewInboxTab` 新 props：`punchFixes: PunchFix[]`（已與 `handledPunches` 合併）、`onApprovePunch(fix: PunchFix): Promise<boolean | void>`、`onRejectPunch(fix: PunchFix): void`（開退回面板）、`onOpenDone(): void`（第一次打開已處理分頁時通知 `LeavePage` 去抓）。
- `LeavePage` 新 props：`punchFixes`、`onPunchFixesChanged()`、`openReviewSignal: number`（每次 +1 就用 effect 走 `pickTab('review')`，之後不會被資料晚到的自動切換搶走；已掛載也有效）。`TodayBoard` 新 prop `onOpenPunchReview?()`：`App`（切 `currentPage='leaves'` 並把 signal +1）→ `DepartmentDataView` → `AttendanceSection` → `TodayBoard`。

**行為：**
- `InboxItem.kind` 加 `'punch'`，鍵 `punch:<id>`，`deptId` 取 `department`，`dateKey` 取 `date`，篩選鈕「補登」（`inbox-filter-punch`）。`isDoneItem` 對補登認 `APPROVED`、`REJECTED`、`SUPERSEDED`；`WITHDRAWN` 不列。
- 剛處理過的補登存在 `LeavePage` 的 `handledPunches: Map<id, PunchFix>`（用伺服器回傳的新狀態），與 `punchFixes` 合併後才交給收件匣，卡片才會跟請假一樣留在原位；`clearHandled` 時一併清空。
- 部門下拉的待審數（`pendingByDept`）也要加上補登。伺服器已過濾權限，前端**不套** `canReviewItem`。已處理分頁第一次打開時才抓 `review?status=done`。補登不進請假的批次批准。
- 三個審核角色本來就看得到「待我審核」（`getReviewScope` 對他們恆不為 `NONE`），不需要改分頁顯示條件。
- 卡片欄位依設計第 7 節。黃標文字：「工時超過 14 小時」「當天已請假」「當天排休」。`overdue` 時「已等 N 天」為紅字粗體。
- 確認與退回沿用 `useBusyAction` 與 `handledKeys`；失敗時回傳 `false` 讓按鈕立刻解鎖。409 顯示伺服器文字並重抓；`CLOCK_IN_CHANGED` 顯示提示後保留卡片讓主管退回。
- 同一天已有另一班時，卡片多一行普通文字「當天另有一班 12:00 上班」，不標黃（`/review` 加 `sameDayShifts: string[]`，在 Task 4 一起做）。
- 今日總覽：`fixReview.pending > 0` 時顯示「N 筆補登等你確認」，`overdue > 0` 再加「，其中 M 筆已超過 3 天」。`pendingFixes` 每筆顯示「等員工申請（已 N 天）」或「已申請」。`bossSelfCount > 0` 顯示「本月老闆自行補登 N 筆」。

- [ ] **Step 1: 寫 e2e**

```ts
test('主管從側欄數字進到補登卡片，一鍵確認，數字減一，員工橫幅顯示已確認');
test('退回要選理由；選其他要打字');
test('黃標：超過 14 小時、當天排休；一般情況沒有');
test('員工剛改過，主管按確認：提示已變更並更新成新內容');
test('總覽那一行點了到待我審核；待補登清單顯示已申請');
test('有審核假期權限的一般員工看不到補登');
test('既有請假、排休的審核與批次批准不受影響');
test('確認後卡片留在原位顯示已確認，切換篩選後才離開');
test('老闆改過上班時間：主管確認看到提示，退回後員工重送可確認');
test('老闆自己補登後，總覽顯示本月老闆自行補登 1 筆');
test('375px 卡片可操作，按鈕高度都至少 44px，沒有水平捲軸');
```

- [ ] **Step 2: 確認失敗** → **Step 3: 實作** → **Step 4: 通過**上述 e2e、`npx tsc --noEmit`、`npm run build`
- [ ] **Step 5: Commit** `feat(attendance): 主管在待我審核確認補登`

---

### Task 8: 整體驗證與上線說明

**Files:**
- Create: `docs/2026-12-15-補登打卡-上線說明.md`
- Modify: `tests/e2e-leave/MIGRATION.md`

- [ ] **Step 1:** 在乾淨的測試資料庫跑全部後端測試、`tsc`、build、完整 e2e。出勤 e2e 不要在 23:30–00:15 之間跑。預期全過，既有 tsc 錯誤仍為 15。
- [ ] **Step 2:** 用舊版資料庫副本啟動新版後端，確認兩張表自動建立、既有 `attendance_records` 筆數與內容不變；再用舊版後端開同一個資料庫，確認能正常打卡（回滾可行）。
- [ ] **Step 3:** 依下表確認每條驗收都有通過的測試，並親手走一遍 1、2、5、9，附截圖。

| 設計第 11 節 | 證明 |
|---|---|
| 1 提醒與跳出次數 | Task 6 e2e 第 1、2 條 |
| 2 夜班 12 小時 10 分 | Task 3「確認漏下班卡」、Task 6 e2e 夜班 |
| 3 未確認不影響數字 | Task 4「未確認不影響數字」（匯出取自同一份 `/days`） |
| 4 權限 | Task 1、Task 3 權限表 |
| 5 自動結案、工時一次 | Task 3 SUPERSEDED 各條、先後確認兩次 |
| 6 舊畫面確認 | Task 3 舊 version、Task 7 e2e |
| 7 重疊 | Task 2 重疊各條 |
| 8 老闆自行處理 | Task 3、Task 4 `bossSelfCount`、Task 7 e2e |
| 9 手機 | Task 6、Task 7 的 375px |
| 10 既有測試 | 本 Task Step 1 |

- [ ] **Step 4:** 寫上線說明：設計第 12 節三點、早上忘打可當天補且會顯示成兩班、經理打卡改由老闆處理、使用者要重新整理頁面、UI 點檢清單。部署步驟：四台各自快照（先做 WAL checkpoint，比照 12/8 那幾輪）→ alpha 先上並看日誌確認 migration → 確認打卡與補登各一次 → 其餘三台；並寫明回滾做法。
- [ ] **Step 5: Commit** `docs(attendance): 補登打卡上線說明`
- [ ] **Step 6:** 整條分支終審一次，修完必修項後重跑 Step 1。

## 刻意接受的限制

- 早上忘打、中午才打的人，補登確認後會顯示成同一天兩班；工時、首次打卡、遲到都正確。不做「修改上班時間」的申請。
- 推播送給所有連線者，內容只有編號與狀態；2–15 人規模可接受。
- 五虎第一輪建議砍掉的補登次數、積單紅字、已處理清單、修改申請、伺服器端跳出計數，都是設計已由老闆同意的內容，保留。
