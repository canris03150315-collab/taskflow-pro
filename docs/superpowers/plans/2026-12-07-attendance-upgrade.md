# 打卡與出勤後台優化計畫（v3，反對者兩輪後定案）

日期：2026-12-07　分支：`feat/attendance-upgrade`（自 `master` `62d4eb3`）
來源：三位評審各自打分與互評（現況 52／38／44 分）→ canris 挑選範圍 → 三份實作設計（同目錄 `…-design-1.md`、`-2.md`、`-3.md`）→ 本檔為主對話取捨後的定案。細節未寫到的地方以 design-3 為準，其次 design-2；員工打卡畫面的逐步文案以 design-1 為準；與本檔衝突時以本檔為準。

## 1. 目的（canris 原話）
「打卡紀錄很亂、主管難以使用、介面不夠直觀」；打開紀錄最想第一眼看到「今天誰沒到、誰遲到」。

## 2. canris 已定案（不得重開）
- 正常班 12 小時；開卡超過 13 小時標 `clockout_missing=1`、`clock_out=clock_in`、工時 0；系統不捏造時數，由主管補登。
- 這一輪做七項＋遲到：①今日出勤總覽 ②補登修通 ③紀錄整理成一人一天一列 ④時間算錯修正 ⑤AI 補登假成功＋總部儀表板出勤恆 0 ⑥員工打卡不等定位 ⑦防重複打卡 ⑧遲到＝每個部門各自設定上班時間與寬限。
- 補登的下班時間欄位留空給主管填，系統不代填、不預設。
- 主管（SUPERVISOR）用既有 `GET /api/attendance` 讀紀錄的範圍維持現狀，後端不加擋。
- 工時扣不扣 2 小時休息這一輪不動。

## 3. 硬限制
1. **不刪、不回填、不改寫任何既有打卡紀錄**。同日多筆只在顯示時彙整。會寫入既有紀錄的入口只有：主管主動補登／編輯／刪除，以及員工自己把上一班標成「忘了簽退」（4.7）；每次都留稽核。現有的 13 小時自動標記是既定規則，不算在這條限制內，行為不變。
2. 不加資料庫唯一索引、不改既有欄位。唯一新表是遲到設定表。
3. 改任何邏輯之前，先補特徵化測試把現有行為釘住（這一塊目前 0 測試）。
4. 既有端點的請求格式維持相容（使用者手機上可能還是舊版前端）；回應欄位只增不減。行為有改變的地方全部列在 4.10，特徵化測試在改變它的那個 commit 一併修改並註明。
5. 所有時間計算與容器時區無關（正式站容器是 UTC，三間公司都是 UTC+8）。
6. **所有新增或改寫的資料庫寫入一律同步**（見 4.0），不得走 `dbCall('run')`、`db.logAction`、`logSystemAction`。

## 4. 做法

### 4.0 切法
- 後端單一事實來源：`backend/dist/utils/attendance-calc.js`（純函式、零依賴、`now` 由參數傳入）。今日總覽與一人一天一列都在後端算好，前端只顯示。
- 有資料庫的共用寫入：`backend/dist/utils/attendance-store.js`（`resolveMissing`、`createManual`、`audit`），`attendance.js` 與 AI／service-api／super-ai 三條補登都呼叫它。
- **store 的函式全部是同步函式**：先取 better-sqlite3 原生連線（`db.db || db`），用 `prepare(sql).run(...)` 寫入並讀回傳的 `changes`，錯誤同步拋出、由呼叫端 try/catch。原因：`database-v2.js` 的 `runAsync` 不回傳也不等待，`dbCall('run')` 拿不到 `changes`；寫入出錯會變成沒人接的 rejection，而 `index.js` 對 unhandledRejection 會 `process.exit(1)`（整台打不了卡）。
- `audit` 自己包 try/catch、直接 `prepare('INSERT INTO system_logs …').run()`；失敗只 `console.error`，不影響主要操作。jest 要有一條「稽核寫入失敗，主要操作仍成功、程序不退出」。
- 既有的 `flagStaleOpenRecords`、clock-in 的 INSERT、clock-out 的 UPDATE 在第 4 步一併改成同步寫入（同一個病），時間解析也改用 `parseStored`。
- 建表語句常數放在零依賴的小檔 `backend/dist/utils/attendance-schema.js`，migration 與 store 都引用它（migration 不得引用 store）。
- **待補登只有一個定義**：`isPendingFix(rec, nowMs)` ＝ `clockout_missing=1`，或「未簽退且開卡超過 13 小時」。今日總覽的清單與計數、`/days`、匯出、「只看有問題的」全部用它。上班時間解析不出來的紀錄一律算待補登；「剛好 13 小時」的比較方式與現有 `flagStaleOpenRecords` 一致（特徵化測試先釘住現況再照抄）。
- 前端：新資料夾 `components/attendance/`，`attendanceModel.ts` 只放顯示用小函式（日期／時分格式、標籤、排序）。與後端重疊的小函式用一支 parity jest（轉譯 TS，作法同 `backend/tests/leave-model.test.js`）餵同一批輸入、斷言輸出一致。

### 4.1 單一時間定義
- 營業時區固定 UTC+8。後端與前端的出勤程式一律用「毫秒＋8 小時後取 UTC 欄位」，不用會受本機時區影響的 API。
- 「今天」重用既有 `utils/leave-policy.js` 的 `todayTaipei`（不另寫一份）。一筆紀錄算哪一天＝它的 `date` 欄位；跨午夜班算上班那天，不拆。
- 既有時間字串格式（含時區的 ISO、無時區的 `YYYY-MM-DDTHH:mm[:ss]`、只有 `HH:mm`、空或壞字串）用 `parseStored` 讀取時容錯：無時區一律當 +8；解析不出來顯示「—」並列為「有問題」。
- 新寫入一律存 UTC ISO，`date` 存 +8 日期。週統計維持週日起算，只改成不受容器時區影響。
- 已存的 `duration_minutes` 不重算。若兩個時間解析得出、且與存值差超過 1 分鐘，該列標「工時與時間不符」（屬於「有問題」），不修改。

### 4.2 新增端點（掛在既有 `/api/attendance`）
- `GET /today`：BOSS／MANAGER 全部（可帶 `?department=`）；SUPERVISOR 只回自己部門；EMPLOYEE 403。唯讀。回傳每人一列的狀態、第一次打卡時間、遲到分鐘、休假原因，加上摘要計數與近 30 天待補登清單（查詢條件 `(clockout_missing=1 OR clock_out IS NULL) AND date >= 今天-30`，再用 `isPendingFix` 過濾；不依賴當事人有沒有再開 app）。
- `GET /days?from&to&department&userId`：權限與範圍同既有 `GET /`。一人一天一列，附當日各筆原始紀錄。預設近 30 天、最長 93 天。
- `POST /:id/resolve` `{clockOut:'HH:mm', clockOutDate?, reason}`：權限沿用既有補登規則（BOSS／MANAGER 任何人；SUPERVISOR 限同部門一般員工）。
- `PATCH /:id/location`：只有紀錄本人、只限今天或昨天的紀錄、座標範圍檢查；只在該筆原本沒有座標時寫入，不覆蓋。
- `GET /shift-rules`、`PUT /shift-rules/:departmentId` `{startTime:'HH:mm'|null, graceMinutes:0..120}`：讀取＝非 EMPLOYEE（SUPERVISOR 只回自己部門）；寫入＝只有 BOSS／MANAGER；`null`＝取消該部門設定。

### 4.3 今日出勤總覽（項目①⑧）
- 母集：在職（`is_active` 不為 0）且非免打卡的人。
- 判定：有實際打卡一律優先。未簽退→上班中（開卡已超過 13 小時的未簽退視同待補登）；已簽退→已下班；只有待補登→待補登。沒紀錄：整天請假（已批准）→休假；排休（已批准）→排休；其餘→尚未打卡。
- 「尚未打卡」再分：部門有設定且現在還沒到上班時間→「還沒到上班時間」，不算沒到；部門有設定且已超過上班時間加寬限→「沒到」（紅字）；部門沒設定→只顯示灰字「尚未打卡」，不稱缺勤。
- 遲到＝當日第一次打卡晚於部門上班時間加寬限；沒設定的部門不判遲到，只顯示第一次打卡時間。規則按目前設定計算、不保存歷史。跨午夜的夜班部門不應設定（設定面板上寫明）。
- 半天假（請假邊界日的時段不是整天）：不判遲到、不標沒到，只加「半天假」小籤。
- 昨天開卡、今天仍未簽退且未滿 13 小時的紀錄算今天的「上班中」。

### 4.4 補登修通（項目②）
- `resolveMissing`：目標必須是 `clockout_missing=1` 或尚未簽退（不論開卡多久；13 小時只決定畫面上要不要顯示成待補登，不是補登資格）；已有真正下班時間的回 400「這筆已有下班時間」。上班時間解析不出來的回 400「上班時間損毀，請老闆用編輯修正」。
- 驗證：原因必填 → 下班時間格式 → 下班日期只能是紀錄當天或隔天（預設當天，不自動猜）→ 下班晚於上班 → 時長不超過 16 小時（沿用現有警告值）→ 不可晚於現在。
- 寫入只動這一筆的 `clock_out`、`duration_minutes`、`work_hours`、`status`、`clockout_missing=0`、`is_manual=1`、`manual_by`、`manual_at`、`manual_reason`；`clock_in` 絕不改。以 `WHERE id=? AND (clockout_missing=1 OR clock_out IS NULL)` 更新，沒有列被改到就回 409（擋重複送出）。
- 既有 `POST /manual`：同日有待補登或未簽退的那筆時，內部轉 `resolveMissing`，不再回「已有完整打卡記錄」。`PUT /manual/:id`、`PUT /:id`（BOSS）套同一組時間解析與驗證；下班有效時清 `clockout_missing`。`DELETE` 加稽核。
- **佔位值不算下班**：待補登紀錄的 `clock_out` 是複製 `clock_in` 的佔位值。`PUT /:id`、`PUT /manual/:id` 遇到 `clockout_missing=1` 且送來的下班時間等於該筆原本的 `clock_in`（或下班欄空白）時，視為「沒提供下班」：只改上班時間、保留旗標、工時維持 0，回應多帶 `clockOutIgnored:true`，前端提示「下班時間沒有被儲存，請用補登下班」。比對方式：兩邊都先用 `parseStored` 解析，再比到「分鐘」（資料庫存的是帶秒與毫秒的 ISO，舊分頁送來的是秒數歸零的字串，直接比字串永遠不相等）。新前端對待補登紀錄的下班欄一律空白。
- `PUT /:id`（老闆編輯）**不動** `is_manual`、`manual_by`、`manual_at`；有送非空白的 `notes` 才寫進 `manual_reason`（表裡沒有 `notes` 欄位），沒送就保留原值。誰改了什麼由稽核記錄。這樣老闆的編輯不會被算進「補登 N 筆」，也不會讓該筆變成主管可改。
- `PUT /manual/:id` 與 `DELETE` 的主管權限改成與補登一致：SUPERVISOR 只能動同部門一般員工的紀錄，不能動自己的（現況只檢查部門，主管可改、可刪自己的補登紀錄）。
- 稽核：用既有 `system_logs`，不開新表。動作名 `ATTENDANCE_RESOLVE`／`ATTENDANCE_EDIT`／`ATTENDANCE_DELETE`／`ATTENDANCE_RULE_SET`／`ATTENDANCE_SELF_FLAG`（見 4.7），內容為 JSON（紀錄 id、對象、日期、修改前、修改後、原因）。稽核寫入失敗不得讓主要操作失敗，但要記錄錯誤。

### 4.5 一人一天一列與數字（項目③）
- 出勤天數＝依日期去重且至少一筆非待補登；總工時與平均工時排除待補登；另列「待補登 N 筆」「補登 N 筆」。
- 拿掉「線上打卡／離線打卡」兩張統計卡（它們實際是上班中／已簽退）。狀態一律中文：上班中／已下班／待補登。
- 「只看有問題的」＝待補登、遲到、工時與時間不符、時間異常。
- 手機卡片補上待補登標記、工時、遲到標記與「補登下班」按鈕。匯出加「待補登」「遲到」欄、時間用 `HH:mm`、狀態中文。

### 4.6 AI 補登與總部數字（項目⑤）
- 三處 AI／service 補登改呼叫 `createManual`（同步函式；`executeAction` 本身是同步的）：不寫不存在的欄位；缺上班或下班時間就回失敗「請提供上下班時間」，刪掉 `'09:00'`／`'18:00'` 預設；資料庫寫入失敗時回報失敗。
- 這三條路以前從沒寫成功過，修好後是第一次真的寫入，所以 `createManual` 內建與 `POST /manual` 相同的檢查：①SUPERVISOR 只能補同部門一般員工（service 的虛擬老闆不受限）②日期必須是 `YYYY-MM-DD` 且不在未來 ③對象只接受姓名完全相同且唯一（`createManual` 自己收姓名字串、自己查詢判斷是否恰好一人；**不得修改共用的 `findUserByName`**，其他十幾種 AI 動作也在用）；只有模糊比對到、或同名多人，就回失敗並請使用者給全名 ④當天有未簽退或待補登的那筆就轉 `resolveMissing`，已有完整紀錄回失敗 ⑤寫稽核。
- service-api 的出勤摘要新增 `today:{total,present,rate}`，讓總部儀表板讀得到；既有鍵不動。母集與今日總覽相同（在職且非免打卡），`present` 是不重複人數且只算母集內的人，`rate` 用 0–100、一位小數。警示用的出勤人數改不重複人數，缺勤下限 0。

### 4.7 員工打卡（項目⑥⑦）
- 上班／下班先送出、成功立刻顯示（「已上班打卡 08:32」「已下班，本班 9 小時 12 分」），定位在背景取得後再用 `PATCH /:id/location` 補上，失敗靜默。失敗時顯示後端回傳的原因並重抓狀態。連點用同步鎖（ref）擋。頁面回到前景時重抓狀態。
- `POST /clock-in`：已有任何未簽退（且非待補登）紀錄時，回 `200 {success:true, alreadyClockedIn:true, record}`（原本回 400；已查證舊版前端收到會正常顯示上班中）。前端顯示「你已在 08:32 上班」並切成下班鈕。
- **上一班忘了簽退**：畫面依 `GET /status` 決定。只要目前有未簽退（且非待補登）的紀錄，下班鈕下方固定放一個次要連結「上一班忘了打下班？」，不限跨日（同一天兩頭班也會遇到）。點了先出確認（寫明「上一班的下班時間會交給主管補登，這段不計工時」），確認後送 `POST /clock-in {forgotPrevious:true}`。夜班跨日照常按下班鈕即可。
  - 後端：`forgotPrevious` 只在存在未簽退且非待補登的紀錄時有效，否則忽略、照一般上班卡處理。有效時用一個**同步函式包成的交易**（`raw.transaction(() => {…})()`；better-sqlite3 的交易不接受 async 函式）做兩件事：①把上一筆標成待補登（`clock_out=clock_in`、工時 0、`clockout_missing=1`，`WHERE id=? AND clock_out IS NULL`，`changes` 為 0 就整個放棄並回目前狀態）②開新的一班。
  - 這是員工寫入既有紀錄的唯一入口（3.1 的例外），要寫一筆稽核 `ATTENDANCE_SELF_FLAG`。它只會讓那一段變成 0 工時待補登，沒辦法拿來多算工時。
- 第二台裝置按下班卻收到「尚未打卡」時，前端先重抓狀態；若今天最新一筆已簽退，顯示「你已在 HH:mm 下班」而不是錯誤。
- `ManualAttendanceModal` 的上班、下班欄改成預設空白、必填（現在預填 09:00／18:00，等於系統代填）。
- `GET /status`：先找任何未簽退的紀錄，再找今天最新一筆。

### 4.8 遲到設定表（項目⑧）
- `attendance_shift_rules(department_id TEXT PRIMARY KEY, start_time TEXT NOT NULL, grace_minutes INTEGER NOT NULL DEFAULT 0, updated_by TEXT, updated_at TEXT)`。
- 建表語句只有一份（常數放零依賴的 `attendance-schema.js`，見 4.0）：knex migration 檔（idempotent，容器啟動時自動套用）與路由內的 `ensureShiftRulesTable()` 都引用同一個常數。原因：正式機啟動時 migration 失敗只會警告不會擋啟動，測試環境也不跑 knex。讀取時表不存在視為「沒有規則」。
- 四台是各自獨立的資料庫，每間公司各自設定。

### 4.9 後台畫面
- 出勤分頁內兩個子分頁：**今日總覽**（預設；一般員工不顯示）｜**紀錄明細**。
- 今日總覽由上而下：標題「今天 12/07（一）」與「上班時間設定」鈕（只有 BOSS／MANAGER）→ 可點的計數卡（沒到／遲到／上班中／已下班／待補登／休假）→ 待補登橫幅（近 30 天，每筆一顆「補登下班」）→ 名單（沒到 → 待補登 → 遲到 → 尚未打卡 → 上班中 → 已下班 → 休假折疊）。每列：姓名、部門、第一次打卡時間、狀態籤、遲到分鐘。狀態不能只靠顏色表達。
- 補登用底部面板（沿用 `components/leave/parts/BottomSheet`）：員工、日期、上班時間唯讀；下班時間（空白）、「隔天」勾選、原因三格；即時顯示「本班 X 小時 Y 分」但不預填；錯誤顯示在面板內。
- 紀錄明細：一人一天一列，可展開看當日各筆。既有 `ManualAttendanceModal` 保留給「整天沒打卡」的新增。
- 手機：名單改卡片，按鈕高度至少 44px。testid 命名見 design-2 D 節與 design-3 D 節，實作時統一用 `att-` 前綴並記在 `tests/e2e-leave/MIGRATION.md` 新增的出勤段落。

### 4.10 行為有改變的既有端點（舊版前端也會遇到）
- `POST /clock-in`：已有未簽退 → 400 變 200。
- `POST /manual`：對待補登紀錄 400 變成功；新增時間驗證（下班早於上班、超過 16 小時、晚於現在 → 400）。
- `PUT /:id`、`PUT /manual/:id`：新增同一組時間驗證，以前會存成負工時的輸入現在回 400；待補登紀錄的佔位值不再被當成下班。
- `PUT /manual/:id`、`DELETE`：主管不能再動自己的紀錄。
- `GET /status`：昨天未簽退的紀錄會被當成目前這一班回傳（回應形狀不變）。
- 位置欄位：新前端上班卡的位置改由事後補寫，且下班不再覆蓋；一筆紀錄的位置從「最後一次打卡的位置」變成「上班時的位置」。
- 前後端在同一個映像檔一起上線（四台都是在機器上 build 的 Docker 映像檔，前端打包在裡面；repo 裡的 `netlify.toml` 是沒在用的舊檔），舊前端只存在於沒重新整理的分頁；這段期間舊的補登視窗仍會預填 09:00／18:00，部署說明要提醒主管重新整理。

## 5. 測試
- 測試用的資料表要補上 `attendance_records.clockout_missing` 與 `users.exclude_from_attendance` 兩欄（測試環境的建表語句沒有；`testApp.js` 目前只補了 `is_active`）。
- 先行：`backend/tests/attendance-characterization.test.js`（上班→簽退工時、13 小時邊界、被標記紀錄的欄位、`POST /manual` 現況、各路由權限矩陣、**SUPERVISOR 讀 `GET /` 拿到全公司**、同日兩班）。之後因修正而刻意改變的斷言，在同一個 commit 修改並於訊息註明。
- 時區：純函式測試要在 `TZ=UTC` 與 `TZ=Asia/Taipei` 兩種環境都通過（用子行程帶環境變數跑，不依賴 shell 語法）。
- 每一項的 jest 與 Playwright 案例清單見 design-3 E 節與 design-2 E 節（兩者聯集）。e2e 放在 `tests/e2e-leave/tests/attendance-*.spec.ts`，並把 runner 的 `testMatch` 擴到 `attendance-`。

## 6. commit 順序（每個都要 jest 全過、tsc 錯誤數不增、build 成功）
1. `test`：特徵化 jest
2. `feat(be)`：`attendance-calc.js`＋單元測試（尚未接線）
3. `feat(be)`：建表常數＋migration＋`attendance-store.js`＋`/shift-rules`
4. `fix(be)`：時區收斂（今天、週、補登與編輯的時間解析）
5. `fix(be)`：補登修通＋稽核
6. `fix(be)`：AI／service／super-ai 補登＋總部摘要
7. `feat(be)`：`/today`、`/days`、`/location`、clock-in 冪等、`/status`
8. `feat(fe)`：`attendanceModel.ts`＋parity 測試＋員工打卡小工具
9. `feat(fe)`：今日總覽、補登面板、上班時間設定、明細一人一天一列、手機卡片、匯出
10. `test(e2e)`：Playwright

## 7. 主對話先替 canris 選的預設（他可以改；不卡實作）
1. 新的今日總覽端點對主管只回本部門（跟現在畫面上的部門鎖一致；既有讀取紀錄的端點不動）。
2. 半天假不判遲到、不標沒到。
3. 老闆本人要不要出現在名單，只看既有的「免打卡」設定。
4. 上班時間設定只有老闆與經理能改，主管只能看。
5. 簽退後同一天可以再打上班卡（現狀）保留。
6. 主管補登的對象沿用現狀（同部門一般員工）。
7. 既有紀錄中因時區算錯而工時多算的舊列：只標示、不修。要不要另做一次性校正由 canris 之後決定。
8. 還沒下班的人畫面上固定有「上一班忘了打下班？」；點了之後上一筆變待補登、工時 0，並開新的一班。
9. 主管不能改、不能刪自己的打卡紀錄（第 6 條的原則套到編輯與刪除）。
10. AI 補登只認姓名完全相同且唯一的人，否則拒絕並請他給全名。

## 8. 上線前要做（需要 canris 授權）
在四台正式機各跑一次唯讀統計，把數字給 canris 看過再決定上線：時間欄位各種格式的筆數、可能多算工時的補登筆數、同人同日多筆的數量、`attendance_records` 是否有 `notes` 欄位。部署照慣例：快照、先上一台、後端對舊前端相容。

## 8.1 反對者第一輪的裁決
採納：B1、I1–I7、M1–M9、M10 的「重用 todayTaipei」。不採納：M10 的「砍掉 `GET /days`」——一人一天一列、遲到、待補登的判定只在後端算一次是這次的主幹，搬到前端等於再養一份會走樣的邏輯，這正是現在數字對不起來的原因。「工時與時間不符」標示留在這一輪。

## 8.2 反對者第二輪
阻擋 0、重要 1（R1）、次要 9（N1–N9），全數採納並已寫入上文；他對保留 `GET /days` 不再反對。

## 9. 不做
唯一索引或鎖；回填或改寫既有資料；軟刪除；個人班別／輪班；遲到歷史凍結；遲到連動薪資或績效；離線打卡暫存；月曆格視圖；員工個人月報；新稽核表；改 `GET /api/attendance` 的主管範圍；工時扣休息。
