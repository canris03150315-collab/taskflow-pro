# 三號評審設計：打卡／出勤第三輪（求穩、求小）

路徑縮寫：`BE`=`backend/dist`、`ATT`=`BE/routes/attendance.js`、`DDV`=`components/DepartmentDataView.tsx`。標「未確認」者沒有實際驗過。
**先更正我自己：** 我 proposal-3 的 bug 4（併發雙開卡）在單程序下**不成立**。`SecureDatabase.get/run` 雖是 async（`BE/database-v2.js:450-462`）但內部同步，上班的 SELECT→INSERT 之間沒有真正的 I/O，兩個請求不會交錯。真實問題是「兩台裝置先後按、第二台收到 400 且畫面只說『打卡失敗』」，所以第 7 項只需「冪等回應＋前端顯示原因」，不需任何鎖。

## A. 整體切法
**單一事實來源（後端 CJS）**：新增 `BE/utils/attendance-calc.js`，純函式、零依賴、`now` 一律由參數注入（可測）。後端所有入口（`ATT`、`service-api.js`、`ai-assistant.js`、`central/super-ai.js`）都 `require` 它。前端**不重寫**彙整／總覽邏輯：由新端點在後端算好回傳，前端只負責顯示。前端只放 `components/attendance/attendanceModel.ts`（標籤、顏色、`fmtHm`、`bizToday`、狀態排序、testid 常數；仿 `components/leave/leaveModel.ts`）。兩邊唯一重疊的是「固定 +8 取日期／時分」兩個小函式；用一支 `backend/tests/attendance-model.test.js` 轉譯 `.ts`（做法同 `leave-model.test.js` 開頭）餵同一批輸入，斷言輸出與後端一致，以此保證不分叉。
`attendance-calc.js` 內容：`bizDate(ms)`、`bizToday(nowMs)`、`bizMinutesOfDay(ms)`、`parseStored(value, dateFallback)`、`toStoredIso(date, hhmm)`、`minutesBetween(inMs,outMs)`（Math.round，與下班打卡一致）、`weekStartSunday(bizDateStr)`、`groupUserDays(records)`、`isLate(firstInMs, rule)`、`buildRoster({users,records,leaves,schedules,rules,nowMs})`。
另一個有 DB 的檔 `BE/utils/attendance-store.js`：`resolveMissing()`、`createManual()`、`audit()`，讓 `POST /manual`、`/resolve`、AI／service／super-ai 三條補登共用同一段（修第 5 項）。

**新端點（皆掛在既有 `/api/attendance`，放在 `ATT:415`（`PUT /manual/:id`）之前；`/today`、`/days`、`/shift-rules` 是 GET，不與 `/:id` 的 PUT／DELETE 衝突；`/:id/resolve`、`/:id/location` 是兩段路徑，也不衝突）**
- `GET /today`：BOSS／MANAGER 看全部（可帶 `?department=`）；SUPERVISOR 只回自己 `users.department`（部門為空則回空）；EMPLOYEE 403。**只限制這支新端點**，不碰既有 `GET /`（老闆裁決維持現狀）。回傳 `{date, nowIso, summary:{expected,working,done,notYet,overdue,onLeave,offDuty,missing,late}, rows:[{userId,name,department,state,firstClockInAt,lastClockOutAt,minutes,late,lateMinutes,overdue,leave,fromPrevDay,openRecordId,missingRecordId}], pendingFixes:[{recordId,userId,name,date,clockInAt}], rules:{[deptId]:{startTime,graceMinutes}}}`。`pendingFixes` = 範圍內近 30 天所有 `clockout_missing=1`（不只今天）。
- `GET /days?from&to&department&userId`：權限與範圍同既有 `GET /`（EMPLOYEE 只看自己，其餘看全部，前端自行以部門篩）；`from/to` 預設近 30 天、最長 93 天；一人一天一列：`{userId,date,firstClockInAt,lastClockOutAt,minutes,shifts:[{id,clockInAt,clockOutAt,minutes,missing,manual}],missing,hasManual,late}`。
- `POST /:id/resolve` `{clockOut:'HH:mm', clockOutDate?:'YYYY-MM-DD', reason}`：BOSS／MANAGER 任何人；SUPERVISOR 限同部門 EMPLOYEE（沿用 `ATT:313-321` 現有規則）。回 `{success, record, before}`。
- `PATCH /:id/location` `{lat,lng,address?}`：只有紀錄本人；紀錄 `date` 為今天或昨天；lat∈[-90,90]、lng∈[-180,180]。
- `GET /shift-rules`（BOSS／MANAGER 全部；SUPERVISOR 只回自己部門）、`PUT /shift-rules/:departmentId` `{startTime:'HH:mm'|null, graceMinutes:0..120}`（只有 BOSS／MANAGER；`null`＝刪除該部門設定）。
- 改動既有：`POST /clock-in`（冪等）、`POST /manual`、`PUT /manual/:id`、`PUT /:id`、`DELETE /:id`、`GET /status`（見 C）。

**設定表**（唯一新表）：`attendance_shift_rules(department_id TEXT PRIMARY KEY, start_time TEXT NOT NULL, grace_minutes INTEGER NOT NULL DEFAULT 0, updated_by TEXT, updated_at TEXT)`。時區固定 +8，不設時區欄位（YAGNI；日後有非 +8 子公司再加）。
**Migration 怎麼跑（已查）**：`deploy/entrypoint.sh:8-38` 每次容器啟動執行 `npx knex migrate:latest --knexfile knexfile.js`，目錄是 `backend/migrations/`（`Dockerfile:55-57` 會複製進映像），所以四台各自啟動時自動套用。新檔 `backend/migrations/20261208000000_create_attendance_shift_rules.js`，寫法同 `20260725180000_add_clockout_missing_to_attendance.js` 的 idempotent 風格：`if (!(await knex.schema.hasTable('attendance_shift_rules'))) await knex.schema.createTable(...)`；`down` 可直接 `dropTable`（新表、無舊資料）。碼要容忍表不存在（try/catch 後視為「沒有規則」），沿用 `schedules.js:313` 的防禦寫法。**不要**同時在 `database-v2.js` 加 `CREATE TABLE`（避免兩個來源）；測試改成在暫存 DB 上直接跑這支 migration 的 `up`（backend 已有 knex＋better-sqlite3），順便測 idempotent。注意四台各自一個 DB，所以規則要在每台各設一次（見 H）。
**稽核：不開新表。** 用既有 `system_logs`（`database-v2.js:200-207`）與既有 `db.logAction(userId,userName,action,details,level)`（`database-v2.js:514` 起）。`details` 為 NOT NULL TEXT → 放 JSON 字串；`level` 只能 INFO/WARNING/DANGER（有 CHECK），補登／編輯／設定用 `WARNING`、刪除用 `DANGER`。action 名：`ATTENDANCE_RESOLVE`／`ATTENDANCE_EDIT`／`ATTENDANCE_DELETE`／`ATTENDANCE_RULE_SET`，details 含 `{recordId,targetUserId,date,before,after,reason}`。補登者另寫入既有欄位 `manual_by/manual_at/manual_reason`（欄位已存在）。`system_logs` 是否有定期清除：未確認（只讀了 DDL）。

## B. 單一時間定義（UTC 容器也正確）
- 營業時區固定 UTC+8（三間公司同為 +8）。**後端與前端都禁止用 `getDay/getDate/toLocale*/toTimeString/getTimezoneOffset`**，一律 `new Date(ms+8*3600e3)` 後用 `getUTC*`／`toISOString().slice()`。
- 「今天」＝`bizToday(Date.now())`。取代：`ATT:8-12`、`service-api.js:13-16`（只改出勤相關查詢，不動它處用 `getLocalDate` 的其他表，未確認那些表的 date 寫入慣例）、`ai-assistant.js:25`、`super-ai.js:21`、`ATT:86` 的 90 天界線、`ai-assistant.js:481`/`service-api.js:107` 的「7 天前」（現為 UTC 日期）、`DDV:47-59` 的預設起迄日、`ManualAttendanceModal.tsx:160` 的 max。
- 「一筆紀錄算哪一天」＝該紀錄的 `date` 欄位；上班打卡時 `date=bizDate(clock_in)`，**跨午夜班算上班那天**，不拆。顯示為「（隔天 03:10 下班）」。補登時 `date` 由主管指定。
- 「進行中的跨午夜班」：今日總覽另外撈 `clock_out IS NULL AND date=昨天` 的紀錄，該員工狀態＝上班中且 `fromPrevDay=true`。超過 13 小時的由既有 `flagStaleOpenRecords`（`ATT:28-51`）處理，不動。
- 週統計：維持「週日起算」（現行行為），改為 `weekStartSunday(bizToday)`，用 `getUTCDay`。Asia/Taipei 下結果與現在逐字相同，UTC 下才修正（`verify-logic.js` 已實測現況在 UTC 下週日 00–08 點會錯）。
- 既有資料格式（讀碼推得，**正式資料實際分布未確認**；本機 dev DB 只有 15 筆）：`clock_in/clock_out` 有 (1) ISO+Z（上下班打卡，`ATT:139、:196`）(2) `YYYY-MM-DDTHH:mm` 無時區（補登，`ATT:345、:383`）(3) `YYYY-MM-DDTHH:mm:ss` 無時區（BOSS 編輯，`DDV:158-164`）(4) `HH:mm` 只有時分（AI／service／super-ai，其實因 `notes` 欄位不存在而多半根本沒寫進去）(5) 空值／壞字串。`date` 預期 `YYYY-MM-DD`；AI 路徑的 `params.date` 來自 LLM，可能是任意字串。
- `parseStored(value, dateFallback)`：有 `Z` 或 `±hh:mm` → 原樣當絕對時間；(2)(3) 視為 +8 牆上時間（`+ '+08:00'` 後解析）；(4) 配 `dateFallback+'T'+value+'+08:00'`；其他回 `null`，畫面顯示「—」並在該列標「時間異常」。`date` 不符 `^\d{4}-\d{2}-\d{2}$` 時改用 `bizDate(clock_in)`，兩者都不行就不顯示在日期範圍內（不報錯）。**只讀不寫、不回填。**
- 新寫入一律走 `toStoredIso(date,'HH:mm')`＝`new Date(date+'T'+hhmm+':00+08:00').toISOString()`，格式統一成 (1)。

## C. 逐項設計
**1 今日總覽**：`ATT` 新增 `GET /today`，查詢用 `attendance-calc.buildRoster`。人員母集：`users` 排除 `is_active=0`（欄位可能不存在→視為在職）、排除 `exclude_from_attendance=1`（`summary` 另回 `excluded` 人數讓主管知道）。撈取：今天與昨日未簽退的 `attendance_records`；`leave_requests` 中 `status='APPROVED' AND start_date<=今天<=end_date`；`schedules` 中今天所屬 `year/month`、`status='APPROVED'`，`JSON.parse(selected_days)` 含今日「日」。狀態判定（有實際打卡一律優先於休假，休假者上班會多帶 `leave` 標籤）：有未簽退→`WORKING`；有已簽退→`DONE`；只有待補登→`MISSING`；沒紀錄：全天請假→`ON_LEAVE`、排休→`OFF_DUTY`、其餘→`NOT_YET`。`NOT_YET` 再細分：該部門有規則且 `now < start` → 另標 `notDue=true`（**還沒到上班時間，不算沒到**，只算在「尚未到」不計入 overdue）；有規則且 `now > start+grace` → `overdue=true`（紅字「沒到」）；沒規則 → 只顯示灰字「尚未打卡」，**不稱缺勤**（因為系統不知道幾點該到）。半天假：`start_period/end_period` 只確認預設值 `'FULL'`（`leaves.js:128`），其他值未確認 → 任何非 `FULL` 的邊界日視為「半天假」：狀態照打卡判定、`late=null`、`NOT_YET` 不標 overdue。`firstClockInAt`＝當日所有紀錄 `min(clock_in)`（含待補登那筆，因為上班時間是真的）；`minutes`＝當日已簽退且非待補登的 `duration_minutes` 加總。BOSS 無部門者：只對 BOSS／MANAGER 檢視顯示在「未分部門」群，無規則故不判遲。
**2 補登**：`attendance-store.resolveMissing(db,{id,clockOut,clockOutDate,reason,actor})`。驗證順序：記錄存在且 `clockout_missing=1`（否則 400「這筆不是待補登，請用編輯」）→ 權限 → `reason` 非空 → `clockOut` 符合 `HH:mm` → `clockOutDate` 只能是紀錄 `date` 或其後一天（預設＝`date`，**不自動猜隔天**）→ 算 `out=parseStored`，`out>in` 否則 400「下班要晚於上班（跨日請勾『隔天』）」→ 時長 ≤ 960 分鐘（沿用 `ATT:207` 的 16 小時閾值；超過回 400 請主管確認日期）→ 不可晚於現在。成功才 `UPDATE ... WHERE id=? AND clockout_missing=1`（`changes===0`→409，擋重複送出）寫 `clock_out/duration_minutes/work_hours/status='OFFLINE'/clockout_missing=0/is_manual=1/manual_by/manual_at/manual_reason`；`clock_in` 與其他欄位不動。**下班欄位前端預設空白、無預填、無預設值**，也沒有「＋12 小時」按鈕。再補 `PUT /:id`（BOSS）：兩個時間都有時走同一組驗證與 `toStoredIso`，結果下班>上班則 `clockout_missing=0`；`PUT /manual/:id` 的工時改用 `parseStored` 計算（修 UTC 混算，`ATT:451-455`）；兩者與 `DELETE` 都寫稽核。`POST /manual`：先以 `ORDER BY (clock_out IS NULL OR clockout_missing=1) DESC, clock_in DESC` 取同日要處理的那筆；是待補登就內部轉 `resolveMissing`（不再回「已有完整打卡記錄」）。
**3 一人一天一列**：`attendance-calc.groupUserDays` 只在記憶體彙整（不寫回）。`days` 規則：出勤天數＝`date` 去重且至少有一筆非待補登；總工時、平均工時排除 `missing` 的列與其 0 分鐘；「待補登」另列一格。統計卡改為：出勤天數／總工時／平均工時（排除待補登）／待補登筆數／補登筆數（拿掉「線上打卡／離線打卡」，那兩格其實是 `ONLINE/OFFLINE`＝上班中／已簽退，`DDV:269-270、:593-605`）。篩選新增「只看有問題的」＝`missing` 或 `late` 或 時間異常。手機卡片（`DDV:842` 起）補待補登琥珀籤、工時、遲到籤；Excel 匯出（`DDV:325-335`）加「待補登」「遲到」兩欄、時間改 `HH:mm`、狀態中文化。
**4 時間修正**：見 B 清單；另 `DDV:129-137` 改用 `attendanceModel.fmtHm/bizDate`（不再 `toTimeString/toISOString`）。前端送出的編輯字串維持 `YYYY-MM-DDTHH:mm:ss`，後端視為 +8。
**5 AI／service／super-ai**：三處 `MANUAL_ATTENDANCE` 改呼叫 `attendance-store.createManual`（寫既有欄位 `clock_in/clock_out/duration_minutes/work_hours/is_manual/manual_by/manual_reason/manual_at/status='OFFLINE'`，沒有 `notes`）。**缺 `clockIn` 或 `clockOut` 參數就回 `success:false`「請提供上下班時間」**，刪掉 `'09:00'/'18:00'` 預設（符合不捏造）。`safeRun` 回 `{error}` 時回報失敗而非「已補登」。service-api 無登入使用者 → `manual_by='service-api'`（AI 路徑沿用 `req.user`；是否套同部門限制：未確認 `req.user` 在該函式是否可取，實作第一步查）。總部儀表板：在 `service-api.js` 的 `/context` 的 `attendanceSummary` **新增** `today:{total,present,rate}`（`present`＝今日有非待補登紀錄的**不重複人數**，`total`＝`eligibleUsers`），既有鍵不動；`central/dashboard.js:119` 因此不必改。`/alerts` 的 `present` 同改不重複人數（`service-api.js:433-445`）。
**6 打卡不等定位**：`AttendanceWidget.handleClockIn/handleClockOut` 先 `api.attendance.clockIn(id,null)`，成功立即 `setRecord` 並 `toast.success('已上班打卡 08:32')`／`'已下班，本班 9 小時 12 分'`；之後背景 `captureLocation()`，拿到再 `PATCH /:id/location`（失敗靜默）。失敗改用 `err.message`（`api.ts:110-113` 已把後端 `error` 字串放進 `Error.message`）顯示；簽到失敗也 `loadStatus()`。加 `visibilitychange` 時重抓狀態。已簽退文案「最近一班工時 480m」改 `8 小時 0 分`；`clockoutMissing` 顯示「這班忘了簽退，已通知主管補登」。
**7 防重複**：`POST /clock-in`（`ATT:124-132`）把 `AND date = ?` 拿掉：只要有「未簽退且非待補登」的任何一筆（`flagStaleOpenRecords` 已先跑）就回 `200 {success:true, alreadyClockedIn:true, record:<整列>}`，前端顯示「你已在 08:32 上班（可能是另一台裝置）」並切成下班鈕。`GET /status`（`ATT:233-263`）改為先找任何未簽退的，再找今天最新一筆（修「昨日未簽退被今日已簽退蓋掉」）。不加索引、不改欄位。`client_timestamp` 若有送，限制在伺服器現在 ±5 分鐘內，否則忽略（現前端未送；**這是順手防呆，若審查者嫌擴大範圍可砍**）。契約改為 200：只有 `AttendanceWidget` 使用此端點（repo 內其他命中僅 `archive-scripts/`，未確認手機 App 是否另有呼叫）。
**8 遲到**：`isLate(firstInMs, rule)`＝`bizMinutesOfDay(firstInMs) > startMin + grace`；`lateMinutes = bizMinutesOfDay − startMin`。**規則按部門當前設定計算，不保存歷史**（改規則後舊日子會重算；要凍結歷史需另加欄位，這輪不做）。無規則 → `late=null`、畫面只顯示第一次打卡時間。夜班（跨午夜）：規則只有一個「開始時間」，夜班部門請**不要設**規則（會誤判）。設定 UI：後台出勤頁右上「上班時間設定」（BOSS／MANAGER 才顯示）→ 底部面板列出各部門 `HH:mm` 與寬限分鐘，清空＝取消設定。

## D. 後台畫面（`DDV` 出勤分頁；新元件放 `components/attendance/`）
分頁順序：**今日**（預設）｜明細｜（既有其他分頁不動）。「今日」頁由上而下：
1. 標題列 `今天 12/07（一）`＋「上班時間設定」按鈕（`data-testid="att-rules-btn"`）。
2. 五個可點計數卡（點了篩選列表）：沒到（紅）／上班中／已下班／待補登（琥珀）／休假（折疊）。`att-card-overdue|working|done|missing|leave`。
3. **待補登橫幅**（有 `pendingFixes` 才顯示，`att-fix-banner`）：「有 N 筆忘記簽退待補登」，每筆一列 `王小明 12/05 08:00 上班　[補登下班]`（`att-fix-btn-<recordId>`）。
4. 名單，排序：沒到(overdue)→待補登→尚未打卡/未到時間→上班中（晚到者在前）→已下班→休假／排休（預設折疊）。每列：姓名、部門、第一次打卡 `09:12`（`att-first-in`）、狀態籤（`att-state-<state>`）、遲到籤「遲到 12 分」、休假籤、跨日籤。列 testid：`att-row-<userId>`。手機：同一份資料改為卡片，一人一卡兩行（姓名＋狀態籤／第一次打卡＋工時），待補登卡底部整寬「補登下班」按鈕；點計數卡可展開。
5. **一步進補登**：點「補登下班」→ 底部面板 `att-resolve-sheet`（仿 `components/leave/RejectSheet.tsx`／`ApplyLeaveSheet.tsx` 的 sheet 寫法）：員工、日期、上班時間為唯讀；只有「下班時間」（空白）、「隔天」勾選、「原因」三格；送出前顯示即時「本班 X 小時 Y 分」，**僅顯示計算結果，不預填**；錯誤顯示在 `sheet-error`（沿用 leave 慣例）。成功後只重抓 `/today`。
「明細」頁：一人一天一列（`att-day-row-<userId>-<date>`），點開展開該日各班；頂部統計卡如 C-3；篩選列加 `att-filter-problem` 開關。既有 `ManualAttendanceModal` 保留給「整天沒打卡」，但移除每次選人就抓 90 天的 `getHistory`（`:63`）改查 `/days`。

## E. 測試
**先釘特徵（改碼前，新增 `backend/tests/attendance-characterization.test.js`，用 `helpers/testApp.js` 的 `mount` 掛 `attendanceRoutes`，並在 setup 補 `ALTER TABLE ... clockout_missing`，同 is_active 的做法）：** ①上班→簽退工時 `Math.round` 分鐘 ②13 小時邊界 12:59／13:01（直接把 `clock_in` 寫成相對現在）③被標記紀錄 `clock_out=clock_in`、`duration=0`、`flag=1` ④`POST /manual` 對被標記紀錄現況回 400（**此測試在第 2 項改碼後會被刻意改成 200，commit 訊息註明**）⑤各路由權限矩陣（含 SUPERVISOR 越部門 403）⑥`GET /` 對 SUPERVISOR 回全公司（釘住「維持現狀」）⑦同日兩班與 `status`。時區測試：`npm test` 以 `TZ=UTC` 與 `TZ=Asia/Taipei` 各跑一次（`cross-env`／在 `package.json` scripts 加兩行；現有 jest 設定 `testMatch tests/**/*.test.js`）。
**新 jest：** `attendance-calc.test.js`（純函式，兩種 TZ 皆綠：`bizDate` 在 UTC 16:00 前後、`weekStartSunday`、`parseStored` 五種格式、`isLate` 邊界、`buildRoster` 各狀態含 notDue／半天假／排休／請假／停用／免打卡／無部門／跨午夜）；`attendance-model.test.js`（前後端一致）；`attendance-today.test.js`（端點權限與回傳形狀）；`attendance-resolve.test.js`（成功、先後、跨日、>16h、未來、重複送 409、SUPERVISOR 越部門 403、audit 寫入、`clock_in` 不變、旗標歸零）；`attendance-rules.test.js`（migration 兩次 `up` 不報錯、PUT 權限、清除）；`attendance-ai.test.js`（無 `notes`、缺時間回失敗、失敗不回報成功）；`attendance-clockin.test.js`（冪等 200、status 昨日未簽退優先）；`service-context.test.js`（`attendanceSummary.today` 形狀）。
**Playwright（比照 `tests/e2e-leave/tests/`，沿用 `fixtures.ts` 的 console/dialog guard、`helpers.ts` 的 `createDept/createUser/call/fakeIp`）新增 `tests/e2e-leave/tests/attendance-*.spec.ts`：** ①主管開出勤頁預設是「今日」，見 `att-card-*` 與員工列 ②建一個有未簽退舊紀錄（直接寫測試 DB 成 `clockout_missing=1`）→ 橫幅出現 → 點 `att-fix-btn-*` → sheet 的下班欄為空 → 填入送出 → 該列消失、明細顯示補登籤 ③下班早於上班顯示錯誤 `sheet-error` ④設定部門上班時間後，晚打卡者出現遲到籤；無設定部門不出現 ⑤員工上班：按鈕按下 1 秒內出現成功 toast（定位 `context.setGeolocation` 延遲不影響）⑥第二個 context 同帳號重複上班：看到「你已在…上班」而非失敗 ⑦手機視窗（390px）卡片含待補登按鈕。新 testid 如 D 節所列，另加 `att-clock-in-btn`、`att-clock-out-btn`、`att-status-chip`。

## F. 明確不做
不加唯一索引或鎖；不回填、不改寫、不刪既有紀錄（含同日多筆）；不改 `GET /` 主管範圍；不動工時是否扣休息、12／13 小時規則；不做歷史遲到凍結、輪班／個人班別、離線佇列；不把下班時間預設成任何值；不改 `PerformanceView` 出勤率（仍人工輸入）；不動 `getLocalDate` 在非出勤處的用法；不做軟刪除；不新增稽核表。

## G. commit 順序（每個都可獨立跑綠）
1. `test:` 特徵化 jest（只加測試，TZ=UTC 與 Taipei 皆綠）。
2. `feat(be):` `attendance-calc.js`＋其單元測試（尚無人呼叫）。
3. `feat(be):` migration＋`attendance-store.js`＋`/shift-rules`（含測試）。
4. `fix(be):` 時區收斂（`ATT` 的今天／週／dateLimit、manual／PUT 工時改 `parseStored`、service-api／ai／super-ai 的出勤今天）；改第 1 步刻意改變的斷言。
5. `fix(be):` 補登修通 `/resolve`＋`POST /manual` 轉接＋稽核（風險最高 ①）。
6. `fix(be):` AI／service／super-ai 補登改共用函式＋`attendanceSummary.today`。
7. `feat(be):` `/today`、`/days`、`/location`、clock-in 冪等、`/status` 修正。
8. `feat(fe):` `attendanceModel.ts`＋parity 測試＋`AttendanceWidget`（第 6、7 項）。
9. `feat(fe):` 今日頁、補登 sheet、規則設定、明細一人一天一列、手機卡片、匯出（風險最高 ②）。
10. `test(e2e):` Playwright。
後端先全部上線（對舊前端相容：只新增端點；僅 clock-in 回 200 變動），再上前端。
**風險最高兩步與緩解：** ⑤補登改的是薪資依據——只允許 `WHERE clockout_missing=1` 的單筆 UPDATE、`changes===0` 回 409、回傳並稽核 before／after、上線前在正式 DB 的複本跑一次、先備份 `taskflow.db`；`clock_in` 欄位絕不改。⑨前端大改範圍廣——今日頁是新增元件，既有明細表在新明細頁上線前保留，用同一支 `DDV` 分頁切換，可單獨回退前端；部署後照硬規則列 UI 清單手動點過並看 F12 Console。另需留意 `ATT` 被掛載兩次（`server.js:118、127`），新路由別重複註冊副作用（兩次掛同一個 router 物件，不會重複執行，但測試要掛一次）。

## H. 需要老闆決定（真的卡實作）
1. 第 8 項「遲到」只算「第一次打卡」晚於「部門上班時間＋寬限」，夜班部門請不要設，這樣可以嗎？
2. 沒設上班時間的部門，總覽只顯示「尚未打卡」（不稱缺勤、不判遲到），可以嗎？
3. 半天假的人（請假邊界日）先一律不判遲到、不標沒到，可以嗎？（半天假的實際欄位值我只確認預設 `FULL`。）
4. 補登的下班時間上限：從上班起超過 16 小時要擋下請主管確認，可以嗎？（沿用現有 16 小時警告值，不是新規則。）
5. SUPERVISOR 能補登的對象沿用「同部門的一般員工」；要不要也能補同部門的其他主管？
6. 四台正式機各是獨立資料庫，各部門上班時間要在每台各設一次，還是你只要先在台灣那台試？
