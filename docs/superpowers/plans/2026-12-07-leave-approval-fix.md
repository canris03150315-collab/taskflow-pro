# 請假審核修復＋排假改進計畫（2026-12-07）

分支：`fix/leave-approval-2026-12-07`。不部署（部署等老闆一句話）。不動正式站資料。

## 0. 問題與證據

老闆回報：「特休主管沒辦法審核」；另要檢討排假／假表。三位審查員（後端 A、前端 B、設計 C）獨立看完，主對話複核過下列事實。

「主管審不了／看不到」的原因，依可能性：

| # | 原因 | 證據 |
|---|---|---|
| C1 | 用登入表單登入後 `leaves` 是空的，重新整理才有 | `App.tsx:554-562` handleLogin 沒抓 leaves（已複核） |
| C2 | 批准／駁回後整頁換成載入畫面、元件重掛、跳回「月度排班」分頁 | `App.tsx:1969` onRefresh=`loadData(true)` → `App.tsx:198` setIsLoading(true) → `:1513`；`LeaveManagementView.tsx:65` 預設 schedule（已複核） |
| C3 | 狀態 `CONFLICT` 的單，前端有批准／覆蓋批准／駁回鈕，後端一律 400 | `leaves.js:172`、`:241`（本機 API 實測） |
| C4 | AI 助理／service API／總部建的假單 `department_id=''`，主管清單查不到、硬批 403；員工調部門後舊單掛在舊部門 | `service-api.js:310`、`central/super-ai.js:557`、`ai-assistant.js:303`；`leaves.js:19`、`:167`（A 席記憶體 DB 實測） |
| C5 | 舊資料／AI 寫入的 `leave_type` 是中文（'特休'），徽章空白、篩選「特休」會濾掉 | `LeaveManagementView.tsx:146`、`:1394`；`ai-assistant.js:803` |
| C6 | 頁面預設開排班分頁，沒有「待審 N 張」；排班分頁的鈕叫「假表審核」但只審排班 | `LeaveManagementView.tsx:65`、`:666-682`、`:717` |
| C7 | 沒接 `LEAVE_*` WebSocket，員工新送的單主管不重整看不到 | `App.tsx:303-415` |
| C8 | 主管自己的單也顯示批准鈕，按了 400 | `LeaveManagementView.tsx:1400`、`leaves.js:162` |
| C9 | EMPLOYEE＋`APPROVE_LEAVES` 權限的人只拿得到自己的單 | `leaves.js:21-24` |

正式站哪一條在發生無法查（唯讀查詢被權限擋下），所以 C1–C9 全修。

## 1. 範圍決定

做：讓主管一定看得到、批得了、批完看得到結果；排假審核補上基本防護；把會寫壞資料的入口關掉；補測試。
不做（三位一致或多數認為不值得）：特休額度／年資、強制套用請假規則（同時請假上限、提前天數）、排假截止日強制、兩套表合併、排假的 WebSocket 廣播（`server.js:133` wsServer 為 null，維持現狀）、半天假、行事曆分頁。
不跑任何正式站資料遷移：部門改用「申請人現在的部門」即時判斷，假別用對照表即時正規化，舊單不用改。

## 2. 後端（`backend/dist/`，編譯後 JS 直接改）

### B0 `backend/dist/database-v2.js`
- `run()`（約 450–455 行）現在不回傳任何東西。改成 `return stmt.run(...params);`，讓呼叫端拿得到 `{changes, lastInsertRowid}`。既有呼叫端沒有人用回傳值，向下相容。B2／B3 的「`changes===0` → 409」靠這個。

### B1 新檔 `backend/dist/utils/leave-policy.js`（共用，CommonJS）
- `LEAVE_TYPE_CODES = ['SICK','PERSONAL','ANNUAL','MARRIAGE','BEREAVEMENT','MATERNITY','MENSTRUAL']`
- `normalizeLeaveType(v)`：中文→代碼（病假 SICK、事假 PERSONAL、特休／年假 ANNUAL、婚假 MARRIAGE、喪假 BEREAVEMENT、產假 MATERNITY、生理假 MENSTRUAL）；已是代碼原樣回；不認得回 `null`。
- `todayTaipei()`：回 UTC+8 的 `YYYY-MM-DD`（三間公司都在 UTC+8）。
- `permList(user)`：`permissions` 可能是 undefined、陣列或 JSON 字串，一律轉成陣列（解析失敗回 `[]`）；本檔所有權限判斷都走它，不直接 `.includes`。
- `reviewScope(user)`：`'ALL'`＝BOSS、MANAGER、或 SUPERVISOR 且有 `APPROVE_LEAVES`；`'DEPT'`＝SUPERVISOR、或 EMPLOYEE 且有 `APPROVE_LEAVES`；否則 `'NONE'`。（SUPERVISOR＋權限跨部門＝沿用排假 `schedules.js:17-21` 既有行為，兩套統一。）
- `canReview(user, ownerId, ownerDept)` → `{ok, status, error}`：
  - scope NONE → 403「權限不足」
  - 本人的單且非 BOSS → 400「不可審核自己的申請，請由上一層主管處理」（BOSS 上面沒有人，允許自審）
  - scope DEPT 且 `ownerDept !== user.department` → 403「只能審核自己部門的申請」
- `ownerDept` 一律＝申請人**現在**的 `users.department`；使用者已不存在時退回單上的 `department_id`。

### B2 `routes/leaves.js`
- GET `/`：scope ALL 全部；DEPT＝`LEFT JOIN users u ON u.id = l.user_id WHERE COALESCE(NULLIF(u.department,''), l.department_id) = ? OR l.user_id = ?`；NONE 只有自己。回傳每筆的 `leave_type` 經 normalize（不認得保留原值）、`department_id` 回申請人現在的部門。
- GET `/:id`：本人或 `canReview` 通過才可看（不套「自己的單」那條）。
- POST `/`：
  - `leave_type` 經 normalize，不認得 400；日期必須 `YYYY-MM-DD`；`end_date >= start_date` 否則 400；「今天」用 `todayTaipei()`。
  - `days` 後端重算＝日曆天數（含頭尾），忽略前端傳值。
  - 與本人 `PENDING`／`APPROVED` 的單日期重疊 → **409**「你在這段期間已有假單（起–迄）」，不再建立 `CONFLICT` 單。重疊判斷不計 `CONFLICT`／`REJECTED`／`CANCELLED`。
  - `department_id` 寫申請人現在的部門。
- POST `/:id/approve`、`/:id/reject`：用 `canReview`；可處理的狀態＝`PENDING` 或 `CONFLICT`（讓舊衝突單有出口），其餘 400；UPDATE 加 `AND status IN ('PENDING','CONFLICT')`，`changes===0` 回 409「此假單已被處理」。approve 遇 CONFLICT 自動記 `conflict_override=1`。reject 需要非空白 `approval_notes`，否則 400。
- DELETE `/:id`（取消）：本人，或 `canReview` 通過者（主管可取消本部門的單）。只有 `PENDING`／`CONFLICT`／`APPROVED` 可取消，其餘 400（不覆蓋已駁回、已取消的紀錄）。
- PUT `/rules/:departmentId`：缺的欄位保留舊值；值必須是 ≥0 整數否則 400。（GET 不動。）

### B3 `routes/schedules.js`
- GET `/`：改用 `reviewScope`（ALL 全部；DEPT＝本部門全部＋自己的；NONE＝自己的＋本部門 APPROVED），部門用申請人現在的部門。
- POST `/`：`year` 2020–2100、`month` 1–12；`selectedDays` 必須是 1..當月天數的不重複整數陣列、至少 1 天；超過該部門 `schedule_rules.max_days_per_month`（沒有規則列用 8）→ 400；同人同年月已有 `PENDING` 或 `APPROVED` → 409「這個月已送過假表」；`total_days` 後端算。
- POST `/:id/approve`、`/:id/reject`：`canReview`；只收 `PENDING`，其餘 400；UPDATE 帶狀態條件。reject 需要非空白 `review_notes`。
- PUT `/:id`（主管調整）：`canReview`，規則與審核完全相同（BOSS 可調自己的，其他人不可調自己的）；`selectedDays` 驗證同 POST（缺 → 400，不是 500）；只可調 `PENDING`／`APPROVED`。人力計算的 `deptUsers` 排除 `is_active=0`；`min_on_duty_staff` 為 null 時用 3。
- DELETE `/:id`：本人可撤回自己 `PENDING` 的單（直接刪除該列）；`canReview` 通過者可取消 `APPROVED`（維持現行 CANCELLED 行為）；MANAGER 改為全域（與其他路由一致）。
- GET `/rules/:departmentId`：沒有規則列時回預設值物件，不再 INSERT。
- PUT `/rules/:departmentId`：缺欄位保留舊值、≥0 整數驗證；權限＝BOSS／MANAGER／該部門 SUPERVISOR／有 `MANAGE_LEAVE_RULES` 且同部門（與 leaves 規則一致）。

### B4 AI／service 路徑（`routes/ai-assistant.js`、`routes/service-api.js`、`routes/central/super-ai.js`）
- 建假單：`department_id` 查 `users.department`；`leave_type` 經 normalize（不認得維持原字串，不擋）。
- 核准／駁回假單：只處理 `PENDING`／`CONFLICT`，其餘回錯誤訊息；`ai-assistant.js`（以登入者身分）另套 `canReview`。service／總部路徑是老闆層級，只加狀態檢查。
- 只改這幾段，不動其他 AI 邏輯。

## 3. 前端

### F0 審核範圍（前後端同一套）
- `LeaveManagementView.tsx` 內新增 `reviewScope`：`'ALL'`＝BOSS、MANAGER、或 SUPERVISOR 且 `currentUser.permissions?.includes('APPROVE_LEAVES')`；`'DEPT'`＝SUPERVISOR、或 EMPLOYEE 且 `permissions?.includes('APPROVE_LEAVES')`；否則 `'NONE'`。
- **不可用 `hasPermission()`**：它對 BOSS／MANAGER／SUPERVISOR 恆回 true（`types.ts:76-84`），會讓每個主管都被當成可跨部門。
- `canApprove`＝scope 不是 NONE。`canReviewItem(ownerId)`＝`canApprove` 且（不是本人的單，或我是 BOSS）。批准／駁回／調整／取消已批准等所有審核鈕、兩個待審數，全部用 `canReviewItem`。

### F1 `App.tsx`
- `handleLogin` 補 `api.leaves.getAll()`＋`setLeaves`：加在 `Promise.allSettled` 陣列**最後**（不要插中間，`results[6]` 是 settings）；抓失敗時 `setLeaves([])`。
- `handleLogout` 明確 `setLeaves([])`（現況是靠 getAll 吞錯誤回 `[]` 意外清掉的；F2 改掉後不清會讓下一個登入的人看到上一個人的假單）。
- 新增 `refreshLeaves()`：只重抓假單；失敗保留舊清單並 toast。`LeaveManagementView` 的 `onRefresh` 改用它（不再 `loadData(true)`）。
- WebSocket `handleMessage` 加 `LEAVE_CREATED`／`LEAVE_UPDATED`／`LEAVE_DELETED` → 靜默 `refreshLeaves()`（不跳 toast，否則每個人每次都被彈訊息）。

### F2 `services/api.ts`
- `leaves.getAll` 不再吞錯誤（讓呼叫端決定）；`loadData` 用的是 `Promise.allSettled`，失敗時不覆蓋。
- 刪除沒有後端的 `leaves.update`。

### F3 `components/LeaveManagementView.tsx`
- 假別：`LEAVE_TYPES` 查找與篩選都先過 `normalizeLeaveType`（同後端對照表）；查不到顯示原字串，不再空白。
- 待審數：`pendingLeaveCount`＝狀態 PENDING／CONFLICT 且 `canReviewItem(leave.user_id)` 的單數；`pendingScheduleCount`＝PENDING 且 `canReviewItem(schedule.user_id)` 的排假數。`canApprove` 為 false 時兩者為 0、不顯示。分頁標籤顯示「請假管理 (N)」，排班分頁的「假表審核」鈕改名「排假審核 (N)」。
- 預設分頁：`canApprove` 且 `pendingLeaveCount > 0` 時開「請假管理」，否則維持排班（只在第一次掛載決定）。
- 請假清單排序：待審（PENDING／CONFLICT）在前，其餘照原順序。
- 批准鈕：`canReviewItem` 為 false 的自己的單不顯示，改顯示小字「需由上一層主管審核」；刪掉「覆蓋批准」鈕，CONFLICT 單的「批准」直接送 `conflict_override:true`，並顯示「與本人另一張假單重疊」提示。
- 取消鈕：狀態為 PENDING／CONFLICT／APPROVED，且（本人或 `canReviewItem(leave.user_id)`）才顯示（與 B2 DELETE 一致；已駁回、已取消的單沒有取消鈕）。
- 駁回（請假與排假兩處）：不用 `prompt()`，改頁內小視窗（textarea＋確定／取消，空白不可送）。
- 送出申請假期、送出排假：加 `submitting` 鎖，送出中按鈕 disabled。
- 申請假期表單：起始日 `min`＝今天、結束日 `min`＝起始日；起始日改到比結束日晚時清空結束日；天數欄改唯讀（隨日期自動算）。
- 請假分頁的「規則設定」鈕移除（規則沒有被後端套用，且現況會把排班的值寫進請假規則表）；`handleUpdateRules` 與相關死碼一併刪。排班的規則設定保留，截止日預設值與 `loadScheduleRules` 的後備值（`|| 3`）都改 25，與後端一致；`handleSaveScheduleRules` 的目標部門＝scope ALL 用 `selectedDepartment`，否則用自己部門。
- 部門下拉：只有 scope `'ALL'` 看得到（全部部門）；其他人 `selectedDepartment` 固定為自己部門、不顯示下拉。
- 排假清單：狀態 `CANCELLED` 顯示「已取消」；待審在前；批准／駁回／調整／取消已批准四顆鈕都改用 `canReviewItem(schedule.user_id)`，自己的單（BOSS 例外）不顯示、改顯示「需由上一層主管審核」；自己 PENDING 的假表有「撤回」鈕（確認文字用「撤回」，不是「標記為已取消」）。
- 「今日排班」卡固定用真正的今天：日期與資料來源都用真實的今年今月（`getUsersOnDuty` 改成接受年、月、日參數，已批准排假與假單都依傳入的年月篩，不讀 `selectedMonth`）；月曆格子照舊傳 `selectedMonth`。

## 4. 測試

- 後端：`backend/tests/*.test.js`，jest（已裝）＋ Node 內建 `fetch` 打 `app.listen(0)`，不加新套件（jest 環境下 `fetch` 若不可用，改用 Node 內建 `http`）。每個測試檔在 `os.tmpdir()` 下開獨立資料夾建 `SecureDatabase`（`.db-key` 會寫在同資料夾，測完整個資料夾刪掉；記得呼叫初始化方法建表），掛迷你 express（設 `req.db`，掛 `leavesRoutes`、`schedulesRoutes(db, null)`），自己簽 JWT。不碰 `backend/data/`、不碰正式站。
- 端對端：Playwright 腳本打本機 `http://localhost:3000`（後端 3001），新檔放 `tests/e2e/`；不寫正式站。
- 三位審查員各出一批測試（後端權限狀態／前端流程／對抗式邊界），主對話全跑到全綠，再用瀏覽器 MCP 以員工、主管、老闆三個身分實際點一輪（看→點→看，一次一步）。
- 既有檢查：`npm run lint`、`npx tsc --noEmit`（若專案原本可過）、`npm run build`。

## 5. 驗收條件

1. 主管登入（登入表單，不重整）→ 請假管理 → 看得到本部門待審特休，分頁上有數字。
2. 主管按批准 → 留在請假管理分頁、該單變已批准、沒有整頁載入畫面。
3. 舊 `CONFLICT` 單：主管可批准、可駁回。新申請重疊 → 當場被擋（409），不產生 CONFLICT。
4. `department_id=''` 的單、調過部門的員工的單：現任部門主管看得到、批得了；舊部門主管看不到。
5. `leave_type='特休'` 的舊單：有「特休」徽章，篩選「特休」找得到。
6. 主管自己的單沒有批准鈕，由 BOSS／MANAGER 批；MANAGER 自己的單由 BOSS 批；只有 BOSS 可批自己的。
7. 排假：別部門主管批 → 403；已駁回再批 → 400；自己批自己 → 400；`selectedDays` 亂填 → 400；主管看自己的排假沒有審核鈕。
8. 員工送出特休後，主管畫面不重整就多一張。
9. 沒有勾「審核請假」權限的主管看不到部門下拉。
10. 駁回流程不出現瀏覽器原生 `prompt()`，空白備註送不出去。
11. 登出後換另一個帳號登入，看不到上一個人的假單。
12. 全部自動測試通過；lint／build 通過。

## 6. 假設（老闆沒指定，先這樣定，不對再改）

- BOSS 可以批自己的假（上面沒有人）。
- 有「審核請假」權限的主管可跨部門審（沿用排假現況）；沒有的只審自己部門。
- 重疊的假直接擋下來，不再讓它進「有衝突」。
- 「假表審核」鈕改名「排假審核」。
- 請假規則設定鈕先拿掉（原本就沒有作用）。

## 7. 已知限制與部署前要確認的事

- **部署前請老闆確認**：正式站若有主管在人員設定裡勾了「審核假期」，改版後這些主管會變成可跨部門審核請假單（排假現在就已經是這樣）。不想要的話，把勾拿掉即可，不用改程式。
- 有全域審核範圍的主管（勾了權限的）可以審經理／老闆的單，只擋本人。這輪不加「不能審階級比自己高的人」。
- 批准舊 CONFLICT 單時，若它和同一人另一張已批准的假重疊，會出現兩張重疊的已批准假單；畫面上有重疊提示，由主管判斷。
- 員工不能自己取消「已批准」的排假（前端原本就沒有這顆鈕），要請主管取消。
- AI 助理／service API 建的假單不會廣播，主管畫面要到下次重整或下一次有人送單時才會出現。

## 8. 投票紀錄

- 第一輪：A NOT OK（B0 wrapper 不回傳 changes）、B NOT OK（F0 hasPermission、登出殘留、今日卡資料來源、排假自審鈕）、C NOT OK（F0、排假自審鈕）。以上全數改入本版。
