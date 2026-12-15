# 補登打卡（員工申請、主管確認）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 員工會知道自己漏打下班卡並自行申請補登，主管在既有收件匣確認後才寫進打卡紀錄；並先堵住經理可處理自己打卡的漏洞。

**Architecture:** 申請存獨立的表，所有寫入集中在新的同步模組 `punch-fix-store.js`，確認時在同一個 better-sqlite3 交易內沿用既有 `resolveMissing`／`insertManual` 寫入打卡。前端把可測的判斷放進純函式檔 `punchFixModel.ts`，員工端掛在既有打卡卡片，主管端掛在既有「待我審核」。

**Tech Stack:** Express（手寫 JS，`backend/dist` 就是原始碼）、better-sqlite3、knex migration、React + TypeScript + Tailwind、jest、Playwright。不新增任何套件。

**Spec:** `docs/superpowers/specs/2026-12-15-punch-fix-requests-design.md`

**範圍：** Task 1 是獨立的前置修正（自己一條分支、可單獨上線）。Task 2–8 是第一期。第二期（整天沒打卡主動提醒）不在本計畫。

## Global Constraints

- 出勤寫入一律用 `attendanceStore.getRawDb(db).prepare(sql).run()` 同步寫法；禁止 `dbCall('run')`、`db.run` 寫入。
- 時間一律 UTC+8，只用 `attendance-calc.js` 的函式；不得用 `getHours`、`toLocale*`。
- 一班上限 16 小時（`MAX_SHIFT_MINUTES`，不改）；漏下班卡定義只用 `calc.isPendingFix`（超過 13 小時，剛好 13 小時不算）。
- 回看：橫幅 14 天；員工可申請 31 天內；主動跳出最多 2 次；橘色提醒 690 分鐘；黃標超過 840 分鐘；積單超過 3 天。
- 下班時間欄一律空白，不得代填或給預設。
- 申請未確認前，`attendance_records` 不得有任何變動。
- 面向使用者的文字用繁體中文、不用 emoji、不只靠顏色表達；觸控目標至少 44px；375px 可操作。
- 推播只送申請編號與狀態。
- 不 push、不部署。每個 Task 結束都要 commit。
- 測試指令：後端 `cd backend && npx jest <檔名>`；型別 `npx tsc --noEmit`（既有 15 個錯誤，不得增加）；`npm run build`。

## Review Focus

1. 員工送出後 13 小時仍開著的舊分頁再按一次送出：應回「已經送出過了」，不多一筆。→ Task 2
2. 兩位主管同時按確認：只有一位成功，另一位看到「這筆已變更」，工時只算一次。→ Task 3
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
| `backend/dist/utils/attendance-store.js`（改） | 權限修正；`insertManual` 支援跨日；寫入後結案申請 |
| `backend/dist/routes/attendance.js`（改） | 掛子路由、入口權限一致、`/today` 加欄位 |
| `components/attendance/punchFixModel.ts`（新） | 型別與純函式，零 React |
| `components/attendance/usePunchFixes.ts`（新） | 員工端資料讀取 |
| `components/attendance/PunchFixSheet.tsx`（新） | 補登面板（漏下班／其他天共用） |
| `components/attendance/PunchFixBanner.tsx`（新） | 打卡卡片上方橫幅 |
| `components/attendance/PunchFixReviewCard.tsx`（新） | 主管卡片與退回面板 |
| `AttendanceWidget.tsx`、`TodayBoard.tsx`、`ReviewInboxTab.tsx`、`LeavePage.tsx`、`DepartmentDataView.tsx`、`App.tsx`、`services/api.ts`（改） | 接線 |

---

### Task 1: 經理只能處理一般員工與主管的打卡（獨立分支 `fix/manager-attendance-scope`，自 `master` 分出）

**Files:**
- Modify: `backend/dist/utils/attendance-store.js`（`checkManagePermission`）
- Modify: `backend/dist/routes/attendance.js`（`POST /manual`、`PUT /manual/:id`、`DELETE /:id`）
- Modify: `components/attendance/attendanceModel.ts`（`manualCandidates`）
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
```

- [ ] **Step 2: 執行確認失敗**：`cd backend && npx jest attendance-resolve attendance-model` → 新測試 FAIL
- [ ] **Step 3: 實作**：規則只寫在 `checkManagePermission`。三個路由刪掉各自的角色細則，改成對所有角色呼叫它；`POST /manual` 先確認用戶存在（404 不變）再檢查權限。`manualCandidates` 的 MANAGER 分支改成 `u.role !== 'BOSS' && u.role !== 'MANAGER'`。查 `DepartmentDataView.tsx`／`DayDetail.tsx`：`blockedUserId` 若只給 SUPERVISOR，改成非 BOSS 都給；`/days` 若沒有回 `canManage`，比照 `/today` 補上。
- [ ] **Step 4: 全部後端測試通過**：`cd backend && npx jest`。既有測試若斷言「SUPERVISOR 補他部門」的舊錯誤文字，改成 `checkManagePermission` 的文字，不得改狀態碼。
- [ ] **Step 5: Commit** `fix(attendance): 經理不能處理自己、其他經理與老闆的打卡`；切回 `feat/punch-fix-requests` 並 merge 這條分支。

---

### Task 2: 申請的資料表與員工端規則

**Files:**
- Modify: `backend/dist/utils/attendance-schema.js`
- Create: `backend/migrations/20261215000000_create_attendance_fix_requests.js`、`backend/dist/utils/punch-fix-store.js`
- Test: `backend/tests/punch-fix-store.test.js`

**Interfaces:**
- Consumes: `attendance-store`（`getRawDb`、`audit`、`validateTimes`、`snapshot`）、`attendance-calc`
- Produces（全部同步；失敗一律 `{ ok:false, status, error, code? }`）：
  - `ensureTables(db)`
  - `submit(db, { actor, kind, recordId, date, clockIn, clockOut, clockOutDate, reason, nowMs }) => { ok:true, request }`
  - `edit(db, { actor, id, version, clockIn, clockOut, clockOutDate, reason, nowMs }) => { ok:true, request }`
  - `withdraw(db, { actor, id, version, nowMs }) => { ok:true, request }`
  - `markSeen(db, { actor, id, nowMs })`、`countPrompt(db, { actor, recordId, nowMs }) => { ok:true, count }`
  - `listMine(db, { actor, nowMs }) => { missing: MissingItem[], requests: PunchFix[] }`
  - `findOverlap(raw, { userId, inMs, outMs, excludeRecordId }) => record | null`

**資料表** `attendance_fix_requests`：`id` PK、`user_id`、`kind`（`CLOCK_OUT`｜`FULL_DAY`）、`record_id`、`date`、`orig_clock_in`、`clock_in`、`clock_out`（皆 UTC ISO）、`reason`、`status`（`PENDING`｜`APPROVED`｜`REJECTED`｜`WITHDRAWN`｜`SUPERSEDED`）、`version` INTEGER 預設 1、`created_at`、`updated_at`、`decided_by`、`decided_at`、`decision_note`、`result_record_id`、`self_handled` 預設 0、`seen_at`。
部分唯一索引：`(record_id) WHERE status='PENDING' AND kind='CLOCK_OUT'`；`(user_id, clock_in) WHERE status='PENDING' AND kind='FULL_DAY'`。
`attendance_fix_prompts`：`record_id` PK、`user_id`、`count`。
`ensureTables` 每個連線只執行一次（比照 `getShiftRules` 的保險，用 WeakSet 記住）。

**規則：**
- `CLOCK_OUT`：紀錄須是本人的、`isPendingFix` 為真、`date >= 今天-31`。`clockOutDate` 只能是當天或隔天，預設當天。上班時間解析不出來 → 400「上班時間損毀，請找老闆處理」。
- `FULL_DAY`：`今天-31 <= date < 今天`。該日有 `isPendingFix` 的本人紀錄 → 409、`code:'HAS_MISSING'`、附 `recordId`。
- `reason` 去空白後 1–200 字，空的 → 400「請填寫補登原因」。
- 時間檢查用 `validateTimes`，但超過 16 小時的文字改成「一班最多 16 小時，請確認日期與時間」。
- `findOverlap`：時間先取到分鐘；已簽退＝`[in, out)`；進行中＝`[in, ∞)`；待補登＝單一時間點 `in`。重疊 → 400「和 12/15 08:30 的班重疊，請確認時間」（日期時間取自撞到的那筆）。送出與修改時也比對本人其他 `PENDING` 申請。
- 已有 `PENDING` → 409「這筆已經送出過了」。同一 `record_id` 已有 `REJECTED`／`WITHDRAWN` 的列就重用該列（回 `PENDING`、`version+1`、清空處理欄位與 `seen_at`）。
- `edit` 限本人、狀態 `PENDING` 或 `REJECTED`，之後為 `PENDING`、`version+1`。`withdraw` 限本人、同樣兩種狀態。`version` 不符或狀態不對 → 409「這筆已變更，請重新整理」。
- 稽核動作：`ATTENDANCE_FIX_SUBMIT`／`_EDIT`／`_WITHDRAW`，details 含 before、after。
- `listMine.missing`：本人 14 天內的 `isPendingFix` 紀錄，新到舊，`{ recordId, date, clockIn, promptCount, request }`（`request` 為該筆 `PENDING`／`REJECTED` 申請或 null）；`exclude_from_attendance=1` 回空陣列。`listMine.requests`：`PENDING`、`REJECTED`，加上 `seen_at` 為空且非 `self_handled` 的 `APPROVED`、`SUPERSEDED`。此函式不得寫入資料庫。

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
test('整天補登：夜班 20:00→隔天 08:00 可以；今天的日期 400；該日有漏卡回 HAS_MISSING 與 recordId');
test('同日已有完整的一班，不重疊的第二班可以送');
test('退回後 edit：同一列、version 加 1、回 PENDING；version 不符 409');
test('撤回後重新 submit 重用同一列');
test('countPrompt 累加；非本人 404');
test('listMine：14 天內、不列入出勤回空、執行前後資料庫 total_changes 相同');
```

- [ ] **Step 2: 確認失敗** `npx jest punch-fix-store` → FAIL（找不到模組）
- [ ] **Step 3: 實作** schema 常數、migration（比照 `20261208000000_...`）、`punch-fix-store.js`。`submit`／`edit`／`withdraw` 的檢查與寫入包在同一個 `raw.transaction`；唯一索引衝突（`SQLITE_CONSTRAINT_UNIQUE`）轉成 409。
- [ ] **Step 4: 通過** `npx jest punch-fix-store`
- [ ] **Step 5: Commit** `feat(attendance): 補登申請資料表與員工端規則`

---

### Task 3: 確認、退回與自動結案

**Files:**
- Modify: `backend/dist/utils/punch-fix-store.js`、`backend/dist/utils/attendance-store.js`、`backend/dist/routes/attendance.js`（`PUT /:id`、`DELETE /:id`）
- Test: `backend/tests/punch-fix-decide.test.js`

**Interfaces:**
- Produces：
  - `canReview(actor, owner) => boolean`：owner 不是自己，且 `checkManagePermission(actor, owner).ok`
  - `approve(db, { actor, id, version, nowMs }) => { ok:true, request, record }`
  - `reject(db, { actor, id, version, reason, nowMs }) => { ok:true, request }`
  - `closeForRecord(raw, { recordId, actor, nowMs }) => string[]`（被結案的申請 id）
  - `insertManual(..., clockOutDate?)`：只能是 `date` 或隔天，預設 `date`；未傳時行為與現在完全相同

**規則：**
- `approve` 在一個 `raw.transaction` 內依序：讀申請與申請人 → `canReview` 不通過 403「沒有權限處理這筆」→ 狀態須 `PENDING` 且 `version` 相符 → `CLOCK_OUT` 的紀錄存在、仍 `isPendingFix`、`clock_in === orig_clock_in` → 重跑時間與重疊檢查 → 先把申請改為 `APPROVED` → 呼叫 `resolveMissing` 或 `insertManual`（`reason` 用員工填的、`actor` 用確認人）→ 寫 `result_record_id`。任何一步失敗就丟出內部例外使整個交易回復，對外回 409「這筆已變更，請重新整理」；時間或重疊問題則回該檢查的文字。
- 老闆 `submit` 自己的申請：同一交易內直接套用，`APPROVED`、`self_handled=1`、`decided_by` 為自己，稽核 `ATTENDANCE_FIX_SELF`。
- `reject`：理由去空白後 1–200 字必填；`REJECTED`；不碰打卡紀錄。
- `closeForRecord`：把該 `record_id` 的 `PENDING`、`REJECTED` 改為 `SUPERSEDED`，寫稽核 `ATTENDANCE_FIX_SUPERSEDE`。只在紀錄已刪除或已不是「`clockout_missing=1` 或 `clock_out` 為空」時呼叫，與該次寫入同一交易。呼叫點：`resolveMissing`（涵蓋 `POST /:id/resolve`、`POST /manual`、`createManual`）、`PUT /:id`、`DELETE /:id`。
- `attendance-store` 需要 `closeForRecord`、`punch-fix-store` 需要 `attendance-store`：在函式內 `require` 避免循環引用。

- [ ] **Step 1: 寫失敗測試**

```js
test.each(/* 申請人 × 確認人 */)('權限表：員工←同部門主管/經理/老闆；主管←經理/老闆；經理←老闆；其餘 403');
test('有「審核假期」權限的一般員工不能確認補登');
test('確認漏下班卡：clock_out、duration_minutes 730、clockout_missing 0、manual_by 為確認人、manual_reason 為員工原因');
test('確認整天夜班：新增一筆，date 為上班日，工時正確');
test('連續確認兩次：第二次 409，打卡紀錄只有一筆、工時不變');       // Review Focus 2
test('員工修改後用舊 version 確認：409，打卡紀錄不變');
test('送出後上班時間被改：確認 409，申請仍 PENDING');
test('送出後開了會重疊的班：確認 400，申請仍 PENDING、打卡紀錄不變');
test('resolveMissing 途中失敗：申請狀態一併回復');
test.each(['resolve', 'manual', 'PUT /:id', 'DELETE', 'createManual'])('%s 處理後申請變 SUPERSEDED');
test('老闆只改上班時間（仍待補登）：申請保持 PENDING');
test('老闆自己送出立即生效且 self_handled=1；經理送出為 PENDING');
test('insertManual 不帶 clockOutDate：結果與修改前相同');
test('退回必填理由；退回不改打卡紀錄');
```

- [ ] **Step 2: 確認失敗** `npx jest punch-fix-decide`
- [ ] **Step 3: 實作**上述規則
- [ ] **Step 4: 通過** `npx jest`（全部，確認既有出勤測試沒壞）
- [ ] **Step 5: Commit** `feat(attendance): 補登申請的確認、退回與自動結案`

---

### Task 4: API、今日總覽欄位、推播

**Files:**
- Create: `backend/dist/routes/punch-fixes.js`
- Modify: `backend/dist/routes/attendance.js`（在所有 `/:id` 路由之前 `router.use('/fixes', punchFixRoutes)`；`GET /today`）、`backend/dist/utils/punch-fix-store.js`
- Test: `backend/tests/punch-fix-api.test.js`

**Interfaces:**
- Produces（前綴 `/api/attendance/fixes`，全部需登入；成功皆含 `success:true`，失敗 `{ success:false, error, code?, recordId? }`）：

| 方法與路徑 | 輸入 | 回傳 |
|---|---|---|
| `GET /mine` | | `{ nowIso, missing, requests }` |
| `POST /` | `kind, recordId?, date?, clockIn?, clockOut, clockOutDate?, reason` | `{ request }` |
| `PUT /:id` | `version, clockIn?, clockOut, clockOutDate?, reason` | `{ request }` |
| `POST /:id/withdraw`、`POST /:id/seen`、`POST /prompt` | `version`／無／`recordId` | `{ request }`／`{}`／`{ count }` |
| `GET /review?status=pending\|done` | | `{ requests }`，只含 `canReview` 的；EMPLOYEE 403；`done` 取近 60 天最多 100 筆 |
| `POST /:id/approve`、`POST /:id/reject` | `version`／`version, reason` | `{ request }` |

`PunchFix` 形狀（camelCase）：`id, userId, userName, department, kind, recordId, date, clockIn, clockOut, minutes, reason, status, version, createdAt, updatedAt, decidedByName, decidedAt, decisionNote, selfHandled`；`/review` 另加 `waitingDays`（自 `updatedAt` 起的整天數）、`overdue`（超過 3×24 小時）、`recentCount`（近 30 天 `is_manual=1` 且已簽退的筆數）、`dayInfo`（`LEAVE_FULL`｜`LEAVE_HALF`｜`OFF_DUTY`｜null）、`flags`（`LONG`：超過 840 分鐘；`DAY_CONFLICT`：`LEAVE_FULL` 或 `OFF_DUTY`）。半天假只顯示、不標黃。

`GET /today` 新增欄位，既有欄位不動：`fixReview: { pending, overdue }`（目前登入者可確認的筆數）；`pendingFixes[]` 各加 `requestStatus`（`'PENDING'|null`）與 `daysAgo`；BOSS／MANAGER 另有 `bossSelfCount`（本月，依 `decided_at` 的台灣日期）。

推播：送出、修改、撤回、確認、退回、自動結案後 `broadcastToAll('ATTENDANCE_FIX_UPDATED', { requestId, status })`，寫法比照 `notifySchedule`，失敗不影響請求。

- [ ] **Step 1: 寫失敗測試**

```js
test('送出→主管 review 看得到→確認→員工 mine 出現 APPROVED→seen 後消失');
test('路由順序：GET /fixes/mine 不會被 /:id 類路由接走');
test('review：主管只看到同部門一般員工；經理看不到經理與老闆；員工 403');
test('flags：14 小時整無 LONG，14:01 有；全天假、排休有 DAY_CONFLICT，半天假沒有');
test('recentCount 含主管直接補登，不含退回與撤回');
test('申請人停用：仍列出且可確認；申請人已刪除：不列出且不報錯');     // Review Focus 4
test('today：既有欄位與修改前相同；新欄位正確；overdue 在滿 3 天整時為否、超過 1 毫秒為是');
test('推播內容只有 requestId 與 status');
test('未登入 401；缺 version 400');
```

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
  - `FIX_REASON_CHIPS = ['忘了打', '手機沒電', '系統或網路問題', '其他']`、`REJECT_REASON_CHIPS = ['時間不對', '那天是休假', '請當面說明', '其他']`
  - `autoNextDay(clockInIso: string, date: string, hhmm: string): boolean`（選的時間早於或等於上班時分就是隔天）
  - `previewFix({ clockInIso, date, hhmm, nextDay }): { text: string; minutes: number } | null`，文字格式 `12/14 20:00 → 12/15 08:10，共 12 小時 10 分`
  - `pickPromptTarget(mine: MyFixes): MissingItem | null`（最新一筆、`request` 為 null、`promptCount < 2`）
  - `bannerItems(mine: MyFixes): BannerItem[]`（排序：已退回 → 未申請，最舊在前 → 等確認 → 結果通知；同一筆不重複）
  - `shouldWarnClockOut(elapsedMinutes: number): boolean`（`>= 690`）
  - `resolveReason(chip: string, other: string): string`（「其他」用輸入文字，其餘用 chip）
  - `api.attendance.fixes.{ mine, submit, edit, withdraw, seen, prompt, review, approve, reject }`，錯誤沿用既有 `request` 的例外，並把 `code`、`recordId` 帶在例外上

- [ ] **Step 1: 寫失敗測試**

```js
test('autoNextDay：20:00 上班選 08:10 → true；08:32 上班選 21:00 → false；同一分鐘 → true');
test('previewFix：跨月 12/31 20:00 → 1/1 08:10；沒填時間 → null');
test('pickPromptTarget：跳過已申請與已跳 2 次的，取最新');
test('bannerItems：排序與去重；空資料回 []');
test('shouldWarnClockOut：689 否、690 是');
test('resolveReason：其他＋空白 → 空字串');
test('各函式在 TZ=America/New_York 下結果相同');
```

- [ ] **Step 2: 確認失敗** → **Step 3: 實作**（`forgotPrevConfirmText` 的「交給主管補登」改成「接著請你補上下班時間」）→ **Step 4: 通過** `npx jest punch-fix-model attendance-model` 與 `npx tsc --noEmit`
- [ ] **Step 5: Commit** `feat(attendance): 補登前端模型與 API client`

---

### Task 6: 員工端畫面

**Files:**
- Create: `components/attendance/usePunchFixes.ts`、`PunchFixSheet.tsx`、`PunchFixBanner.tsx`
- Modify: `components/AttendanceWidget.tsx`、`App.tsx`（收到 `ATTENDANCE_FIX_UPDATED` 時 `window.dispatchEvent(new Event('punch-fix-updated'))`，500ms 去抖）
- Test: `tests/e2e-leave/tests/punch-fix-employee.spec.ts`（同步到 `C:/tmp/e2e-taskflow-local/tests/`）

**Interfaces:**
- Produces：
  - `usePunchFixes(userId): { mine: MyFixes | null; refresh: () => Promise<MyFixes | null> }`：載入、回前景、`punch-fix-updated` 時更新；失敗回 null 且只 `console.error`
  - `PunchFixSheet({ target, justClockedInAt?, onClose, onSubmitted })`，`target` 為 `{ mode:'record', item }`、`{ mode:'edit', request }` 或 `{ mode:'day' }`

**行為：**
- 打卡成功（非 `alreadyClockedIn`）後 `refresh()`，`pickPromptTarget` 有值就開面板，最上面顯示「✓ 今天 08:30 已上班」的文字與圖示。補登資料讀取不得延後或擋住打卡成功的顯示。
- 「上一班忘了打下班？」開新班後走同一條路。下班時被判定超過 13 小時也開面板，取代原本「請聯絡主管」的提示。
- 按［晚點再補］、關閉鈕、Esc、點背景才呼叫 `prompt`；從橫幅打開的面板不計次。
- 面板：上班時間唯讀；［當天］［隔天］切換；時間欄空白；「現在台灣時間 HH:mm」；原因 chip；預覽列；送出鈕在未填完時停用；伺服器錯誤顯示在面板內（`role="alert"`）並保留已填內容。`HAS_MISSING` → 直接切到那一筆的面板。送出中不可關閉。
- 「補登其他天」是卡片底部的文字按鈕，面板多日期與上班時間欄，下方一行「超過 14 天不再提醒，31 天內仍可補登；更早的請找主管」。
- 橫幅只顯示第一項加「還有 N 筆」。等確認：［修改］［撤回］；已退回：理由與［改完重送］；已確認：「已確認，工時 12 小時 10 分」與關閉鈕；主管已直接處理：同樣可關閉。
- 上班中且 `shouldWarnClockOut`：狀態區改橘色，文字「已上班 11 小時 30 分，下班記得打卡」。
- 舊的「待補登：上一班沒有下班紀錄，請聯絡主管補登」移除。
- testid：`fix-banner`、`fix-banner-more`、`fix-open`、`fix-sheet`、`fix-nextday`、`fix-time`、`fix-reason-*`、`fix-preview`、`fix-submit`、`fix-later`、`fix-other-day`。

- [ ] **Step 1: 寫 e2e**

```ts
test('昨天忘打下班卡：按上班打卡 → 卡先成立 → 面板跳出 → 送出 → 橫幅變「等主管確認」');
test('晚點再補兩次後不再跳出，橫幅仍在；換一個瀏覽器環境也不再跳');
test('夜班預覽文字為 12 小時 10 分，自動切到隔天');
test('被退回：看到理由，改完重送');
test('GET fixes/mine 回 500：打卡照常成功、沒有橫幅、沒有錯誤提示');   // Review Focus 5
test('補登其他天選到有漏卡的日期：切到那一筆');
test('375px：面板可捲動、按鈕高度都至少 44px、沒有水平捲軸');
```

- [ ] **Step 2: 確認失敗** → **Step 3: 實作** → **Step 4: 通過**上述 e2e、既有打卡 e2e、`npx tsc --noEmit`、`npm run build`。既有測試若斷言被移除的舊文字，改成新文字。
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
- `LeavePage` 新 props：`punchFixes`、`onPunchFixesChanged()`、`initialTab?: 'review'`。`TodayBoard` 新 prop：`onOpenPunchReview?()`，由 `App` 經 `DepartmentDataView` 傳入，切到假表管理的待我審核。

**行為：**
- `InboxItem.kind` 加 `'punch'`，鍵 `punch:<id>`，篩選鈕「補登」（`inbox-filter-punch`）。伺服器已過濾權限，前端**不套** `canReviewItem`。已處理分頁第一次打開時才抓 `review?status=done`。補登不進請假的批次批准。
- 三個審核角色本來就看得到「待我審核」（`getReviewScope` 對他們恆不為 `NONE`），不需要改分頁顯示條件。
- 卡片欄位依設計第 7 節。黃標文字：「工時超過 14 小時」「當天已請假」「當天排休」。`overdue` 時「已等 N 天」為紅字粗體。
- 確認與退回沿用 `useBusyAction` 與 `handledKeys`；409 顯示伺服器文字並重抓。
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
test('375px 卡片可操作');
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
- [ ] **Step 3:** 依設計第 11 節 10 條逐條實測，附證據。
- [ ] **Step 4:** 寫上線說明：設計第 12 節三點、經理打卡改由老闆處理、使用者要重新整理頁面、UI 點檢清單。
- [ ] **Step 5: Commit** `docs(attendance): 補登打卡上線說明`
- [ ] **Step 6:** 整條分支終審一次，修完必修項後重跑 Step 1。

## 已知缺口（本期不做，請評審判斷能不能接受）

早上忘打上班卡、中午才打的人：隔天可用「補登其他天」補 08:30–12:00 這一段，總工時與首次打卡時間會正確，但會顯示成同一天兩班。本期不做「修改上班時間」的申請。
