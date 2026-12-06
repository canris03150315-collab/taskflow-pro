# 假表 UX 升級計畫：A 席審查（後端與邏輯可行性）

VERDICT: NOT OK（Critical 1、Important 7、Minor 5）

## 1. 現況事實核對（§0、§3）

相符（查過，無發現）：
- P3 `POST /schedules` 不檢查在職人數：schedules.js:87-148 確實沒有。
- P7 `PUT /schedules/:id` 只有審核者能用：schedules.js:151-178 `loadReviewable` 第一行 NONE 即 403。
- P4 員工打 `/api/users` 403：users.js:21 `requireRole([BOSS,MANAGER,SUPERVISOR])`。
- `GET /schedules` 對 NONE 回「自己的＋本部門 APPROVED」：schedules.js:72-75。
- REJECTED 本來就能重送：schedules.js:116-119 只擋 PENDING／APPROVED。
- 「現況也沒有擋人力」：成立。

不符或有誤：
- [Important] §2.2「資料來自現有 leaves／schedules＋users（審核者拿得到名單）」錯。EMPLOYEE＋APPROVE_LEAVES（reviewScope=DEPT，leave-policy.js:46）打 `/api/users` 仍是 403（users.js:21），他是審核者卻拿不到名單。
  修法：審核者的名單改走 `department-roster` 或新端點；不要靠 `/api/users`。
- [Important] §2.3「員工看得到已批准的排休＋已批准的請假（合併）」缺資料來源。`GET /leaves` 對 NONE 只回本人的單（leaves.js:52-54），別人的已批准請假員工拿不到。計畫的新端點只提供「人數」（availability）與「姓名」（roster），沒有「誰哪天請假」。
  修法：availability 或另一端點回「已批准請假的 {userId, 日期}」，不含假別與原因（病假屬隱私），並在計畫寫明。
- [Important] §3.5 + §0 + 上一輪「排假的 WebSocket 廣播不做」：排假路由收到的 `wsServer` 在 server.js:46 初始化為 null，路由在 :133 註冊時它仍是 null（ChatWebSocketServer 到 :329 才建）。所以 `SCHEDULE_*` 根本不會發出（schedules.js:139、:211、:257、:338 都是 `if (wsServer)`），App.tsx 只處理 `LEAVE_*`（App.tsx:426-428）。計畫「收到 SCHEDULE_* 推播時抓一次」不成立。
  若要修成會廣播：現有 payload 是整張 schedule（含 selected_days、review_notes、user_id），用 `broadcastToAll` 會洩給全公司。要像 leaves 只送信號欄位（id、userId、departmentId、status）。
  這等於推翻上一輪定案，計畫須明寫；否則側欄數字改用「進頁／切回視窗／定時輪詢」重抓，不靠推播。
- [Minor] §3.1 `POST` 回傳 `warnings`：可行，但 POST 為求不 await 競態沒有問題；注意「舊前端忽略」成立。

## 2. §3.1 availability 端點

- [Important] 「回傳呼叫者自己部門」不夠。scope=ALL 的人（BOSS／MANAGER／有權限主管）要審別部門的單，決策輔助（§2.2「這幾天在職人數最低 2／需要 3」）需要看別部門。BOSS 的 `users.department` 可能為空字串。
  修法：加 `department` 參數；ALL 才可指定任意部門；DEPT 與 NONE 帶別部門一律 403 或忽略；部門為空且沒帶參數回 400 或空結果（不要回 headcount=0 把 remaining 算成 0）。
- [Important] 公式與現有衝突計算不一致。`PUT` 的 `deptUsers`（schedules.js:303-304）用 `users.department = ownerDept` 且排除 `is_active===0`，`deptSchedules`（:295-300）用 COALESCE 部門且不排除停用帳號的已批准單。availability 若用另一套，員工看到的「已滿」與主管調整時算出的 `has_conflict` 會對不上。另外 PUT 完全不計請假，availability 卻計請假，兩者天然不同。
  修法：headcount 用同一個 `users.department = ?` 且 `is_active !== 0`（含 BOSS 與否要明講）；已批准排休的 user 也要過濾 `is_active`，否則停用者既不在 headcount 又被扣 off，雙重扣減；計畫要寫明「availability ≠ has_conflict」，或同步修 PUT。
- [Important] 去重與跨月未規定。
  - 去重：以 (userId, day) 集合算 off，同一人排休與請假同日只算 1。
  - 跨月請假：`start_date`／`end_date` 須與當月截取（clamp）再逐日展開，並用 `start_date <= 月末 AND end_date >= 月初` 撈。
  - 請假狀態：APPROVED 算 off；PENDING 與 CONFLICT（舊資料，leaves.js:179 仍可審）算 pendingOff。
  - 半天假（`start_period`／`end_period`）：整日計或排除，計畫須寫明。
  - 本人自己的單：員工自己已有排休時，`remaining` 要不要含自己；PENDING 重送時不應把自己舊單算進 off。
- [Important] 資訊洩漏：`pendingOff` 讓員工知道別人有待審單（現況 GET /schedules 與 GET /leaves 都不給員工看別人的待審）。小團隊（headcount 6）可由數字推出身分。
  修法：對 NONE 角色只回 `off`／`remaining`，`pendingOff` 僅審核者可見，或乾脆不做。`off` 本身（已批准）員工現況就看得到排休，請假部分見上。
- [Minor] `remaining = headcount − minOnDuty − off` 下限 0：若 `min_on_duty_staff` 為 NULL 要用 3（schedules.js:308），規則列不存在也要用預設，與 GET /rules（:356-363）一致。
- 路由順序：schedules router 沒有 `GET /:id`，`/availability` 與 `/rules/:departmentId` 不衝突，查過，無發現。要放在 `authenticateToken` 之後。

## 3. §3.2 department-roster 端點

- [Critical] 路由順序陷阱。users.js:54 已有 `GET /:id`（`requireSelfOrAdmin`）。若 `/department-roster` 寫在它後面，會被當成 id=`department-roster`，一般員工吃 403（auth.js:147），SUPERVISOR 吃 404「目標用戶不存在」。必須註冊在 `/:id` 之前（放在 `/me` 旁，users.js:37-52 之間），並補測試證明員工打得通。計畫完全沒提。
  （同檔 `/department/:departmentId` 是另一個路徑，不衝突。）
- [Important] 計畫說「員工拿不到名單」但現有 `GET /api/users/department/:departmentId`（users.js:383、auth.js:173-176）已讓 EMPLOYEE 取得**本部門**完整使用者物件，欄位含 `username`、`permissions`、`is_active`（userService.js:5-6），且不濾停用帳號。新端點只回 `{id,name}` 是縮小面，方向對；但舊洞（員工可抓同部門 username 與權限）不在本計畫範圍，建議在 §8 或風險段註記，勿宣稱「看不到任何帳號」是新端點的功勞。
- [Minor] 停用帳號：必須 `is_active !== 0` 過濾（舊資料欄位缺失視為啟用，同 userService 的 normalize）。但「已有已批准排休的離職者」姓名會在班表上對不到：班表若要顯示姓名，要決定停用者顯示「（已停用）」還是略過。
- [Minor] 部門為空：`WHERE department = ''` 會撈到所有未分配者的互相可見（`UNASSIGNED` 也是一個部門值，users.js:100）。計畫「部門為空回 []」要同時涵蓋 NULL、空字串；`UNASSIGNED` 要決定要不要視為同部門。
- BOSS／MANAGER 在別的 scope：roster 只回自己部門，ALL 審核者要看別部門姓名需 `department` 參數（見 §2 同一建議）。

## 4. §3.3 放寬 `PUT /schedules/:id` 給本人改 PENDING

- [Important] 與 `loadReviewable` 衝突：`loadReviewable` 第一行就把 NONE 擋成 403（schedules.js:155），且 `canReview` 對「本人且非 BOSS」回 400（leave-policy.js:54）。放寬必須在 `loadReviewable` **之前**分支（先 `SELECT` 看是不是本人），不是在裡面改，否則主管（DEPT／ALL）改自己的 PENDING 仍會 400，而這正是 `schedules.test.js:445`「主管調整自己的單 → 400」鎖住的行為。計畫要明確決定：本人改自己的 PENDING 對所有角色都開（含主管、MANAGER），並且**審核（批准、駁回）自審禁止規則不變**（上一輪 §6、§7 不可推翻）。
- [Important] 競態，會把「沒看過的日期」批准：主管開卡看到 [1,2]，員工改成 [1..8]，主管按批准。`approve` 只用 `WHERE id=? AND status='PENDING'`（schedules.js:202），照批，批准的是主管沒看過的內容，且 `has_conflict` 也被員工改後重算過。
  修法（不需 migration）：approve／reject 接受可選 `expected_updated_at`（或 selected_days 指紋），與 `schedules.updated_at` 不符回 409「內容已被修改，請重新檢視」；前端待審卡一律帶上。員工改 PENDING 時同步更新 `updated_at`（現有 PUT 已做）。
- [Important] 員工改單的 UPDATE 語句必須只允許 PENDING。現有 PUT 的 SQL 是 `status IN ('PENDING','APPROVED')`（schedules.js:330）。若員工路徑共用同一句，則「員工檢查時是 PENDING → 主管剛批准 → 員工的 UPDATE 仍成功」，員工就能改已批准的單（驗收 5「已批准的本人不可改（403）」會被競態破壞）。員工路徑要用 `AND status='PENDING'` 且 `changes===0` 回 409。
- [Important] 員工路徑缺少現行 POST 的檢查：不可改早於本月的月份（POST 有，schedules.js:97-101，PUT 沒有）；PUT 上限規則用 `ownerDept`（:284），員工路徑用本人現在部門，與 POST 一致即可。截止日（submission_deadline）現在**沒有任何地方強制**（上一輪明確不做），不要在員工改單時偷偷開始強制。
- 廣播：`SCHEDULE_UPDATED` 同 §1 所述，目前 wsServer 為 null 不會發；若之後改成會發，payload 不可含 `selected_days`／`review_notes` 給全體。
- 自審禁止（上一輪規則）：員工改自己 PENDING 並非審核，不推翻；但**不可**讓員工路徑順手改 `status`、`reviewed_by`、`review_notes`，只能動 `selected_days`／`total_days`／`has_conflict`／`conflict_details`／`updated_at`。
- 被駁回「修改後重送」走 POST：成立（見 §1）。副作用：同人同年月會累積多列 REJECTED＋新列；前端「我的紀錄」要自行取最新，GET 排序是 `submitted_at DESC`（schedules.js:37）已可用。

## 5. §3.5 側欄數字

- [Important] 成本：`GET /schedules` 對 ALL 審核者回**全公司所有月份所有狀態**（schedules.js:62，無分頁、無篩選），且每個登入、每次刷新都抓。資料只增不減。
  修法：加可選 `?status=PENDING`（或 `?count=pending`）篩選，只在 App 層抓這個；其餘維持現況。
- 即時性：見 §1，SCHEDULE_* 不會發；不能只靠推播。LEAVE_* 可用（App.tsx:426）。建議：進入假表頁、視窗重新取得焦點、每 60 秒各刷一次 pending 篩選。
- 自審排除：數字須套 `canReviewItem`（自己的單不算），計畫有提到 §3.5「只算我能審的」，OK；後端篩選要與 `reviewScope` 同範圍，不要回審核者看不到的單。

## 6. 「不動資料結構、不加 migration」

- 成立。availability／roster 純查詢；員工改 PENDING 用既有欄位；`updated_at` 已存在（database-v2.js:377）可作為樂觀鎖。查過，無發現。
- 提醒：新端點若頻繁查詢，可考慮索引（`schedules(year,month)`、`leave_requests(start_date,end_date)`），非必要，不算 migration 阻擋。

## 7. 測試

需修改的既有測試：
- `backend/tests/schedules.test.js:442`「一般員工調整自己的單 → 403」：改為「員工改自己 PENDING → 200；改自己 APPROVED → 403」，其他人的單仍 403。
- `:445`「主管調整自己的單 → 400」：依計畫決定；若主管本人改自己的 PENDING 也開放則要改，建議拆成「改 days」與「審核」兩種語意。
- `:418-438`（缺／亂填 selectedDays）：員工路徑應共用同一驗證，補一份員工身分版本。
- 其餘 GET／POST／approve／reject／DELETE／rules 測試不受影響。
- 目前沒有 `/api/users` 的測試檔，需新建。

新端點要補的案例：
availability：
1. 未登入 401；員工回自己部門；別部門不可查（帶 department 參數 403）。
2. 部門為空回空／400，不是 headcount 0。
3. 停用帳號不算 headcount，其已批准單不算 off。
4. 排休與請假同人同日只算 1。
5. 跨月請假（11/28–12/3）在 12 月只算 1–3，11 月只算 28–30。
6. PENDING 與 CONFLICT 請假算 pendingOff、不算 off；REJECTED／CANCELLED 都不算。
7. 員工看不到 pendingOff（若採此修法）；回應不含任何姓名或 id。
8. `remaining` 下限 0；規則列缺失／NULL 用預設 3。
9. ALL 範圍指定部門；DEPT 指定別部門 403。
department-roster：
1. 員工（EMPLOYEE）打得通且不是 403（路由順序回歸測試）。
2. 只回 `{id,name}`，欄位白名單。
3. 別部門不出現；停用不出現；部門為空回 []；`UNASSIGNED` 行為明確。
4. 未登入 401。
放寬 PUT：
1. 員工改自己 PENDING 200；總天數與 `has_conflict` 重算。
2. 員工改自己 APPROVED／REJECTED／CANCELLED 403 或 400。
3. 員工改別人的單 403；同部門員工改同事 PENDING 403。
4. 不可改過去月份；超過上限 400；亂填 400。
5. 競態：員工檢查後主管批准，員工 UPDATE 回 409，單仍 APPROVED 且日期不變。
6. 主管批准帶舊 `expected_updated_at`（員工已改過）→ 409，仍 PENDING。
7. 員工路徑不可改 `status`／`reviewed_by`（body 夾帶也忽略）。
8. 自審：主管批准／駁回自己的單仍 400；BOSS 例外不變。
9. 並發：員工改單與主管批准同時送，結果一致。
側欄：
1. `?status=PENDING` 篩選與 scope 一致；NONE 角色只回自己的。

## 8. 計畫漏掉的後端風險

- [Important] `POST /schedules` 的 `warnings` 需要 availability 同一份計算；請抽成共用函式（`utils/availability.js`），避免兩處公式分岔。
- [Minor] 資料竄改視角：availability 與 roster 打出去的 `year`／`month` 參數要驗證（整數、2020–2100、1–12），否則 `new Date(NaN)` 會 500。
- [Minor] `schedules.js` 的 `router` 是模組層單例（schedules.js:2），測試重複呼叫 `schedulesRoutes(db, ...)` 會在同一個 router 重複註冊；同一測試檔內新增路由要注意只建一次 app。
- [Minor] 上一輪規則「GET 不寫入」：availability 與 roster 必須純讀，不可像舊版 GET /rules 那樣順手 INSERT。
- [Minor] 計畫寫「既有 515 條 jest」「15 條 e2e」：我沒去核對數字，標未確認。

## 結論

NOT OK。關鍵阻擋：
1. roster 路由順序（Critical）。
2. 員工改 PENDING 與主管批准的競態與 SQL 狀態條件（Important）。
3. SCHEDULE_* 實際不會廣播，側欄即時性假設不成立（Important）。
4. availability 的部門參數、去重、跨月、停用帳號與 pendingOff 洩漏未定義（Important）。
5. 員工看得到「同事請假」的資料來源不存在（Important），與審核者名單來源錯誤（Important）。

---

# 第二輪（v2 覆審）

VERDICT: NOT OK（Important 3、Minor 7）

## 1. 第一輪 Critical／Important 逐條

| 第一輪 | 結論 | v2 位置 |
|---|---|---|
| C1 roster 被 /users/:id 吃掉 | 已解決 | §3.2 併入 team-month，不碰 users 路由 |
| 本人改 PENDING 與 loadReviewable 衝突 | 已解決 | §2.1 不放寬 PUT，改撤回＋重送 |
| 競態一（批准看不到的日子）、競態二（PUT 的 SQL 含 APPROVED） | 已解決 | 員工不再走 PUT；撤回用 DELETE ... AND status='PENDING'（schedules.js:462） |
| SCHEDULE_* 不會廣播（server.js:46,133） | 已解決 | §3.4 改輪詢，不新增推播 |
| GET /schedules 全量成本 | 已解決（有實作陷阱，見下 N4） | §3.4 ?status=PENDING |
| availability 缺 department 參數 | 已解決 | §3.2 |
| 公式／去重／跨月／停用帳號 | 已解決（PUT 套用有缺口，見 N1） | §3.1 |
| pendingOff 洩漏 | 部分 | §3.2 改成人人可見 pendingCount，只有數字，且列入 §7.1 請 canris 點頭；小團隊可推身分，已揭露故不擋 |
| 員工看不到同事請假來源 | 已解決 | §3.1／§3.2 |
| 審核者（EMPLOYEE+APPROVE_LEAVES）拿不到名單 | 已解決 | team-month 走 reviewScope，不依賴 /api/users |
| warnings 與 availability 共用函式 | 已解決 | §3.1 |

## 2. v2 新問題

[Important] N1：§3.1 `computeDeptMonth` 沒有「候選排休」參數，PUT 無法套用。現有 PUT（schedules.js:294-324）是「其他人 APPROVED ＋ 這張單新選的日子」。computeDeptMonth 只算 DB 內 APPROVED，會漏掉本次新日子；若被調整的是 APPROVED 單，DB 內舊日子又會被重複計入。
修法：簽名加 `{excludeScheduleId, overlayUserId, overlayDays}`；去重以（user, day）。

[Important] N2：§3.3 對 `PUT /schedules/:id` 的檢查會誤擋。
- (a) 文字寫「本人」，但 PUT 是主管調整別人的單（loadReviewable，schedules.js:151）。必須查 `schedule.user_id` 的請假，不可查 req.user。
- (b) 既有資料（已有排休與請假重疊）被主管調整、或「調整後批准」時，只要保留原重疊日就 400，主管無法處理舊單。
修法：只檢查「相對現有 selected_days 新增的日子」。

[Important] N3：§3.5 逾期判定有邊界錯。`submission_deadline` 範圍 1–31（schedules.js:32），前月只有 30 天時 `Date.UTC(y, m-2, 31)` 會滾到下個月 1 號，判定被錯放一天。另：1 月要取前一年 12 月；`submitted_at` 可為 NULL（database-v2.js:375）要視為不逾期；時間一律固定 +8，不用瀏覽器時區；規則是即時值，改規則會讓舊單回溯變「逾期」。
修法：日數 clamp 到前月最後一天、NULL 不標、寫進 leaveModel 單元測試。

[Minor] N4：`?status=PENDING` 實作時，GET / 的 WHERE 含 OR（schedules.js:68、:74），加條件必須 `WHERE (A OR B) AND s.status = ?`，否則優先序錯、洩漏他部門待審單。status 值要白名單。補測試：EMPLOYEE 帶 status=PENDING 只回自己的。
[Minor] N5：§3.1 對既有測試的影響很小：schedules.test.js:456-514 的人力衝突測試不含請假，應照舊通過；但原 `deptSchedules` 是用 COALESCE 部門且不排除停用者（schedules.js:295-300），新算法改以成員 user_id 為準，:477 停用案例仍成立。要在 commit 訊息列出的是「含請假」的新斷言，不是修改舊斷言。needing 補：PUT 含 APPROVED 請假時 has_conflict=1、跨月請假、被調整單本身為 APPROVED 的不重複計。
[Minor] N6：§3.3 檢查放在 `validateNewLeave`（leave-policy.js:111-120）必須保持同步（用 raw.prepare），否則破壞 leaves.js:108 的「驗證與寫入間不可有 await」。排休月份要依起訖日展開多個月；長區間需上限。AI／service 三處（ai-assistant.js:304、super-ai.js:557、service-api.js:310）都用 currentUser.id 呼叫，無誤擋；AI 沒有建排休的路徑（只有 schedules.js:130 一處 INSERT）。CANCELLED／REJECTED 的排除要寫進測試。POST 排休兩側仍有 await 間隙，極端並發可能同時成立兩邊，屬低風險。
[Minor] N7：§2.1「修改」＝先撤回再 POST，兩步非原子；POST 若失敗（過去月份、3.3 的 400）使用者的待審單已消失。建議 POST 先驗證通過再撤回，或失敗時提示重送。
[Minor] N8：§3.2 ALL 範圍帶不存在的部門會回 headcount 0（所有天看起來「人力不足」）；UNASSIGNED 部門的員工彼此可見姓名，D1 範圍內但宜註記。
[Minor] N9：60 秒輪詢對 NONE 角色沒有意義，只讓審核者輪詢；`LEAVE_*` 斷線時請假數字也會舊，跟著同一個 visibilitychange 重抓即可。
[Minor] N10：`api.schedules.getAll` 改丟錯：只有 LeaveManagementView.tsx:442 一處呼叫，風險低。

---

# 第三輪（v3 覆審）

VERDICT: OK（Critical 0、Important 0、Minor 6，不擋）

## 1. 第二輪逐條
- N1（computeDeptMonth 缺候選排休）：已解決。`excludeScheduleId`＋`evaluateRequest` 以 off ∪ {userId} 計算，被調整單為 APPROVED 時舊日子不重複計入（§3.1）。
- N2（PUT 查錯人、舊重疊誤擋）：已解決（§3.3：查 schedule.user_id、只檢查新增日子）。
- N3（逾期邊界）：已解決（§3.5：clamp、1 月、NULL、+8、驗收 10a）。
- N4 括號與白名單：已解決（§3.4、驗收 15）。N5 既有測試：已解決（§3.1 使用處）。
- N6 同步與排除狀態：已解決（§3.1 開頭、§3.3）；長區間上限仍未寫，見 M1。
- N7（修改非原子）：已解決（驗收 8，日子留在前端）。N8 不存在部門：已解決（404）；UNASSIGNED 未註記，見 M5。
- N9、N10：已解決（§3.4）。

## 2. v3 新增處檢查
- evaluateRequest＋computeDeptMonth 足以實作 PUT has_conflict 與 POST warnings：足夠。POST 的 mayBeShort 包含 short，建單後算、自己的待審被排除，一致。
- §3.2 待審資訊依身分給：無洩漏。reviewer 的 pendingUserIds 本來就能由 GET /leaves、GET /schedules 取得（leaves.js:44-54、schedules.js:61-69）；其他人只有數字且已扣自己。
- §3.3 在 validateNewLeave 同步實作：可行。回傳物件多一個 `notices` 鍵；呼叫端只讀 ok／leaveType／days／status／error（leaves.js:110-115、ai-assistant.js:304、super-ai.js:557、service-api.js:310），不會壞。
- §3.4 白名單與括號：正確。

## 3. Minor
- M1：§3.3 多月請假展開要有區間上限（例如超過 1 年直接略過排休檢查或分批）。
- M2：`notices` 沒有持久化（無欄位）。「審核卡片也顯示」必須由前端用已載入的排休與請假日期重算，計畫要寫明；POST /leaves 回傳多一個 `notices` 鍵屬加欄位，不是改格式。
- M3：前端 evaluateRequest 對員工只有 pendingCount（沒有名單）；共用案例檔要含兩種輸入形態（名單版、計數版），否則前後端會在員工情境分岔。
- M4：PUT 的 has_conflict 改為只看這張單的日子；舊版是掃整個月每一天（schedules.js:310-324），會連無關日期也標衝突。conflict_details 因此可能縮小，建議在 §7-7 順帶註明。
- M5：UNASSIGNED 部門員工彼此看得到姓名與休假日（D1 範圍內），註記即可。
- M6：申請人若不是目前成員（已停用或已調部門），`off ∪ {userId}` 會多算 1；evaluateRequest 對非成員的 userId 不要加進去。
