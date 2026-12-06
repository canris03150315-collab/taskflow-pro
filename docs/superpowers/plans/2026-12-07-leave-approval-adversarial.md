# 請假審核修復：對抗式測試報告（C 席，2026-12-07）

對象：分支 `fix/leave-approval-2026-12-07`，commit 1614602。
測試檔：`backend/tests/adversarial.test.js`（setup 在 `backend/tests/adversarial.helper.js`，不依賴 A 席的檔）。
跑法：`cd backend && npx jest tests/adversarial.test.js`。結果：122 個測試，96 個通過，26 個失敗。失敗的測試就是下面的 finding，紅燈是故意留的。
§7 已知限制和規格寫明「不做」的項目都沒列進來。另外：「AI 建立的假單不認得假別時保留原字串」是 B4 明文規定的行為，也不列。

沒有找到 Critical（會讓審核失效或把資料寫錯）的洞。主線（權限範圍、自己審自己、狀態機、並行、日期、重疊判斷）都守住了。

---

## Important

### I-1 刪除舊部門時，連帶刪掉「已調到新部門的員工」的假單和排假
- 重現：測試「回歸 › 刪除舊部門時，已調到新部門的員工掛在舊部門 id 上的假單／排假不應被連帶刪掉」。
- 實際：員工從 OLDDEPT 調到 B。修改後的設計讓 supB 看得到他掛在 `department_id='OLDDEPT'` 的舊單（測試裡有先驗證）。BOSS 刪掉 OLDDEPT（部門裡已經沒有人）之後，這張已批准的假單和這份排假都被 `DELETE ... WHERE department_id = ?` 刪掉了。
- 預期：這次改成「部門看申請人現在的部門、舊單不遷移」（計畫 §1），連帶刪除就不該再用單上的舊 department_id 判斷。
- 位置：`backend/dist/routes/departments.js:271`（schedules）、`:275`（leave_requests）。連帶刪除本身是舊程式，但這次的「不遷移、即時判斷」把它變成會丟資料的路徑。
- 最小修法：連帶刪除只刪「申請人已不存在，或申請人現在仍在該部門」的列。例如 `DELETE FROM leave_requests WHERE department_id = ? AND user_id NOT IN (SELECT id FROM users)`，schedules 照同樣改。也可以不刪，改成把這些單的 department_id 更新成申請人現在的部門。

### I-2 透過 AI 助理申請假，可以繞過「重疊就擋」和「不准申請過去日期」
- 重現：測試「AI 助理路徑 › 透過 AI 申請與自己 PENDING 假單重疊的假」「透過 AI 申請過去日期的假」。不經 LLM：直接往 `ai_pending_actions` 寫一筆，再打 `POST /api/ai/confirm`。
- 實際：兩種都回 `success:true` 並寫進資料庫。重疊的那張是 PENDING，之後主管用 REST 批准也不會再檢查重疊，所以會產生兩張重疊的已批准假單。這不是 §7 說的那個 CONFLICT 舊單情境，是新產生的。
- 預期：和 REST `POST /leaves` 一致，重疊回錯誤、過去日期回錯誤、日期格式也要驗證。
- 位置：`backend/dist/routes/ai-assistant.js:294-308`。`service-api.js:~305-313`、`central/super-ai.js:~550-560` 的建單也一樣，靠讀碼判斷，標「未驗證」。
- 範圍說明：B4 只要求改部門和假別。這是範圍缺口，不是這次改壞的。`/confirm` 有 requireManager，所以會受影響的是 SUPERVISOR 以上的人替自己請假。
- 最小修法：把 REST POST 的驗證（parseYmd、過去日期、重疊查詢）抽進 `leave-policy.js`，三個 AI／service 建單點都呼叫它。

### I-3 本人可以取消「已經休完」的已批准假單，休假紀錄就被抹掉
- 重現：測試「狀態機與並行 › 本人不應能把「已經休完」…的已批准假單取消掉」。
- 實際：員工對 `end_date < 今天` 的 APPROVED 單打 DELETE，回 200，狀態變成 CANCELLED。
- 預期：結束日早於今天（台北時間）的已批准單，本人不能取消（主管可以另外保留權限）。規格只說 APPROVED 可以取消，沒寫過去日期該怎麼處理，屬於規格沒寫到的邊界。目前後端沒有其他地方讀假單算薪資，所以影響的是出缺勤紀錄的可信度。
- 位置：`backend/dist/routes/leaves.js:326-337`。
- 最小修法：`if (leave.status === 'APPROVED' && leave.end_date < todayTaipei() && leave.user_id === currentUser.id) return 400`。

## Minor

- **M-1 部門是空字串的主管，能看能批所有「部門也是空字串」的單。** 測試：「權限繞過 › 部門為空字串的主管…」兩條。`leave-policy.js:57`（`'' === ''` 成立）、`leaves.js:57`（SQL 的 `'' = ''`）。修法：`canReview` 和 GET 在 `user.department` 是空值時，DEPT 範圍一律不通過、清單只回自己的單。
- **M-2 reason／proxy_user_id／approval_notes 傳物件、布林或陣列，回 500 而不是 400。** 測試：「輸入攻擊（請假）› reason 為 物件／布林／陣列」「proxy_user_id 為物件」「approve 帶 approval_notes 為物件」。這些值直接綁進 better-sqlite3 就丟例外。`leaves.js:108`、`:159-163`、`:256`。修法：非字串（approval_notes 要允許 undefined）就回 400。
- **M-3 reason 沒有長度上限。** 1MB 的內容整段存進資料庫，每個主管 GET /leaves 都會拉到。測試：「reason 1MB 應被拒」。`leaves.js:108`。server.js 的 body 上限是 10MB。修法：reason 和 approval_notes 加長度上限，例如 1000 字，超過回 400。
- **M-4 PENDING 單帶 `conflict_override:true` 或 `"false"` 批准，會記成「覆蓋衝突」=1。** 稽核欄位會被弄髒（舊程式就是這樣，這次照搬）。測試：「狀態機與並行 › PENDING 單…conflict_override」兩條。`leaves.js:245`。修法：`override = leave.status === 'CONFLICT' ? 1 : 0`，不讀 body。
- **M-5 用 AI 批准 CONFLICT 單時，不會記 conflict_override=1，和 REST 不一致。** 測試：「AI 助理路徑 › 透過 AI 批准 CONFLICT 舊單」。`ai-assistant.js:327`。另外 `service-api.js:321`、`super-ai.js:567` 沒有檢查 `changes===0`，被別人搶先處理時仍回成功（讀碼判斷，未驗證）。
- **M-6 主管調整排假（PUT）可以超過每月上限。** 調到 12 天也回 200。測試：「排假 › 主管調整（PUT）…超過每月上限」。`schedules.js:256`（只驗格式，沒查 max_days_per_month）。規格寫「selectedDays 驗證同 POST」，有兩種讀法。修法：PUT 也套用 `:94-98` 的上限檢查。
- **M-7 可以送「已經過去的月份」的排假。** 送出後主管批了，就再也取消不了（DELETE 會擋過去月份）。測試：「排假 › 不可送已經過去的月份」。`schedules.js:82-85`。修法：`(year, month)` 早於台北的本月就回 400。
- **M-8 排假規則沒有合理上限。** `submission_deadline`、`max_days_per_month` 填 99999 也接受。測試：「排假 › 排假規則 submission_deadline 應落在 1–31…」。`schedules.js:24-27`。修法：deadline 限 1–31，max_days 限 0–31。
- **M-9 「有鈕但後端必拒」：有 APPROVE_LEAVES 的 SUPERVISOR 在部門下拉選別的部門再儲存排假規則，會 403。** 前端：`LeaveManagementView.tsx:184-188` 對所有 SUPERVISOR 都顯示「規則設定」鈕，`:454` 在 ALL 範圍時送出所選部門。後端：`schedules.js:350-354` 只准 SUPERVISOR 改自己部門。測試：「排假 › SUPERVISOR＋APPROVE_LEAVES…不應 403」。修法：前端只在 `selectedDepartment === currentUser.department`（或 BOSS／MANAGER）時顯示鈕，或後端放寬成「reviewScope ALL 可改任一部門」，兩邊擇一。
- **M-10 「有鈕但後端必拒」：過去月份的已批准排假仍顯示「🗑️ 刪除」鈕，按下去後端回 400「無法刪除過去的排班」。** 這是舊行為。前端：`LeaveManagementView.tsx:1343`（`canManageApproved` 沒看月份）。後端：`schedules.js:456-462`。測試：「前端靜態抽測 › 已批准排假的「刪除」鈕應排除過去月份」。
- **M-11 排假待審數和清單對不上。** ALL 範圍的主管（BOSS、MANAGER、SUPERVISOR＋權限）看到的「排假審核 (N)」算的是所有部門，清單卻只列下拉選中的部門（`:1334`），數字會比清單多。`LeaveManagementView.tsx:606-608`。修法：待審數也加 `schedule.department_id === selectedDepartment` 過濾（ALL 範圍時）。
- **M-12 排假規則用 `||` 帶預設值，把合法的 0 吃掉。** 後端允許 ≥0，但規則設成 0 天時前端顯示 8、允許選 8 天，送出才被後端擋。`LeaveManagementView.tsx:440-442`（舊程式）。計畫 F3 要求後備值改成 25，這段卻還是 `||`。修法：改用 `??`。
- **M-13 前端 normalizeLeaveType 遇到 `toString`／`__proto__`／`constructor` 會回函式或物件。** 原因是對照表沒擋原型鏈，後端有用 hasOwnProperty 擋。`LeaveManagementView.tsx:66`。實務上影響極小（要有人寫入這種假別才會發生）。修法：改用 `Object.prototype.hasOwnProperty.call(...)`。
- **M-14 移除請假規則 modal 後的殘留。** `viewMode` 型別還留著 `'rules'`（`LeaveManagementView.tsx:114`）。沒有程式碼用到，純型別上的死碼。
- **M-15（未驗證，競態）登出後才回來的 refreshLeaves 回應，可能把上一個人的假單寫回 state。** `App.tsx:283-291` 的 refreshLeaves 沒有「發出時的使用者／世代」檢查。handleLogout（`:605`）先清空，晚到的回應會再 setLeaves 一次。下一個人登入時 handleLogin 會覆蓋，所以只有「下一個人的登入請求比這個晚到的回應更快」才會被看到，機率很低。修法：用 useRef 記一個 session 序號，回應回來時序號不同就丟掉。WebSocket 在登出時已經 disconnect（`App.tsx:442-447`、`websocketClient.ts:87-91`），不會再觸發 refreshLeaves。

---

## 打過、守住了

- 一般 EMPLOYEE 打 12 支審核／調整／取消／規則端點，全部 403，資料不變。
- permissions 是怪型別（JSON 字串常值、"null"、巢狀陣列、物件、10 萬筆的陣列、大小寫不同、非 JSON 字串）都拿不到審核權（非 JSON 的那個會在 auth middleware 回 500，屬於安全側的失敗）。
- 停用帳號拿舊 token → 403；沒有 token、亂簽、簽錯 secret、簽給不存在的人 → 401。
- 已刪除使用者留下的單：清單看得到與能不能批一致（單上部門＝A 時 supA 可以、supB 不行）；department_id 是 NULL 的孤兒單，DEPT 主管看不到也批不了。
- 並行 approve＋reject：恰好一個成功，最終狀態等於成功的那個；並行 approve＋DELETE 不會 500，狀態和回應一致。
- 同一人並行送 3 張重疊的假單只成功 1 張；並行送同月 2 份排假只成功 1 份。原因：DB 是同步的 better-sqlite3，「查完再寫」之間沒有讓出執行權。
- CANCELLED／REJECTED／APPROVED 的單再 approve 或 reject 都回 400 或 409；CANCELLED／REJECTED 的單本人和主管 DELETE 都回 400。
- 取消已批准的單後，可以再申請同樣的日期；CONFLICT 舊單不擋新的申請（照規格）。
- 日期：2/30、13 月、0000-00-00、0099 年（Date.UTC 兩位數年份陷阱）、帶時間、前後空白、尾端換行、未補零、全形數字、陣列、物件、數字，全部 400。
- leave_type：物件、陣列、10 萬字、`__proto__`、constructor、hasOwnProperty、小寫的 annual，全部 400。
- reason 含 HTML、引號、`DROP TABLE`、NUL 字元：有參數化，原樣存回，資料表沒受影響；`:id` 帶 SQL 片段 → 404，資料不變。
- body 是空的、text/plain、壞掉的 JSON、陣列：都回 4xx，沒有 500。
- todayTaipei 的邊界：UTC 15:59:59 還是當天、16:00 跨到隔天（跨年也對）；台北 12/31 23:59 可以申請 12/31，00:00 之後就擋。
- 天數重算：閏年、平年、跨年、跨月、閏日單日、整年 365 天都對；平年 2/29 回 400。
- 重疊邊界：頭尾同一天、包含、被包含、完全相同都 409；相鄰的日期回 200。
- 排假 selectedDays：字串、小數、負數、null、陣列裡有 null、物件、month／year 是字串、month 0 或 13 都 400；寫 3.0 會被當成 3 接受；20 萬筆的陣列很快回 400；閏年 2/29 可以，2/30 和平年 2/29 不行。
- 前一份排假被駁回、撤回或取消後，同月可以再送。
- PUT 已撤回的排假 → 404；別人 PENDING 的排假，同部門員工 DELETE 回 403、主管 DELETE 回 400，資料都還在。
- MANAGER 跨部門每個動作都可以；沒有權限的 SUPERVISOR 跨部門每個動作都 403。
- 排假規則 PUT：非數字、布林、陣列、null、小數、負數字串都 400；空 body 不改既有值。GET 規則帶怪部門 id 回預設值，不會寫入。
- `db.run()` 回傳 `{changes}`；靜態掃描 `backend/dist`，沒有呼叫端拿回傳值去 `res.json`、`if` 或三元運算（`reports.js`、`work-logs.js` 的 dbCall 只是往外傳，呼叫端沒用到）。
- `server.js:133` 只呼叫一次 `schedulesRoutes`，所以模組層級單例 router 在正式環境不會重複註冊。這是潛在的地雷：測試或多租戶如果呼叫兩次，第二次的 handler 會吃到第一次的 db。
- GET /leaves、GET /schedules 的 JOIN 只多選 `u.department AS owner_dept`：id、created_at 不會被 users 的欄位蓋掉，department_id 回申請人現在的部門，不會洩漏 password 或 owner_dept。
- AI 路徑：別部門主管批、主管批自己、批或駁回已處理的單，都被擋，資料不變。
- 前後端的中文假別對照表一致；前端 `canReviewItem`／`reviewScope` 和後端 `canReview` 在「4 種角色 × 4 種權限 × 是否本人」（同部門）的 32 種組合裡全部一致。
- `api.leaves.update` 和 `handleUpdateRules` 已經刪乾淨，沒有殘留的呼叫。
- 讀碼確認 `getUsersOnDuty(年,月,日)`：年月日由呼叫端傳入，日期用 `YYYY-MM-DD` 字串比較，跨月、跨年、12 月→1 月都對；今日卡固定用真正的今天。
