# 部門數據中心優化：實作計畫 v3

日期：2026-12-08　分支：`feat/datacenter-upgrade`（從 `master`＝`a8ea354` 開）

來源：三位評審提案與互評、反對者第一輪（暫存目錄 `scratchpad\datacenter\proposal-{1,2,3}.md`、`score-by-{1,2,3}.md`、`opposition-round1.md`）。老闆裁示：**甲 1–5、乙 1–6 全部做；績效權限照預設；做完由三位評審打分，三位都要 90 分以上。**

v3：採納反對者第一輪 B1–B4、I1–I12、M1–M10、M12–M14（M11 列入「發現」），與第二輪 B5、I13–I15、M15–M24。

清單對照（老闆看到的編號 → 本計畫章節）：甲1 績效權限 → 3.1；甲2 公費全公司與子部門 → 3.2 公費、3.3；甲3 工作報表進頁為空 → 4.1（數據中心自己按需載入）；甲4 工作報表與任務 50 筆上限 → 3.2；甲5 台灣時間 → 3.2、4.2；乙1 載入失敗與起迄顛倒 → 4.1、4.2；乙2 快選、骨架、空狀態 → 4.2；乙3 績效月份 → 4.2；乙4 摘要 → 4.4；乙5 手機與中文標籤 → 4.2、4.3；乙6 匯出 → 4.5。

出勤分頁（`components/attendance/`、`AttendanceWidget`、`backend/dist/routes/attendance.js`、`backend/dist/utils/attendance-*.js`、`backend/tests/attendance-*.test.js`）昨天剛上線，本案**一個字都不改**。唯一例外見 4.2「共用框架對出勤的影響」。

---

## 1. 範圍與不做的事

做：`components/DepartmentDataView.tsx` 的工作報表、任務概況、公費收支、績效考核四個分頁與共用框架；支撐它們的新後端端點；績效 API 權限；`components/PerformanceView.tsx` 的**最小修改**（只為了配合新權限，見 3.1 末）。

不做：圖表與趨勢；新增前端路由或拆頁；無限捲動；換圖示套件；即時重算績效比率；資料庫欄位或索引變更（**零 schema 變更**）；`App.tsx` 初次載入清單（不加任何初次載入，理由見 6.1）；`PerformanceView.v2.tsx`（沒有掛載）；既有端點 `GET /api/work-logs`、`GET /api/tasks`、`GET /api/finance` 的行為。

## 2. 既有事實與陷阱（實作前必讀；皆經反對者開檔查證）

- 後端以 `backend/dist/*.js` 為原始碼（CommonJS）。`database-v2.js` 的 `runAsync`（`:506-508`）不 return 也不 await、`logAction`（`:524`）沒有 await：寫入錯誤會變成 unhandledRejection，`index.js:248` 會 `process.exit(1)`。**本案所有寫入一律同步**（原生連線 `db.db || db` → `prepare().run()`），照 `backend/dist/utils/attendance-store.js` 的作法；禁止用 `db.logAction`、`runAsync`。
- 時間字串有三套規則，不可混用：
  - `tasks.created_at`：可能是 `…Z`、`…+08:00`、或 `YYYY-MM-DD HH:MM:SS`（空格、**沒有時區＝UTC**）。SQL 一律用 `julianday(欄位) >= julianday(?) AND julianday(欄位) < julianday(?)`，不得用字串比較。
  - `finance_records.date`：`YYYY-MM-DD` 的營業日字串，**直接比字串** `date >= ? AND date <= ?`。
  - 出勤的「沒有時區＝+8」是出勤自己的規則，**不得**拿 `attendanceModel.parseStored` 來解讀任務的時間。
- 營業時區固定 UTC+8；正式站容器時區 UTC；瀏覽器時區不保證是台灣。任何「今天」「某日起訖」不得用 `getHours`、`toLocale*`、`getTimezoneOffset`、`toISOString().slice(0,10)`。
- `req.user` 是驗證時從資料庫撈出的整列（`middleware/auth.js:25-45`），`role`、`department` 是最新值。
- 員工打 `/users` 會 403，前端拿到的 `users` 是**空陣列**（`api.ts:184-189`）。所以前端不能靠 `users` 查姓名與部門，必須由後端在回應裡帶出。
- `performance_reviews` 沒有（對象、月份）唯一鍵；現行績效頁新建時 id 由前端編（`PerformanceView.tsx:49` `rev-${Date.now()}`），同畫面存兩次就多一列，**正式站可能已有重複列**。
- 評分輸入範圍 1–5（`PerformanceView.tsx:213-261`）；`api.performance.getUserStats` 是寫死的假資料、不打網路（`api.ts:964-967`），不處理。
- 公費狀態：新增寫 `PENDING`，確認後寫 `CONFIRMED`（`finance.js:206`）；前端舊畫面只認 `COMPLETED`。金額是整數。
- 任務狀態值有中文與英文兩套（`tasks.js:80` `STATUS_EN_TO_CN`）；`urgency` 有 `low/medium/high/urgent` 與 `低/中/高/緊急` 兩套。
- `tasks.js:177` 已有 `router.get('/:id')`：**新路由 `/range` 必須註冊在它之前**。
- `attendanceModel.ts` 刻意零 import，它的 jest 是單檔轉譯載入（`backend/tests/attendance-model.test.js:14-18`）。**不搬動它的任何函式。**
- jest 測試庫（`database-v2.js` 建表）沒有 `performance_reviews` 表、`departments` 沒有 `parent_department_id`；`tests/helpers/testApp.js:28-45` 只補了三個欄位。
- e2e 執行目錄 `C:/tmp/e2e-taskflow-local/`，repo 副本 `tests/e2e-leave/`，個別檔案用 cp 同步、不可 rm -rf；`testMatch` 要加 `datacenter`。出勤相關 e2e 不可跨午夜跑（23:30–00:15 避開）。jest 與 e2e 不可同時跑。tsc 既有錯誤基準 15，不得增加。

## 3. 後端

### 3.0 可見範圍總表（四個新端點與績效舊端點共用同一套）

新檔 `backend/dist/utils/datacenter-scope.js`（純函式＋少量同步查詢）。

| 角色 | 可見的人 | `department` 參數 |
|---|---|---|
| BOSS、MANAGER | 全公司 | 省略或 `ALL`＝全公司；指定部門＝該部門**含所有子部門** |
| SUPERVISOR | 自己部門的人（**精確比對，不含子部門**） | 忽略，一律收斂成自己部門 |
| EMPLOYEE | 只有自己 | 忽略 |

- 越權的參數不報錯，靜默收斂到可見範圍。
- `deptSubtreeIds(rows, id)`：吃 `departments` 表的平面列（`id`、`parent_department_id`），回含自己的子孫 id 集合，用 visited 集合防循環。
- 「部門」一律指使用者**目前**的部門（員工調部門後，舊主管看不到他的歷史資料，這是預期行為）。

各分頁在上表之外的補充：

- **全公司（BOSS、MANAGER 且 `department` 省略或 `ALL`）一律不加任何人員或部門條件**——報表、任務、公費、績效都一樣，所以已刪除使用者的資料、完全沒指派的任務都會出現。
- 任務：**原則＝數據中心看得到的任務，一定是舊任務列表也看得到的任務**（不得因為本案讓任何角色看到更多）。
  - SUPERVISOR、EMPLOYEE：可見範圍逐字沿用 `tasks.js:106-115` 的現行條件（把那段抽成共用函式，舊端點改呼叫它，行為不得改變，用特性測試釘住），再加日期區間。不另外放寬、不另外收緊。
  - BOSS、MANAGER 指定部門時：`assigned_to_user_id` 或 `accepted_by_user_id` 的人屬於該部門子樹，**或** `target_department` 或 `assigned_to_department` 屬於該部門子樹。
- 公費（歸屬欄位：`owner_id` 是款項擁有者，`user_id` 是**記帳的人**，不可拿 `user_id` 判斷歸屬）：
  - SUPERVISOR、EMPLOYEE：逐字沿用現行 `financeService.js:8-28` 的可見範圍（主管＝`department_id = 自己部門`；員工＝自己部門的部門公費＋自己的個人記錄），再加日期區間。
  - BOSS、MANAGER 指定部門時：`department_id` 屬於該部門子樹，**或** 個人記錄的擁有者（`owner_id`，沒有才用 `user_id`）屬於該部門子樹。
  - 回應裡的 `userName`、`departmentName` 指的是**擁有者**與該筆的 `department_id`；另帶 `recordedByName`（記帳的人）。
- 績效：見 3.1。

### 3.1 績效（甲1）

新檔 `backend/dist/utils/performance-policy.js`（純函式）與 `backend/dist/utils/performance-store.js`（同步讀寫＋稽核；稽核函式自己寫一份十行內的同步版，前綴 `[Performance]`，不改 `attendance-store.js`）。

`canViewReview(viewer, target, review)`：
- BOSS、MANAGER：全部（含 target 已不存在的列）。
- SUPERVISOR：`target.department === viewer.department`（**兩邊都必須是非空字串**，空值或 null 的部門不算同部門）且 `target.role === 'EMPLOYEE'`。
- 任何角色：`target.id === viewer.id` 且 `review.status === 'PUBLISHED'`。
- 其餘不可。

`canWriteReview(viewer, target, existing)`（`existing` 可為 null）：
- **EMPLOYEE：一律先回通用的「你沒有評核權限」**，在任何目標檢查之前（員工不能靠回應文字探測某個使用者 id 存不存在、有沒有停用）。
- target 不存在或已停用（`is_active = 0`）：不可。
- `target.id === viewer.id`：只有 BOSS 可以。
- BOSS：可以。MANAGER：可以，但 target 是 BOSS 時不可。
- SUPERVISOR：同部門（兩邊非空）且 `target.role === 'EMPLOYEE'`；另外若 `existing` 的 `reviewer_id` 是 BOSS 或 MANAGER，不可（主管不能蓋掉上級寫的考核）。**空的或查不到的評核人不算上級**。
- **每次存檔 `reviewer_id` 都改成「這次操作的人」**，所以一旦老闆或經理存過一次，之後主管就不能再改（即使原本是主管寫的）；這是刻意的行為，見第 8 節。
- EMPLOYEE：不可。
- 狀態限制：`existing.status === 'PUBLISHED'` 時，只有 BOSS、MANAGER 能把它改回 `DRAFT`。

`computeScore({ taskCompletionRate, sopCompletionRate, attendanceRate, ratingWorkAttitude, ratingProfessionalism, ratingTeamwork })` → `{ totalScore, grade }`：公式逐字照 `PerformanceView.tsx:80-100`（三項比率平均 ×0.6 ＋ 三項評分總和 ÷15 ×100 ×0.4，`Math.round`；≥95 S、≥85 A、≥75 B、≥60 C、其餘 D）。

去重規則（全案一致）：同一（`target_user_id`、`period`）有多列時，**只認 `updated_at` 最新的一列**；排序明確寫成「`updated_at` 解析不出來（NULL）的排最後 → 再依時間新到舊 → 同時間取 `rowid` 最大」；其餘列不刪、不回傳、不計入任何數字。

`GET /api/performance/reviews`（既有，`PerformanceView.tsx:33` 在用）：參數 `period`、`userId` 不變；結果先去重，再用 `canViewReview` 過濾（一次查好相關使用者的 Map）；回應仍是陣列、欄位不變。

`GET /api/performance/reviews/range?periodFrom&periodTo&department`（新，數據中心用）：`YYYY-MM` 含頭尾，格式錯或 from>to 回 400，最長 24 個月；套 3.0 的部門條件與 `canViewReview`。作法固定為：SQL 取出月份區間內全部列 → JS 去重 → JS 套部門條件與 `canViewReview` → **`total` 是過濾後的列數**，再取前 2000 筆（績效資料量是「人數 × 月數」，不需要 SQL 分頁）。回 `{ items, total, truncated }`，每列多帶 `targetUserName`、`targetDepartmentId`、`targetDepartmentName`、`targetIsActive`、`reviewerName`（target 不存在時 `targetUserName: null`）。

`POST /api/performance/reviews`：
1. 驗證：`targetUserId` 必填；`period` 符合 `^\d{4}-(0[1-9]|1[0-2])$`；`status` 若有帶只能是 `DRAFT`／`PUBLISHED`；三項比率 0–100；三項評分 0–5（0 表示未評；**上限由原本的 0–10 收緊為 0–5**）；評分與比率必須是數字型別，**字串形式的數字（例如 `"4"`）回 400**，超過 5、負數也回 400；`managerComment` 字串、最長 2000 字。不合回 400 中文訊息。
2. 找既有列，**第 2–5 步整段在一個同步交易裡、中間不得有 await**：
   - **`existing` 永遠是（請求的 `targetUserId`、`period`）最新的那一列**（依去重規則），找不到就是新增。請求帶的 `id` **不用來決定要更新哪一列**——不論它是前端自編的 `rev-…`、舊的重複列、還是別人的考核 id，一律忽略（這樣拿舊重複列的 id 也繞不過上級保護，也不能拿來探測某個 id 存不存在）。**不回 404。**
   - `status`：請求沒帶時，更新沿用 `existing.status`，新增才是 `DRAFT`。
3. `canWriteReview(viewer, target, existing)` 不過 → 403 中文訊息（說明原因，例如「主管只能評核本部門的一般員工」）。權限檢查在任何「欄位比對」之前。
4. `totalScore`、`grade` 一律用 `computeScore` 算，忽略請求送來的值。`reviewer_id` 寫目前使用者。新增時 id 由後端產生。
5. 寫入後寫 `system_logs` 稽核（動作 `PERFORMANCE_REVIEW_SAVE`；內容含 target、period、前後 status、前後總分、是新增或更新），稽核失敗只記 log 不影響回應。
6. 回應：存好的那一列（欄位形狀同 GET）。

`components/PerformanceView.tsx` 最小修改（為了不讓現行流程壞掉，這是本案唯一允許動它的地方）：
- 存檔後用**伺服器回應**更新清單（現行是把自己組的 `toSave` 塞回去，`:102-108`），這樣 id、總分、評級都以後端為準。
- 「開始評核／修改」按鈕的顯示條件（`:307-309` 的 `canEdit`）改成與 `canWriteReview` **完全相同**的規則：主管只對本部門一般員工顯示；經理顯示但對老闆不顯示；本人不顯示（老闆除外）；對象已停用不顯示；主管遇到既有考核的評核人是老闆或經理時不顯示（評核人角色從 `users` 查，查不到視為上級、不顯示）。
- 存檔失敗時顯示後端回的中文訊息，而不是固定的「儲存失敗」。
- 不改版面、不改其他行為。

### 3.2 三支區間端點（甲2、甲3、甲4、甲5）

新檔 `backend/dist/utils/biz-range.js`：
- `parseBizRange(from, to)`：驗 `YYYY-MM-DD` 且為真實日期、from ≤ to、最長 366 天。回 `{ from, to, fromUtc, toUtcExclusive }`，後兩者是 UTC+8 當日 00:00 與迄日隔天 00:00 換成的 `…Z` 字串（供 `julianday()` 用）。錯誤丟帶中文訊息的例外，路由轉成 400。
- `bizDateOfStamp(s)`：把 `tasks` 的時間字串轉成營業日 `YYYY-MM-DD`。**用正規表示式自己拆**，只接受 `julianday()` 也認得的格式：`YYYY-MM-DD`、`YYYY-MM-DD[ T]HH:MM[:SS[.fff]]`，後面可接 `Z` 或 `±HH:MM`；沒有時區一律當 UTC（自己補 `Z` 後再算，**禁止把沒有時區的字串直接丟給 `Date.parse`／`new Date`**，那會照機器時區解讀）。其他格式（`+0800`、斜線日期、數字、空字串）回 null。這個函式要有「在不同 `TZ` 環境變數的子行程下結果相同」的測試。
- 解析不出來的列：SQL 的 `julianday()` 對它們回 NULL，會被區間條件排除。任務的區間端點另外回 `unparsedCount`（同樣的可見範圍下 `julianday(created_at) IS NULL` 的筆數），大於 0 時畫面在摘要列旁顯示「另有 N 筆時間格式無法辨識，未列入」。
- `bizDateOfDeadline(s)`：有時區就換算成營業日；只有日期就原樣；沒有時區的 `YYYY-MM-DDTHH:mm` 取它的日期部分（使用者輸入的牆上時間）；其餘 null。
- 「今天」重用 `utils/leave-policy.js` 的 `todayTaipei`。

`RANGE_CAP = 2000`。回應一律 `{ items, total, truncated }`：`total` 用同條件的 `COUNT(*)`，`items` 取最新的 2000 筆，`truncated = total > items.length`。欄位用駝峰，並由後端直接帶出姓名與部門，前端不必再查 `users`：

- `GET /api/work-logs/range?from&to&department`（寫在 `routes/work-logs.js`；工作報表分頁的資料來源）
  - 條件：`wl.date` 落在區間（營業日字串直接比）；可見範圍沿用 `GET /api/work-logs` 現行規則（BOSS／MANAGER 全公司、指定部門含子部門；SUPERVISOR＝自己部門；EMPLOYEE＝自己）。
  - 每列：`id`、`userId`、`userName`、`userIsActive`、`departmentId`、`departmentName`、`date`、`todayTasks`、`tomorrowTasks`、`notes`、`imageCount`、`createdAt`、`updatedAt`；不回圖片內容。
- `GET /api/tasks/range?from&to&department`（**註冊在 `:177` 的 `/:id` 之前**）
  - 條件：`julianday(created_at)` 落在區間；3.0 的任務規則；**包含已封存**。
  - **不載入 timeline**（不得照抄舊端點逐筆查詢的迴圈）。
  - 每列：欄位名對齊 `api.ts:253-271` 的駝峰對應，另加 `bizDate`、`deadlineBizDate`、`isOverdue`（有 `deadlineBizDate`、狀態不是已完成或已取消、且早於今天）、`ownerName`（負責人，沒有就接手人，再沒有就 null）、`departmentId`／`departmentName`（負責人或接手人的部門；沒有人就用 `target_department`，再沒有用 `assigned_to_department`）、`isArchived`。
- `GET /api/finance/range?from&to&department`
  - 條件：`date >= from AND date <= to`（字串）；3.0 的公費規則；`department=ALL` 時部門公費全部納入。
  - 每列：既有欄位駝峰化，另加 `userName`（擁有者）、`recordedByName`、`departmentName`、`settled`（`status` 為 `CONFIRMED` 或 `COMPLETED` 才是 true）。

三支都要：參數錯誤 400 中文訊息、未登入 401、查詢只讀。

### 3.3 不改但列入最終回報的發現

- **舊報表功能已於 2026-06-02 移除**（e016cc9 把 `/api/reports` 從 `server.js` 拿掉、migration `20260429120100_backup_and_drop_old_reports.js` 刪了表）。`App.tsx` 的 `reports` 狀態、`api.reports.*`、儀表板吃 `reports` 的區塊都是死碼（這次不清，列入回報）。工作報表分頁改接工作日誌 `/api/work-logs/range`；取代舊報表的是工作日誌，`App.tsx` 的 `ReportView`（選單「工作報表中心」）用的就是它。
- `users.js:27-29` 對主管回全公司名單。
- 公費 POST 預設日期用 UTC 日期（`finance.js:81`）。
- 正式站 `performance_reviews` 是否已有重複列（未查；本案的去重規則不論有無都正確）。

## 4. 前端

### 4.1 檔案切分與資料流

- `components/datacenter/dataCenterModel.ts`（純函式、零 React）。**可以** import `../attendance/attendanceModel` 的 `bizToday`、`addDaysStr`、`datePresetRange`、`exportButtonLabel`（只讀取、不修改該檔）。**不得 import `services/api.ts`**（它有 `import.meta`，測試載入器轉譯後會語法錯誤）；需要的型別自己在本檔定義或取自 `types.ts`。內容：
  - 快選定義（數據中心自己的，不擴充出勤的常數）：今天、近 7 天、近 30 天、本月、上月。前四個中與出勤重疊的直接呼叫 `datePresetRange`，「近 30 天」自己算（今天往前 29 天到今天）。
  - 預設區間：今天往前 30 天到今天（共 31 天，與現行相同，但以 UTC+8 的今天為準）。
  - 中文標籤與色調：任務狀態（中英兩套都涵蓋）、優先級（兩套）、績效狀態、評級、公費狀態（`settled` → 已入帳／待確認）、公費類型；未知值原樣顯示、不留白。
  - 每個分頁一份欄位定義陣列（鍵、標題、取值、格式化、對齊、是否長文字）：桌面表頭、手機卡片、匯出**共用同一份**。
  - 摘要計算（4.4）與摘要卡的篩選條件。
  - 匯出資料組裝（檔名、工作表名、表頭、資料列、合計列、欄寬；純資料，不碰 `window.XLSX`）。
  - 績效月份工具：本月、上月、近三個月 → `{ periodFrom, periodTo }`；月份字串驗證。
  - 顯示名稱：`userName` 為 null → 「已刪除的使用者」；`isActive` 為 false → 名字後加「（已停用）」。
  - 數字欄位一律 `Number()`，`NaN` 當 0。
- `components/datacenter/useDataCenterData.ts`：輸入「分頁、區間或月份、部門、變動版本號」；只抓目前分頁；回 `{ status: 'loading' | 'error' | 'ready', items, total, truncated, errorMessage, reload }`；用遞增序號丟棄過期回應；區間不合法（起 > 迄）時不查並回 `rangeError`；以「分頁＋條件＋版本號」為快取鍵，同鍵不重抓，`reload()` 強制重抓。**只快取成功的結果**（失敗不快取，切走再切回來會重試）；快取只活在 `DepartmentDataView` 掛載期間。
  - 變動版本號：`DepartmentDataView` 用 `useRef` 記住 props `tasks`、`financeRecords`、`reports` 的參考，**掛載後**它們再變動才把版本號加一（掛載當下不算，避免進頁就抓兩次）。工作日誌沒有 WebSocket 更新，所以畫面上要有「重新整理」鈕（呼叫 `reload`）。
- `components/datacenter/SummaryStrip.tsx`、`DataStates.tsx`（骨架 `role="status"`、錯誤 `role="alert"`＋重試鈕、空狀態：顯示目前條件＋一顆放寬條件的快選鈕）、`DataTable.tsx`（吃欄位定義；桌面表格與手機卡片**擇一渲染**，用 `matchMedia('(min-width: 768px)')` 的小 hook；每次 100 列＋「顯示更多（還有 N 列）」；切分頁或換條件重設；長文字欄可點開展開）。
- `services/api.ts` 新增 `workLogs.getRange`、`tasks.getRange`、`finance.getRange`、`performance.getReviewsRange`，四個都回 `{ items, total, truncated }`、**不吞錯誤**（失敗就丟出帶後端訊息的錯誤）。既有函式不動。
- `DepartmentDataView.tsx` 瘦身成：頁首、篩選列、分頁列、接上出勤分頁（原樣）、接上四個新分頁。props 介面不變（`App.tsx:2205` 不用改）；`reports`（死碼，仍收著）、`tasks`、`financeRecords` 只當變動訊號，不再當資料來源；`users` 只用於出勤既有邏輯。
- **不改 `App.tsx`。**

### 4.2 共用框架（甲5、乙1、乙2、乙3、乙5 的框架部分）

- 起迄日狀態維持各分頁共用（切分頁保留區間，與現行相同）；預設值改用 4.1 的 UTC+8 版本。
- 日期快選顯示在報表、任務、公費三個分頁，testid 前綴 `dc-`（`dc-preset-today` 等），不與 `att-` 重名；出勤分頁自己的快選照舊。
- 績效分頁不顯示起迄日，改顯示起訖**月份**（兩個 `<input type="month">`，預設都是本月）＋「本月、上月、近三個月」快選，並註明「績效以月份計算」；只有在績效分頁時才抓。起訖月份的 state 放在 `DepartmentDataView`（與起迄日並列），切分頁不重設。
- 起 > 迄：篩選列下方顯示 `role="alert"` 提示，不查詢。
- 「補登打卡」鈕只在出勤分頁顯示。
- 匯出鈕顯示筆數（`exportButtonLabel`），0 筆時停用。
- 無障礙：日期欄、月份欄、下拉都有 `aria-label` 與 focus 樣式；狀態一律「文字＋色塊」；最小字級 12px；有意義的文字不用 `slate-400`、`red-400`。

共用框架對出勤的影響（唯一允許波及出勤畫面的地方，改完必須重跑出勤全部 e2e）：
- 分頁列加 `role="tablist"`／`role="tab"`／`aria-selected`，手機左右內距改小——出勤分頁也會跟著變（只影響水平方向）。
- 預設起迄日改成 UTC+8 的今天——出勤明細的預設區間跟著變（對台灣的瀏覽器沒有差別；對海外瀏覽器是修正）。
- 其餘樣式調整（欄位高度 `min-h-[44px]`、頁首壓縮版型）**只在非出勤分頁套用**；出勤分頁已是壓縮版型，維持現有 class 不動。

### 4.3 四個分頁的欄位（乙5）

以現有畫面與匯出欄位的聯集為準；手機卡片顯示全部欄位；長文字（備註、主管評語、任務說明）可點開展開。

- 工作報表（工作日誌）：日期、姓名、部門、今日工作、明日計畫、備註、附圖（N 張，0 顯示「—」）。三個長文字欄位桌面最多顯示兩行、可點開；手機可展開。分頁名稱與選單一致，叫「工作報表中心」。
- 任務概況：建立日、標題、負責人、部門、優先級（中文籤）、狀態（中文籤）、期限、逾期籤、進度（條＋百分比數字）、是否封存。
- 公費收支：日期、類型（收入／支出）、金額、類別、說明、歸屬（部門公費／個人：姓名）、部門、狀態（已入帳／待確認，文字＋色塊）。
- 績效考核：月份、姓名、部門、三項比率、三項評分、總分、評級（色塊）、狀態（已發布／草稿）、評核人、主管評語。

### 4.4 摘要列（乙4）

數字一律由**目前已載入、且套用了摘要卡篩選之前**的同一份資料算出；點摘要卡＝篩選表格（再點一次取消）；被截斷時摘要列旁標「僅含前 2000 筆」。

- 工作報表：篇數、填寫人數（不重複的人）、有附圖的篇數、平均每人篇數（一位小數）。只有「有附圖」可點。
- 任務概況：總數、進行中、已完成、逾期、完成率（已完成 ÷（總數 − 已取消），分母為 0 顯示「—」）。前四張可點。狀態歸類用中英兩套對照；歸不進去的算「其他」並顯示出來。
- 公費收支：「已入帳」一組（收入、支出、淨額）與「待確認」一組（收入、支出、筆數）。**待確認不併入已入帳。**「已入帳」「待確認」可點。
- 績效考核：人數、平均分（一位小數；沒有資料顯示「—」）、S＋A 人數、C＋D 人數、草稿數。後三張可點。

### 4.5 匯出（乙6）

檔名 `<部門名或全公司>_<分頁中文名>_<起>_<迄>.xlsx`（績效用月份）；工作表名＝分頁中文名；欄寬依內容（中文字算兩格）；凍結首列；列舉值用中文標籤；末列合計（與摘要同一份計算；公費分已入帳與待確認兩列）；匯出的是**目前篩選後的全部列**（不受「顯示更多」限制）；資料被截斷時先 `toast.warning`，並在合計列後加一列說明。出勤匯出走既有 `attExportRef`，不動。

## 5. 測試

測試基礎建設（先做）：
- `backend/tests/helpers/testApp.js`：補建 `performance_reviews` 表（欄位照 `backend/migrations/20260417000000_initial_schema_baseline.js:445`）與 `departments.parent_department_id`；確認 `finance_records`、`work_logs`、`tasks` 在測試庫的欄位足夠，不夠就在這裡補（只動測試輔助，不動 `database-v2.js`）。
- 新增 `backend/tests/helpers/loadTs.js`：把一個 `.ts` 檔轉譯後執行，遇到相對路徑的 `require` 且對應 `.ts` 存在就遞迴轉譯（帶快取）。**只給新測試用，不改 `attendance-model.test.js`。**

jest：
- `performance-policy`：`canViewReview`、`canWriteReview`、`computeScore` 全分支（含：經理寫老闆、主管寫同部門主管、主管蓋上級寫的、發布改回草稿、對象已停用、對象不存在）。
- 績效路由：各角色讀寫矩陣；**用現行前端的送法**（帶 `rev-123` 這種資料庫沒有的 id）新增成功、同畫面再存一次**不產生第二列**；拿別人的 id 改成自己的 target → 400；偽造 `totalScore`、`grade` 被忽略；既有重複列時 GET 只回最新一列、POST 更新最新一列；員工 GET 只拿到自己已發布的；稽核有寫入。
- `biz-range`：台灣 00:30 與 23:30 的資料落在正確營業日（`Z`、`+08:00`、空格三種格式各測）；月底、閏年、不存在的日期、from>to、超過 366 天。
- 三支區間路由：角色與部門矩陣、部門子樹、子樹循環不當機、`truncated` 與 `total`（用小上限注入或插入超過上限的資料）、`GET /api/tasks/range` 不被 `/:id` 接走、只指派給部門的任務在全公司與該部門都出現、公費全公司含部門公費、`CONFIRMED` 與 `COMPLETED` 都是 `settled`、回應帶姓名與部門（員工身分也有）。
- 特性測試：`GET /api/work-logs`、`GET /api/tasks`、`GET /api/finance` 改動前後回應相同。
- `backend/tests/datacenter-server-mount.test.js` 直接讀 `dist/server.js` 與 `services/api.ts`，斷言前端會打的每個路徑前綴都真的被 `app.use` 掛上，且 `/api/reports` 不在其中（這次就是因為測試手動掛路由才沒抓到）。
- `dataCenterModel`（用 `loadTs`）：標籤兩套值、摘要口徑（含字串數字與 null）、欄位定義與匯出表頭一致、合計列等於摘要、月份工具、快選、預設區間在各瀏覽器時區下相同（子行程帶 `TZ` 環境變數，作法照 `backend/tests/helpers/attendance-calc-tz-probe.js`）。

e2e（`tests/e2e-leave/tests/datacenter-*.spec.ts`；`playwright.config.ts` 的 `testMatch` 加 `datacenter`）：
- 老闆預設全公司看得到部門公費，摘要數字與表格相符。
- 重新整理頁面後直接進工作報表分頁，有資料。
- 區間內超過 50 筆的工作日誌與任務全部看得到（顯示更多）。
- 海外瀏覽器：`newCtx({ timezoneId: 'America/Los_Angeles' })` **並用 `page.clock.setFixedTime` 固定在台灣凌晨 02:00**，預設區間的迄日是台灣的今天。固定時鐘只影響瀏覽器、不影響伺服器，所以這條**只斷言日期欄的值**，不斷言伺服器回的資料列。
- 公費歸屬：老闆替 D 部門員工記一筆個人款，D 部門主管在數據中心看得到；老闆選自己的部門時看不到這筆。
- 績效繞道：先造出同人同月兩列（舊列評核人是主管、新列評核人是老闆），主管帶舊列的 id 送 POST → 403，兩列都沒被改。
- 更新不帶 `status`：已發布的考核仍是已發布。
- 載入失敗（攔截回 500）顯示錯誤與重試，重試後恢復；起迄顛倒顯示提示。
- 績效：月份切換與跨月；主管只看到本部門員工；員工帳號直接打 `/api/performance/reviews` 只拿到自己已發布的、POST 回 403。
- 績效頁（`PerformanceView`）：主管新增考核、同畫面再修改一次，資料庫只有一列；主管對同部門另一位主管沒有編輯鈕。
- 手機 375px：四個分頁無水平捲動、可點區域 ≥44px、長文字可展開。
- 匯出（攔 `window.XLSX`）：欄位與畫面一致、列舉值中文、有合計列、檔名中文。
- 補登打卡鈕只在出勤分頁。

回歸：jest 全套、e2e 全套（既有 142 條＋新增）、`tsc` 錯誤數 ≤15、`vite build` 成功。

## 6. 順序與 commit

1. 測試基礎建設（`testApp.js`、`loadTs.js`）＋三支舊端點的特性測試。
2. 3.1 績效（policy → store → 路由 → `PerformanceView.tsx` 最小修改）。
3. `biz-range`、`datacenter-scope`、三支區間端點。
4. `dataCenterModel.ts`＋測試。
5. `api.ts` 新函式、`useDataCenterData`、共用元件。
6. `DepartmentDataView.tsx` 接上四個分頁、框架、無障礙。
7. 匯出。
8. e2e。

每步一個以上 conventional commit、每步跑相關測試；不 push、不部署。

### 6.1 為什麼不在 `App.tsx` 初次載入補資料

數據中心改成自己按需載入後，「工作報表分頁進來是空的」已經解決，不需要動 `App.tsx`。舊報表功能（`/api/reports`）已於 2026-06-02 移除，`App.tsx` 裡的 `reports` 相關程式是死碼，清掉屬於要老闆另外決定的事。

## 7. 預設假設（老闆可改）

1. 每個人都看得到自己「已發布」的考核，草稿看不到。
2. 除了老闆，沒有人能寫自己的考核；經理不能寫老闆的。
3. 主管不能蓋掉老闆或經理寫的考核；已發布的考核只有老闆、經理能改回草稿。
4. 已停用的員工不能再被新增或修改考核（舊考核照常看得到）。
5. 老闆、經理選上層部門時，子部門一起算進來；主管只看自己那一個部門。
6. 數據中心的任務概況包含已封存的任務。
7. 公費「待確認」不併入合計，分開顯示；「已入帳」＝已確認的款項。
8. 任務完成率的分母不含已取消。
9. 單次查詢最多回 2000 筆、日期區間最長 366 天、績效最長 24 個月，超過會明確提示。
10. 工作報表的「平均每人篇數」＝篇數 ÷ 不重複填寫人數，取一位小數；沒有填寫人顯示「—」。匯出的合計列算「匯出的那些列」（＝目前篩選後的列），第一格寫「合計（N 筆）」；畫面摘要卡被點選時數字不變（仍是篩選前）。任務卡片「未完成」＝待接取＋已指派＋進行中（逾期是它的子集，另一張卡）。
11. 同一人同一月若有多筆考核，只認最後更新的那一筆；舊的不刪。

## 8. 行為改變清單（上線後使用者會感受到的）

- 員工、主管直接打績效 API 拿到的資料變少（原本全公司）；越權寫入回 403 並說明原因。
- 績效總分與評級改由後端算；績效頁存檔後顯示的是後端算的結果。
- 評分上限由 10 改為 5，評分欄位送字串形式的數字會被拒（400）。
- 績效「評核人」永遠是最後一位存檔的人：老闆或經理改過之後，主管不能再改那一份。
- 員工、以及部門欄位是空值的主管，在績效與數據中心都不會因為「空值等於空值」而看到別人的資料。
- 績效頁：主管對同部門其他主管不再有編輯鈕；經理開始有編輯鈕；同一人同一月重複存檔不再多出一列。
- 公費收支選「全公司」會出現部門公費（原本看不到）；狀態「已確認」的款項會正確顯示成已入帳（原本一律顯示待確認）。
- 工作報表（工作日誌）、任務在數據中心不再只有最新 50 筆；任務包含已封存；老闆、經理看全公司時，沒有指派到人的任務會出現。主管、員工在數據中心看得到的任務範圍與任務頁相同（不放寬也不收緊）。
- 老闆、經理選上層部門會包含子部門。
- 績效分頁改成選月份，可跨月。
- 預設日期改以台灣的今天為準（含出勤明細的預設區間）。
- 分頁列在所有分頁（含出勤）加上無障礙屬性、手機內距變小。
