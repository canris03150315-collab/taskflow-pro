# 假表 UX 升級計畫審查 — B 席（前端實作與手機體驗）

審查對象：`docs/superpowers/plans/2026-12-07-leave-ux-upgrade.md`（草案 v1）
對照：`components/LeaveManagementView.tsx`（2281 行，已全讀）、`App.tsx`、`types.ts`、`components/Toast.tsx`／`GlobalDialogs.tsx`、`utils/dialogService.ts`、`tests/e2e-leave/tests/*.ts`、`backend/dist/routes/{leaves,schedules}.js`

VERDICT: NOT OK（Critical 2、Important 10、Minor 8）

---

## 1. §0 現況描述是否屬實 ＋ 功能對照表

§0 描述大致屬實（P1、P2、P5、P6、P9、P10、P11 逐一對過）。補充：
- P5「三顆鈕直排」屬實（行 1697-1728 `flex flex-col`）；「取消」三義屬實（行 1725、1856、2147）。
- P4：今日卡 `roster-unknown`（行 1027）已經是修過的版本；計畫沒提「已修」，不影響結論。
- P9「今日卡 400px」其實是 `min-h-[400px]`（行 1014），不是固定高；小事。
- 計畫沒說：請假的「行事曆」檢視其實是「開發中」佔位（行 1737-1741），新架構刪掉它是對的，但應明寫「移除」。
- 計畫沒說：`api.schedules.getAll` 會吞錯誤回 `[]`（`services/api.ts:921-927`），見 F6。

### 既有功能 → 新架構落點

| # | 既有功能（程式位置） | 新架構落點 | 計畫有交代？ |
|---|---|---|---|
| 1 | 排班月曆查看＋今日卡（行 953-1318） | 部門班表 §2.3 | 有（今日卡改摘要列） |
| 2 | 月曆**上/下月切換**（行 1122-1158） | §2.3 沒提 | **沒交代** |
| 3 | 月曆預設收合、按「查看完整月曆」展開 | §2.3 直接顯示 | 有 |
| 4 | 部門下拉 `dept-select`＋各部門待審數（行 853-872） | 僅 §2.2 提「部門篩選」；§2.3 班表沒有，且 availability/roster 端點只回「呼叫者自己部門」 | **班表端沒交代**（F3） |
| 5 | 規則橫幅＋「修改規則」＋規則視窗（行 956-995、1864-1962） | §2.3 一行小字＋RulesSheet | 有 |
| 6 | 提交排班（可選當月～未來 3 個月、月份切換，行 359-388） | §2.1 只有「排下個月的休」 | **沒交代**其他月份入口 |
| 7 | 排假審核清單：審核人／審核時間／備註／提交時間（行 1480-1494） | §2.2「已處理」 | 沒交代這些欄位 |
| 8 | 排休 `conflict_details`（伺服器算的逐日衝突，行 1456-1479） | §2.2 改成前端算的「人力提示」 | **沒交代**要不要保留伺服器衝突詳情（F9） |
| 9 | 主管「✏️調整」待審與已批准排休（行 1517-1550） | §2.2 只寫排休「調整日期」在卡片上；已批准的在「已處理」，入口沒說 | 部分 |
| 10 | 刪除已批准排休、**過去月份不顯示刪除**（行 1391-1397） | §2.2「⋯ 選單」提刪除；沒提過去月份規則 | **沒交代過去月份不可刪** |
| 11 | 員工撤回待審排休 `schedule-withdraw` | §2.1 列尾 `撤回` | 有 |
| 12 | 「需由上一層主管審核」提示（請假行 1716、排休行 1500） | 全文沒出現 | **沒交代**（F5） |
| 13 | 請假 `CONFLICT` 狀態＋「與本人另一張假單重疊」籤＋`conflict_details`（行 1630、1668） | 全文沒出現 | **沒交代**（F5） |
| 14 | 批准 CONFLICT 單走 `conflict_override: true`＋備註「主管覆蓋衝突批准」（行 240-247、1702） | 只有一顆「批准」 | **沒交代**：一顆批准鈕要在 CONFLICT 時帶 override，且 e2e 測 `覆蓋批准` 字樣不得出現（leave-supervisor 行 125） |
| 15 | 請假列表「狀態」「假別」兩個篩選（行 914-948） | §2.2 只有 `待審｜已處理`、姓名搜尋、部門 | **假別篩選被刪**；e2e #5 用它（leave-supervisor 行 150-156）（F8） |
| 16 | 請假取消規則：本人已結束的已批准單不可自取消，審核者可（行 1603-1609） | §3.6／§2.1 寫「已批准且尚未開始」才可取消 | **規則被改窄**：現在是「結束日未過」（進行中也可取消）（F10） |
| 17 | 請假表單 7 種假別、起訖、天數（readonly）、原因 | §3.4 常用三種＋「其他」 | 有 |
| 18 | 請假表單 `min`＝今天、結束日 `min`＝開始日、連點兩下只建一張（e2e #9） | §3.4 沒提 | 沒交代（要保留） |
| 19 | 待審數字（請假）`請假管理 (N)` | 「待我審核 (N)」＋側欄 | 有 |
| 20 | ESC 關窗（行 157-168） | §4.2 Esc | 有 |
| 21 | 共用駁回視窗＋必填原因＋`submitting` 鎖 | RejectSheet | 有 |
| 22 | 自己的單不能自審（BOSS 例外）、部門為空的 DEPT 審核者不能審 | leaveModel `canReviewItem` | 有（名稱提到，細節沒寫；要原樣搬） |
| 23 | 預設分頁：首次載入若有待審請假則進請假，晚到資料只自動切一次，手動點過就不再切（行 114-128） | §2 表格「N>0 時預設」 | **只寫結果，沒寫晚到／手動保護**（F4） |
| 24 | 月曆週末／今天高亮、圖例 | §2.3 | 沒提圖例（不重要） |
| 25 | 請假頁在 `ErrorBoundary key={currentPage}` 下，離頁後 state 全重置 | — | 無影響，但「選到的月份、分頁」不會記憶 |

---

## 2. Findings（依嚴重度）

### Critical

**F1. §2.3「已批准的請假合併進班表」員工端做不出來（資料根本沒有）** — 計畫 §2.3 第二點；`backend/dist/routes/leaves.js:35-60`
`GET /leaves` 對 EMPLOYEE 只回自己的單；§3.2 的 roster 只給姓名；`GET /schedules` 只給排休。所以員工的班表看得到同事「排休」，看不到同事「請假」，與 §6-4「看得到同事姓名與休假日」及 §3.1 `off`（排休＋請假去重，伺服器端算）互相矛盾——挑日子顯示「已滿」，班表卻看不到為何滿。
建議：明寫員工班表只顯示排休，請假只以 availability 的人數出現（不含姓名）；或要新增唯讀端點「同部門已批准請假（姓名＋日期）」並先問業主隱私（請假原因不給）。

**F2. 一次重寫＋期 A 內容過大，既有 15 條 e2e 幾乎全依賴會被改掉的文字與結構** — §4.1、§5 期 A、§6-10
e2e 依賴：側欄按鈕名「假表管理」與 `h1`「假表管理」（helpers.ts:241-242，§2 要改成「假表」→全部 spec 的 openLeaves 掛掉）、`tab-leave` 17 處、`tab-schedule` 6 處、`schedule-review-open` 7 處（文字「排假審核 (1)」）、`請假管理 (N)`、`提交排班 (3/8 天)`、`getByRole('dialog')`、按日數字 `exact:true`、`input[type=date]`×2、`input[type=number][readonly]`＝3（行 65）、`人力不足警告`、`你在這段期間已有假單`。§6-10 寫「更新識別碼後全過」＝允許改測試去配新畫面，這條不再能保證行為沒壞。
建議：期 A 拆三步各自可上線——A0 純搬檔（零 UI 變動、e2e 零修改全綠）→ A1 三分頁＋收件匣（改 e2e 並列「舊斷言→新斷言」對照表，審查時一起看）→ A2 面板與請假表單；側欄名稱「假表」放最後一步。

### Important

**F3. 跨部門審核者（reviewScope=ALL）在新端點與班表上沒有位置** — §2.2、§2.3、§3.1、§3.2
availability/roster 只回「呼叫者自己部門」。ALL 範圍的主管／老闆審別部門的單時，人力提示（§2.2 第三行）與班表都拿不到該部門資料；現況靠 `users`（審核者拿得到全名單）＋逐部門 `getRules(dept)`（行 453-458）。§2.3 班表也沒有部門切換。收件匣一次有多部門的單，要 N 次 getRules 才有「需要 3 人」。
建議：availability 加 `departmentId` 參數（權限＝reviewScope 內才給別部門）；班表加部門選擇器（沿用 `dept-select` 並保留各部門待審數）；收件匣人力提示按單的部門取，規則一次載入全部門快取。

**F4. 預設分頁的「晚到資料只切一次／手動點過不再切」被計畫吃掉，排休待審更是非同步** — §2 表格、§3.5
現況行 114-128 用兩個 ref 防「使用者已經在操作又被自動跳走」；e2e 也測（leave-supervisor 行 60-69 的 `data-e2e-mark` 存活檢查）。新設計「待審 N>0 預設進待我審核」的 N 含排休，排休待審現在要進分頁後才抓（行 589-594），資料晚到就會在使用者已點「我的假」後被跳走，或預設先落在「我的假」再閃到收件匣。
建議：把 schedules 提到 App 層（見 F6），N 一律在 App 算好傳入；保留 userPickedTab／autoSwitched 兩個 ref，並在計畫寫出這條規則與一條對應 e2e。

**F5. 漏掉兩個既有提示：CONFLICT 與「需由上一層主管審核」** — 見對照表 #12、#13、#14
這兩個是上一輪審核修復的成果（`pendingLeaveCount`、`canReviewItem` 都為它們存在），計畫全文未提。卡片上少了它，主管自己的單會顯示成沒有任何動作的空卡；CONFLICT 單批准時漏帶 `conflict_override` 會被後端擋。
建議：ReviewCard／RequestRow 規格明列：CONFLICT 籤＋重疊說明＋批准時自動帶 override（文字不要出現「覆蓋批准」）；自己的待審單顯示「需由上一層主管審核」；BOSS 自己的單同時出現在收件匣與「我的紀錄」要去重或只留一處。

**F6. §4.1 的 `useLeaveData` 與 §3.5 的 App 層抓排休互相衝突；且排休抓取會吞錯** — §4.1、§3.5；`App.tsx:136,289,426-431`、`services/api.ts:919-928`
- App 目前沒有任何 `SCHEDULE_*` 推播處理（grep 無），view 內的 schedules 只在進分頁時抓一次；§3.5 說「收到 SCHEDULE_* 推播時抓一次」是新增行為。若 App 抓一份、`useLeaveData` 再抓一份，兩份會不同步（側欄數字與收件匣不一致，違反 §6-8）。
- `api.schedules.getAll` 失敗回 `[]`；App 的靜默重抓若沿用，一次網路失敗就把待審清單清空、側欄歸零。請假那條（`refreshLeaves`）特地「失敗保留舊清單」，排休要同樣處理。
- 請假批准走 `onRefresh`（App），排休批准走 view 內 `loadSchedules`——兩條更新管道。
建議：`schedules` 提升到 App（或一個 context），LeavePage 只讀；新增不吞錯的 getAll 變體＋失敗保留舊值；SCHEDULE_* 推播沿用現有 `window.dispatchEvent` 模式或直接在 App handler 刷新；`useLeaveData` 只管 availability／roster／rules 這類頁內專屬資料。

**F7. 沒有現成的底部面板／焦點鎖定；`parts/ConfirmDialog` 會與既有 `showConfirm` 重複；計畫引用的動畫類別其實不存在** — §4.1 parts、§4.2
- 專案所有 modal 都是各檔複製貼上的 `fixed inset-0 z-50` 結構（本檔 5 個、另約 15 個檔）；全專案沒有 focus trap／`inert`／body 捲動鎖（grep 無）。底部面板、焦點鎖定、焦點回復都要新做。
- 確認視窗已有 `showConfirm`＋`GlobalDialogs` 的 `ConfirmDialog`（z-[9999]，e2e 用 `confirm-dialog`、`confirm-ok`）；它沒有 `role=dialog`／`aria-modal`／Esc／焦點管理。新做一個 ConfirmDialog 會造成兩套並存。
- `animate-slide-up`、`animate-scale-in`（FloatingChatList、GlobalDialogs 在用）在 `index.html`／`index.css` 都沒有定義（只有 fadeIn、slideInRight、modalEnter、shimmer），實際是無動畫；§4.2 的「200ms ease-out 滑出」要自己加 keyframes，Tailwind 是 CDN 版（`index.html:11`）沒有 config，用 `motion-reduce:` 變體即可。
建議：只新做 `BottomSheet`（含焦點鎖定、Esc、回復焦點、body 鎖、`max-h-[90dvh]`），確認改用 `showConfirm`（補 `role`／Esc／danger 樣式即可，不要在 leave/ 下另做）；keyframes 加進 `index.html`。

**F8. 收件匣篩選能力倒退，且 375px 下單卡放不下** — §2.2
- 現有「狀態」「假別」兩個篩選與 e2e #5 都不在新設計裡（對照表 #15）。
- 單卡：姓名＋部門＋類型籤＋迷你月曆條（31 格）＋人力提示＋批准／駁回／調整日期／⋯。375px 扣掉頁面 `p-3`、卡片 `p-4` 後內寬約 319px：31 格月曆條每格約 10px（只能是純顯示、不可點、需 `aria-hidden` 並另附文字「休 3 天：3、5、12」，否則只靠顏色）；四個 ≥44px 控制項 4×44＋3×8＝200px 一排放得下，但「批准」要文字寬度（約 96px）＋「駁回」＋「調整日期」＋⋯ 約 330px，會爆。
- 老闆 89 張：依申請人分組後，組內排序／群組標頭計數沒定義；DOM 約 89×(31 格)≈2800 節點，不用虛擬捲動，但 `dailyStats` 式的每次 WS 推播全量重算（現況行 698-721）要避免。
建議：保留假別篩選（chip 式）；動作列改「批准（flex-1）｜駁回（flex-1）｜⋯（含調整日期）」；組內依最早休假日排序、群組標頭顯示張數；迷你月曆條加文字摘要。

**F9. 「人力提示」的資料與口徑沒定義** — §2.2 決策輔助、§3.1
「這幾天在職人數最低 2／需要 3」要用 users＋schedules＋leaves＋rules 前端現算；現況 `getUsersOnDuty`（行 644-668）還每次 `JSON.parse` 每筆排休（效能），且只算「已批准」。計畫沒說待審的算不算、員工端（拿不到名單）怎麼處理（那邊走 availability）。同一指標在前端現算與伺服器 `availability`/`conflict_details` 兩套口徑，容易出現「提示說夠、批准後被標衝突」。
建議：leaveModel 的人力計算寫成單一純函式並要求與後端 `remaining` 同一公式、補同公式的對拍測試；收件匣一律用同一套，不要員工端用 availability、主管端用前端算。

**F10. 動作語意改動悄悄改了權限規則（取消）** — §2.1、§3.6；程式 行 1603-1609
現況：本人的已批准單「結束日未過」都能取消（含進行中）；計畫寫「已批准且尚未開始」。這是行為變更，而且後端是 400 擋已結束的，不是擋進行中。另外「撤回」＝待審自刪，「取消這次休假」＝已批准取消，兩者呼叫的是同一個 `api.leaves.delete`／`api.schedules.delete`（後端把已批准標 CANCELLED），計畫沒說排休的「取消這次休假」是否存在（現況排休已批准只有主管能刪，員工沒有）。
建議：寫明規則＝現況（`end_date >= 今天`）；排休已批准本人是否可取消另列「待業主決定」，別在 UI 先放按鈕。

**F11. 驗收 §6-1 的「≤4 次點擊」口徑不明、現況數字不嚴謹** — §6-1
實測現況（員工、桌機）：側欄「假表管理」1→分頁「請假管理」2（員工預設落在排班，行 115-117）→「+ 申請假期」3→開始日 4→結束日 5→提交 6，所以「6」只在每個日期欄只算一次且不含手機漢堡（手機＋1＝7，e2e 也用漢堡）。新流程：側欄 1→「我要請假」2→「今天」3→假別（預設？）→提交 4，且「今天／明天」以外的日期仍要開原生日期選擇器（每欄 ≥2 次點按）。
建議：驗收改為「從側欄起算，手機含漢堡；今天／明天 ≤5 次，指定其他單日 ≤7 次；預設假別特休、原因選填」，並用 Playwright 數 click 事件寫成測試。

**F12. e2e 識別碼對應（§4.3「待定案」那題）計畫沒給判準** — §4.3
我的建議（見第 6 節）。另外計畫列為「保留」的 `leave-card`、`schedule-card` 在新架構會同時出現在「我的紀錄」與「收件匣」兩處：現有 spec 大量用 `getByTestId('leave-card')` 的 `toHaveCount(n)`（employee #8/#9、supervisor 多處），同頁兩處同 testid 會讓計數失準或 strict mode 報錯。

### Minor

**M1.** §4.2 `role=dialog`＋Toast：`Toast.tsx:97` z-[9999]、`GlobalDialogs` toast z-[9998] 在右上；底部面板很高（日期選擇）時右上關閉 X 會被 toast（min-w 280px）蓋住數秒。面板限高 90dvh、X 放左上或把錯誤顯示在面板內（§3.4 已說）。
**M2.** 手機底部導航 z-40＋浮動聊天鈕 z-40 `bottom-safe-6 right-6`（`FloatingChatButton.tsx:17`，e2e 註解說它會蓋住「更多」）：底部面板必須 z-50 以上蓋過兩者；頁內若加「固定在底部的主按鈕」，內容區容器已有 `pb-safe-20`（`App.tsx:1978`），固定鈕要放在該容器內用 sticky，不要自己 fixed。
**M3.** 手機鍵盤：RejectSheet 的 textarea 開鍵盤時，iOS 底部面板的「確定駁回」會被擋；用 `dvh`＋面板內捲動，並把必填錯誤顯示在欄位下。
**M4.** 日期格 44px：現況排休日曆格在手機 modal 內約 30px（375 − overlay `p-4` − 內 `p-6` − `p-4` − gap-2）。面板改 `px-3`、gap-1 後約 45px，勉強過；格內要放「日期＋剩 N」兩行，字級 ≥11px 與「已滿」文字（不只靠顏色）。e2e 用 `getByRole('button',{name:d,exact:true})` 點日期，格內多了「剩 1」文字會讓名稱變成「5 剩 1」而失敗——給按鈕 `aria-label` 與可見文字分離時要同步改測試。
**M5.** `calculateDays` 用 `Math.abs`、含週末且未處理 DST（行 340-347）；§3.4「天數自動算」搬進 leaveModel 時順手修，並寫入單元測試（跨月、跨年、單日）。
**M6.** 側欄數字（§3.5）：`renderMenuItem` 只有 chat 有 badge 特例（`App.tsx:1520-1535`），要加 leaves 特例；收合側欄（只剩圖示）與手機漢堡選單、底部導航的「更多」都要有指示。`menuGroups` 來自後端設定，標籤取自 `MENU_LABELS`（`types.ts:504`）——改名「假表」要改這一處，並檢查是否有後端存的自訂標籤。
**M7.** `leaveModel.ts` 若被 App（側欄數字）eager import，會進主 bundle；保持它零依賴（不 import lucide／React），其餘元件仍只由 lazy chunk 引用，chunk 不受影響。App 的 `lazy(() => import('./components/LeaveManagementView')…)` 需 named export `LeaveManagementView` 保留（計畫「一行轉出」要寫成 `export { LeavePage as LeaveManagementView }`）。
**M8.** 計畫沒有的無障礙項：焦點回復到觸發鈕、表單錯誤 `aria-describedby`、狀態籤用文字＋圖示（§4.2 已寫）、`prefers-reduced-motion`（已寫）、面板開啟時背景 `inert`、tab 用 `role=tablist/tab`＋`aria-selected`（現況沒有，行 776-813）。

---

## 3. 逐項面向結論

1. 現況描述／漏項：見第 1 節表；漏項 F5、F8、F10、對照表 #2 #6 #7 #10 #12-15。
2. 三分頁 × 四種人：
   - 員工：預設「我的假」合理；「待我審核」隱藏正確；摘要卡只管「下個月」，沒有「當月排休／已過截止（25 號後）」狀態（後端不擋截止，`submission_deadline` 只是存值，UI 要決定過期顯示什麼，計畫沒說）。
   - 部門主管：待審預設進收件匣好；但自己的請假／排休在另一分頁、且需「上一層審核」提示缺（F5）。
   - 跨部門主管（SUPERVISOR＋APPROVE_LEAVES、MANAGER）：F3，變得更難用的是班表（沒有部門切換）。
   - 老闆：BOSS 自己的單要自審、會在兩處出現（F5）；其餘 F8。
3. 收件匣 375px 與 89 張：F8。
4. 拆檔：F2、F6、M7。state 切法建議：上提到 App＝`leaves`（已有）、`schedules`、待審總數；LeavePage＝`activeTab`、`selectedDepartment`、各 sheet 開關與目標（用單一 `sheet: {type, payload}` 取代 5 組 show*），月份、availability 快取在 TeamCalendarTab／DayPickerSheet 內。
5. 面板／焦點／圖示：F7、M1、M2、M3；lucide-react `^0.562.0` 已安裝且已有 6 個檔使用，具名匯入可 tree-shake，無問題（查過，無發現）。
6. testid：見第 6 節。
7. 驗收：F11；§6-7「按鈕 ≥44px」可測（用 Playwright `boundingBox` 掃 `button,a,input,select,[role=button]`，迷你月曆條不算互動元素）；§6-8「審完即時歸零」要 WS 或動作後本地更新，需寫明；§6-9 現況已成立（`showConfirm`／toast 皆非原生），驗收改成「頁面掛 `dialog` 事件計數＝0」即可；§6-10 的「15 條」屬實（4 個 spec）。建議新增：預設分頁晚到、跨部門 availability、員工看不到他人請假原因、375px 無橫向捲動（沿用 `noHorizontalScroll`）。
8. 無障礙／觸控：44px、不只靠顏色、錯誤在欄位旁、破壞性需確認——計畫都有寫；漏項見 M8、M4。
9. 其他前端風險：F6（吞錯）、F4、M5、M6；另外 `ErrorBoundary key={currentPage}` 會讓離頁後回來全部重置，三分頁與選的月份不保留（可接受，但要知道）。

---

## 4. 第 6 節（§4.3 待定案）建議

- `tab-leave` 不要沿用：它現在承載「員工申請」「主管審請假」兩種意思，新架構兩者分家。新增 `tab-mine`、`tab-review`、`tab-team`；舊 id 全數刪除，e2e 用 helper `gotoMine(page)`／`gotoReview(page)` 一次改掉 17+6 處。
- 保留（行為語意不變才保留）：`leave-card`／`leave-approve`／`leave-reject`／`reject-modal`／`reject-notes`／`reject-confirm`／`schedule-card`／`schedule-approve`／`schedule-reject`／`schedule-withdraw`／`dept-select`／`roster-unknown`／`leave-apply-open`／`leave-apply-submit`。
- `leave-card`、`schedule-card` 只放在收件匣卡片；「我的紀錄」用新的 `my-leave-row`、`my-schedule-row`，避免同頁計數衝突（F12）。
- `schedule-review-open`（現在是帶 `(N)` 的按鈕）→ 改成收件匣類型 chip：`inbox-filter-schedule`，內容「排休 (N)」，保留「計數會隨審完歸零」的斷言。
- `leave-cancel`：沒有任何 spec 使用（grep 無），可自由改名 `leave-cancel-approved`／`leave-withdraw`。
- 新增建議：`sheet`（BottomSheet 根）、`sheet-close`、`day-cell-{n}`（日期格，避免靠名稱）、`nav-badge-leaves`（側欄數字）。
- 文字斷言（`請假管理 (1)`、`排假審核 (1)`、`人力不足警告`、`提交排班 (3/8 天)`）一律列入改版對照表，不要靠文案回歸。

---

# 第二輪（v2 覆審）

VERDICT: NOT OK（Important 3、Minor 7）

## 1. 第一輪 F1–F12 狀態

| F | 狀態 | v2 位置／備註 |
|---|---|---|
| F1 員工班表請假資料 | 已解決 | D1＋§3.2（只回姓名＋日子）、驗收 11 |
| F2 大爆炸／e2e 被改 | 已解決 | §5 A0／A1／A2，A1 要求案例數不減；D2 保留「假表管理」使 helpers.openLeaves 與 h1 不用改 |
| F3 跨部門 | 已解決 | §3.2 departmentId＋權限、§2.2/2.3 dept-select |
| F4 預設分頁 ref | 已解決 | §2 保留兩個 ref；N 由 App 提供 |
| F5 CONFLICT／上一層／BOSS 重複 | 已解決 | §2.1 末、§2.2 CONFLICT 行；BOSS 兩處不同 testid |
| F6 App 與 useLeaveData 衝突／吞錯 | 部分 | getAll 改丟錯、失敗保留舊資料已解（§3.4）；但仍是兩份資料，見新 I2 |
| F7 面板／確認／keyframes | 已解決 | §4.1：新 BottomSheet、沿用 showConfirm、補 keyframes、z-[60]（Toast 在 9998/9999 之上，OK） |
| F8 篩選／375px | 已解決 | §2.2：假別篩選保留（選「請假」時）、手機兩顆主鈕＋⋯、迷你月曆條只在 ≥640px |
| F9 人力口徑 | 已解決 | §3.1 單一函式、驗收 5 |
| F10 取消規則 | 已解決 | §2.1 動作表「條件維持現況」 |
| F11 點擊數 | 已解決 | 驗收 1 起算點＝我的假、明天特休一天 ≤3 次 |
| F12 testid 重複 | 部分 | `leave-card`/`schedule-card` 只放收件匣已解；但員工端 spec 對應沒補，見新 I1 |

## 2. 新問題

### Important
**I1（§4.5 對照不完整，A1 會卡住）** 實際 spec 還用到、v2 沒交代的選擇器：
- 員工 spec（employee #8/#9）申請後 `getByTestId('leave-card')` 計數＋`toHaveAttribute('data-status','PENDING')`；leave-schedule 行 56-67 員工用 `schedule-card`＋`schedule-withdraw` 撤回。v2 員工只有 `my-leave-row`／`my-schedule-row`，且 4.5 說 `schedule-withdraw` 不變、`schedule-card` 只在收件匣——互相矛盾。`helpers.card()` 靠 `data-leave-id`、`data-status` 屬性，v2 沒說保留／my-row 要不要帶。
- 部門只有主管＋1 員工（2 人，min 預設 3）的 e2e 世界裡，排休「人力不足」恆成立 → 主色鈕變「調整後批准」，`schedule-approve` 被收進「⋯」，leave-schedule 行 29-42/79-81 的批准流程會斷。需明定：testid `schedule-approve` 留在哪顆鈕、新增 `schedule-adjust-approve`。
- 文字／結構斷言：`提交排班`、`提交排班 (3/8 天)`（v2 改 `schedule-open`／`schedule-submit` 與「已選 K／上限 M」）、`人力不足警告`、`roster-unknown`（B 期後員工看得到姓名，語意改變）、`input[type=number][readonly]`＝3（§4.3 說天數唯讀但沒說仍是該元素）、`select` 篩選特休（需仍是原生 select）、`getByText('特休',{exact:true})`（卡片第二行合成一句，類型須是獨立元素）、`dept-select` 在多個分頁需「非 ALL 為 0」成立。
建議：4.5 補成「每條 spec 選擇器 → v2 對應」完整表（含屬性），列為 A1 驗收。

**I2（§3.4 兩份排休資料）** App 的 `pendingScheduleCount` 與頁內 `useLeaveData` 各抓各的、各有 60 秒計時，`tab-review (N)`、側欄數字、預設分頁判斷可短暫不一致（驗收 9「審完歸零」只保證動作後的重抓）。建議：只在 App 抓一份 PENDING 清單供側欄／N／預設分頁；頁內完整清單抓完時回報給 App 覆蓋計數；只有審核者才輪詢（員工不需要）。

**I3（既有功能在 v2 無落點）** (a) 部門班表上/下月切換（舊行 1122-1158）§2.3 未提；(b) 排休提交可選當月～未來 3 個月、月份切換（舊行 359-388）§2.1 只剩「下個月」；(c) 已處理排休的審核人／審核時間／備註；(d) 排休逐日 `conflict_details`（有無保留）。建議各補一句：保留或明確移除。

### Minor
- M-a §2.1 localStorage「新結果」：首次無基準值要定義（建議以當前狀態為基準，不標新）；「停在我的假即視為已看」會讓人在該分頁時結果即到即消失，改成離開分頁或停留 ≥3 秒才標已看；員工在別頁時沒有任何提示（小圓點只在頁內），建議側欄也加小點；登出清除。
- M-b 「調整後批准」：存檔成功但批准失敗時單子已被改日期、仍是待審，需在面板明講「日期已儲存」；改動申請人日子前建議顯示差異；PUT 成功後才批准的兩步之間要鎖按鈕防連點。
- M-c ALL 範圍收件匣每個部門×月份各打一次 `team-month`，需快取與併發上限。
- M-d 預設在頁內 `dept-select` 預設「全部」，但 3.2 部門為空的老闆必須選部門——收件匣與班表預設值不同，需寫明。
- M-e §4.2 `剩 N` 公式含待審，與「已滿」警示、驗收 5 的三處一致需把 pending 一併列入斷言。
- M-f A0 的 parts/ 清單含 BottomSheet 等 A2 才有的元件；A0 只搬現有 modal，別提前建新元件以免行為變動。
- M-g 驗收 3「可點元素 ≥44px」要排除原生日期欄內部控制項與迷你月曆條；請在 e2e 寫明選擇器範圍。

## 3. A0「e2e 零修改全綠」
做得到：D2 保留頁名，tab-leave／tab-schedule／schedule-review-open 等 testid 在 A0 不變即可；前提是 A0 嚴格只搬檔，不碰 `getAll` 丟錯（屬 B 期）、不建 BottomSheet。

## 4. 功能對照表（第一輪 25 項）重驗
落點齊全：#1 #3 #5 #8(部分，見 I3d) #9 #10 #11 #12 #13 #14 #15 #16 #17 #18 #19 #20 #21 #22 #23 #25。
仍無落點：#2 班表月份切換、#6 其他月份提交、#7 審核人／時間／備註（皆見 I3）。

---

# 第三輪（v3 覆審）

VERDICT: OK（Critical 0、Important 0、Minor 4）

## 1. 第二輪項目
- I1 已解決：批准鈕位置固定（§2.2）、`schedule-adjust-approve` 為文字鈕（§2.2、§4.5）；`data-leave-id`／`data-schedule-id`／`data-status` 在兩處保留；員工端案例改指 my-row 且 withdraw 鈕在列上；2 人部門恆「批准後不足」已點名且加一條走 adjust-approve 的案例。`MIGRATION.md` 做第一個交付物、審過才動畫面：足夠讓 A1 不卡住（把差異攤開在動畫面之前）。提醒：表內要涵蓋 helpers.ts（openLeaves、card、submitLogin）與 `getByRole('dialog')`、`input[type=date]` 順序、`confirm-dialog`／`confirm-ok`。
- I2 已解決：App 持有 pendingSchedules、單一計時器（只有審核者）、`refreshTick` 下傳、頁內抓完以 `onSchedulesChanged(list)` 回寫；`tab-review (N)`、側欄、預設分頁讀同一值（驗收 9）。可行；實作注意 App 側回呼要穩定（useCallback）且自己從 list 過濾 PENDING，避免回寫觸發重抓迴圈。
- I3 已解決：班表月份切換（§2.3）、選日月份範圍（§2.1）、已處理審核資訊與 `conflict_details`（§2.2）。
- 第二輪 Minor：M-a（首次基準、selected_days 比對）已解決；M-b、M-c、M-d、M-e、M-f、M-g 皆已在 v3 處理（§2.2、§3.4、§4、§5、§6）。

## 2. v3 新增處
- §3.4 單一來源接法：可行，無 Critical／Important。
- §2.1 結果提示：可行，無 Critical／Important。
- §2.2 第三行尾端文字鈕：375px 內寬約 319px，「批准後 12/5、12/12 在職 2 人／需要 3 人」加上約 110px 的按鈕放不成一行，需允許換行把按鈕放到下一行，且按鈕高度 ≥44px（歸 Minor，實作自然處理）。

## 3. Minor（不擋）
- m1 「在我的假看到該列即寫回已看」會讓結果在使用者剛進頁時一閃即消；建議停留約 2–3 秒或離開分頁時才寫回。
- m2 員工在別頁沒有任何提示（小圓點只在頁內）；可日後加側欄小點。
- m3 `adjust-approve` 文字鈕在 375px 需換行並維持 44px 觸控高度。
- m4 `onSchedulesChanged` 的穩定性與 App 端過濾（見上）。
