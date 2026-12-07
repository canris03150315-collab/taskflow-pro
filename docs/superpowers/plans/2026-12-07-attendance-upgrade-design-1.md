# 一號評審設計稿（視角：員工手機打卡＋主管第一眼）

表記：「已查」＝我開檔看過；「未確認」＝沒實際驗證。路徑省略 `backend/dist/routes/`＝ATT(attendance.js)，DDV＝components/DepartmentDataView.tsx，W＝components/AttendanceWidget.tsx。

## A. 整體切法
**純函式兩份、一組共用測試表保證一致。** 前端 `components/attendance/attendanceModel.ts`（ESM/TS），後端 `backend/dist/utils/attendance-model.js`（CommonJS）。不硬共用一份檔：後端是手改 dist、前端經 Vite，兩邊模組系統不同（已查：leave 已這樣做，`utils/leave-policy.js` 的 `todayTaipei` 對 `leaveModel.ts`）。一致性＝`backend/tests/attendance-model-parity.test.js`：用 `typescript.transpileModule` 載入 TS 版（做法抄 `leave-model.test.js` 已查），同一張案例表（時間格式、跨日、13h 邊界）對兩邊各跑一次、斷言輸出相等。
兩邊都放：`todayTaipei()`（後端直接 re-export leave-policy 的，不重寫）、`parseAttTime(str,rowDate)`、`taipeiDate(ms)`、`taipeiHM(ms)`、`minutesBetween`（統一 Math.round）、`isMissingClockout(rec,now)`（13h）、`groupByUserDay(records)`、`lateMinutes(firstInMs,{start,grace})`、`boardState(...)`（後端用）。

**新增端點（皆 `authenticateToken`，掛在 attendance router）：**
1. `GET /api/attendance/today-board?department=` 權限 BOSS/MANAGER 全部；SUPERVISOR 只回自己部門（這是**新端點**，不動舊 `GET /`；見 H1）；EMPLOYEE 403。回 `{date, nowIso, counts:{notYet,working,done,leave,missing}, rows:[{userId,name,department,state,firstClockIn,lastClockOut,openSince,lateMinutes,punchedOnLeave,recordCount}], missingList:[{recordId,userId,name,date,clockIn}]}`。`state ∈ NOT_YET|NOT_DUE|WORKING|DONE|LEAVE|HALF_LEAVE|DAYOFF`。唯讀。
2. `POST /api/attendance/:id/resolve` body `{clockOut:'YYYY-MM-DDTHH:mm'（台北時間、必填、含日期）, reason}`。權限 BOSS/MANAGER；SUPERVISOR 僅同部門且對象為 EMPLOYEE（抄 ATT:313-321 現行規則）。
3. `PATCH /api/attendance/:id/location` body `{kind:'in'|'out', lat, lng}`，只准本人。
4. `GET /api/attendance/settings`、`PUT /api/attendance/settings/:departmentId` body `{work_start_time:'HH:mm'|null, grace_minutes:0..120}`；PUT 僅 BOSS/MANAGER（老闆說「老闆或經理」）；null＝刪除該列＝不顯示遲到。

**設定表** `attendance_dept_settings(department_id TEXT PRIMARY KEY, work_start_time TEXT NOT NULL, grace_minutes INTEGER NOT NULL DEFAULT 0, updated_by TEXT, updated_at TEXT)`。專案 migration 現況（已查）：正式站靠 `deploy/entrypoint.sh` 啟動時跑 knex migrate:latest（冪等、四台自動）；但測試用 `SecureDatabase.initialize()` 不跑 knex（testApp.js 已查），所以我選**單一處建表**：attendance.js 載入時 `CREATE TABLE IF NOT EXISTS`（和 database-v2.js 同一手法），不另寫 knex 檔，避免兩處 DDL 不一致。正式站用哪個 DB 類別（database.js 或 database-v2.js）未確認，所以不放進任一類別的 createTables。
**稽核**不開新表：已查 `system_logs`（id,timestamp,user_id,user_name,action,details,level，level 限 INFO/WARNING/DANGER，database-v2.js:200-208）與 `db.logAction(userId,userName,action,details,level)`（:514 起）可用。補登／編輯／刪除各寫一筆：action=`ATTENDANCE_RESOLVE|EDIT|DELETE`，details＝JSON{recordId,員工,前後 clock_in/out,reason}，level=WARNING。「是誰補的」另寫 `manual_by`（欄位已存在）。

## B. 時間單一定義（UTC 容器）
- 「今天」＝`todayTaipei()`＝`new Date(Date.now()+8h).toISOString().slice(0,10)`；全後端統一用它。`ai-assistant.js:25`、`service-api.js:13`、`super-ai.js:21` 的 `getLocalDate()`（用 getFullYear/getDate＝容器本地＝UTC，已查）改成回傳 `todayTaipei()`。
- 「一筆紀錄算哪一天」＝列的 `date` 欄（上班那天，台北日期）。跨午夜班歸上班日；晚班 22:00–06:00 在隔天凌晨仍是「昨天那一筆、上班中」。缺 `date` 時退回 `taipeiDate(clockIn)`。
- 所有「時刻→時分／日期」都用固定 +8h 的算術（`new Date(ms+8*3600e3)` 取 UTC 欄位），**絕不用** `toISOString().split('T')`、`toTimeString`、`getDay`、`new Date('YYYY-MM-DDTHH:mm')`（這些吃本地時區）。
- 既有 `clock_in/clock_out` 格式（已查程式寫入點，正式資料未確認）：(a) ISO＋Z（打卡，ATT:139、:196）；(b) `YYYY-MM-DDTHH:mm` 無時區（補登 ATT:345、:383；BOSS 編輯送 `…:00` 無時區，DDV:158）；(c) `'09:00'` 只有時分（AI／service／super-ai 寫入，service-api.js:381）；(d) 其他無法解析。`parseAttTime`：有 Z／offset→照 Date.parse；(b)→當台北時間（補 `+08:00`）；(c)→用該列 `date` 組成台北時間；(d)→回 null，畫面顯示「時間格式異常」並計 0 分鐘、不報錯。**不回填、不改寫**。
- 新寫入一律存 ISO Z（先以台北時間解析再 `toISOString()`），讀的人只需容錯舊格式。
- 週統計（ATT:265-267）改為：取 `todayTaipei()`，用該日期的 UTC 星期推週日（維持現行「週日起算」語意，不改規則；前端沒用這值，已查 api.ts:511）。

## C. 逐項設計
**1 今日總覽**（ATT 新端點＋`components/attendance/TodayBoard.tsx`）。資料流：users（排除 `is_active=0`、`exclude_from_attendance=1`；欄位缺時用 PRAGMA 判斷，因測試 DB 預設無此欄，已查）＋今日 records（`date=today`）＋「任何未簽退且在 13h 內」的紀錄（跨午夜）＋APPROVED 的 `leave_requests`（`start_date<=today<=end_date`，頭尾日看 `start_period/end_period`，非 'FULL' 即半天；除 'FULL' 外的實際值未確認，實作先查 leaves.js:97 起）＋APPROVED 的 `schedules`（當月 `selected_days` JSON 含今天日號）。state 判定順序：有未簽退→WORKING；有今日已簽退→DONE；整天假→LEAVE；排休日→DAYOFF；半天假→HALF_LEAVE；無紀錄且部門有設定且「現在台北時間 < 上班時間＋寬限」→NOT_DUE（不算沒到）；否則 NOT_YET。LEAVE/DAYOFF 但有打卡→顯示實際狀態＋「休假日出勤」小籤。遲到＝部門有設定、有打卡、首次上班台北時分 > start+grace 且非半天假；沒設定部門 `lateMinutes=null`，只顯示首次打卡時間。BOSS 無部門（department 空字串）：不套用設定、不屬任何部門篩選，歸「未分部門」群組。同日多筆：首次＝最早 clock_in、末次＝最晚 clock_out；待補登紀錄**不算**進首次以外的工時。未簽退但已超過 13h 的紀錄，因 board 讀取前先呼叫既有 `flagStaleOpenRecords`（ATT:28，每人一次）→變待補登。
**2 補登修通**：`resolve` 驗證：目標 `clockout_missing=1`；`clockOut` 以台北解析＞clock_in、≤clock_in+16h（沿用 ATT:207 的 960 分鐘）、≤現在+5 分；寫 `clock_out`(ISO Z)、`duration_minutes`、`work_hours`、`clockout_missing=0`、`is_manual=1`、`manual_by/at/reason`；clock_in 不動；系統**不預設任何下班時間**——API 沒帶就 400。`POST /manual`（ATT:291）改：先驗 clockOut>clockIn（新增可選 `clockOutDate` 供跨日）；同日已有 `clockout_missing=1` 的紀錄時回 400「請用該筆的補登下班」，並改用 `ORDER BY clock_in` 取明確一筆。`PUT /:id`（BOSS，ATT:535）：加驗證 out>in、正規化成 ISO Z、成功且 out≠in 時清旗標、寫 logAction（`notes` 仍不存，不擴大範圍）。
**3 一人一天一列**（DDV:219-282 改用 `groupByUserDay`）：列＝(userId,date)；欄位＝首次上班、末次下班、工時（排除待補登紀錄，其餘四捨五入加總）、筆數、旗標。出勤天數＝distinct(userId,date)；平均工時＝非待補登分鐘總和 ÷ 有可計工時的天數；統計卡「線上打卡／離線打卡」換成「待補登天數」「補登筆數」（DDV:593-612）；`ONLINE/OFFLINE` 籤改「上班中／已下班」。「只看有問題的」＝待補登、非今日仍未簽退、時間格式異常。展開列顯示該日每一筆（編輯／刪除維持在筆層級，權限不變）。手機卡片（DDV:842-897）補：工時、「⚠️ 待補登」籤、補登鈕、`補登` 籤。既有同日多筆資料只在記憶體彙整。匯出（DDV:325-335）待補登列工時留空並加「備註：待補登」。
**4 時間算錯**：ATT:335-338 補登更新模式工時改用 `parseAttTime`/`minutesBetween`（UTC 容器下 18:00 不再被當 UTC）；DDV:129-137 編輯面板改用 `taipeiDate/taipeiHM`；DDV 內「今天」初值（DDV:47 起）與 ManualAttendanceModal.tsx:160 的 `max` 改 `todayTaipei()`；五個 `getLocalDate` 同上。
**5 AI／service／super-ai**：三處 INSERT（ai-assistant.js:399、service-api.js:381、super-ai.js:621，已查）改成寫既有欄位 `clock_in/clock_out/duration_minutes/status='OFFLINE'/is_manual=1/manual_reason`（原 notes 內容寫入 manual_reason）；`clockIn`/`clockOut` 缺一就回「請提供上下班時間」**不再預設 09:00/18:00（那是捏造時數）**；以 `safeRun` 回傳是否含 `error` 判斷，失敗不回成功。總部儀表板：`service-api.js:132-138` 的 `attendanceSummary` 補 `today:{total:eligibleUsers,present:distinct 今日有紀錄且非待補登且非免打卡的 user,rate}`（dashboard.js:119 讀此鍵，已查）；`:433-445` present 改去重、`absent=max(0,…)`。
**6 員工打卡流程**（W 改寫，重點）：
 - 開頁／回到前景（`visibilitychange`）靜默重抓狀態（`loadStatus(silent)` 不再閃骨架），解雙裝置畫面過期。
 - 上班鈕（`att-clockin-btn`，≥48px 高）一按：①`navigator.onLine===false`→鈕上方出現紅字「沒有網路，尚未打卡」（`att-offline-hint`），不送；②否則**立刻**送 `POST /clock-in`（body 空，不等定位），鈕變「送出中…」禁用；③成功→toast「已上班打卡 08:32」＋`navigator.vibrate?.(30)`＋狀態籤變綠「上班中 已 0h00m」；④之後才背景取定位（timeout 5 秒；已知被拒就整段略過）→`PATCH /:id/location`，失敗靜默，不影響結果，不跳 toast。
 - 下班同流程；成功 toast「已下班 今日 9h12m」；狀態籤灰「已下班 今日 9h12m」（時間以 `Xh Ym` 顯示，取代 `480m`，W:303）。
 - 失敗分三種：(1)伺服器回應（有 `error` 字串，api.ts:112 已會帶）→toast 顯示該原因，並 `loadStatus()`；若重抓後狀態已是目標狀態（例如「今日已打卡」）→改顯示「已經打卡成功」；(2)網路錯誤／12 秒逾時（用 `Promise.race`）→不假設失敗：顯示「連線不穩，正在確認是否已打卡…」，自動重抓狀態最多 2 次，狀態已更新→成功 toast，否則紅字＋「重試」鈕；(3)定位被拒→**不擋**，頁面小橫幅「位置未開啟（不影響打卡）」一行，點開才展開現有說明（W:309-377 預設收合）。
 - 防連點：`useRef` 旗標在 click 當下同步上鎖（比 `isSubmitting` state 早），避免 W:225 的 state 延遲空窗。
**7 防重複（無索引）**：後端 clock-in 改為「同步區段」：以 `req.db.db.prepare(...)`（better-sqlite3，同步）連續 `SELECT 未簽退` 與 `INSERT`，**中間不放任何 await**——Node 單執行緒下兩個請求不可能交錯，這就是鎖（已查 testApp 以 `db.db.prepare` 使用，正式站 DB 類別未確認，實作先驗證 `req.db.db` 存在，否則退回現行寫法）。判斷拿掉 `AND date=today`（ATT:124-127），改「任何未簽退且 13h 內」→回 200 `{success:true, already:true, record}`（冪等，前端直接當成功），解決跨午夜重複開卡。clock-out 找不到未簽退時維持 400（前端走失敗(1)重抓）。前端不傳 request id，不加欄位。

## D. 後台畫面
DDV 出勤分頁最上方二分頁（`att-subtab-today`｜`att-subtab-detail`）；主管／老闆預設「今日總覽」，員工因 board 403 預設「紀錄明細」。總覽依序：標題列「今天 12/07（一）」＋（BOSS/MANAGER）齒輪「遲到設定」；五格計數（`att-count-notYet/working/done/leave/missing`，可點＝篩選）；名單，排序：未到→待補登→上班中（晚到者在前）→已下班→休假（折疊）。每列：姓名、部門小字、狀態籤、首次打卡時間（`att-board-firstin`）、遲到籤「遲到 12 分」（有設定才有）、最右「補登」鈕（僅待補登列，`att-board-resolve-btn`）。待補登清單（近 14 天，`att-missing-list`）每列一鈕→開底部面板 `ResolveSheet`（員工、上班時間唯讀、下班日期預選上班日但可改、**下班時間空白必填**、原因快選＋自填、即時顯示算出的工時與紅字錯誤、`att-resolve-*`），送出後重抓 board＋明細，列消失。手機＝單欄卡片，一人兩行（姓名＋籤／時間＋遲到），面板用底部抽屜（寫法比照 `components/leave/ApplyLeaveSheet.tsx`、`RejectSheet.tsx`，testid 風格 `leave-card` → `att-board-row[data-user-id][data-state]`）。「遲到設定」面板：部門列表、時間輸入、寬限分鐘、清除鈕（`att-settings-row-<deptId>`）。

## E. 測試
**先釘現況（`backend/tests/attendance-characterization.test.js`，掛 attendanceRoutes 走 testApp `opts.mount`；helper 匯出的建使用者／token 函式名未確認，先讀 testApp.js 後半）**：clock-in 建 ONLINE 且 date＝台北今天；重複 clock-in→400；clock-out 工時；12h59m 未標、13h01m 標（clock_out=clock_in、0、flag=1）；EMPLOYEE 只見自己、SUPERVISOR 見全部（釘「維持現狀」）；POST /manual 建立；**對待補登紀錄 POST /manual 得 400（釘現有 bug，之後翻轉）**；PUT /:id 非 BOSS 403。
**新 jest**（`TZ=UTC npx jest tests/attendance-*.test.js`；Git Bash 可；Windows 原生 node 是否吃 TZ 未確認，故純函式一律用固定 +8 算術，不依賴 TZ，另加一個斷言 `new Date().getTimezoneOffset()` 的 smoke 僅在 CI Linux 跑）：model-parity（四種時間格式、23:30Z 跨日、週日 03:00 台北週界、13h 邊界）；resolve（成功／清旗標／寫 manual_by／審計一筆、out≤in 400、>16h 400、未帶 clockOut 400、跨日、SUPERVISOR 跨部門 403、非待補登 400）；manual 與 PUT /:id 驗證；clock-in 冪等（連發兩次只一筆、昨天未簽退再打回已在上班）；today-board（NOT_YET／NOT_DUE／WORKING／DONE／LEAVE／HALF_LEAVE／DAYOFF／免打卡／停用／無部門／跨月首末日／遲到有無設定／SUPERVISOR 範圍）；settings 權限；AI／service 補登失敗不回成功；dashboard 今日出勤非 0。
**Playwright e2e**（新目錄 `tests/e2e-attendance/`，照 `tests/e2e-leave/` 的 fixtures/Guard 與 `timezoneId:'Asia/Taipei'`）：員工手機視窗：上班→toast 與 `att-status-chip`＝上班中；攔截定位被拒仍成功；`context.setOffline(true)` 顯示 `att-offline-hint` 且無請求；伺服器回「已打卡」重抓後視為成功；下班顯示 `Xh Ym`。主管：總覽預設、五格計數、點「補登」開面板、不填時間送出鈕 disabled、補完該列消失且明細旗標消失；遲到設定後出現遲到籤、未設定部門無遲到籤；手機卡片有待補登籤與工時；「只看有問題的」。

## F. 明確不做
唯一索引、回填／改寫舊資料、扣 2 小時休息、改 13h 門檻、新稽核表、`GET /attendance` 的主管範圍收緊、離線本機暫存補送、班表／輪班／夜班遲到、遲到連動薪資績效、軟刪除、請假／排休與 AI 告警的連動（ai-assistant.js:479-490 維持）。

## G. commit 順序（每個都要 jest 綠）
1 test：characterization（只加測試）。2 feat：兩份 attendanceModel＋parity 測試（尚未接線）。3 fix(backend)：時區／驗證／`getLocalDate`／補登翻轉＋翻轉測試（改 attendance.js、三個 getLocalDate）。4 feat(backend)：resolve／settings／today-board／location PATCH／clock-in 冪等＋審計。5 fix(backend)：AI／service／super-ai 補登與總部儀表板。6 feat(frontend)：W 打卡流程。7 feat(frontend)：TodayBoard／ResolveSheet／設定面板／DDV 分組。8 test：e2e。上線順序：後端（1–5）先、單台觀察、再前端；新前端需新端點，舊前端對新後端相容（只加不減，回應形狀不變，已 already 為新增欄位）。
**最高風險 1：第 4 步改寫 clock-in 寫入路徑**（每位員工每天用）。緩解：先有 characterization；回應形狀不變；`req.db.db` 不存在時退回舊寫法；先上一台、上線前複製 DB 快照；保留舊判斷的 13h 標記路徑原樣不動。
**最高風險 2：今日總覽的「沒到」誤報**（排休／請假／半天假資料不全，會讓主管冤枉人）。緩解：NOT_DUE 與休假一律用明確標籤而非隱藏；未設定上班時間的部門不判遲到；半天假不判遲到；先在複製的正式 DB 上跑 board 對照人工名單，再開放。

## H. 需老闆決定
1. 新端點 today-board 對主管（SUPERVISOR）我預設只回本部門，可否？（舊紀錄讀取範圍照裁決不動。）
2. 補登下班的上限我設「上班後 16 小時內」，夠嗎？
3. 有沒有跨午夜的夜班部門？（有的話，「遲到」第一版對它們不適用，只顯示首次打卡。）
4. 請給一筆半天假的實際資料（`start_period/end_period` 的值），我才能確認半天假判斷。
