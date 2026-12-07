# e2e-leave（請假／排假 瀏覽器端對端測試，Playwright）
- 刻意不裝進 repo（會影響正式站 Docker build）：把這個資料夾複製到 repo 外（例如 C:/tmp/e2e-taskflow-local），在那裡 `npm i` 後執行。
- 先起本機前端 :3000 與後端 :3001，後端資料庫必須是測試副本（會寫入建帳號／假單），不可連正式站。
- 老闆 token 由 globalSetup 用後端的環境設定簽 JWT 取得（不印出密鑰）；repo 路徑預設 C:/Users/canri/Projects/Migrated_From_USB/公司內部，可用環境變數 TASKFLOW_REPO、TASKFLOW_TEST_DB 覆蓋。
- 第一次：`npm i && npx playwright install chromium`；跑：`npx playwright test --reporter=list`。
- 後端限流 1000 次／15 分鐘／IP：測試用 X-Forwarded-For 假 IP 讓每個 context 各用一個桶子。
- 案例 8（即時更新）依賴 WebSocket 的 AUTH 訊息（utils/websocketClient.ts 已會送出），目前是綠的；若它變紅，先檢查 WebSocket 連線與 AUTH。
