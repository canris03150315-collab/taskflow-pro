# 「不用設時間」Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 主管能把部門標記為「不用設時間」，黃色提示就不再提醒，判定結果與「沒設」完全相同。

**Architecture:** 標記存在既有表 `attendance_shift_rules`（`start_time=''`）。`getShiftRules` 只回時間正確的列，所以既有三個用途不用改；標記由新函式 `getNoFixedDepts` 讀出，經 `/shift-rules` 與 `/today` 給前端。前端提示抽成獨立元件。

**Tech Stack:** Express（直接改 `backend/dist`）、better-sqlite3、React＋TS、jest、Playwright（`tests/e2e-leave`）。

**Spec:** docs/superpowers/specs/2026-12-17-no-fixed-hours-design.md

## Global Constraints

- 不加欄位、不加 migration；標記＝`start_time=''` 且 `grace_minutes=0`。
- 既有 PUT `{ startTime, graceMinutes }` 的行為、狀態碼、訊息一字不變。
- 只有 BOSS／MANAGER 能寫入；SUPERVISOR 只讀到自己部門。
- 打卡、漏下班卡、整天沒打卡、月報的程式不改。
- 畫面文字用規格原文；按鈕高 44px 以上；狀態變化用 `role="status"`。
- 不動正式主機、不推送、不部署。出勤 e2e 不在台灣時間 23:30–00:15 跑。
- 基準（2026-12-17 在 `c0d4944` 實測）：jest 1391 過、根目錄 `npx tsc --noEmit` 15 個既有錯誤。完成時 jest 全過、tsc 仍是 15。
- Task 3 完成前不可部署（Task 2 結束時總覽還是舊提示）。
- `backend/dist/utils/*.js` 是原始碼，不是產物，不要執行 backend 的 `tsc` build。

## Review Focus

1. 部門已被別人設成 14:00，舊畫面按「不用設時間」或「復原」→ 409，14:00 還在（Task 1、3）。
2. 面板開啟時是「沒設」，勾選後存檔前別人設了 14:00 → 409，不覆蓋（Task 2、3）。
3. 標記部門與全員準時的部門同時存在 →「目前沒有人沒到或遲到」要出現（Task 2）。
4. 畫面每 60 秒自動更新或切回分頁 → 復原列還在（Task 3）。
5. 資料庫有壞時間字串 → 面板顯示「未設定」、可重填，不會 500（Task 1）。

---

### Task 1: 後端標記、讀取範圍與防覆蓋

**Files:**
- Modify: `backend/dist/utils/attendance-store.js:55-113`（與檔尾 exports）
- Modify: `backend/dist/routes/attendance.js:487-490`（/today）、`:562-572`（/today 回應）、`:719-762`（shift-rules）
- Test: `backend/tests/attendance-rules.test.js`、`backend/tests/attendance-today.test.js`、`backend/tests/absent-days-api.test.js`

**Interfaces:**
- Produces（store）：
  - `getShiftRules(db, departmentId?)`：只回 `parseHm(start_time) !== null` 的列。
  - `getNoFixedDepts(db, departmentId?) -> string[]`（不限部門＝不傳第二個參數；`/today` 的 `dept === null` 要轉成不傳；`departmentId` 為空字串時回 `[]`）：`start_time === ''` 的部門 id，依 id 排序；表不存在回 `[]`，其他錯誤照拋。
  - `setNoFixedHours(db, { departmentId, noFixedHours, replaceTime, actor }) -> { ok:true, changed:boolean, before, after } | { ok:false, status:400|409, error, rule? }`
  - `toRule` 多一個 `noFixedHours: row.start_time === ''`。
- Produces（HTTP）：
  - `GET /attendance/shift-rules` → `{ success, rules, noFixedDepartments }`
  - `GET /attendance/today` → 多 `noFixedDepartments`，範圍與同一處的 `rules` 相同（`dept === null` 全部，否則只含 `dept`）。
  - `PUT /attendance/shift-rules/:departmentId`，body 有 `noFixedHours` 或 `replaceTime` 任一鍵時走新路徑，成功回 `{ success:true, rule: after }`；409 回 `{ success:false, error, rule }`（`rule`＝目前那列的 `toRule`）。

`setNoFixedHours` 規則（讀取、檢查、寫入在同一個 `raw.transaction(...).immediate()`）：

| 目前資料 | `true` | `true`＋`replaceTime:true` | `false` |
|---|---|---|---|
| 沒有列 | 寫標記 | 寫標記 | 成功、不寫 |
| 標記 | 成功、`changed:false` | 同左 | 刪除 |
| 時間正確 | 409 | 改成標記 | 409 |
| 壞字串 | 改成標記 | 改成標記 | 成功、不寫 |

- 409 文字：`這個部門剛才已設定為 ${startTime}`。
- 400：`noFixedHours` 不是布林；body 同時有 `startTime` 或 `graceMinutes` 鍵；`replaceTime` 只要出現就必須是 `true` 且 `noFixedHours` 必須是 `true`（否則 400，含 `{noFixedHours:true, replaceTime:false}`、 `{startTime:'09:00', replaceTime:true}`、`{startTime:null, replaceTime:true}`、只有 `replaceTime`）；部門 id 不合法（沿用「部門不正確」）。
- 稽核由路由在交易外寫，`changed:true` 才寫 `ATTENDANCE_RULE_SET`（沿用既有格式）。

- [ ] **Step 1: 寫會失敗的測試**，名稱與斷言：
  - 「標記後 GET：rules 不含該部門、noFixedDepartments 含它；資料列為 start_time='' 與 grace 0」
  - 「上表 12 格逐格」用 `test.each`，斷言狀態碼與寫入後的資料列
  - 「400 各種」用 `test.each`，斷言資料不變
  - 「重複標記：updated_at 不變、稽核筆數不變」
  - 「權限：SUPERVISOR、EMPLOYEE 403、未登入 401，都不寫入」
  - 「範圍：SUPERVISOR 的 GET 與 /today 只有自己部門；BOSS 不帶部門的 /today 含全部標記、帶 ?department=A 只有 A；沒有部門的 SUPERVISOR 得 []」
  - 「標記與沒設結果相同」：標記用 INSERT start_time='' 造，同一份資料各跑一次，`/today`（去掉 `nowIso`、`noFixedDepartments`）、`/days`、整天沒打卡清單以 `toEqual` 比較；`/days` 的 `late` 為 `null`
  - 「壞字串 'abc'：GET 與 /today 200、rules 不含該部門；PUT startTime 09:00 成功」
  - 「稽核：標記後 after.noFixedHours=true；復原後 before.noFixedHours=true、after=null；各一筆」
  - 既有斷言要改：`attendance-rules.test.js:140` 改為 `{ success:true, rules:[], noFixedDepartments:[] }`。稽核斷言（:229-238）用 toMatchObject，不必改。
- [ ] **Step 2: 執行確認失敗**：`cd backend && npx jest tests/attendance-rules.test.js tests/attendance-today.test.js tests/absent-days-api.test.js`
- [ ] **Step 3: 實作** store 兩個函式與路由。
- [ ] **Step 4: 執行確認通過**：同上，再跑 `npx jest` 全部通過。
- [ ] **Step 5: Commit**：`feat(attendance): 部門可標記為不用設上班時間（後端）`

### Task 2: 前端判斷與設定面板

**Files:**
- Modify: `components/attendance/attendanceModel.ts:75-95`（`TodayResponse`）、`:518-562`
- Modify: `components/attendance/ShiftRulesSheet.tsx`、`services/api.ts:805-820`
- Modify: `components/attendance/TodayBoard.tsx:25-40`、`:379-381`（只換函式，畫面與文字不變）
- Test: `backend/tests/attendance-model.test.js`

**Interfaces:**
- Consumes: Task 1 的 HTTP。
- Produces（model；`noFixed` 一律可省略，省略視為 `[]`）：
  - `pendingRuleDepts(rows, noFixed?) -> Array<{ id: string; count: number }>`：`hasRule===false` 且不在 noFixed 的部門，依第一次出現的順序。取代 `unsetDeptCount`。
  - `noFixedWithPeople(rows, noFixed?) -> Array<{ id: string; count: number }>`
  - `ruleScopeState(rows, noFixed?) -> 'HAS_TIME' | 'UNSET' | 'ALL_NO_FIXED'`：有任一列 `hasRule` → `HAS_TIME`；名單空或還有待處理部門 → `UNSET`；否則 `ALL_NO_FIXED`。取代 `allRulesUnset`；空名單在 TodayBoard 仍顯示數字 0（呼叫端加 `rows.length > 0`）。兩個舊函式刪除，測試 `attendance-model.test.js:558-566` 改寫成新函式。
  - `dashCardInfo(rows, summary, noFixed?)`：多回 `allNoFixed: boolean`（＝`ruleScopeState` 為 ALL_NO_FIXED，空名單為 false），`unset` 意義不變。測試 `:889` 的 toEqual 補上此欄。
  - `showAllClear(rows, summary, noFixed?)`：先去掉標記部門的列，剩下非空且都 `hasRule` 且沒到、遲到為 0。
  - `TodayResponse.noFixedDepartments?: string[]`
- Produces（api）：
  - `getShiftRules(): Promise<{ rules: ShiftRule[]; noFixedDepartments: string[] }>`（缺欄位補 `[]`；唯一呼叫端是面板）
  - `setNoFixedHours(departmentId, body: { noFixedHours: boolean; replaceTime?: true })`
- Produces（面板）：新增選用 prop `focusDeptId?: string`。

面板狀態：`Draft` 加 `noFixed: boolean`；`load()` 另存 `originalNoFixed: Set<string>`（來自 `noFixedDepartments`，標記部門不會出現在 `original`）。有變更＝`draft.noFixed` 與開啟時不同，或（沒勾時）時間／寬限與開啟時不同；所以「勾了又取消」不算變更，「標記→取消勾、沒填時間」算變更。已勾的列跳過時間與寬限驗證。

存檔時每個部門送什麼（「開啟時」＝上次 load 的值）：

| 開啟時 | 存檔時 | 送出 |
|---|---|---|
| 沒設 | 勾 | `{noFixedHours:true}` |
| 有時間 | 勾 | `{noFixedHours:true, replaceTime:true}` |
| 標記 | 沒勾、沒時間 | `{noFixedHours:false}` |
| 標記 | 沒勾、有時間 | 既有 `{startTime, graceMinutes}` |
| 其他 | | 既有行為 |

- [ ] **Step 1: 寫會失敗的 model 測試**：上述五個函式各自的單一、混合、空名單、省略 noFixed；混合至少含「A 有時間全準時＋B 標記 → showAllClear true」「全部標記 → showAllClear false、ALL_NO_FIXED」「A 標記＋B 沒設 → UNSET、待處理只有 B」。
- [ ] **Step 2: 執行確認失敗**：`cd backend && npx jest tests/attendance-model.test.js`
- [ ] **Step 3: 實作 model、api、面板，並把 TodayBoard 換成新函式。**
  - 面板勾選：`label` 包住整列、44px、文字「不用設時間（不判遲到、不算沒到）」、testid `att-shift-nofixed-<id>`。勾了：兩欄停用且顯示空白，草稿值留著；取消勾選即恢復。開啟時有時間又勾：顯示「儲存後會清除目前的 14:00」（實際時間）。已勾不顯示「未設定」。
  - 說明文字全文：「每個部門各自設定。晚於「上班時間＋寬限分鐘」才算遲到；沒設定的部門只顯示第一次打卡時間，不判遲到、不算沒到。忘記打卡的提醒不受影響。**跨午夜的夜班部門請勾「不用設時間」。** 目前沒有人的部門不會提醒。」粗體沿用現有 span。
  - `focusDeptId`：第一次載入完成後（用 ref 記住，只做一次；部分失敗後的 load 不再搶焦點）把該部門時間欄捲進畫面並 focus；該部門已是標記時改 focus 勾選框。
- [ ] **Step 4: 驗證**：`npx jest` 全過；根目錄 `npx tsc --noEmit` 錯誤數維持 15；`npm run build` 成功。e2e 在 Task 3 才全跑（此時 `attendance-board.spec.ts:118` 會紅，屬預期）。
- [ ] **Step 5: Commit**：`feat(attendance): 設定面板與判斷支援不用設時間`

### Task 3: 黃色提示、首頁小卡、灰字與瀏覽器測試

**Files:**
- Create: `components/attendance/RulesHint.tsx`
- Modify: `components/attendance/TodayBoard.tsx:462-484`、`:523-531`、名單下方
- Modify: `components/attendance/TodayDashCard.tsx:25`（改成 `dashCardInfo(res.rows, res.summary, res.noFixedDepartments)`）、`components/DashboardView.tsx:296`（傳 `isSupervisor={currentUser.role === Role.SUPERVISOR}`）
- Create: `tests/e2e-leave/tests/attendance-nofixed.spec.ts`（檔名要符合 `playwright.config.ts` 的 testMatch）
- Modify 既有 e2e，只改下列斷言：

| 位置 | 改成 |
|---|---|
| `attendance-ux.spec.ts:41` | `/還有 \d+ 個部門沒設定上班時間/` |
| `attendance-ux.spec.ts:42` | 「這些部門不會判遲到、沒到」 |
| `attendance-ux.spec.ts:47` | 「還有 1 個部門沒設定上班時間」 |
| `attendance-ux.spec.ts:59` | `att-rules-hint-set-${noRule.id}` |
| `attendance-ux.spec.ts:72-81`（U2） | 題意反轉：主管看不到 `att-rules-hint`；`att-count-overdue-note` 為「未設定上班時間，請經理設定」 |
| `attendance-ux2.spec.ts:300` | 「尚未設定上班時間，請經理設定」 |
| `attendance-ux2.spec.ts:380` | 「未設定上班時間，請經理設定」 |
| `attendance-board.spec.ts:118` | 「跨午夜的夜班部門請勾「不用設時間」」 |

**Interfaces:**
- Consumes: Task 2 的 `pendingRuleDepts`、`noFixedWithPeople`、`ruleScopeState`、`api.attendance.setNoFixedHours`、面板 `focusDeptId`。
- Produces: `RulesHint({ pending, getDeptName, onSetTime(deptId), onChanged(): void })`（`onChanged` 就是呼叫 TodayBoard 的 `load(true)`，不看結果），只在 `canSetRules` 時由 TodayBoard 渲染，且 TodayBoard 在場期間不因 `pending` 變空而卸載。

行為：
- 元件自己保存「剛標記的部門」與最上方訊息；`filterDept` 改變時清空（用 `key={filterDept}`）。
- 按「不用設時間」→ 該列兩顆按鈕停用 → 成功：移到復原列「已標為不用設時間」＋［復原］，呼叫 `onChanged`。失敗：該列顯示錯誤、按鈕恢復。409：訊息放最上方 6 秒並呼叫 `onChanged`。
- 每一列的狀態由元件自己記（標記時把部門 id 與人數一起存下），不依賴重新載入是否成功：
  - 剛標記（復原列）：不論 `pending` 有沒有它都顯示復原列。不算進標題的 N。
  - 按「復原」送 `{noFixedHours:false}`，等待時［復原］停用並顯示「復原中…」。PUT 成功就**立刻**換回兩顆按鈕的列（狀態「剛復原」），再呼叫 `onChanged`，不等它。
  - 剛復原：`pending` 已含該部門就丟掉這筆本地記錄、改用 `pending` 的；還沒含就用本地記錄顯示兩顆按鈕。算進標題的 N。部門若已沒有人，或別人剛替它設了時間，這列留到離開頁面、切換部門或按下去得到 409 為止，接受。
  - 409：訊息放最上方並移除該列的本地記錄；其他失敗：該列顯示錯誤、［復原］恢復可按。
- 沒有待處理時沒有黃底與標題；也沒有復原列與訊息時，只留一個常駐、看不見的 `role="status"` 容器（`sr-only`），成功、復原、409 的文字也寫進去讓讀屏念出。`att-rules-hint` 這個 testid 只放在黃底區塊上。
- 版面：每列 `flex-col sm:flex-row`，手機兩顆按鈕各占一半寬。
- 首頁小卡 `att-dash-unset` 文字：`allNoFixed`＝「不判遲到與沒到」；否則 `unset` 時 SUPERVISOR＝「尚未設定上班時間，請經理設定」，其他人照舊。
- testid：`att-rules-hint`（沿用）、`att-rules-hint-row-<id>`、`att-rules-hint-set-<id>`、`att-rules-hint-nofixed-<id>`、`att-rules-hint-undo-<id>`、`att-rules-hint-msg`。
- 計數卡說明（`att-count-*-note`）：UNSET「未設定上班時間」（SUPERVISOR 加「，請經理設定」）；ALL_NO_FIXED「不判遲到與沒到」。SUPERVISOR 由 `!canSetRules` 判斷（員工看不到總覽）。
- 灰字 testid `att-nofixed-note`，放在整個名單條件區塊之外、其後（名單為空或篩選後沒人也照規則顯示）；篩選計數卡時也顯示；文字「已標為不用設時間：營運管理部（3 人），不判遲到與沒到」，多個部門用「、」分隔。

- [ ] **Step 1: 寫會失敗的 e2e**。用 `helpers.ts` 的 `createDept`／`createUser`／`setShiftRuleApi`，另加 helper `setNoFixedApi(deptId, body)`。資料庫會累積別的部門：一律先用 `att-dept-filter` 鎖定自己建的部門，只斷言該部門的列與灰字，不看全公司有沒有提示：
  - 「不用設時間 → 復原 → 不用設時間 → 重新整理後該部門的列為 0、灰字含該部門」，360px 與 1280px 各一次；360px 檢查沒有橫向捲動、兩顆按鈕高度 ≥44、寬度差 ≤2px
  - 「自動更新後復原列還在」用既有 `__attRefreshMs`
  - 「API 先設 14:00，再按舊畫面的不用設時間：最上方出現 已設定為 14:00，資料仍是 14:00」；「復原」同樣一題
  - 「面板開啟後 API 設 14:00，再勾選存檔：出現錯誤，資料仍是 14:00」
  - 「設時間：面板打開且焦點在該部門時間欄」
  - 「面板勾已有時間的部門：出現會清除的提醒，存檔後是標記」
  - 「面板：標記的部門取消勾選、不填時間就存檔 → 回到沒設」；「面板：勾了又取消 → 顯示沒有任何變更」
  - 「PUT 被攔截成 500：該列有錯誤字、兩顆按鈕可再按」
  - 「復原時攔截 /today 回 500：該部門那一列仍在、兩顆按鈕可按」
  - 「復原列出現時，常駐的 role=status 容器含『已標為不用設時間』」
  - 「面板兩個部門一成一敗：成功的已存、失敗的那列有錯誤，且焦點不跳回 focusDeptId」（用路由攔截讓其中一個 PUT 回 500）
  - 「切換部門篩選後復原列清空」
  - 「主管：看不到提示；灰字只有自己部門；自己部門標記後首頁小卡與計數卡寫不判遲到與沒到」
  - 混合部門的「目前沒有人沒到或遲到」由 Task 2 的 model 測試涵蓋，不寫 e2e
- [ ] **Step 2: 執行確認失敗**：依 `tests/e2e-leave/README.md` 跑該檔。
- [ ] **Step 3: 實作** RulesHint 與 TodayBoard。
- [ ] **Step 4: 驗證**：新檔與所有 `attendance-*.spec.ts`、`absent-day.spec.ts` 通過；jest 全過；tsc 15；build 成功。頁面 Console 無紅字。附 360px 與桌機截圖路徑。
- [ ] **Step 5: Commit**：`feat(attendance): 黃色提示可直接按不用設時間`

### Task 4: 獨立驗證（不寫功能）

- [ ] 由沒參與實作的人逐條對照規格打勾，並跑 jest、tsc、build、完整 e2e。
- [ ] 退回舊版實測（只用本機測試資料庫的副本）：
  1. `git worktree add <repo 外的暫存路徑> 33b3f17`，node_modules 用目錄連結指到主工作區（根目錄與 backend 各一），前端在該 worktree 用 vite dev 啟動，不需要 build；移除 worktree 前先移除連結，不要連同主工作區的 node_modules 一起刪掉；不要在主工作區切換版本。
  2. 新版後端開副本，標記部門 A，記下該列的 `updated_at`，停掉後端。新舊後端不可同時開同一個檔。
  3. 舊版後端＋舊版前端開同一個副本：總覽 200 且 A 顯示為沒設；面板把部門 B 設成 09:00 存檔，A 的列不變；`/days` 200。舊版 `/days` 對 A 的 `late` 是 `false` 而不是 `null`，這是讀程式推得的預期（前端只認 `=== true`，畫面相同）；以實測為準，不符就回報，不要自行解釋。
  4. 停掉舊版，換回新版：A 仍是標記、`updated_at` 沒變。移除暫時的 worktree。
- [ ] 人工審查項：`setNoFixedHours` 的讀取、檢查、寫入在同一個交易裡（同步程式無法用測試證明）。
- [ ] 結果寫進本計畫末尾「驗證結果」，commit。

## 驗證結果（2026-12-17，由沒參與實作的 AI 執行，版本 5b392bc）

- 規格 20 條：19 條符合；1 條用字不同（畫面「沒設定上班時間」、文件「沒設上班時間」），已改文件配合畫面。
- 後端 jest 1435 過；根目錄 tsc 15 個既有錯誤，沒有新增；build 成功。
- 瀏覽器測試（attendance-*、absent-day）乾淨測試庫、標準逾時：92 過、0 失敗。
- 退回 33b3f17 實測：舊版總覽、面板、/days 都正常；標記部門顯示為沒設；舊面板改別的部門，標記列不變；換回新版後標記還在、updated_at 沒變。舊版 /days 對標記部門的 late 是 false，與預期相符。
- setNoFixedHours 的讀取、檢查、寫入在同一個交易裡。
- 對本機 API 手打 40 多筆（權限、非布林值、同時帶時間、空白部門 id、409），沒有找到漏洞。
- 既有、不在這次範圍：不存在的部門 id 也能寫入設定；壞 JSON 的 400 訊息是「伺服器內部錯誤」。
- 沒驗到：真正的並發競態（只靠審查交易程式）；人工看 F12（只靠測試的 Console 守門）。

實作與計畫不同的三處：
- 提示的 key 加上面板存檔次數：面板改了設定後，提示不再留著舊的「已標為不用設時間」。
- 部門 id 是空字串的列只顯示「未指定部門」，沒有按鈕。
- U3「A1 提示出現」改驗：提示的按鈕與沒到卡看得到，處理並重新整理後名單第一列完整看得到。
