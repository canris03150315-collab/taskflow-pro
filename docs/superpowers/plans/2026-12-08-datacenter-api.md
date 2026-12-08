# 部門數據中心：後端區間端點回應欄位（給前端階段用）

日期：2026-12-08　分支：`feat/datacenter-upgrade`　實作：`backend/dist/utils/datacenter-range.js`、`performance-store.js`、`backend/dist/routes/work-logs.js`

共通：四支都要 `Authorization: Bearer`，未登入 401；參數錯誤 400（`{ error: 中文訊息 }`）；全部只讀。
回應一律 `{ items, total, truncated }`：`total` 是同條件的總筆數、`items` 最多 2000 筆（新到舊）、`truncated = total > items.length`。
任務另帶 `unparsedCount`（同樣可見範圍下，時間格式認不得而未列入的筆數）。工作日誌的日期是純日期字串，沒有這個問題，不帶。
**工作報表分頁接的是工作日誌 `/api/work-logs/range`。舊的 `/api/reports/range` 已移除：舊報表功能 2026-06-02（e016cc9）就已從 `server.js` 拿掉路由、migration 也刪了表。**
`department` 參數：BOSS／MANAGER 省略或 `ALL`＝全公司，指定部門＝含所有子部門；SUPERVISOR 與 EMPLOYEE 一律被忽略（主管＝自己部門精確，員工＝自己）。不存在的部門回空。
日期區間：`from`、`to` 為 `YYYY-MM-DD`（營業日，UTC+8），含頭尾，真實日期、from ≤ to、最長 366 天。績效用 `periodFrom`、`periodTo`（`YYYY-MM`，含頭尾，最長 24 個月）。
姓名與部門由後端帶出，前端不必查 `users`（員工打 `/users` 是 403）。

## GET /api/work-logs/range?from&to&department

註冊在 `routes/work-logs.js`，掛在 `/api/work-logs`（`server.js` 有掛）；沒有 `GET /:id`，不會被參數路由接走。條件是 `wl.date >= from AND wl.date <= to`（`work_logs.date` 是營業日字串 `YYYY-MM-DD`，直接比字串）。
可見範圍：BOSS／MANAGER 看全公司，指定部門時用 `wl.department_id` 屬於該部門**子樹**；SUPERVISOR＝`wl.department_id` 等於自己部門；EMPLOYEE＝自己的（`department` 參數忽略）。部門看的是「寫日誌當時存的 `department_id`」，不是使用者現在的部門。
排序：`date` 新到舊，同日 `created_at` 新到舊。
每列：`id`、`userId`、`userName`（已刪除的使用者為 null）、`userIsActive`（已刪除視為 false）、`departmentId`、`departmentName`、`date`、`todayTasks`、`tomorrowTasks`、`notes`（沒有給空字串）、`imageCount`（三個區塊的附圖張數相加；不回圖片內容）、`createdAt`、`updatedAt`。
不帶 `unparsedCount`。既有 `GET /api/work-logs` 完全不變。

## GET /api/tasks/range?from&to&department

每列：`id`、`title`、`description`、`urgency`、`deadline`、`createdAt`、`status`、`targetDepartment`、`assignedToUserId`、`assignedToDepartment`、`acceptedByUserId`、`completionNotes`、`progress`、`createdBy`、`isArchived`（含已封存）、`bizDate`、`deadlineBizDate`（可為 null）、`isOverdue`、`ownerName`（負責人，沒有就接手人，再沒有 null）、`departmentId`／`departmentName`（負責人或接手人的部門；沒有人就用目標部門，再用指派部門）。**沒有 `timeline`。**
`status` 與 `urgency` 保持資料庫原值（中英兩套都可能出現）。
額外：`unparsedCount`。

## GET /api/finance/range?from&to&department

每列：`id`、`type`（INCOME／EXPENSE）、`amount`（數字）、`category`、`description`、`userId`（記帳的人）、`departmentId`、`date`、`status`、`confirmedBy`、`confirmedAt`、`createdAt`、`updatedAt`、`scope`（DEPARTMENT／PERSONAL）、`ownerId`、`recordedBy`、`attachment`，另加：
- `userName`：款項擁有者（個人款：`owner_id`，沒有才用記帳的人）；部門公費為 null。
- `recordedByName`：記帳的人（`user_id`）。
- `departmentName`：該筆 `department_id` 的部門名。
- `settled`：`CONFIRMED` 或 `COMPLETED` 為 true，其餘（含 `PENDING`、未知值）為 false。

## GET /api/performance/reviews/range?periodFrom&periodTo&department

每列：與 `GET /api/performance/reviews` 相同的欄位（`id`、`targetUserId`、`period`、`reviewerId`、`updatedAt`、`metrics{taskCompletionRate,sopCompletionRate,attendanceRate}`、`ratingWorkAttitude`、`ratingProfessionalism`、`ratingTeamwork`、`managerComment`、`totalScore`、`grade`、`status`），另加：`targetUserName`（已刪除為 null）、`targetDepartmentId`、`targetDepartmentName`、`targetIsActive`、`reviewerName`。
同人同月只回最新一列；`total` 是去重並套完權限之後的列數；BOSS／MANAGER 看全部（含草稿與已刪除對象），主管看同部門一般員工，員工只看自己已發布的。
沒有 `unparsedCount`。

## 既有績效端點的變動（前端要知道）

- `POST /api/performance/reviews`：請求的 `id` 一律忽略；以（`targetUserId`、`period`）找既有列，沒有就新增；`totalScore`、`grade` 由後端算；不帶 `status` 時更新沿用原狀態、新增為 DRAFT；回應是存好的那一列（`id` 以回應為準）。403／400 都帶中文 `error`。
- `GET /api/performance/reviews`：依角色過濾（欄位不變）。
