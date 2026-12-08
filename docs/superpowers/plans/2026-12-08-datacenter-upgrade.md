# 部門數據中心優化：實作計畫 v1

日期：2026-12-08　分支：`feat/datacenter-upgrade`（從 `master`＝`a8ea354` 開）

來源：三位評審提案與互評（暫存目錄 `scratchpad\datacenter\proposal-{1,2,3}.md`、`score-by-{1,2,3}.md`）。老闆裁示：**甲 1–5、乙 1–6 全部做；績效權限照預設；做完由三位評審打分，三位都要 90 分以上。**

出勤分頁（`components/attendance/`、`AttendanceWidget`、`backend/dist/routes/attendance.js`）昨天剛上線，本案**不改它的行為**，只允許把它用的日期純函式搬到共用檔後原樣轉出。

---

## 1. 範圍與不做的事

做：`components/DepartmentDataView.tsx` 的工作報表、任務概況、公費收支、績效考核四個分頁與共用框架；支撐它們的後端端點；績效 API 權限。

不做：圖表與趨勢；新增路由或拆頁；伺服器端分頁與無限捲動；換圖示套件；即時從任務與出勤重算績效比率；資料庫欄位變更（本案**零 schema 變更**）；`PerformanceView.tsx` 與 `ReportView` 的畫面改版（只保證它們不壞）。

## 2. 既有陷阱（實作前必讀）

- 後端以 `backend/dist/*.js` 為原始碼（CommonJS）。`database-v2.js` 的 `runAsync` 不 return 也不 await：`dbCall('run')`／`db.run` 拿不到 `changes`，寫入錯誤會變成 unhandledRejection，`index.js:248` 會 `process.exit(1)`。**本案所有寫入一律同步**（原生連線 `db.db || db` → `prepare().run()`），稽核寫入自包 try/catch。作法照 `backend/dist/utils/attendance-store.js`。
- 營業時區固定 UTC+8，正式站容器時區 UTC，使用者瀏覽器時區不保證是台灣（有海外員工與 VPN）。任何「今天」「某日的起訖」都不得用 `getHours`、`toLocale*`、`getTimezoneOffset`、`toISOString().slice(0,10)`。
- 既有端點有別的頁面在用：`api.reports.getAll`（`App.tsx:470`，供 `App.tsx:2095` 的報表頁）、`api.tasks.getAll`、`api.finance.*`、`api.performance.getReviews`（`PerformanceView.tsx:33`）。**不帶新參數時，回應形狀與筆數行為必須不變。**
- 出勤 e2e 的 `data-testid`（`att-*`）一個都不能改名。
- e2e 執行目錄 `C:/tmp/e2e-taskflow-local/`，repo 副本 `tests/e2e-leave/`，個別檔案用 cp 同步、不可 rm -rf；`testMatch` 目前只認 `leave|attendance`，要加 `datacenter`。出勤相關測試不可跨午夜跑。jest 與 e2e 不可同時跑。tsc 既有錯誤基準 15，不得增加。

## 3. 後端

### 3.1 績效權限（甲1）— `backend/dist/routes/performance.js`＋新檔 `backend/dist/utils/performance-policy.js`

純函式（可單測，不碰資料庫）：
- `canViewReview(viewer, target, review)`
  - BOSS、MANAGER：全部。
  - SUPERVISOR：`target.department === viewer.department` 且 `target.role === 'EMPLOYEE'`。
  - 任何角色：`target.id === viewer.id` 且 `review.status === 'PUBLISHED'`（每個人看得到自己已發布的考核）。
  - 其餘不可。target 查不到（已刪除使用者）：只有 BOSS、MANAGER 可看。
- `canWriteReview(viewer, target)`
  - `target.id === viewer.id`：只有 BOSS 可以。
  - BOSS、MANAGER：可以（MANAGER 不能寫 BOSS 的）。
  - SUPERVISOR：同部門且 `target.role === 'EMPLOYEE'`。
  - EMPLOYEE：不可。target 不存在：不可。
- `computeScore({metrics, ratings})` → `{ totalScore, grade }`，公式逐字搬自 `components/PerformanceView.tsx:79-100`（三項比率平均 ×0.6 ＋ 三項評分總和 ÷15 ×100 ×0.4，四捨五入；≥95 S、≥85 A、≥75 B、≥60 C、其餘 D）。

`GET /reviews`：
- 參數維持 `period`、`userId`，新增 `periodFrom`、`periodTo`（`YYYY-MM`，含頭尾；格式不對回 400）。
- 查出後逐筆用 `canViewReview` 過濾（一次把相關使用者查成 Map，不得逐筆查）。
- 回應仍是陣列，欄位不變。

`POST /reviews`：
- 驗 `targetUserId` 存在、`period` 符合 `YYYY-MM`、`status` 只能是 `DRAFT` 或 `PUBLISHED`、比率 0–100、評分 0–5（**先確認現行前端評分上限**：公式 ÷15 代表每項滿分 5；現行後端驗 0–10 是寬鬆值，改成 0–5 前先看 `PerformanceView.tsx` 的輸入元件，若實際可輸入超過 5，維持現行上限並在回報中指出）。
- `canWriteReview` 不過回 403。
- 帶 `id` 更新時：先讀既有列，用**既有列的 target** 再驗一次 `canWriteReview`（防止拿別人的 id 覆寫）；`target_user_id` 與 `period` 不得被改（與既有列不同回 400）。帶了 `id` 但找不到列：回 404，**不得**像現在一樣默默變成新增。
- 同一 `target_user_id`＋`period` 已有列而請求沒帶 `id`：更新那一列（不得產生重複列）。先用測試釐清現況是否會產生重複。
- `totalScore`、`grade` 一律由後端 `computeScore` 算，忽略請求送來的值。
- 寫入同步；寫 `system_logs` 稽核（動作 `PERFORMANCE_REVIEW_SAVE`，內容含 target、period、status、前後總分），稽核失敗不影響主流程。
- `api.performance.getUserStats`（`PerformanceView.tsx:46`）在 `performance.js` 裡找不到對應路由：先查它實際打到哪裡、有沒有權限檢查，在回報中說明；若是打到不存在的路由就維持現狀不處理，但列入「發現」。

### 3.2 區間查詢（甲3、甲4）

共用新檔 `backend/dist/utils/biz-range.js`：`parseBizRange(from, to)` → 驗 `YYYY-MM-DD`、from ≤ to、最長 366 天，回 `{ fromIso, toIsoExclusive }`（UTC+8 當日 00:00 到隔日 00:00 的絕對時間字串）。「今天」重用 `utils/leave-policy.js` 的 `todayTaipei`。另提供 `deptSubtreeIds(departments, id)`（含自己與所有子孫，防循環）。

上限常數 `RANGE_CAP = 2000`。區間模式一律回 `{ items, total, truncated }`，`truncated = total > items.length`。

- `GET /api/reports/range?from&to&department`（新路由，**不動** `GET /api/reports`）
  - EMPLOYEE：只回自己的。SUPERVISOR：只回自己部門（含子部門）的人，忽略請求的 `department`。BOSS、MANAGER：`department` 省略或 `ALL`＝全公司，否則該部門含子部門。
  - 日期條件：先讀 `reports.js` POST 確認日期實際存在哪個欄位與格式（評審說有填日期時存 `T12:00:00+08:00`、沒填時存 UTC ISO），用能同時正確處理兩種格式的比較方式（不得用字串前綴比 UTC 日期）。寫特性測試釘住。
- `GET /api/tasks/range?from&to&department&includeArchived`（新路由）
  - 可見範圍沿用 `GET /api/tasks` 現有的角色邏輯（先讀懂 `tasks.js:90-160` 再抽成共用函式，**不得改變舊端點行為**）。
  - 日期以 `created_at` 落在營業日區間為準。部門條件：負責人或接手人屬於該部門子樹，**或**任務的目標部門／指派部門屬於該子樹（只指派給部門、沒指派到人的任務不再消失）。
  - `includeArchived` 預設 `1`（數據中心是事後檢視，封存的也要算）。
- `GET /api/finance/range?from&to&department`（新路由）
  - 先讀 `finance.js:39-52` 與 `backend/services/financeService.js` 釐清現行角色過濾，區間路由沿用同一套可見範圍，再加日期與部門子樹。部門公費在 `department=ALL` 時全部納入。
- 三支新路由都要有：參數錯誤 400（中文訊息）、未登入 401、越權參數不報錯而是收斂到自己可見範圍。

### 3.3 不改但要回報的發現

`GET /api/reports` 對主管回全公司最新 50 筆（`reports.js:53-61`）、`users.js:27-29` 對主管回全公司名單：本案不動（別的頁面在用，屬另一個決策），在最終回報列為「待老闆決定」。

## 4. 前端

### 4.1 檔案切分

`DepartmentDataView.tsx` 現有 719 行、四個分頁的表格與卡片全擠在一起。拆成：

- `utils/bizDate.ts`：把 `attendanceModel.ts` 的營業日純函式（今天、加減日、日期快選區間、時間字串轉營業日）搬過來；`attendanceModel.ts` 改成從這裡轉出，名稱與行為不變（出勤既有測試必須原樣通過）。
- `components/datacenter/dataCenterModel.ts`（純函式、零 React）：
  - `deptSubtreeIds`、`userName`（找不到人顯示「已刪除的使用者」，停用者加「（已停用）」）。
  - 中文標籤與色調：任務狀態（**中英兩套值都要涵蓋**，見 `tasks.js:80` 的 `STATUS_EN_TO_CN`）、優先級、績效狀態、評級、公費狀態；未知值原樣顯示不留白。
  - 每個分頁一份「欄位定義」陣列（標題、取值、格式化、是否手機顯示）：桌面表頭、手機卡片、匯出**共用同一份**。
  - 每個分頁的摘要計算（見 4.4）。
  - 匯出：檔名、工作表名、欄寬、合計列的資料組裝（純資料，不碰 `window.XLSX`）。
  - 績效月份工具：區間 → 月份清單、月份快選。
- `components/datacenter/useDataCenterData.ts`：依「目前分頁＋區間＋部門」只抓目前分頁；回 `{ status: 'loading'|'error'|'ready', items, total, truncated, reload }`；用序號丟棄過期回應；起迄顛倒時不查並回 `rangeError`；同一組條件切回來不重抓（以條件字串當快取鍵，`reload` 強制重抓）；收到 App 傳下來的資料變動訊號（既有 WebSocket 更新造成 props 變動）時重抓目前分頁。
- `components/datacenter/SummaryStrip.tsx`、`DataStates.tsx`（骨架、錯誤＋重試、空狀態＋目前條件＋放寬鈕）、`DataTable.tsx`（吃欄位定義；桌面表格與手機卡片**擇一渲染**，用 `matchMedia` 小 hook；每次顯示 100 列＋「顯示更多（還有 N 列）」；切分頁或換條件重設）。
- `DepartmentDataView.tsx` 只留：頁首、篩選列、分頁列、把出勤分頁原樣接上。

`services/api.ts` 新增 `reports.getRange`、`tasks.getRange`、`finance.getRange`、`performance.getReviewsRange`，**不得吞錯誤**（既有 `getAll` 不動）。`App.tsx` 初次載入與重新載入清單補上 `api.reports.getAll()`（修 `App.tsx:2095` 報表頁重新整理後是空的）；`DepartmentDataView` 不再使用 props 的 `reports`、`tasks`、`financeRecords` 當資料來源（props 保留，只當「有變動」的訊號）。

### 4.2 共用框架（乙2、乙5、乙6 的框架部分）

- 預設區間與日期比較全部走 `utils/bizDate.ts`（甲5）。
- 日期快選（今天、本週、本月、上月、近 7 天、近 30 天；沿用出勤既有的快選定義）顯示在報表、任務、公費三個分頁；新 testid 前綴 `dc-`，不與 `att-` 重名。
- 績效分頁改成月份：`<input type="month">`＋「本月、上月、近三個月」快選，分頁上註明「績效以月份計算」；只在進績效分頁時抓（乙3）。
- 「補登打卡」鈕只在出勤分頁顯示。
- 頁首在所有分頁用出勤那套壓縮版型（手機不再疊兩條整列大鈕）。
- 匯出鈕顯示筆數（重用 `exportButtonLabel`），0 筆時停用；資料被截斷時匯出前跳警告並在檔內首列註明。
- 無障礙：日期欄、下拉 `min-h-[44px]`、`aria-label`、focus 樣式；分頁列 `role="tablist"`／`tab`／`aria-selected`、手機 `px-4`；最小字級 12px；有意義的文字不用 `slate-400`、`red-400`；狀態一律「文字＋色塊」，不只靠表情符號或顏色。

### 4.3 四個分頁的欄位

以現有畫面與匯出欄位的**聯集**為準（畫面沒有但匯出有的補上，反之亦然）；手機卡片顯示全部主要欄位，長文字（備註、主管評語）可點開展開，不再只有截斷。報表日期顯示 `YYYY-MM-DD`（營業日），不印整串 ISO。報表、任務、績效都加「部門」欄。

### 4.4 摘要列（乙4）

數字一律由**目前畫面同一份已篩選資料**算出，摘要卡可點擊當篩選（再點一次取消）。

- 工作報表：筆數、充值合計、提現合計、淨入合計（淨入顯示資料庫存的值之和；不重算，不核對）。
- 任務概況：總數、進行中、已完成、逾期（有期限、未完成、期限早於營業日今天）、完成率（已完成 ÷（總數 − 已取消））。
- 公費收支：分「已入帳」「待確認」兩組，各自收入、支出、淨額；待確認另顯示筆數。**待確認不併入已入帳的合計。**
- 績效考核：人數、平均分、S＋A 人數、C＋D 人數、草稿數。

### 4.5 匯出（乙6）

檔名 `部門名_分頁中文名_起_訖.xlsx`（績效用月份）；工作表名＝分頁中文名；欄寬依內容；凍結首列；列舉值用中文標籤；末列合計（與摘要同一份計算）。出勤匯出走既有 `attExportRef`，不動。

## 5. 測試

- jest（後端）：`performance-policy` 全分支；`/performance/reviews` GET、POST 各角色矩陣（含：員工讀別人 → 看不到、員工寫 → 403、主管寫別部門 → 403、主管寫自己 → 403、拿別人的 id 覆寫 → 403、帶不存在 id → 404、偽造 totalScore 被忽略、同人同月不產生重複列）；`biz-range`（含 UTC+8 邊界：台灣 00:30 與 23:30 的資料落在正確營業日、月底、閏年、from>to、超過 366 天）；三支 `range` 路由的角色與部門子樹、`truncated`、舊端點行為不變的特性測試。
- jest（前端純函式，比照 `backend/tests/attendance-model.test.js` 的載入方式）：`dataCenterModel` 的標籤、子樹、摘要、欄位定義與匯出列一致、月份工具；`bizDate` 搬移後與原行為逐一比對。
- e2e（`tests/e2e-leave/tests/datacenter-*.spec.ts`）：老闆預設全公司看得到部門公費；重新整理後報表分頁有資料；超過 50 筆的報表與任務在區間內全部看得到；時區設成 `America/Los_Angeles` 的瀏覽器預設區間仍是台灣的今天；載入失敗顯示錯誤與重試（攔截回 500）；起迄顛倒提示；摘要數字與表格列數相符；績效月份切換與跨月；員工帳號直接打績效 API 只拿到自己已發布的；手機 375px 無水平捲動、可點區域 ≥44px；匯出內容（攔 `window.XLSX`）與畫面欄位一致、檔名中文；出勤分頁既有 e2e 全數照過。
- 回歸：jest 全套、e2e 全套（142 條＋新增）、`tsc` 錯誤數 ≤15、`vite build` 成功。

## 6. 順序與 commit

1. 後端 3.1（先特性測試釘住現況，再改）。
2. 後端 3.2。
3. `utils/bizDate.ts` 搬移（單獨一個 commit，出勤測試先綠）。
4. `dataCenterModel.ts`＋測試。
5. `useDataCenterData`＋`api.ts`＋`App.tsx` 補報表初載。
6. 共用元件與四個分頁、框架、無障礙。
7. 匯出。
8. e2e。

每步一個以上 conventional commit；每步跑相關測試；不 push、不部署。

## 7. 預設假設（老闆可改）

1. 每個人都看得到自己「已發布」的考核，草稿看不到。
2. 除了老闆，沒有人能寫自己的考核；經理不能寫老闆的。
3. 選上層部門時，子部門的人、任務、公費一起算進來。
4. 數據中心的任務概況包含已封存的任務。
5. 公費「待確認」不併入合計，分開顯示。
6. 任務完成率的分母不含已取消。
7. 單次查詢最多回 2000 筆、區間最長 366 天，超過會明確提示。
8. 報表淨入直接加總資料庫存的值，不重算。

## 8. 行為改變清單（上線後使用者會感受到的）

- 員工、主管直接打績效 API 拿到的資料變少（原本全公司）；越權寫入回 403。
- 績效總分與評級改由後端算，前端送來的值不採用。
- 公費收支選「全公司」會出現部門公費（原本看不到）。
- 報表、任務在數據中心不再只有最新 50 筆。
- 選上層部門會包含子部門。
- 績效分頁改成選月份。
- 海外瀏覽器的預設日期改為台灣的今天。
