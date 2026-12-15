# e2e 遷移對照表（A1 第一個交付物）

日期：2026-12-07｜分支：`feat/leave-ux-upgrade`｜依據：`docs/superpowers/plans/2026-12-07-leave-ux-upgrade.md`（v4.1）§2、§4.5、§5、§6b
範圍：`tests/e2e-leave/tests/` 下 `helpers.ts`、`fixtures.ts`、五支 spec（共 22 條案例）。**本文件只做對照，不改程式與測試；A1 動畫面前需經主對話審查。**

## 0. 讀法與前提

- 「A1／A2／B」的切法照交辦 brief：A1＝三分頁、合併收件匣、我的紀錄、班表直接顯示（沿用現有資料）、名詞改「排休／請假」、列尾動作語意、結果提示、刪請假行事曆佔位、側欄待審數字，**現有 modal 原樣沿用**；A2＝modal 改底部面板、請假面板快捷、選日面板（`day-<n>`／`schedule-open`／`schedule-submit`）、視覺；B＝後端與人力提示、`schedule-adjust-approve`、team-month。
- 「新版對應」只寫計畫 §2、§4.5、§6b 有依據的；沒依據的標「待裁」並在備註指向第 D 節（D-n）。
- 預設分頁規則（§2）：審核者且待審 N>0 → `tab-review`；其餘 → `tab-mine`。N＝請假待審＋排休待審（§3.4），不含審核者自己的單（§2.1）。
- 現況預設（供對照）：`LeaveManagementView.tsx` 的假別／狀態篩選預設是「全部」，所以批准、駁回後同一張卡留在畫面上；新收件匣預設是「待審」（§2.2），這是遷移最大的行為差異（D-1）。
- 新增輔助（建議，A1 實作時一併加到 `helpers.ts`）：`gotoTab(page,'mine'|'review'|'team')`（因為 §4.5 說「e2e 經 helpers.ts 一處改」，實際上 spec 直接寫 `getByTestId('tab-…')` 共 37 處，見 D-20）、`myLeaveRow`、`myScheduleRow`、`scheduleCard`。

## A. 選擇器對照表

說明：位置欄「檔:行」中的檔名皆在 `tests/e2e-leave/tests/` 下。「期」＝該處需要在哪一期改。新版欄的依據：§ 數字指 `docs/superpowers/plans/2026-12-07-leave-ux-upgrade.md`；找不到依據的在備註標 D-n（見第 D 節）。

| # | 現在的寫法 | 出現位置（檔:行） | 新版對應 | 哪一期改 | 備註 |
|---|---|---|---|---|---|
| A01 | `getByPlaceholder('請輸入您的員工帳號')` | helpers.ts:220；leave-characterization.spec.ts:122 | 不變 | 不變 | 登入頁；C 那處是重整後判斷是否被登出。 |
| A02 | `getByPlaceholder('請輸入登入密碼')` | helpers.ts:221 | 不變 | 不變 |  |
| A03 | `getByRole('button',{name:'登入系統'})` | helpers.ts:222；leave-employee.spec.ts:98 | 不變 | 不變 |  |
| A04 | `getByRole('button',{name:'登出系統'})`（H 那處是桌機的登入完成訊號） | helpers.ts:224；leave-employee.spec.ts:97；leave-characterization.spec.ts:128 | 不變 | 不變 |  |
| A05 | `getByRole('button',{name:'更多'})`（手機登入完成訊號） | helpers.ts:224 | 不變 | 不變 |  |
| A06 | `locator('header button.md\\:hidden').first()`（手機漢堡選單） | helpers.ts:241 | 不變 | 不變 | App 層 header，與假表頁無關。 |
| A07 | `getByRole('button',{name:'假表管理',exact:true})`（`openLeaves`，每條案例都經過） | helpers.ts:243 | 寫法不變，但 A1 的側欄數字籤（§3.4、brief A1 範圍）會讓按鈕可及名稱變成「假表管理 N」，`exact:true` 會對不上 | A1（需處理） | 見 D-13：需 `aria-label="假表管理"` 固定名稱，或改用 testid。所有案例的入口，風險最大的一列。 |
| A08 | `locator('h1',{hasText:'假表管理'})`（`openLeaves` 的載入完成訊號） | helpers.ts:244 | 不變 | 不變 | §0 D2：側欄頁名與頁首維持「假表管理」；三分頁改版後 `LeavePage` 仍須保留這個 h1。 |
| A09 | `card()`＝`locator('[data-testid="leave-card"][data-leave-id="<id>"]')` | helpers.ts:248 | `card()` 不變（只用於收件匣）；新增 `myLeaveRow()`＝`[data-testid="my-leave-row"][data-leave-id=...]`；排休另需 `scheduleCard()`／`mySchedRow()`（見 D-8） | A1 | §4.5 補充規則：`data-leave-id`、`data-status` 在收件匣卡片與我的紀錄列都保留。 |
| A10 | `getByTestId('tab-leave').click()`（員工本人看自己的請假；V184 是主管看自己的單） | leave-employee.spec.ts:32,56,102；leave-supervisor.spec.ts:184；leave-characterization.spec.ts:220 | `tab-mine`（員工預設即在此分頁，點擊保留以確保『手動點過』路徑） | A1 | §2、§4.5。員工沒有 `tab-review`。 |
| A11 | `getByTestId('tab-leave').click()`（審核者看別人的請假單） | leave-employee.spec.ts:25；leave-supervisor.spec.ts:195；leave-characterization.spec.ts:200 | `tab-review` | A1 | §2、§4.5。V195 是老闆（reviewScope ALL）。 |
| A12 | `getByTestId('tab-leave')` `toContainText('請假管理 (N)')` | leave-employee.spec.ts:44；leave-mobile.spec.ts:27；leave-supervisor.spec.ts:39,58,65,120,171 | `getByTestId('tab-review')` `toContainText('待我審核 (N)')` | A1 | §2 分頁名「待我審核 (N)」。N＝請假待審＋排休待審（§3.4）；這些案例的世界只有請假，數字相同。 |
| A13 | `getByTestId('tab-leave')` `.not.toContainText('(')` | leave-mobile.spec.ts:34；leave-supervisor.spec.ts:133 | `tab-review` `.not.toContainText('(')` | A1 | 待審歸零後 label 不帶括號（§2）。 |
| A14 | `tab-leave` `evaluate(setAttribute('data-e2e-mark'))` 再 `toHaveAttribute('data-e2e-mark','alive')`（確認批准後分頁元件沒被卸載重建） | leave-supervisor.spec.ts:60,69 | 對 `tab-review` 做同樣記號 | A1 | 分頁列元件批准後不可重建（與 `spinnerSeen` 一起證明沒有整頁重載）。 |
| A15 | `getByTestId('tab-schedule').click()`（員工要去提交排班） | leave-schedule.spec.ts:17 | `tab-mine`（排休入口在「我的假」） | A1 | §2.1；入口按鈕見 D-2。 |
| A16 | `getByTestId('tab-schedule').click()`（看規則橫幅／月曆／今日卡） | leave-schedule.spec.ts:51；leave-characterization.spec.ts:97,132,238 | `tab-team` | A1 | §2.3 部門班表；C97/C132＝規則一行小字；C238＝月曆；S51＝員工看班表（roster-unknown）。 |
| A17 | `getByTestId('tab-schedule').click()`（審核者要去審排休） | leave-schedule.spec.ts:29,79；leave-supervisor.spec.ts:221,228；leave-characterization.spec.ts:86 | `tab-review`，再點 `inbox-filter-schedule` | A1 | §2.2、§4.5。S29/S79、C86 的審核者有待審，預設就在 `tab-review`，仍保留點擊（測『手動點過』）。V221/V228 無待審，預設在 `tab-mine`，必須點。 |
| A18 | `getByTestId('schedule-review-open').click()` | leave-schedule.spec.ts:31,80；leave-characterization.spec.ts:87 | `getByTestId('inbox-filter-schedule').click()` | A1 | §4.5 對照表。 |
| A19 | `getByTestId('schedule-review-open')` `toContainText('排假審核 (1)')`／`.not.toContainText('(')` | leave-schedule.spec.ts:30,42 | `getByTestId('tab-review')` `toContainText('待我審核 (1)')`／`.not.toContainText('(')` | A1 | §0 D2：「排假審核」按鈕消失（canris 知情同意），數字併進 `tab-review`。 |
| A20 | `getByTestId('schedule-review-open').click()`（員工看自己的排假卡） | leave-schedule.spec.ts:55 | 不用點：員工沒有收件匣，自己的排休直接在 `tab-mine` 的 `my-schedule-row` | A1 | §2.1、§4.5 補充規則；這步在新案例中刪除。 |
| A21 | `getByTestId('schedule-review-open')` `toBeVisible()`（可審核者才看得到這顆鈕） | leave-supervisor.spec.ts:222,229 | `getByTestId('inbox-filter-schedule')` `toBeVisible()`（位於 `tab-review`） | A1 | §2.2。無 APPROVE_LEAVES 與有 APPROVE_LEAVES 的主管 reviewScope 都≠NONE，皆有 `tab-review`。 |
| A22 | `getByTestId('dept-select')`（`toHaveCount(0)`／`toBeVisible()`） | leave-supervisor.spec.ts:223,230 | `dept-select` 不變；位置改在 `tab-review` 工具列（及 `tab-team`），僅 reviewScope=ALL 才有 | A1 | §4.5 不變。注意 strict mode：兩個分頁不可同時掛載，否則 `getByTestId('dept-select')` 命中兩個。 |
| A23 | `getByTestId('leave-apply-open').click()`（員工） | leave-employee.spec.ts:33,57,75 | `leave-apply-open` 不變，位於 `tab-mine` 的請假卡（文案 `我要請假`） | A1 | §2.1、§4.5 不變。A1 開啟的仍是現有 ApplyLeaveModal。 |
| A24 | `getByTestId('leave-apply-open')` `toBeVisible()`（用來證明「預設開在請假分頁」「批准後仍在請假分頁」） | leave-supervisor.spec.ts:38,67 | 無落點：`leave-apply-open` 只在 `tab-mine`，審核者落在 `tab-review` 時不可見 | A1 | 改用分頁選取狀態斷言（`tab-review` 的 `aria-selected`，見 D-14）；不得改成點去 `tab-mine` 再斷言（那會破壞測試目的）。 |
| A25 | `getByTestId('leave-apply-submit')`（click／dblclick） | leave-employee.spec.ts:38,66,78 | 不變 | 不變（A1、A2 都沿用同 id） | §4.5 不變。A2 面板內仍用此 id。 |
| A26 | `locator('input[type="date"]')`，再 `.nth(0)`＝開始日、`.nth(1)`＝結束日 | leave-employee.spec.ts:35,59 | A1 不變（modal 原樣沿用）；A2：先點「自訂」才出現兩個原生日期欄，順序仍是開始、結束 | A2 | §4.3。「自訂」按鈕尚無 testid（D-12）。 |
| A27 | `dates.nth(0)` `toHaveAttribute('min', 今天)`；`dates.nth(1)` `toHaveAttribute('min', 開始日)` | leave-employee.spec.ts:60,63 | A1 不變；A2 待確認（面板是否維持 min 屬性、結束日自動帶同一天後 min 是否仍＝開始日） | A2 | §4.3 未述 min；列疑點 D-12。 |
| A28 | `locator('input[type="number"][readonly]')` `toHaveValue('3')`（唯讀天數欄） | leave-employee.spec.ts:65 | A1 不變；A2：「天數唯讀自動算」，§4.5 要求改成 testid 但未命名 | A2 | D-12。 |
| A29 | `getByText(/你在這段期間已有假單/)`（後端 409 訊息的 toast） | leave-employee.spec.ts:80 | 文案不變（後端）。A2：同訊息同時出現在面板 `role=alert` 與 toast，`getByText` 會命中兩處而違反 strict mode | A2 | §4.3。改成 `getByRole('alert')` 或加 `.first()`。 |
| A30 | `getByTestId('leave-card')`（審核者看自己收件匣：count 0／count 1／`.first()` 含姓名） | leave-employee.spec.ts:26,42,43 | `leave-card` 不變，限 `tab-review` | A1 | §2.2、§4.5。E26：收件匣空時 count 0（另有空狀態）。 |
| A31 | `getByTestId('leave-card')`（員工看自己剛送出的單） | leave-employee.spec.ts:39,67,81,105 | `my-leave-row`（`tab-mine`）。E105 另需加斷言 `leave-card` count 0（員工沒有收件匣） | A1 | §4.5 補充規則第二點。 |
| A32 | `toHaveAttribute('data-status', PENDING／APPROVED／REJECTED／CONFLICT)`（E68 員工側、其餘收件匣） | leave-employee.spec.ts:68；leave-mobile.spec.ts:33；leave-supervisor.spec.ts:42,63,68,91,122,127,131,173,200；leave-characterization.spec.ts:202,222 | 不變（收件匣卡片與 `my-leave-row` 都保留 `data-status`） | A1 | §4.5 補充規則。E68 改打在 `my-leave-row`。注意：待審篩選下批准後卡片是否仍在畫面（D-1）。 |
| A33 | `getByTestId('leave-approve')`（`toBeVisible`／`click`／`tap`／V71 `toHaveCount(0)`） | leave-mobile.spec.ts:30,32；leave-supervisor.spec.ts:46,62,71,126,172,198,199 | 不變（收件匣內固定位置，§2.2） | 不變 | V71：批准後同一張卡 `leave-approve` count 0——若卡片整張消失則此斷言空過（D-1）。 |
| A34 | `c.getByTestId('leave-approve')`／`leave-reject` `toHaveCount(0)`（主管自己的單沒有批准／駁回鈕） | leave-supervisor.spec.ts:188,189 | 對 `my-leave-row`（`tab-mine`）做同樣斷言 | A1 | §2.1：審核者自己的待審單只出現在我的假。 |
| A35 | `getByTestId('leave-reject')` | leave-supervisor.spec.ts:47,82,128 | 不變 | 不變 |  |
| A36 | `getByTestId('leave-cancel')`（C203/C211 主管取消已批准請假；C223/C229 本人取消） | leave-characterization.spec.ts:203,211,223,229 | `leave-cancel-approved`（已批准）；待審改 `leave-withdraw`。C203/C211 在收件匣（⋯選單內，見 D-3）；C223/C229 在 `my-leave-row` 列尾 | A1 | §4.5 稱「沒有任何 spec 用舊名」不正確：這 4 處就在用（D-4）。 |
| A37 | `getByTestId('schedule-card')`（審核者收件匣；常接 `.filter({hasText: 姓名})`） | leave-schedule.spec.ts:32,81；leave-characterization.spec.ts:145,177,291,292 | `schedule-card` 不變，只在 `tab-review` | A1 | §4.5。C177/C291/C292 為已批准單，需切「已處理」（D-16）。 |
| A38 | `getByTestId('schedule-card')`（S33：主管自己的待審排休；S56/S67：員工自己的） | leave-schedule.spec.ts:33,56,67 | `my-schedule-row`（`tab-mine`） | A1 | §2.1：審核者自己的待審單只在我的假；§4.5 補充規則。S33 不能再用 `hasText: sup.name` 篩（我的紀錄列不顯示姓名，D-8/D-9）。 |
| A39 | `getByTestId('schedule-approve')`／`schedule-reject`（員工甲的待審排休） | leave-schedule.spec.ts:40,82 | 不變（位置固定，§2.2） | 不變 | §4.5 第三點：人力不足時批准鈕位置不變。 |
| A40 | `supCard.getByTestId('schedule-approve')`／`schedule-reject` `toHaveCount(0)` | leave-schedule.spec.ts:37,38 | 對 sup 的 `my-schedule-row` 斷言 count 0 | A1 | §2.1。 |
| A41 | `getByTestId('schedule-withdraw')` | leave-schedule.spec.ts:62 | id 不變；改在 `my-schedule-row` 列尾 | A1 | §4.5 補充規則。 |
| A42 | `getByTestId('roster-unknown')` | leave-schedule.spec.ts:53 | id 不變；改在 `tab-team` | A1 | §4.5 不變；§2.3：期 A 無端點時沿用現有「部門人員名單僅主管可查看」。 |
| A43 | `getByText('人力不足警告')` `toHaveCount(0)`（員工名單拿不到時不可誤報） | leave-schedule.spec.ts:54 | A1 若 `tab-team` 仍沿用今日卡：不變；若 §2.3 的「今天：在職 N 人／休 M 人」一行摘要已取代今日卡，文案消失 | A1／B（待裁） | §4.5 末點要求逐條改成 testid 或新文案；§2.3 摘要行在 A1 是否上線、有無 testid 未定（D-10）。 |
| A44 | `getByTestId('confirm-dialog')`／`confirm-ok` | leave-schedule.spec.ts:63,66；leave-characterization.spec.ts:181,185,204,206,224,225 | 不變 | 不變 | §4.1 沿用既有 `showConfirm`／`GlobalDialogs`。 |
| A45 | `getByTestId('reject-modal'／'reject-notes'／'reject-confirm')` | leave-schedule.spec.ts:83,84,85,86；leave-supervisor.spec.ts:83,84,85,86,87,88,89,90,129,130 | A1 不變（RejectModal 原樣沿用）；A2 改 RejectSheet，id 不變 | 不變 | §4.5 不變。 |
| A46 | `toContainText('待審核')`（狀態籤） | leave-schedule.spec.ts:35,58；leave-supervisor.spec.ts:45；leave-characterization.spec.ts:146 | 文案待裁：§4.4 稱「待審」（amber），§2.1 摘要用「待審中」；舊案例用「待審核」 | A1 | D-7。若改為「待審」，`toContainText('待審')` 仍可吃舊字串的前綴但反向不成立，建議斷言改 `data-status`。 |
| A47 | `toContainText('已批准')`（C188 為 `.not`） | leave-schedule.spec.ts:41；leave-supervisor.spec.ts:64；leave-characterization.spec.ts:178,188,294 | 不變（§2.1 已批准、§4.4 已批准 emerald） | 不變 | 批准後卡片是否仍在待審篩選下見 D-1。 |
| A48 | `toContainText('已駁回')`／`toContainText('已取消')` | leave-schedule.spec.ts:87；leave-supervisor.spec.ts:92；leave-characterization.spec.ts:187 | 不變（文案同 §4.4 狀態名） | 不變 | 已駁回、已取消的卡需在「已處理」篩選下（D-16）。 |
| A49 | `toContainText('需由上一層主管審核')` | leave-schedule.spec.ts:39；leave-supervisor.spec.ts:187 | 文案不變，位置改在 `my-schedule-row`／`my-leave-row`（審核者自己的待審單）；老闆自己的單另在收件匣也出現 | A1 | §0 現況補充、§2.1 末點。 |
| A50 | `c` `toContainText(emp.name)`／`.not.toContainText('未知用戶')`（員工自己的排假卡顯示自己姓名） | leave-schedule.spec.ts:60,61 | 無落點：`my-schedule-row` 格式 `1 月排休 · 5、12 日（共 2 天）` 不含姓名（§2.1） | A1 | D-9。ac054dc 的回歸保護會消失。 |
| A51 | `c` `toContainText(emp.name)`（收件匣卡含申請人姓名） | leave-supervisor.spec.ts:44 | 不變（§2.2 第一行：姓名、部門、類型籤、送出時間） | 不變 |  |
| A52 | `c` `toContainText('特休')`（卡片含假別） | leave-supervisor.spec.ts:43 | 不變；§2.2 第二行 `12/29（二）· 事假 · 1 天` 已含假別名 | A1 |  |
| A53 | `c.getByText('特休',{exact:true})`（舊 `leave_type='特休'` 單要有徽章） | leave-supervisor.spec.ts:150 | `exact:true` 在合併字串 `12/29（二）· 特休 · 1 天` 上不成立；需假別徽章獨立元素，或斷言改 `toContainText('特休')` | A1 | D-19。 |
| A54 | `locator('select').filter({has: locator('option',{hasText:'特休'})})` → `selectOption({label:'特休'})`（假別篩選） | leave-supervisor.spec.ts:152,153,154 | §2.2：「選『請假』時保留現有假別篩選」→ 先點 `inbox-filter-leave`，再同樣操作假別 select | A1 | 此 select 是否仍以 label 為選項文字、是否只在「請假」籤顯示，計畫只說「保留」。 |
| A55 | `toContainText('審核備註')`（請假卡上駁回備註的標題） | leave-supervisor.spec.ts:93 | §2.2：「已處理的單顯示審核人、審核時間、備註（同現況）」→ 標題字待確認 | A1 | D-7（文案歸類）。 |
| A56 | `toContainText('<駁回原因>')` | leave-schedule.spec.ts:88；leave-supervisor.spec.ts:94,132 | §2.2 已處理單顯示備註；請假卡仍可見原因，排休卡亦同 | A1 | 需在「已處理」篩選下或批准／駁回後卡片留在原位（D-1）。 |
| A57 | `toContainText('有衝突')`（CONFLICT 狀態籤） | leave-supervisor.spec.ts:123 | §2.2：CONFLICT 請假「顯示『有重疊』籤」 | A1 | D-7：舊字「有衝突」→ 新字「有重疊」。 |
| A58 | `toContainText('與本人另一張假單重疊')` | leave-supervisor.spec.ts:124 | §2.1 我的紀錄：「與其他假重疊，待主管決定」；§2.2 收件匣：重疊對象——精確字樣未定 | A1 | D-7。 |
| A59 | `getByText('覆蓋批准')` `toHaveCount(0)` | leave-supervisor.spec.ts:125 | 不變（不得出現） | 不變 | §2.2：CONFLICT 批准照現況帶 `conflict_override`，仍不出現「覆蓋批准」。 |
| A60 | `toContainText('休息天數: N 天')` | leave-characterization.spec.ts:147,160 | §2.2 第二行：`N 月 · 5、12、19 日（共 K 天）` → 斷言改成 `共 K 天` | A1 | D-6。 |
| A61 | `toContainText('休息日期: 3, 10, 17')` | leave-characterization.spec.ts:148,161 | 斷言改成 `3、10、17 日`（頓號） | A1 | D-6。 |
| A62 | `toContainText('<年> 年 <月> 月')`（卡片標示排班月份） | leave-characterization.spec.ts:293,297 | §2.2：`1 月 · …`，不含年份 → 斷言改 `<月> 月` | A1 | D-6。跨年（12 月→1 月）時月份數字相同的歧義由「過去／未來」分到不同卡片規避。 |
| A63 | `confirm` `toContainText('確定要刪除 <姓名> 的')` | leave-characterization.spec.ts:183 | 文案待裁：「刪除」vs「取消整月排休」（§2.2 兩者並列），且 D2 名詞統一 | A1 | D-3、D-5。 |
| A64 | `confirm` `toContainText('排班嗎')` | leave-characterization.spec.ts:184 | 名詞統一後多半變「排休嗎」 | A1 | D-5。 |
| A65 | `confirm` `toContainText('確定要取消這個假期申請嗎？')` | leave-characterization.spec.ts:205,224 | §2.1：`取消這張假`（確認視窗寫明日期）→ 新文案含日期，斷言需改 | A1 | D-5。 |
| A66 | `confirm` `toContainText('撤回')` | leave-schedule.spec.ts:65 | 撤回確認文案仍含「撤回」（沿用現有 `handleWithdrawSchedule`）；但「排假」→「排休」 | A1 | 斷言只比 `撤回`，不受名詞統一影響。 |
| A67 | `getByRole('dialog')` | leave-schedule.spec.ts:19；leave-characterization.spec.ts:103,151 | A1 不變（modal 沿用）；A2：BottomSheet 亦為 `role=dialog`（§4.1） | 不變 | 確認視窗 `confirm-dialog` 沒有 role=dialog（GlobalDialogs.tsx），不會被誤命中。A2 同時只能開一個面板。 |
| A68 | `dlg` `toContainText('部門排班規則設定')` | leave-characterization.spec.ts:104 | A1 不變（RulesModal）；A2 RulesSheet 標題可能因名詞統一（排班→排休）而變 | A2 | D-5。 |
| A69 | `dlg` `toContainText('調整排班')` | leave-characterization.spec.ts:152 | A1 不變（EditScheduleModal）；A2 與選日面板合併為 DayPickerSheet（§4.1），標題字待定 | A2 | D-5。 |
| A70 | `dlg.getByRole('button',{name:'<日>',exact:true})`（點選日期格） | leave-schedule.spec.ts:22；leave-characterization.spec.ts:154,155,156 | A1 不變；A2：`day-<n>`（§4.2、§4.5） | A2 | §4.2 日期格另有「剩 N／已滿」小標，可及名稱不再是純數字，`exact:true` 比對必失敗，所以 A2 必改。 |
| A71 | `dlg.getByRole('button',{name:/提交排班 \(3\/8 天\)/})` | leave-schedule.spec.ts:23,24 | A1 不變；A2：`schedule-submit`（已選數另有 `schedule-picked-count`） | A2 | §4.5。 |
| A72 | `getByRole('button',{name:'提交排班',exact:true}).first()`（開啟排班 modal） | leave-schedule.spec.ts:18 | §2.1 排休卡按鈕 `排 X 月的休`（testid `schedule-open`）；`schedule-open` 被 brief 列為 A2，但 A1 就沒有「提交排班」鈕，入口必須先有 | A1／A2（待裁） | D-2。 |
| A73 | `getByRole('button',{name:'規則設定',exact:true})`（頁首按鈕） | leave-characterization.spec.ts:102 | §2.3：規則一行小字旁的「修改規則」（可改規則者才有）；頁首「規則設定」鈕不再存在 | A1 | D-12。 |
| A74 | `dlg.locator('input[type="number"]')`，`.nth(0)`＝每月最多天數、`.nth(2)`＝最少在職 | leave-characterization.spec.ts:105 | A1 不變（RulesModal）；A2 RulesSheet 欄位順序需保持或改 testid | A2 |  |
| A75 | `dlg.getByRole('button',{name:'保存規則',exact:true})` | leave-characterization.spec.ts:108 | A1 不變；A2 待定 | A2 |  |
| A76 | `dlg.getByRole('button',{name:/保存調整 \(4 天\)/})` | leave-characterization.spec.ts:157 | A1 不變（EditScheduleModal）；A2 DayPickerSheet 以 `schedule-submit`（及 `schedule-picked-count`）取代 | A2 | §4.1 「新送／修改後重送／主管調整／調整後批准 共用」。 |
| A77 | `getByText('部門規則：')` | leave-characterization.spec.ts:99 | §2.3「規則一行小字」，字樣未定 | A1 | D-12。 |
| A78 | `getByText(/每月最多\s*N\s*天休息/)` | leave-characterization.spec.ts:100,111,133 | 同上：規則小字的字樣未定 | A1 | D-12。 |
| A79 | `getByText(/最少\s*N\s*人在職/)` | leave-characterization.spec.ts:112,134 | 同上 | A1 | D-12。 |
| A80 | `c.getByRole('button',{name:/調整/})`（C150 click；C179/C295 `toBeVisible`） | leave-characterization.spec.ts:150,179,295 | §2.2：「⋯」選單內的 `調整日期`（排休）→ 需先開選單；選單與選單項 testid 未定 | A1 | D-3。 |
| A81 | `c.getByRole('button',{name:/刪除/})`（click／`toHaveCount(0)`／`toBeVisible`） | leave-characterization.spec.ts:180,296,298 | §2.2：「⋯」選單內的 `刪除`（過去月份已批准不顯示）／`取消整月排休` | A1 | D-3。 |
| A82 | `c.getByRole('button',{name:/刪除\|調整/})` `toHaveCount(0)`（取消後無任何動作鈕） | leave-characterization.spec.ts:189 | 已取消的單沒有 ⋯ 選單或選單為空 | A1 | D-3。 |
| A83 | `getByRole('button',{name:/查看完整月曆/})` | leave-characterization.spec.ts:239 | §2.3：月曆直接顯示，不需點展開；此步驟刪除 | A1 |  |
| A84 | `locator('h2').filter({hasText:/\d+ 年 \d+ 月/}).first()`（月份標題） | leave-characterization.spec.ts:241 | §2.3 保留月份切換，但標題元素與字樣（現為 `N 年 M 月 排班表`）未定 | A1 | D-11。 |
| A85 | `locator('div.text-3xl.font-bold.text-blue-600')`（今日卡的日數）`toHaveText(今日)` | leave-characterization.spec.ts:245,246,264,269 | 今日卡由「今天：在職 N 人／休 M 人」一行摘要取代（§2.3）→ 此斷言無落點 | A1／B | D-10。 |
| A86 | `getByRole('button',{name:/下個月/})`／`/上個月/` | leave-characterization.spec.ts:251,252 | §2.3「保留上／下個月切換（同現況）」→ 名稱可能不變；手機只剩 ←→（現況即如此） | A1 | D-11。 |
| A87 | `title` `toContainText('<年> 年 <月> 月')`（含 12 月→隔年 1 月） | leave-characterization.spec.ts:258,263,266,268 | 同 C241：標題格式未定 | A1 | D-11。 |

### A 表補充：輔助函式與 fixtures（不計入涵蓋數）

| 輔助 | 位置 | 新版 | 期 |
|---|---|---|---|
| `openLeaves(page, mobile)` | H 238–245 | 步驟不變；但 `getByRole('button',{name:'假表管理',exact:true})` 在 A1 側欄數字籤下會失效（D-13）。建議加：`openLeaves` 結束時等待 `tab-mine` 或 `tab-review` 之一可見，避免預設分頁尚未決定就操作。 | A1 |
| `card(page,id)` | H 247–248 | 不變（只對收件匣）；新增 `myLeaveRow(page,id)`、`scheduleCard(page,id)`、`mySchedRow(page,id)`。 | A1 |
| `submitLogin(page,u,p,mobile)` | H 204–231 | 不變。A1 側欄數字需 App 層用現有端點抓排休（§5 A1 列），登入後會多一支 `GET /api/schedules`；helper 以「掛監聽後 pending 請求歸零」判斷，會自動涵蓋，但審核者的 60 秒輪詢（B 期）若落在等待窗內會多等一輪。 | A1／B |
| `uiLogin` | H 233–236 | 不變。 | 不變 |
| `noHorizontalScroll` | H 250–256 | 不變；A1 三分頁籤列在 375px 也要過（§6.3）。 | 不變 |
| `createLeave`／`createSchedule`／`insertLegacyLeave`／`call` 等 API 輔助 | H 31–197 | 不變（不經 UI，不受畫面影響；`insertSchedule` 在 C 檔內，同理）。 | 不變 |
| fixtures.ts：`guard`（console／pageerror／原生 dialog 掃描）、`watchSpinner`／`spinnerSeen`（偵測「載入中...」）、NOISE 清單 | fixtures.ts 全檔 | 不變。新畫面不得出現原生 alert／confirm（§6.4）與整頁「載入中...」。NOISE 的 `/api/users` 403 在員工端仍成立（B 期前）。 | 不變 |
## B. 案例對照表（22 列，與 `npx playwright test --list` 一一對應）

編號沿用舊案例名稱。「新版對應案例」保留舊編號與主旨（名稱後加路徑），A1 完成時案例數必須 ≥22。

| # | 舊案例（檔:行） | 新版對應案例（名稱＋新畫面路徑） | A1 需要改的地方 |
|---|---|---|---|
| B01 | 1. 登入表單登入→請假管理分頁直接開、看得到待審特休、分頁帶待審數（leave-supervisor.spec.ts:23） | 「1. 審核者登入且有待審 → 預設落在待我審核」：`uiLogin(sup)`→`openLeaves`→（不點分頁）`tab-review` 為選取狀態→文案 `待我審核 (1)`→`leave-card[data-leave-id]` PENDING→內含 特休／姓名／待審字樣→`leave-approve`／`leave-reject` 可見 | `leave-apply-open` 可見斷言（:38）改成分頁選取斷言（D-14）；`請假管理 (1)`→`待我審核 (1)`；`待審核` 字樣視 D-7；其餘不變 |
| B02 | 2. 批准：留在請假分頁、卡變 APPROVED、無全螢幕載入、待審數減一（:50） | 「2. 批准：留在待我審核、卡變 APPROVED、無整頁載入畫面、待審數減一」：`tab-review (2)`→`leave-approve`（id1）→id1 卡 `data-status=APPROVED`→`tab-review (1)`→id2 仍 PENDING | `tab-leave` 記號改打在 `tab-review`（:60,:69）；`leave-apply-open` 可見（:67）改成 `tab-review` 仍為選取；**id1 卡在「待審」篩選下批准後是否仍在畫面（D-1）**，否則 :63–64、:71 不成立，需改為切「已處理」再斷言 |
| B03 | 3. 駁回：頁內視窗、空白禁用、填原因後 REJECTED 並顯示備註（:74） | 「3. 駁回（收件匣）」：`tab-review`→`leave-reject`→`reject-modal`（A1 沿用現有 modal）→空白／全空格禁用→填原因→`reject-confirm`→卡 REJECTED（路徑視 D-1：留在原位，或切「已處理」） | 無 testid 變動；`已駁回`／`審核備註`／原因字串需在「已處理」可見的卡上斷言（D-1、D-7、D-16）；`guard.dialogs` 為空不變 |
| B04 | 4. 舊 CONFLICT 單：看得到、有重疊提示、可批准；另一張可駁回；沒有「覆蓋批准」鈕（:98） | 「4. 舊 CONFLICT 單」：`tab-review (2)`（CONFLICT 計入待審，D-18）→卡 `data-status=CONFLICT`→「有重疊」籤＋重疊對象→無「覆蓋批准」→批准 a、駁回 b | `有衝突`→`有重疊`（D-7）；`與本人另一張假單重疊` 新字樣未定（D-7）；批准／駁回後的卡位置同 B02（D-1）；`tab-review` 最後不含 `(` |
| B05 | 5. leave_type=「特休」舊單：有特休徽章，假別篩選「特休」仍看得到（:136） | 「5. 舊 leave_type 特休單」：`tab-review`→點 `inbox-filter-leave`→卡含「特休」→假別篩選 select 選「特休」→該卡仍在、另一張 SICK 不在 | 加一步 `inbox-filter-leave`（§2.2）；`getByText('特休',{exact:true})` 在新卡片字串 `12/29（二）· 特休 · 1 天` 下不成立（D-19）；假別 select 的 DOM 是否保留需確認 |
| B06 | 6. department_id=空字串的舊單：看得到、批得了（:159） | 「6. department_id 空字串舊單」：`tab-review (1)`→卡可見→批准→APPROVED | `請假管理 (1)`→`待我審核 (1)`；批准後斷言同 B02（D-1）。備註：DEPT 範圍依申請人分組（§2.2），空部門不影響分組鍵；ALL 範圍的「依部門分組」會把空部門歸成未知部門，A1 後續（C 期）再看 |
| B07 | 7. 主管自己的待審單：沒有批准／駁回鈕、有提示；老闆看得到並可批（:176） | 「7. 審核者自己的待審單只在我的假；老闆例外同時在收件匣」：主管 `tab-mine`（N=0 預設）→`my-leave-row[data-leave-id]`→含「需由上一層主管審核」→無 `leave-approve`／`leave-reject`；老闆 `tab-review`→`leave-card[data-leave-id]`→批准→APPROVED | 主管側 `tab-leave` 點擊（:184）與 `card()`（:185）改 `myLeaveRow`；老闆側 `tab-leave`→`tab-review`；另補「主管的 `tab-review` 內沒有這張」（§2.1 末點，對應 C 節 N15） |
| B08 | 8. 即時更新：員工在另一個 context 送出特休，主管畫面不重整數秒內多一張卡（leave-employee.spec.ts:16） | 「8. 即時更新」：主管先點 `tab-review`（N=0，空狀態；手動點過就不會被自動切走）→員工 `tab-mine`→`leave-apply-open`→填日期→`leave-apply-submit`→員工 `my-leave-row` count 1；主管 `leave-card` 15 秒內 count 1、`tab-review` 變 `待我審核 (1)`、無 reload 記號 | 主管 `tab-leave` 兩處→`tab-review`；員工 `leave-card`（:39）→`my-leave-row`；文案；依賴 WebSocket 的 `LEAVE_*` 推播不變（README 記錄此案例曾因 AUTH 缺失而紅，D-17） |
| B09 | 9. 員工申請：連點兩下只建一張；重疊日期被擋並顯示錯誤；起始日 min=今天（:48） | 「9. 員工申請（我的假）」：`tab-mine`→`leave-apply-open`→modal（A1 原樣）→`input[type=date]` nth(0)/nth(1)、min 屬性、readonly 天數欄→`leave-apply-submit` dblclick→`my-leave-row` count 1 且 PENDING→API 1 筆；再申請同日→toast「你在這段期間已有假單」→`my-leave-row` 仍 1 | 全部 `leave-card`→`my-leave-row`（:67,:68,:81）；`tab-leave`→`tab-mine`；其餘 A1 不動（modal 沿用）；A2 才動日期欄／readonly／toast 的選擇器（A 表） |
| B10 | 10. dept-select：沒有 APPROVE_LEAVES 的主管看不到；有的看得到（leave-supervisor.spec.ts:203） | 「10. dept-select 可見性」：兩位主管（N=0，預設 `tab-mine`）各自點 `tab-review`→`inbox-filter-schedule` 可見→`dept-select` 一個 count 0、一個可見；API 旁證不變 | `tab-schedule`→`tab-review`；`schedule-review-open`→`inbox-filter-schedule`；`dept-select` 以 `tab-review` 工具列為準，且 `tab-team` 另有一個（§2.3），兩分頁不可同時掛載 |
| B11 | 11. 登出再換另一個員工登入：看不到前一位（主管）看得到的別人假單（leave-employee.spec.ts:85） | 「11. 登出換人」：主管 `tab-review` 見員工的 `leave-card`→登出→他部員工登入→`tab-mine`→`my-leave-row`（otherLeave）可見、`my-leave-row`（empLeave）count 0、`my-leave-row` 總數 1、`leave-card` 總數 0 | 員工側 `leave-card`（:102–105）→`my-leave-row`，並加 `leave-card` count 0；新增 `myLeaveRow` helper；登出後 localStorage（鍵含使用者 id，§2.1）互不影響可順便驗 |
| B12 | 13. 手機 375x812：看得到卡、批准鈕點得到、頁面沒有橫向捲動（leave-mobile.spec.ts:13） | 「13. 手機 375」：`openLeaves(mobile)`→`tab-review (1)`→`leave-card` 可見→`leave-approve` 在視窗內→無橫向捲動→tap 批准→APPROVED（D-1）→`tab-review` 無 `(`→無橫向捲動 | `請假管理 (1)`→`待我審核 (1)`；批准後卡位置（D-1）；A1 的三分頁籤列在 375px 不得撐破寬度（§6.3，另加斷言）；`openLeaves(mobile)` 的漢堡選單選擇器不變，但側欄數字籤不可讓「假表管理」名稱比對失效（D-13） |
| B13 | 12a. 員工送出下個月假表→主管「排假審核 (1)」→打開批准；主管自己的假表沒有審核鈕（leave-schedule.spec.ts:5） | 「12a. 排休送審→批准」：員工 `tab-mine`→排休入口（D-2）→modal 選 3、10、17→提交（A1 modal 沿用）；主管 `tab-review`→`待我審核 (1)`→`inbox-filter-schedule`→員工 `schedule-card`（待審）→批准→已批准、`tab-review` 無 `(`；主管自己的排休改在 `tab-mine` 的 `my-schedule-row`：無批准／駁回、有「需由上一層主管審核」 | 這條改動最多：①入口按鈕（:18，D-2）②`排假審核 (1)`→`待我審核 (1)`③`supCard` 不再在收件匣，要換分頁斷言（§2.1）④`schedule-card` 無 `data-schedule-id`，定位靠姓名篩選（D-8）⑤審核者預設已在 `tab-review`，點擊保留 |
| B14 | 12b. 員工可撤回自己待審的假表（確認視窗為頁內元件，非原生）（:45） | 「12b. 員工撤回待審排休」：員工 `tab-team`→`roster-unknown` 可見、名單未知時無「人力不足」誤報（D-10）→`tab-mine`→`my-schedule-row` count 1 含待審字樣→`schedule-withdraw`→`confirm-dialog` 含「撤回」→`confirm-ok`→`my-schedule-row` count 0→API `/schedules` 為空→`guard.dialogs` 為空 | 兩段分頁（班表＋我的假）；`schedule-card`→`my-schedule-row`；「顯示自己姓名、不是未知用戶」斷言（:60–61）無落點（D-9）；`人力不足警告` 斷言（:54）改成新班表的對應 testid／字樣（D-10） |
| B15 | 12c. 主管駁回排假：頁內駁回視窗、原因必填（:72） | 「12c. 駁回排休」：主管 `tab-review`→`inbox-filter-schedule`→員工的 `schedule-card`→`schedule-reject`→`reject-modal`→`reject-confirm` 初始禁用→填原因→確認→卡顯示已駁回與原因 | `tab-schedule`＋`schedule-review-open` 兩步→`tab-review`＋`inbox-filter-schedule`；駁回後卡位置（D-1，需在「已處理」或原位）；`reject-*` id 不變 |
| B16 | C1. 規則設定：改每月最多天數／最少在職人數→存檔→橫幅新數字、重新整理後仍在（leave-characterization.spec.ts:91） | 「C1. 規則設定」：主管 `tab-team`→規則小字（預設 8 天／3 人）→`修改規則`→RulesModal（A1 沿用）→改兩個數字→保存→小字更新→API 驗證→reload→再 `tab-team`→仍是新數字 | `規則設定` 頁首鈕→`修改規則`（§2.3，D-12）；`部門規則：`、`每月最多 N 天休息`、`最少 N 人在職` 字樣（D-12）；`tab-schedule`→`tab-team`；dialog 內部不變 |
| B17 | C2. 主管「調整」待審排休：改選日期→存檔→卡片日期／天數更新，API selected_days 已變（:137） | 「C2. 調整待審排休」：主管 `tab-review`→`inbox-filter-schedule`→員工卡（摘要 `N 月 · 3、10、17 日（共 3 天）`）→「⋯」→`調整日期`→modal（A1 沿用，標題 `調整排班` 可能因名詞統一變，D-5）→取消 17、新增 5／20→`保存調整 (4 天)`→卡摘要更新為 `3、5、10、20 日（共 4 天）`→API 驗證 | 卡片文字格式（D-6）；`/調整/` 按鈕要先開「⋯」選單（D-3）；`openScheduleReview` 輔助改為 `tab-review`＋`inbox-filter-schedule` |
| B18 | C3. 刪除未來月份已批准排休：確認視窗→卡片變「已取消」；API 狀態 CANCELLED（:170） | 「C3. 取消／刪除已批准排休」：主管 `tab-review`→`inbox-filter-schedule`→「已處理」→員工卡已批准→「⋯」內有 `調整日期` 與 `刪除`（或 `取消整月排休`，D-3）→`confirm-dialog`（文案含姓名與月份，D-5）→`confirm-ok`→卡「已取消」、無動作鈕→API CANCELLED | 要切「已處理」（D-16）；選單；確認文案（D-5）；已取消卡上沒有 ⋯ 選單或選單為空（D-3） |
| B19 | C4a. 主管取消員工「已批准、未結束」的請假→狀態 CANCELLED（:194） | 「C4a. 審核者取消已批准請假」：主管 `tab-review`→（請假或全部、已處理）→`leave-card` APPROVED→`leave-cancel-approved`（§4.5；在「⋯」或卡面，D-3）→`confirm-dialog`（寫明日期，D-5）→`confirm-ok`→API CANCELLED→該卡上 `leave-cancel-approved` count 0 | `tab-leave`→`tab-review`；`leave-cancel`→`leave-cancel-approved`（D-4）；確認文案；「已處理」篩選 |
| B20 | C4b. 申請人本人取消自己「已批准、未結束」的請假→狀態 CANCELLED（:214） | 「C4b. 本人取消已批准請假」：員工 `tab-mine`→`my-leave-row` APPROVED→列尾 `leave-cancel-approved`→`confirm-dialog`→`confirm-ok`→API CANCELLED→`leave-cancel-approved` count 0 | `leave-card`→`my-leave-row`；`leave-cancel`→`leave-cancel-approved`；條件「結束日已過不可自取」維持現況（§2.1） |
| B21 | C5. 月曆上／下個月：標題年月正確（含 12 月→隔年 1 月）；今日卡日期不變（:232） | 「C5. 班表月份切換」：主管 `tab-team`（月曆直接顯示，不需「查看完整月曆」）→標題年月逐月到 12 月→下個月＝隔年 1 月→上個月回 12 月、11 月 | 刪 `查看完整月曆` 點擊；標題元素、上／下個月按鈕字樣待確認（D-11）；`div.text-3xl.font-bold.text-blue-600` 今日數字斷言無落點（D-10），建議改為 §2.3 摘要行「今天：在職 N 人／休 M 人」的 testid 斷言（待命名） |
| B22 | C6. 過去月份已批准排休沒有刪除鈕（有調整鈕）；對照未來月份已批准有刪除鈕（:272） | 「C6. 過去月份已批准排休」：主管 `tab-review`→`inbox-filter-schedule`→「已處理」→過去月卡：已批准、「⋯」有 `調整日期`、無 `刪除`；未來月卡：「⋯」有 `刪除`（或 `取消整月排休`） | 卡片月份字樣不含年（D-6）；選單項定位（D-3）；「已處理」（D-16）；§2.2 明寫「過去月份的已批准排休不顯示」刪除，與現況一致 |

> B 表恰好 22 列。對應 `npx playwright test --list` 的案例數：leave-employee 3＋leave-mobile 1＋leave-schedule 3＋leave-supervisor 8＋leave-characterization 7＝22（以 `grep -cE "^\s*test\(" tests/*.spec.ts` 數得 3、1、3、8、7）。計畫書 §5／§6.17 說的「21」是把 C4a／C4b 算成一條，**以 22 為「案例數不減」的基準**（D-15）。

## C. A1 新增案例清單（建議）

編號 N1 起；括號內是計畫依據。這些是「新增」，不取代 B 表。

1. N1 預設分頁：審核者且有待審 → 登入後直接在 `tab-review`，`待我審核 (N)`（§2）。
2. N2 預設分頁：一般員工、與「審核者但 N=0」→ 在 `tab-mine`（§2）；另含「審核者只有自己的待審單」→ N=0 → `tab-mine`（§2.1）。
3. N3 資料晚到只切一次：用 `page.route` 延遲 `GET /api/leaves` 回應，登入後先在 `tab-mine`，資料到達且 N>0 → 自動切到 `tab-review` 一次（§2、現有兩個 ref 行為）。
4. N4 手動點過後不再切：同樣延遲，使用者先手動點 `tab-mine`（或 `tab-team`），資料晚到後不得自動切走；另驗：自動切過一次後，使用者切回 `tab-mine`，之後再有新待審也不再切。
5. N5 類型籤 `inbox-filter-all／leave／schedule`：三種篩選各自顯示的卡片數；選「請假」才有假別 select；ALL 範圍另有 `dept-select`（預設全部）與姓名搜尋（§2.2）。
6. N6 `待審｜已處理` 切換：預設待審；批准後的單進入已處理；已處理一次最多 30 筆、`載入更多`（§2.2）。（30 筆需 API 預灌資料。）
7. N7 主管審一張請假＋一張排休不切分頁（§6.2）：全程 `tab-review` 為選取狀態，只用 `inbox-filter-*` 與 `待審｜已處理` 處理，驗 URL／分頁未變。
8. N8 我的紀錄排序與「較早的紀錄」：請假用 `start_date`、排休用該月 1 日合排；未來與進行中在上（由近到遠），已過去收進「較早的紀錄」摺疊區；每列格式 `12/29（二）· 事假 · 1 天`、`1 月排休 · 5、12 日（共 2 天）`（§2.1）。摺疊區與列狀態籤的 testid 未定（D-12）。
9. N9 列尾動作對照（§2.1 動作表）：待審請假→`撤回`（`leave-withdraw`）；已批准請假→`取消這張假`（`leave-cancel-approved`，確認視窗寫明日期）；待審排休→`撤回`（`schedule-withdraw`）；已批准排休→無按鈕；已駁回排休→`修改後重送`（範圍見 D-21）。
10. N10 已批准排休無按鈕、只有小字「已批准的排休要調整請找主管」（§2.1，現況員工取消會 403）。
11. N11 結果提示「新結果」：員工有一張待審單，審核者批准後，員工重新進頁／切回前景，該 `my-leave-row` 出現「新結果」，`tab-mine` 出現小圓點；停留或離開分頁後消失（§2.1、§6b 停留 3 秒）。
12. N12 全新瀏覽器不冒提示：用 `newCtx`（空 localStorage）登入有多張歷史單的帳號 → 一個「新結果」標籤也沒有，也沒有小圓點（§2.1、§6.10）。
13. N13 換人登入互不影響：同一瀏覽器先後登入兩人，localStorage 鍵含使用者 id，甲看過的結果乙仍會看到（§2.1）。
14. N14 側欄數字與 `tab-review (N)` 相同：桌面側欄、手機選單（開漢堡）各讀一次；審完歸零（§3.4、§6.9，brief A1 範圍「側欄待審數字」）。
15. N15 審核者自己的待審單（請假與排休）只在 `tab-mine`（`my-leave-row`／`my-schedule-row`，含「需由上一層主管審核」）、不在其 `tab-review`；**老闆例外**：同時出現在 `tab-review`，兩處 testid 不同、`tab-review (N)` 不重複計數（§2.1 末點；B07 只涵蓋他人的單）。
16. N16 名詞統一：頁面不再出現「排假審核」「月度排班」「排假」「提交排班」等舊字樣；含「排休」「請假」；h1 與側欄仍是「假表管理」（§0 D2）。
17. N17 請假「行事曆」佔位已刪：頁面不含「行事曆」「開發中」（§0 現況補充）。
18. N18 同月多張排休單的摘要卡優先序：PENDING > APPROVED > 最新 REJECTED；CANCELLED 視同沒有（§2.1；摘要卡是否在 A1，見 D-2）。
19. N19 CONFLICT 舊單在「我的假」顯示「與其他假重疊，待主管決定」（§2.1）。
20. N20 分頁可及性：`role="tablist"`、三個分頁為 `role="tab"` 且 `aria-selected` 正確；鍵盤可操作（§2；aria 細節 D-14）。
21. N21 375px 三分頁籤列：無橫向捲動、各分頁籤可點（§6.3）；與 B12 合併或拆開皆可。
22. N22 部門班表分頁：員工可進入（`tab-team` 對所有人）；ALL 範圍的 `dept-select` 預設自己的部門、自己部門為空時預設清單第一個（§2.3）。

## D. 疑點清單（只列，不自行決定）

1. **D-1 批准／駁回後卡片去向（最大風險）。** 舊案例 B02、B03、B04、B06、B12、B15、B13（12a）都在動作後斷言「同一張卡」`data-status`／文字（APPROVED、REJECTED、已駁回、備註），現況篩選預設「全部」所以成立。§2.2 預設「待審」，計畫沒說動作後卡是留在原位還是消失。若消失：`toHaveAttribute` 會逾時、`leave-approve` count 0（V71）會空過。需裁決：卡片動作後留在畫面直到下次載入？或測試一律改成「切『已處理』再斷言」？
2. **D-2 提交排休的入口與摘要卡屬哪一期。** brief 把 `schedule-open` 列為 A2；但 A1 就沒有頁首「提交排班」鈕（頁首改版），員工要如何開現有 SubmitScheduleModal？§2.1 的「摘要兩張小卡」（`排 X 月的休`／`我要請假`）brief 的 A1 清單也沒明列。建議：A1 就上摘要卡，並先掛 `schedule-open` testid（modal 仍舊）。
3. **D-3 「⋯」選單與選單項沒有 testid，且「刪除」與「取消整月排休」是否同一個動作不明。** §2.2：選單含 `調整日期`、`取消這張假`／`取消整月排休`、`刪除`。現況 `handleDeleteSchedule` 對已批准排休就是改 CANCELLED（C3 的「刪除」確認）。舊案例 C2、C3、C4a、C6 用 `getByRole('button',{name:/調整|刪除/})`，選單收起時按鈕不存在。需要：選單 trigger testid、各項 testid（例如 `card-menu`、`menu-adjust`、`menu-delete`、`menu-cancel-approved`），以及已取消卡片的選單行為。
4. **D-4 §4.5 說 `leave-cancel` 「沒有任何 spec 用舊名」，不正確。** `leave-characterization.spec.ts:203,211,223,229` 共 4 處用 `leave-cancel`（C4a、C4b）。新對應：已批准→`leave-cancel-approved`；待審→`leave-withdraw`。審核者在收件匣取消已批准請假時用哪個（`leave-cancel-approved` 在卡面還是選單）也要定。
5. **D-5 名詞統一與確認／標題文案。** D2 說「排班／排假」改「排休」，但 brief 說 A1 modal 原樣沿用。受影響斷言：`確定要刪除 X 的`＋`排班嗎`（C183–184）、`調整排班`（C152）、`部門排班規則設定`（C104）、`確定要取消這個假期申請嗎？`（§2.1 要求改寫明日期）、`保存調整`、`提交排班`。需裁決：A1 是否同時改 modal 標題與確認字樣；若改，列出新字串，測試才能先寫。
6. **D-6 卡片欄位格式改變使年份與「休息天數／休息日期」斷言失效。** §2.2 排休卡摘要 `1 月 · 5、12、19 日（共 3 天）`（無年份）；舊斷言 `休息天數: 3 天`、`休息日期: 3, 10, 17`、`2026 年 1 月`（C147–148、C160–161、C293、C297）需改。C6 靠年月區分過去／未來月：新卡片無年份，建議以「所在區塊／已過去」另行區分，或在卡片 `data-` 屬性提供 `year-month`。
7. **D-7 狀態籤／衝突文案。** 舊：`待審核`、`有衝突`、`與本人另一張假單重疊`、`審核備註`；新：§4.4 寫「待審」、§2.2「有重疊」、§2.1「與其他假重疊，待主管決定」。哪些字樣是定案？建議測試改斷言 `data-status`，字樣只留少數。
8. **D-8 `data-schedule-id`／`data-status` 在 `schedule-card` 上現況不存在。** §4.5 補充說「都保留」，但 `views/ScheduleListView.tsx:130` 的 `schedule-card` 只有 `data-testid`（`leave-card` 才有 `data-leave-id`、`data-status`）。實為新增。排休案例目前靠 `.filter({hasText: 姓名})`，在 `my-schedule-row`（不顯示姓名，§2.1）會失效；需要 `data-schedule-id`。
9. **D-9 12b「自己的假表要顯示自己的名字，不是未知用戶」沒有落點。** 這是 ac054dc 的回歸保護：員工拿不到使用者名單時，自己的卡名字不可顯示「未知用戶」。`my-schedule-row` 格式（§2.1）沒有姓名。選項：在 `tab-team` 的休假名單裡驗證自己的名字；或明定「我的紀錄」列不顯示姓名而放棄此斷言（需 canris 同意，因為會少一個回歸保護）。
10. **D-10 今日卡去留。** §2.3 以一行摘要「今天：在職 N 人／休 M 人」取代 400px 今日卡；A1 是否已換？C5 的 `div.text-3xl.font-bold.text-blue-600` 今日日數斷言、12b 的 `人力不足警告` 負向斷言、`roster-unknown` 掛載位置都取決於此。若 A1 換了摘要行，需為其命名 testid（計畫 §4.5 列了 `staffing-hint` 但用途是人力提示，非今日摘要）。
11. **D-11 部門班表的月份標題與切換按鈕。** C5 靠 `h2` 文字 `N 年 M 月` 與 `/上個月/`、`/下個月/` 名稱；§2.3 只說「保留上／下個月切換（同現況）」。需確認標題元素與字樣，建議給 testid（`team-month-title`、`team-prev`、`team-next`）。手機現況只剩 ←→ 沒有文字，名稱比對本就不通。
12. **D-12 字樣／testid 未定的集合。** ①規則一行小字：`部門規則：`、`每月最多 N 天休息`、`最少 N 人在職`（C1 全靠字樣）與「修改規則」鈕（取代頁首 `規則設定`）；②A2 請假面板的「自訂」按鈕、唯讀天數欄（§4.5 說要改 testid 卻沒命名）、結束日 `min` 屬性是否保留；③「較早的紀錄」摺疊區、「新結果」籤、小圓點、`我的紀錄` 狀態籤的 testid。建議在 A1 實作前由主對話一次定名。
13. **D-13 側欄數字籤會讓 `openLeaves` 失效。** `helpers.ts:243` 用 `getByRole('button',{name:'假表管理',exact:true})`；A1 的側欄數字（§3.4，brief A1 範圍）若把數字放進按鈕文字，可及名稱變成「假表管理 1」，`exact:true` 失敗；所有有待審的審核者案例（約一半）都會死在入口。需 `aria-label="假表管理"` 或專屬 testid（`App.tsx:1520` 目前只有聊天有數字特例）。
14. **D-14 分頁的選取狀態屬性未定。** 舊案例靠「申請鈕可見」判斷落在哪個分頁（V38、V67）；新版要判斷預設分頁（§2、§6）需要 `role="tab"` ＋ `aria-selected` 或 `data-active`，計畫只說 `role="tablist"`。
15. **D-15 案例數基準。** 計畫 §5、§6.17 寫「21 條」；實際 22 條（C4a、C4b 分開）。「案例數不減」請以 22 為準（B 表 22 列）。
16. **D-16 「已處理」的定義。** 是否含 APPROVED、REJECTED、CANCELLED 三者？CONFLICT 屬待審還是處理中？已批准的請假被取消後（CANCELLED）還在不在清單？C3、C6、C4a 都要在「已處理」找卡。
17. **D-17 案例 8 的基準狀態。** `tests/e2e-leave/README.md` 寫「案例 8 目前會失敗，因 websocketClient 未送 AUTH」，但 `utils/websocketClient.ts:28` 現已送 AUTH，README 可能過期。我沒有執行測試（brief 禁止），請在動工前跑一次舊 22 條確認基準是否全綠。
18. **D-18 待審 N 的組成。** 現況 `pendingLeaveCount` 把 CONFLICT 算進去（`LeaveManagementView.tsx:47`）；§3.4 說 `pendingScheduleCount` 只算我能審的。新 N 是否＝（PENDING＋CONFLICT 請假）＋（PENDING 排休），且排除自己的單、老闆例外？B04 `待我審核 (2)` 的預期取決於此。
19. **D-19 假別徽章的比對方式。** V150 `c.getByText('特休',{exact:true})`；§2.2 第二行把假別併在 `12/29（二）· 事假 · 1 天` 字串內，`exact` 比對會失敗。建議假別獨立 `<span>`，或測試改 `toContainText`。
20. **D-20 §4.5 說分頁 testid「e2e 經 helpers.ts 一處改」與現況不符。** 現況 `tab-leave`（19 處）、`tab-schedule`（10 處）、`schedule-review-open`（8 處）共 37 個呼叫點都散在 spec 裡，不是經 helpers。A1 需新增 `gotoTab` 之類的包裝並改掉這些點，否則改動分散。
21. **D-21 排休「修改」「修改後重送」屬哪一期。** §2.1 列為列尾動作並要求「撤回舊單→送新單」的兩步與 409／404 競態處理（§6.10b）；但它需要帶入原日子的選日面板（DayPickerSheet 是 A2），A1 modal 原樣沿用時如何帶入？brief 的 A1 清單只列「撤回／取消這張假」。建議 A1 只做撤回，修改／重送放 A2。
22. **D-22（次要）員工 `tab-team` 在 A1 的內容。** 員工在 A1 沒有 team-month 端點（B 期），§2.3 說沿用現有資料並顯示 `roster-unknown`；但「員工看到同部門同事姓名與休假日」（D1）要 B 期才有。A1 的 `tab-team` 員工視角是否仍等同現有「月曆查看」？（影響 B14、C5 在員工視角的預期。）


## E. 主對話裁決（12/7，對應 D-1～D-22；實作照此）

| 疑點 | 裁決 |
|---|---|
| D-1 | **動作後卡片留在原位**並顯示新狀態，直到使用者切換「待審｜已處理」、切類型籤、換分頁或重新載入才離開「待審」清單。做法：收件匣記一組「本次檢視中剛處理過的 id」，待審清單＝待審單 ∪ 這組 id；`tab-review (N)` 與側欄數字仍立即減少。舊案例動作後的斷言因此照舊成立。 |
| D-2 | A1 就做 §2.1 的兩張摘要卡，掛 `schedule-open` 與 `leave-apply-open`，按下去開**現有** modal。 |
| D-3 | 選單 trigger＝`card-menu`；選單項：`menu-adjust`（調整日期）、`leave-cancel-approved`（取消這張假）、`menu-delete-schedule`（沿用現有 `handleDeleteSchedule` 與其顯示條件；已批准時文字為「取消整月排休」，其餘狀態文字為「刪除」）。沒有任何可用選項時不顯示 `card-menu`（已取消的卡沒有選單）。 |
| D-4 | 計畫 §4.5 該句有誤，以本表為準：待審→`leave-withdraw`；已批准→`leave-cancel-approved`（我的紀錄在列尾、收件匣在選單內，同一個 testid）。 |
| D-5 | 名詞 A1 一次改完（modal 結構不動，只改字）：`提交排班`→`提交排休`、`調整排班`→`調整排休`、`部門排班規則設定`→`部門排休規則設定`、`保存調整` 不變；確認文案：排休「確定要取消 {姓名} 的 {M} 月排休嗎？」（非已批准的刪除：「確定要刪除 {姓名} 的 {M} 月排休申請嗎？」）、請假「確定要取消 {M/D}–{M/D} 的假嗎？」（單日只寫一個日期）。 |
| D-6 | 卡片與列的文字照計畫格式；年份只在「不是今年」時顯示（`2027 年 1 月`）。`schedule-card` 與 `my-schedule-row` 加 `data-year-month="YYYY-MM"`，測試用它區分月份。 |
| D-7 | 狀態籤定案：`待審`、`已批准`、`已駁回`、`已取消`、`有重疊`；籤的 testid＝`status-chip`。`審核備註`、`與本人另一張假單重疊` 字樣保留現況。測試以 `data-status` 為主，字樣斷言只留必要的。 |
| D-8 | `schedule-card`、`my-schedule-row` 新增 `data-schedule-id`、`data-status`。 |
| D-9 | 保留回歸保護：12b 改為斷言員工在 `tab-mine` 與 `tab-team` 整頁都不出現「未知用戶」。 |
| D-10 | A1 就把今日卡換成一行摘要，testid＝`team-today-summary`（名單拿不到時不顯示人數，改顯示 `roster-unknown`，且不得出現人力不足警示）。C5 改為斷言切月份後這一行不變。 |
| D-11 | `team-month-title`、`team-prev`、`team-next`；兩顆按鈕 `aria-label` 分別為「上個月」「下個月」（手機只顯示箭頭圖示也有名稱）。 |
| D-12 | A1 定名：規則小字 `team-rules-line`、修改規則鈕 `rules-open`、較早的紀錄摺疊鈕 `earlier-records`、新結果籤 `result-new`、分頁小圓點 `tab-mine-dot`。A2 的面板 testid 到 A2 再定。 |
| D-13 | 側欄與手機選單的假表按鈕加 `data-testid="nav-leaves"`，數字籤 testid＝`nav-leaves-badge`；可及名稱為「假表管理」或「假表管理，N 筆待審」。`openLeaves` 改用 `nav-leaves`。 |
| D-14 | 分頁為 `role="tab"`＋`aria-selected`，外層 `role="tablist"`，內容區 `role="tabpanel"`。 |
| D-15 | 基準為 **22 條**。 |
| D-16 | 待審＝PENDING＋CONFLICT；已處理＝APPROVED＋REJECTED＋CANCELLED。 |
| D-17 | 舊 22 條今天（12/7）在分支 `a159b45` 連跑三次全綠，案例 8 是綠的；README 該句過期，A1 一併更正。 |
| D-18 | N＝我**能審**的（PENDING＋CONFLICT 請假）＋（PENDING 排休），用現有 `canReview` 判斷（自己的單不計，老闆例外）。 |
| D-19 | 假別放獨立 `<span data-testid="leave-type">`。 |
| D-20 | helpers 新增 `gotoTab(page, 'mine'|'review'|'team')` 與 `myLeaveRow`／`myScheduleRow`，spec 內的分頁點擊一律改走它。 |
| D-21 | A1 只做「撤回」。排休的「修改」「修改後重送」移到 A2（要等選日面板）。A1 被駁回的排休可直接用 `schedule-open` 重新送一張（現有行為）。 |
| D-22 | 是。A1 的 `tab-team` 沿用現有月曆資料；員工視角與現況相同（看得到本部門已批准排休、名單未知時顯示 `roster-unknown`）。 |

## 涵蓋檢查

**選擇器呼叫總數**（`tests/e2e-leave/tests/*.ts`，含 helpers.ts、fixtures.ts；fixtures.ts 為 0）：

- 選擇器呼叫 pattern：`getByTestId\(|getByRole\(|getByText\(|getByPlaceholder\(|\.locator\(`
  - `grep -oE "<pattern>" tests/*.ts | wc -l` ＝ **163**（每次出現計一次，同一行多個計多次）。
- 文字／屬性斷言 pattern：`toContainText\(|toHaveText\(|toHaveAttribute\(|toHaveValue\(|selectOption\(`
  - `grep -oE "<pattern>" tests/*.ts | wc -l` ＝ **74**。
- 含上述任一 pattern 的行數：`grep -cE "<兩個 pattern 以 | 合併>" tests/*.ts` ＝ helpers 8＋employee 27＋mobile 5＋schedule 41＋supervisor 65＋characterization 75＝**221 行**（fixtures 0）。
- 選擇器呼叫的「種類」（去重，依呼叫名＋第一個引數＋同呼叫的 `{name…}` 選項字串）：**60 種**（getByTestId 20、getByRole 20、locator 10、getByText 8、getByPlaceholder 2）。

**A 表涵蓋**：A 表共 **87 列**（編號 A01–A87，不含補充的 7 列輔助函式）。每列以「檔:行」宣告所涵蓋的行；用腳本（暫存、未入 repo）對 221 行逐行比對，結果：**未被任何 A 列涵蓋的行 ＝ 0**，被涵蓋的行 ＝ 221 ＝ 163 個選擇器呼叫＋74 個斷言呼叫（同一行有多個呼叫者以行為單位計入，故兩邊總數相同）。同一行被多列涵蓋的情形存在（例如同一行同時含 testid 與文案斷言），這是刻意的。

涵蓋的限度：這是「每個呼叫點都有列」的涵蓋，不是「每種呼叫都有獨立的一列」；60 種之中，同一 testid 在不同情境（員工／審核者）落到不同新版，所以拆成多列（例如 `tab-leave` 拆成 A10–A14 共 5 列、`leave-card` 拆成 2 列）。其他沒有進 A 表的東西：`page.evaluate`、`fetch`（API 輔助）、`page.reload`、`waitForResponse` 等非選擇器動作——只在輔助函式列提及。

## F. A2 選擇器對照（五個面板改成 BottomSheet 之後）

A2 把五個 modal 換成 `parts/BottomSheet`（`role="dialog"`＋`aria-modal`）。**案例數不減**：下列每條現有案例原地改選擇器，另加新案例（見 F3）。

### F1. 會失效的選擇器 → 新對應

| # | 現有寫法（檔:行，A2 前） | 為何失效 | A2 後 |
|---|---|---|---|
| F01 | `ep.getByRole('dialog')` 用在排休面板（leave-schedule 12a、characterization C4a/C4b、a1 N16） | **沒失效**：BottomSheet 仍是 `role="dialog"`。但面板多了標題與按鈕，`dlg` 下的名稱比對要改 | 仍可用 `getByRole('dialog')` 當容器；排休面板另有 `schedule-sheet`、請假 `leave-apply-sheet`、規則 `rules-sheet`，駁回維持 `reject-modal` |
| F02 | `dlg.getByRole('button', { name: '3', exact: true })`（12a、C4a/C4b 點日期） | 日期格改成 `day-<n>`，已請假的格子名稱會多「已請假」，名稱比對不穩 | `dlg.getByTestId('day-3').click()`；選取狀態用 `aria-pressed` |
| F03 | `/提交排休 \(3\/8 天\)/`（12a）、`/保存調整 \(4 天\)/`（C4a/C4b） | 按鈕文字固定成 `送出`；已選數搬到固定列 | 按鈕 `schedule-submit`；數字用 `schedule-picked-count` 斷言 `已選 3／上限 8 天` |
| F04 | `input[type="date"]` 的 `nth(0)`／`nth(1)`（employee 8、9） | 日期欄只在選了「自訂」後才出現；預設是今天／明天快捷 | 先點 `leave-date-custom`；開始 `leave-start`、結束 `leave-end`（仍是原生日期欄，`min` 屬性維持：開始＝今天、結束＝開始日） |
| F05 | `input[type="number"][readonly]` toHaveValue('3')（employee 9） | 改成有 testid 的唯讀欄 | `leave-days`（仍是唯讀 `input type=number`，值為天數） |
| F06 | 申請假別 `select`（目前沒有 spec 直接選它；supervisor 5 的 `select` 是收件匣假別篩選，**不受影響**） | 申請面板假別改成三顆按鈕＋其他下拉 | `leave-type-ANNUAL`／`leave-type-SICK`／`leave-type-PERSONAL`（`aria-pressed`）；其他假別用 `leave-type-other`（`select`，`selectOption`） |
| F07 | `page.getByText(/你在這段期間已有假單/)`（employee 9，Toast） | 同一句話現在同時出現在 Toast 與面板內錯誤區，`getByText` 會 strict-mode 多筆 | 斷言 `sheet-error`（`role="alert"`）含該句；Toast 仍保留但不再用文字定位 |
| F08 | `dlg.locator('input[type="number"]')` 三個數字欄與 `保存規則`（C3 規則面板） | **沒失效**（欄位與按鈕文字不動），只是容器換成 BottomSheet | 不改；若日後要加 testid 另議 |
| F09 | `expect(dlg).toHaveCount(0)`（面板關閉） | 沒失效 | 不改 |
| F10 | 標題文字 `toContainText('調整排休')`／`部門排休規則設定`（C4a、C3） | 沒失效（標題文案保留） | 不改 |
| F11 | `page.keyboard.press('Escape')` 收面板（a1 N16） | BottomSheet 自己處理 Esc（原本是 LeavePage 的全域監聽，已移除） | 不改，行為相同 |
| F12 | `reject-modal`、`reject-notes`、`reject-confirm`（supervisor 3、schedule 12c） | 沒失效 | 不改（`reject-modal` 掛在 BottomSheet 的 dialog 元素上） |
| F13 | 申請送出 `leave-apply-submit`、`leave-apply-open`、`schedule-open` | 沒失效 | 不改 |
| F14 | 「選到哪個月」文字（目前沒有 spec 斷言） | 月份切換鈕改成 `schedule-month-prev`／`schedule-month-next`（`aria-label` 上個月／下個月），超出範圍時 disabled，不再跳 toast | 新案例才用 |

### F2. 新增的 testid（A2）

`day-<n>`、`schedule-submit`、`schedule-picked-count`、`schedule-month-prev`／`schedule-month-next`、`leave-type-ANNUAL`／`-SICK`／`-PERSONAL`／`leave-type-other`、`leave-date-today`／`-tomorrow`／`-custom`、`leave-start`／`leave-end`、`leave-days`、`sheet-error`、`schedule-edit`（待審排休「修改」）、`schedule-resubmit`（已駁回「修改後重送」）、`sheet-close`。另加：`schedule-sheet`、`leave-apply-sheet`、`rules-sheet`、`leave-schedule-hint`（請假面板的本人排休提示）、`day-removed-notice`（帶入時自動剔除已請假日的說明）、`mini-calendar`（≥640px 排休卡的純顯示迷你月曆條）。

### F3. A2 新案例

N23 明天＋特休三次點擊送出；N24 自訂日期結束日自動帶入；N25 選日面板已請假日不可選；N26 待審排休「修改」成功（舊單撤回、新單送出）；N27 「修改」時舊單已被主管批准 → 顯示訊息、不送新單、不留半套；N28 「修改後重送」帶入原日子（並剔除已請假日）；N29 重送新單失敗（POST 回 500）→ 面板不關、日子保留、再按一次成功；N30 BottomSheet Esc 關閉與焦點回復、點背景關閉；N31 375px 面板按鈕不被底部導覽遮住、主要按鈕 ≥44px、無橫向捲動；N32 收件匣 DEPT 範圍不重複顯示分組標題、排休卡 ≥640px 才有迷你月曆條。

### F4. 與計畫不同的備註

- 「修改」撤回舊單時，後端對「已被主管批准」的單回 **403**（本人不是審核者，`schedules.js` 的 DELETE 把 400 轉成 403），不是計畫寫的 409／404。前端把 400／403／404／409 一律當成「剛被處理」。
- 面板不顯示「剩 N／已滿」（B 期）；`schedule-picked-count` 只顯示 `已選 K／上限 M 天`。

## G. 已知限制

- M6（不修）：老闆修改自己的待審排休時，若同一時間被別人批准，「修改」的撤回舊單那一步會被後端以 403／409 拒絕，面板顯示「這張單剛被主管處理了」；老闆本人可審自己的單，這個競態與一般員工相同處理，沒有另外的補救流程。

## H. 12/7 加做 A–D

### H1. 新增的 testid

- A 排休推播：沿用既有 `tab-review`、`nav-leaves-badge`、`my-schedule-row`（`data-status`），不新增 testid。

### H2. 新案例

- `leave-ws.spec.ts`：ws1 員工送排休→審核者不重新整理、8 秒內待審數變 1；ws2 審核者批准→員工停在「我的假」、8 秒內該列變 APPROVED；ws3 員工撤回→審核者待審數歸零。等待上限遠小於 60 秒輪詢，證明是推播。

### H3. C 改期重送

- 新 testid：`leave-resubmit`（我的假，已駁回請假列的「改期重送」鈕；CANCELLED／CONFLICT／待審／已批准列沒有）、`leave-resubmit-notice`（請假面板頂端的「上次被駁回：…」提示）。
- `leave-resubmit.spec.ts`：rs1 駁回→面板帶入假別／原因／駁回原因／原日期→改期送出→新列 PENDING、舊列仍 REJECTED；rs2 原開始日已過→日期為空、送出鈕停用；rs3 待審與已批准列沒有此鈕。

### H4. B 批准後人力

- 新 testid：`staffing-hint`（待審的請假卡與排休卡，日期行下一行；`data-state` 為 `ok`／`short`／`unmeasurable`／`unknown`；已處理的卡與已處理檢視沒有）。
- 拿不到 `/api/users` 的審核者（只有 APPROVE_LEAVES 權限的一般員工）一律 `unknown`。
- `leave-staffing.spec.ts`：st1 2 人部門→unmeasurable、批准鈕仍可點（排休卡同）；st2 5 人部門最少 4→同日已有人批准為 short（文字含日期與「只剩 3 人（需 4 人）」）、其他日子為 ok、批准後提示消失；st3 APPROVE_LEAVES 員工→unknown。

### H5. D 批次批准

- 新 testid：`batch-approve`（待審檢視工具列一顆，文字「批准人力足夠的 N 張」，N=0 不顯示；只算目前篩選下看得到的單）。確認視窗沿用 `confirm-dialog`／`confirm-ok`。
- 批次進行中（`batchBusy`）鎖住批次鈕與所有單張批准／駁回鈕；進行中收到的排休推播延到批次結束後再重抓。
- 後端對「已非待審」的請假批准回 **400**（「無法再次操作」），不是 409；批次把 409／404／這個 400 都算「略過」，其他錯誤（網路、403、500）立即停止。
- `leave-batch.spec.ts`：bt1 三張其中一張人力不足→鈕顯示 2→視窗只列兩人→兩張 APPROVED、一張 PENDING；bt2 對話框開著時另一人先批准一張→略過 1、不報錯；bt3 其中一張回 500→前面已批准、該張與後面未處理、總結寫明；bt4 拿不到名單的審核者→沒有批次鈕。

### H6. 終審修正

- 規則載入有上限（`leaveModel.ts` 的 `pickRuleDeptsToLoad`／`loadRulesLimited`）：同時最多 2 個請求、每次進頁最多 15 個部門（待審單由舊到新第一次出現的部門），超過的部門 `staffing-hint` 維持 `unknown`、不納入批次；任何一次失敗（含 429）停止後續佇列。`leave-rules-cap.spec.ts`：老闆進待我審核，`/api/schedules/rules/` 請求 ≤ 20 次（含班表分頁自己約 4 次）、沒有 429。
- 批次的「略過」現在也涵蓋排休已非待審的 400（「只能審核待審的排班」）；確認按下後會再重抓重算一次，被剔除的算進「略過」，總結文案為「略過 N 張（已被處理或人力已變）」。新案例 `leave-batch.spec.ts` bt5（排休版）。
- `LEAVE_*` 推播的重抓加 500ms 尾端去抖（本人動作後的直接重抓不經去抖）。

## 出勤（attendance-upgrade 第 8、9 步新增；全部 `att-` 前綴）

依據：`docs/superpowers/plans/2026-12-07-attendance-upgrade.md` 4.7、4.9；後端 API 見 `2026-12-07-attendance-api.md`。這一段只列 testid 與行為，e2e 案例下一輪（commit 10）才寫。

共用：底部面板沿用假表的 `BottomSheet`，所以面板開著時 `sheet-backdrop`、`sheet-close` 這兩個 testid 與假表相同；每個出勤面板另有自己的 `data-testid`（dialog 本體）。確認視窗沿用 `confirm-dialog`／`confirm-ok`。一般提示用 toast（沒有 testid），錯誤一律在元件／面板內（`role="alert"`）。

### 員工打卡小工具（`components/AttendanceWidget.tsx`，儀表板）

| testid | 說明 |
|---|---|
| `att-widget` | 外框；`data-state` ＝ `idle`（沒有紀錄）／`working`（上班中）／`done`（已下班）／`pending`（待補登） |
| `att-widget-loading` | 載入骨架 |
| `att-widget-status` | 狀態籤文字（上班中…／已下班，本班 X 小時 Y 分／待補登…） |
| `att-widget-times` | 底部「上班 HH:mm　下班 HH:mm」 |
| `att-clock-in-btn` | 上班打卡（沒在上班時才有；已有紀錄時文字為「再次上班」） |
| `att-clock-out-btn` | 下班簽退（上班中才有） |
| `att-forgot-prev-link` | 「上一班忘了打下班？」（上班中才有，永遠在下班鈕下方）；點了出 `confirm-dialog`，確認後送 `forgotPrevious:true` |
| `att-widget-notice` | 一般提示（`role="status"`）：「你已在 HH:mm 上班」「你已在 HH:mm 下班」「打卡狀態剛剛已經變更…」 |
| `att-widget-error` | 打卡失敗的原因（`role="alert"`，顯示後端 `error`） |
| `att-widget-load-error` | 取不到狀態時的警示＋「重新載入」 |
| `att-widget-permission-guide` | 位置權限被封鎖時的說明（不擋打卡） |

行為：按下後先送出、成功立刻切換（toast「已上班打卡 HH:mm」「已下班，本班 X 小時 Y 分」），位置在背景用 `PATCH /:id/location` 補；連點由 ref 同步鎖擋；頁面回到前景（`visibilitychange`／`focus`）重抓 `/status`。

### 後台出勤（`components/DepartmentDataView.tsx` 的「出勤打卡」分頁）

頁面層（只在出勤分頁掛 testid）：`att-tab`（分頁鈕）、`att-manual-open`（補登整天紀錄）、`att-export`（匯出 Excel；只匯出「紀錄明細」，UX 優化後只在紀錄明細顯示）、`att-date-from`／`att-date-to`（日期範圍，只在「紀錄明細」顯示）、`att-dept-filter`（部門，BOSS／MANAGER 才有）。

| testid | 說明 |
|---|---|
| `att-subtab-today`／`att-subtab-detail` | 子分頁（`role="tab"`，`aria-selected`）；EMPLOYEE 沒有子分頁列、只有明細 |

今日總覽（預設子分頁）：

| testid | 說明 |
|---|---|
| `att-board` | 今日總覽容器 |
| `att-today-title` | 「今天 12/07（一）」 |
| `att-today-refresh` | 重新整理 |
| `att-shift-btn` | 上班時間設定（只有 BOSS／MANAGER） |
| `att-count-overdue`／`late`／`working`／`done`／`missing`／`leave` | 計數卡（`aria-pressed`；點了篩選名單，再點取消）；數字在 `att-count-<key>-value`。沒到＝`overdue`、休假＝休假＋排休。**待補登卡的數字是近 30 天筆數（橫幅）**，名單只篩今天的待補登 |
| `att-filter-note`／`att-filter-clear` | 篩選提示與「顯示全部」 |
| `att-fix-banner`／`att-fix-banner-title` | 待補登橫幅（近 30 天，有才顯示）；標題文字「有 N 筆忘記簽退待補登」 |
| `att-fix-<recordId>` | 橫幅裡的一筆 |
| `att-resolve-btn-<recordId>` | 橫幅（與紀錄明細的待補登列）上的「補登下班」 |
| `att-fix-more` | 橫幅超過 5 筆時的展開／收合 |
| `att-roster` | 名單（非休假）；`att-leave-toggle`（休假／排休折疊鈕，`aria-expanded`）、`att-leave-list`（展開後的名單） |
| `att-row-<userId>` | 名單一列；`data-state`＝後端 state（`WORKING`／`DONE`／`MISSING`／`ON_LEAVE`／`OFF_DUTY`／`NOT_YET`）、`data-group`＝`overdue`／`missing`／`late`／`notyet`／`working`／`done`／`leave` |
| `att-state-<userId>` | 狀態籤文字：沒到／待補登／尚未打卡／還沒到上班時間／上班中／已下班／休假／排休 |
| `att-late-<userId>` | 遲到籤「遲到 N 分」（只有後端判 late===true 才有） |
| `att-half-<userId>`／`att-prevday-<userId>`／`att-leave-type-<userId>` | 半天假籤／跨日班籤／假別文字 |
| `att-first-in-<userId>` | 第一次打卡 HH:mm（沒有顯示「—」） |
| `att-row-resolve-<userId>` | 名單列上的「補登下班」（只有今天待補登的人） |
| `att-today-loading`／`att-today-empty`／`att-today-filter-empty`／`att-today-error`＋`att-today-retry`／`att-today-stale-error` | 載入骨架／沒有人／篩選後沒有人／載入失敗＋重試／更新失敗（保留舊資料） |

補登下班面板（`att-resolve-sheet`）：`att-resolve-user`／`att-resolve-date`／`att-resolve-in`（唯讀）、`att-resolve-out-time`（**預設空白**）、`att-resolve-next-day`（下班在隔天）、`att-resolve-reason`、`att-resolve-preview`（`data-kind`＝`empty`／`ok`／`invalid`；文字「本班 X 小時 Y 分」）、`att-resolve-out-error`／`att-resolve-reason-error`（欄位錯誤）、`att-resolve-error`（後端回的錯誤，例如「下班要晚於上班（跨日請勾「隔天」）」「這筆已被處理，請重新整理」）、`att-resolve-submit`、`att-resolve-cancel`。

上班時間設定面板（`att-shift-sheet`）：`att-shift-hint`（含「跨午夜的夜班部門請不要設定」）、`att-shift-loading`、`att-shift-load-error`、`att-shift-empty`、`att-shift-row-<deptId>`、`att-shift-start-<deptId>`、`att-shift-grace-<deptId>`（沒填上班時間就停用）、`att-shift-error-<deptId>`（該部門的錯誤）、`att-shift-error`（整體錯誤）、`att-shift-save`、`att-shift-cancel`。

紀錄明細：

| testid | 說明 |
|---|---|
| `att-detail` | 容器；`att-detail-user`（員工下拉，只列有紀錄的人）、`att-filter-problem`（只看有問題的：待補登、遲到、工時不符、時間異常） |
| `att-sum-days`／`total`／`avg`／`pending`／`manual`／`late` | 統計卡（數字在 `att-sum-<id>-value`）：出勤天數／總工時／平均工時／待補登 N 筆／補登 N 筆／遲到 N 次。**已沒有「線上打卡／離線打卡」** |
| `att-day-list` | 一人一天列表 |
| `att-day-row-<userId>-<date>` | 一列；`data-pending`＝`1`／`0`。date 是 `YYYY-MM-DD` |
| `att-day-toggle-<userId>-<date>` | 展開／收合（`aria-expanded`） |
| `att-day-state-…`／`att-day-late-…`／`att-day-manual-…`／`att-day-mismatch-…`／`att-day-timeerror-…` | 狀態籤（待補登／上班中／已下班）／遲到籤／補登籤／「工時與時間不符」籤／「時間異常」籤（後綴同 `<userId>-<date>`） |
| `att-day-in-…`／`att-day-out-…`／`att-day-minutes-…` | 上班 HH:mm／下班（HH:mm、「待補登」、「未簽退」）／工時（`9h 12m`） |
| `att-day-shifts-<userId>-<date>` | 展開後的各筆清單；每筆 `att-day-shift-<recordId>`、地圖連結 `att-day-shift-map-<recordId>`（有座標才有）、該筆的「補登下班」`att-day-shift-resolve-<recordId>`、`att-edit-btn-<recordId>`（編輯，只有 BOSS）、`att-delete-btn-<recordId>`（刪除，BOSS／MANAGER／SUPERVISOR；刪除前出 `confirm-dialog`） |
| `att-detail-more` | 超過 100 列時「顯示更多」 |
| `att-detail-loading`／`att-detail-empty`／`att-detail-filter-empty`／`att-detail-load-error`＋`att-detail-retry`／`att-detail-stale-error`／`att-detail-range-error`／`att-detail-action-error` | 載入骨架／沒有紀錄／篩選後沒有／載入失敗＋重試／更新失敗／日期範圍錯誤（>93 天等；不發請求）／刪除失敗 |

編輯面板（`att-edit-sheet`，BOSS）：`att-edit-date`（唯讀；日期不能改）、`att-edit-in`、`att-edit-out`（**待補登的紀錄一律空白**）、`att-edit-out-date`（填了下班時間才出現）、`att-edit-note`、`att-edit-pending-hint`（待補登紀錄的說明）、`att-edit-ignored`（後端回 `clockOutIgnored` 時顯示「下班時間沒有被儲存，請用「補登下班」」，面板不自動關）、`att-edit-error`、`att-edit-submit`、`att-edit-cancel`。

整天補登（`ManualAttendanceModal`，用於整天沒打卡的新增）：`att-manual-modal`、`att-manual-close`、`att-manual-user`、`att-manual-date`、`att-manual-in`／`att-manual-out`（**預設空白、必填**；該員工當天已有未簽退或待補登的那筆時，上班欄自動帶入並停用）、`att-manual-reason`、`att-manual-error`（面板內錯誤）、`att-manual-submit`、`att-manual-cancel`。

### 舊測試是否受影響
（出勤 e2e 為第 10 步新增，見上節。）既有假表 e2e 不碰出勤。`上班打卡`／`下班簽退` 的文字還在，但按鈕多了圖示（lucide，不是 emoji）；舊的「再次上班」文字仍保留給已有紀錄的人。

### 出勤 e2e（`tests/attendance-*.spec.ts`；原 21 個＋UX 優化核心層 `attendance-ux` 12 個＋`attendance-widget-ux` 7 個）
- `attendance-widget`（A1–A7）：員工打卡小工具（連點、第二台裝置提示、下班時數、忘了打下班確認、跨午夜、待補登）。
- `attendance-board`（B1–B4）：今日總覽計數卡與名單、上班時間設定、員工看不到總覽。
- `attendance-resolve`（R1–R4）：待補登橫幅→補登下班面板、隔天跨日、主管權限邊界、補登打卡面板。
- `attendance-detail`（D1–D3）：紀錄明細一人一天一列、展開、篩選、匯出（攔截 `window.XLSX`）、老闆編輯待補登。
- `attendance-mobile`（M1–M3）：390px 手機版（無水平捲動、按鈕高度至少 44px）。

技巧與慣例：
- 遲到／沒到隨「現在幾點」變，所以上班時間規則用 `00:00`（寬限 0：今天打卡的一律遲到、沒打卡的一律沒到）與 `23:59`（一律還沒到上班時間）兩個極端值，測試不受執行時間影響。
- API 無法指定過去的打卡時間，所以 `insertAttendance()`（helpers.ts）直接寫測試資料庫 `attendance` 表（id 為 `att-e2e-…`）；`attendanceOf(user)` 直接讀回。這兩個函式只動 `C:/tmp/taskflow-test-data`。
- 後端刻意拒絕的請求（400／403）會在 console 留錯誤，這類測試要用 `guard.expectError(...)` 白名單。
- 手機進後台用底部導覽「📥 數據」（`openDataCenter(page, true)`）；桌機用側欄「部門數據中心」。
- 出勤部門數據頁手機寬度下，打卡小工具會移到儀表板最上方（寬螢幕在右欄）。

### 終審修正輪 e2e（`attendance-fixes.spec.ts`，F1–F5）
- F1 已刪除使用者（`deleteUserRowOnly()` 只刪 users 那一列，模擬 BOSS 強制刪除）；F2 匯出混合日；F3 連點確認框（用 `page.evaluate` 同一瞬間點兩下）；F4 補登視窗換日期／換員工清空；F5 主管看不到同部門其他主管的補登／刪除鈕（需要後端有 `canManage` 欄位，後端改完要重啟才會綠）。

### UX 優化（核心層）新增與改變的 testid／行為（`attendance-ux.spec.ts` U1–U9 後台、`attendance-widget-ux.spec.ts` W1–W7 員工小工具）

員工小工具：
- `att-widget-clock`：現在時間，24 小時制 `HH:mm:ss`。
- `att-widget-status`：狀態區（大區塊）。上班中＝「上班中」「已上班 HH:mm」「已上班 X 小時 Y 分」（**不再有「本次已上 07:01」**）；已下班＝「已下班，本班 X 小時 Y 分」。
- `att-widget-retry`：網路斷線後的「再試一次」（只在 `att-widget-error` 裡、同一列、高度至少 44px）；網路錯誤的訊息固定為「網路不穩，這次可能沒有打成功。請先不要重複按，畫面會自動確認。」，隨後自動重抓狀態，其實已成功就清掉錯誤並在 `att-widget-notice` 顯示「已確認：你已在 HH:mm 上班／下班…」。
- `att-widget-permission-guide`：改成**預設收合**（`<details>`，在打卡鈕下方），`att-widget-permission-summary` 是那一行「定位未開啟，仍可打卡｜怎麼開啟」。
- `att-clock-in-btn`：「再次上班」降為次要樣式（`bg-white … border-green-600`）；本頁剛簽退後 2 秒內 `disabled`（重新整理、回前景、隔天載入都不套冷卻）。

今日總覽：
- `att-updated-at`：「更新於 HH:mm」（取自後端 `nowIso`）。
- `att-rules-hint`：有部門沒設定上班時間時的提示（「有 N 個部門還沒設定上班時間，這些部門不會判定沒到與遲到」）；`att-rules-hint-set`＝「去設定」（只有 BOSS／MANAGER）。N＝名單中 `hasRule===false` 的列所屬的不重複部門數。
- `att-count-overdue`／`att-count-late`：整個範圍都沒設定上班時間時，數字（`-value`）是「—」、另有 `att-count-<key>-note`＝「未設定上班時間」，且 `aria-disabled="true"`、不可點。**數字為 0 的卡一律 `aria-disabled="true"`、不可點**。
- `att-count-missing`：標籤改「待補登（30 天）」；點了**不再篩名單**，改成展開待補登橫幅並捲到橫幅（用 `aria-expanded`，沒有 `aria-pressed`）。
- `att-filter-note`：「篩選中：遲到（N 人）｜清除」，裡面的清除鈕仍是 `att-filter-clear`（文字由「顯示全部」改「清除」）。
- `att-fix-banner`：**預設收成一行**，只有標題（`att-fix-banner-title`）與 `att-fix-toggle`（展開／收起，`aria-expanded`）；展開後才有 `att-fix-<recordId>`、`att-resolve-btn-<recordId>`、`att-fix-more`。既有 e2e 點補登鈕前要先 `openFixBanner(page)`（helpers.ts）。
- `att-group-overdue`／`missing`／`late`／`notyet`／`working`／`done`：分組小標（「沒到 2」…），渲染在**該組第一位 `li` 內部最上方**，不新增 `li`；`att-roster > li` 的第一個元素仍是名單第一位。**對整列做 `toHaveText`／`textContent` 比對的斷言要改成對 `att-state-…`、`att-first-in-…` 等內層 testid 斷言**（整列文字會多出小標）。休假折疊區沒有小標。
- `att-due-<userId>`：沒到列「應到 09:00（寬限到 09:10）」（`graceMinutes===0` 沒有括號）；`att-late-info-<userId>`：遲到列「09:00 上班　09:42 打卡」。`hasRule===false` 的列沒有這兩個，也**不顯示 `att-first-in-<userId>`（沒打過卡時）**。只選單一部門時，列上不再顯示部門名。
- `att-all-clear`：「目前沒有人沒到或遲到」，只在範圍內每一列都 `hasRule===true` 且沒到與遲到都是 0 時出現。
- 補登下班面板標題：「補登下班：王小明 12/05」。

頁首與明細：
- `att-export`：**只在紀錄明細顯示**（今日總覽沒有這顆鈕，不再用 toast 拒絕）。`att-manual-open` 文字改「補登整天紀錄」、次要樣式。出勤分頁在手機寬度（<md）會拿掉頁首副標、壓縮間距；其他分頁不變。
- `att-preset-today`／`last7`／`month`／`lastMonth`：明細的日期快選（高度至少 44px，`aria-pressed` 表示目前範圍剛好等於該快選）；一律用營業日（UTC+8），U9 用夏威夷時區的瀏覽器驗證。

幫手（helpers.ts）：`openFixBanner(page)`（展開待補登橫幅）、`bottomNavTop(page)`（手機底部導覽列上緣 y）。

新測試的慣例：全公司名單一次只顯示 100 列、測試資料庫會累積，所以凡要數人頭／對文字，一律先 `att-dept-filter` 選這次自己建的部門；A2 的「第一列完整可見」用 `boundingBox()` 判定（桌面底緣 ≤ 視窗高度；手機底緣 ≤ 底部導覽列上緣）。用 `page.route` 中斷請求的測試要 `guard.expectError(/Failed to fetch|ERR_FAILED|Request failed|net::ERR/)`。

## UX 優化（第二梯）新增與改變的 testid／行為

| 項目 | testid／行為 | 說明 |
|---|---|---|
| 修正 | `att-first-in-<id>` | 只在該列有實際打卡時間時才出現（沒到的列改只顯示「應到 HH:mm」） |
| C2 | 狀態 chip 顏色 | 一律 `bg-X-100 text-X-800`；補登 chip 白底描邊；異常 chip（工時與時間不符／時間異常）`bg-red-50 text-red-700 border-red-300` |
| A6 | 今日總覽每 60 秒靜默更新 | 背景分頁、有 `role="dialog"` 開著、10 秒內操作過都略過；內容不變不換資料；失敗沿用 `att-today-stale-error`。e2e 用 `window.__attRefreshMs` 縮短間隔（預設 60000）。「更新於」顯示最近一次檢查的時間 |
| A5 | `att-late-<id>`／`att-day-late-<key>` 文字 | 遲到滿 60 分顯示「遲到 X 小時 Y 分」（整點省略分）；匯出與 `fmtDuration` 不變 |
| A5 | `att-day-minutes-<key>` | 正在上班且還沒有已完成工時顯示「上班中」，不再是「0h 0m」 |
| B5 | `att-forgot-prev-link`／`confirm-dialog` | 連結文字不變、與下班鈕間距 20px（mt-5）、高 ≥44px；確認框內文改為「今天 HH:mm 開始的這一班／MM/DD HH:mm 開始的那一班，下班時間會交給主管補登，這段不計工時，並立刻開始新的一班。」（`forgotPrevConfirmText`） |
| B1b | `att-widget-slow` | 送出超過 8 秒顯示「網路較慢，仍在處理…」；25 秒放棄等待、解鎖按鈕並走 B1a 網路失敗流程（含重抓狀態）。逾時只在小工具內處理（`withSlowGuard`），e2e 用 `window.__attSlowMs`／`__attGiveUpMs` 縮短 |
| C4 | `att-resolve-reason-chip-0/1/2` | 補登原因快選（忘記簽退／手機沒電／外出公務），點了填入原因欄（可再改），不動下班時間 |
| C4 | `att-resolve-long-warning` | 本班超過 13 小時的軟警告（不擋送出；太短不警告）。送出有欄位錯誤時捲到並聚焦該欄 |
| C5 | `att-manual-modal` | 改成請假頁的 BottomSheet（`role="dialog"`、Esc／點背景關閉、焦點鎖定）；欄位都有 label；取消／確認補登固定在底部。`att-manual-close` 已移除，改用 BottomSheet 內建的 `sheet-close`；其餘 `att-manual-*` 與必填／帶入上班時間的行為不變 |
| C5 | `att-manual-user` 選項 | 跟著目前選的部門（`att-dept-filter`）；選「全部」才列全部（`manualCandidates`） |
| C3b | `att-sum-pending`／`att-sum-late` | 明細統計卡改成按鈕：點了篩名單（`aria-pressed`），再點取消；數量為 0 時 `aria-disabled` 不可點。其他統計卡不變 |
| C3b | `att-filter-problem` 的標籤 | 「只看有問題（N）」，N＝目前員工範圍內有問題的天數 |
| D1 | `att-dash-card`（`att-dash-overdue`／`-late`／`-missing`／`att-dash-unset`） | 主管（BOSS／MANAGER／SUPERVISOR）首頁「今日出勤」小卡，載入時抓一次、不輪詢；範圍內沒有任何一列 `hasRule===true` 時沒到／遲到顯示「—」並出現「尚未設定上班時間」；點卡片進部門資料（今日總覽）；員工看不到 |

## 終審修正（第三輪）新增與改變的 testid／行為

| 項目 | 說明 |
|---|---|
| I1 | 網路失敗後背景確認一定改寫 `att-widget-error`：已成功→`att-widget-notice`「已確認…」；確認沒成功→「確認過了，這次沒有打成功，請再按一次」；確認失敗→「目前無法確認是否打成功，請稍後按「再試一次」」。訊息還在時另在 5 秒、15 秒後各重抓一次。W1 的訊息斷言已改成最終訊息 |
| I2 | 放棄等待（25 秒）後立刻放開按鈕，確認在背景進行；確認用的狀態請求也套同一個逾時 |
| M1 | `window.__attRefreshMs`／`__attQuietMs`／`__attSlowMs`／`__attGiveUpMs`／`__attCooldownMs` 只在 `import.meta.env.DEV` 讀取，且不得低於 1000 ms（giveUp 至少 slow+500）；正式建置忽略。e2e 跑 vite dev（3000），所以測試仍可用 |
| M2 | 小工具把 SyntaxError（HTML 錯誤頁）與代理層 502／503／504／520–524 當成「結果不確定」，走網路失敗流程（W12） |
| M4 | `att-export` 文字：「匯出 N 列」／有篩選（員工、只看有問題、統計卡）時「匯出篩選後 N 列」；匯出內容規則不變 |
| M5/M6 | 首頁小卡的「—」改 slate-500；未設定／為 0 的計數卡不再整張 opacity，改虛線框＋slate-50 底 |
| M7/M8 | 首頁小卡標「待補登（30 天）」；整天補登面板標題改「補登整天紀錄」 |
| M13 | `att-today-refresh` 請求期間 disabled＋`aria-busy`＋圖示轉動 |

### e2e 限流（429）的根因與作法

- 根因：`helpers.ts` 的 `call()`（createUser／登入／打卡等 API 輔助呼叫）整個 worker 只用一個假來源位址（`API_IP` 在模組載入時決定一次），整套 e2e 約 16 分鐘所有輔助呼叫落在同一個後端限流桶（1000 次／15 分鐘／IP），後半段（leave-*）撞到 429（`建使用者失敗 429`、`登入失敗 429`）。瀏覽器請求本來就每個 context 一個假位址，不是原因。
- 作法（只動測試）：`fixtures.ts` 的 auto fixture 在每個測試開始時呼叫 `rotateApiIp()`，輔助呼叫每個測試換一個新位址；瀏覽器 context 沿用每測試一個假位址。設 `E2E_COUNT_FILE` 環境變數可在結束時寫出請求量統計（輔助呼叫、瀏覽器 API 請求、單一測試最大值）。

### e2e 不要跨午夜跑

- 出勤的測試用「上班時間 00:00（寬限 0–10 分）」製造遲到與沒到，並用 `twDayOffset()` 以當下的營業日建資料。台灣時間 23:40–00:15 之間執行會失敗：剛過午夜還在寬限內不算遲到（U4），或測試跑到一半換日（M1）。12/8 00:00 實際發生過，00:25 重跑即全過。
- 整套約 25 分鐘，開跑時間避開 23:30–00:15。

## 部門數據中心優化（`datacenter-core` D1–D8、`datacenter-perf` P1–P7、`datacenter-ui` U1–U6）

`playwright.config.ts` 的 `testMatch` 加了 `datacenter`（執行目錄與 repo 副本兩邊都要加）。報表、任務、公費、績效四個分頁改成「切到才抓、依條件抓」，不再吃 App 初次載入的資料。

### 新增 testid（前綴 `dc-`；出勤分頁沿用 `att-`）

- 分頁：`dc-tab-reports|tasks|finance|performance`（`role=tab`、`aria-selected`）；內容 `dc-panel-<分頁>`。
- 篩選：`dc-date-from`、`dc-date-to`、`dc-month-from`、`dc-month-to`、`dc-dept-filter`；日期快選 `dc-preset-today|last7|last30|month|lastMonth`；績效月份快選 `dc-pmonth-this|last|last3`；`dc-perf-note`；起迄顛倒 `dc-range-error`（`role=alert`）。
- 面板：`dc-scope-note`、`dc-refresh`、`dc-export`（非出勤分頁；沒資料時 disabled）、`dc-filter-empty`、`dc-clear-filter`。
- 狀態：`dc-loading`、`dc-load-error`、`dc-retry`、`dc-empty`、`dc-empty-condition`、`dc-empty-widen`。
- 摘要：`dc-summary`、`dc-sum-<卡片 id>`（可點的卡片有 `aria-pressed`）、`dc-sum-<id>-value`、`dc-truncated-note`、`dc-unparsed-note`。
- 表格與卡片：桌面 `dc-table`，手機 `dc-cards`（二選一，不會同時在 DOM）；每列 `dc-row-<id>`；長文字 `dc-expand-<id>-<欄>`；`dc-more`（每次多 100 列）。

### 要知道的事

- 資料庫會累積：數筆數、對數字的測試一律先把部門鎖在自己建的部門。
- 公費的「已入帳」卡片金額含 `# e2e 遷移對照表（A1 第一個交付物）

日期：2026-12-07｜分支：`feat/leave-ux-upgrade`｜依據：`docs/superpowers/plans/2026-12-07-leave-ux-upgrade.md`（v4.1）§2、§4.5、§5、§6b
範圍：`tests/e2e-leave/tests/` 下 `helpers.ts`、`fixtures.ts`、五支 spec（共 22 條案例）。**本文件只做對照，不改程式與測試；A1 動畫面前需經主對話審查。**

## 0. 讀法與前提

- 「A1／A2／B」的切法照交辦 brief：A1＝三分頁、合併收件匣、我的紀錄、班表直接顯示（沿用現有資料）、名詞改「排休／請假」、列尾動作語意、結果提示、刪請假行事曆佔位、側欄待審數字，**現有 modal 原樣沿用**；A2＝modal 改底部面板、請假面板快捷、選日面板（`day-<n>`／`schedule-open`／`schedule-submit`）、視覺；B＝後端與人力提示、`schedule-adjust-approve`、team-month。
- 「新版對應」只寫計畫 §2、§4.5、§6b 有依據的；沒依據的標「待裁」並在備註指向第 D 節（D-n）。
- 預設分頁規則（§2）：審核者且待審 N>0 → `tab-review`；其餘 → `tab-mine`。N＝請假待審＋排休待審（§3.4），不含審核者自己的單（§2.1）。
- 現況預設（供對照）：`LeaveManagementView.tsx` 的假別／狀態篩選預設是「全部」，所以批准、駁回後同一張卡留在畫面上；新收件匣預設是「待審」（§2.2），這是遷移最大的行為差異（D-1）。
- 新增輔助（建議，A1 實作時一併加到 `helpers.ts`）：`gotoTab(page,'mine'|'review'|'team')`（因為 §4.5 說「e2e 經 helpers.ts 一處改」，實際上 spec 直接寫 `getByTestId('tab-…')` 共 37 處，見 D-20）、`myLeaveRow`、`myScheduleRow`、`scheduleCard`。

## A. 選擇器對照表

說明：位置欄「檔:行」中的檔名皆在 `tests/e2e-leave/tests/` 下。「期」＝該處需要在哪一期改。新版欄的依據：§ 數字指 `docs/superpowers/plans/2026-12-07-leave-ux-upgrade.md`；找不到依據的在備註標 D-n（見第 D 節）。

| # | 現在的寫法 | 出現位置（檔:行） | 新版對應 | 哪一期改 | 備註 |
|---|---|---|---|---|---|
| A01 | `getByPlaceholder('請輸入您的員工帳號')` | helpers.ts:220；leave-characterization.spec.ts:122 | 不變 | 不變 | 登入頁；C 那處是重整後判斷是否被登出。 |
| A02 | `getByPlaceholder('請輸入登入密碼')` | helpers.ts:221 | 不變 | 不變 |  |
| A03 | `getByRole('button',{name:'登入系統'})` | helpers.ts:222；leave-employee.spec.ts:98 | 不變 | 不變 |  |
| A04 | `getByRole('button',{name:'登出系統'})`（H 那處是桌機的登入完成訊號） | helpers.ts:224；leave-employee.spec.ts:97；leave-characterization.spec.ts:128 | 不變 | 不變 |  |
| A05 | `getByRole('button',{name:'更多'})`（手機登入完成訊號） | helpers.ts:224 | 不變 | 不變 |  |
| A06 | `locator('header button.md\\:hidden').first()`（手機漢堡選單） | helpers.ts:241 | 不變 | 不變 | App 層 header，與假表頁無關。 |
| A07 | `getByRole('button',{name:'假表管理',exact:true})`（`openLeaves`，每條案例都經過） | helpers.ts:243 | 寫法不變，但 A1 的側欄數字籤（§3.4、brief A1 範圍）會讓按鈕可及名稱變成「假表管理 N」，`exact:true` 會對不上 | A1（需處理） | 見 D-13：需 `aria-label="假表管理"` 固定名稱，或改用 testid。所有案例的入口，風險最大的一列。 |
| A08 | `locator('h1',{hasText:'假表管理'})`（`openLeaves` 的載入完成訊號） | helpers.ts:244 | 不變 | 不變 | §0 D2：側欄頁名與頁首維持「假表管理」；三分頁改版後 `LeavePage` 仍須保留這個 h1。 |
| A09 | `card()`＝`locator('[data-testid="leave-card"][data-leave-id="<id>"]')` | helpers.ts:248 | `card()` 不變（只用於收件匣）；新增 `myLeaveRow()`＝`[data-testid="my-leave-row"][data-leave-id=...]`；排休另需 `scheduleCard()`／`mySchedRow()`（見 D-8） | A1 | §4.5 補充規則：`data-leave-id`、`data-status` 在收件匣卡片與我的紀錄列都保留。 |
| A10 | `getByTestId('tab-leave').click()`（員工本人看自己的請假；V184 是主管看自己的單） | leave-employee.spec.ts:32,56,102；leave-supervisor.spec.ts:184；leave-characterization.spec.ts:220 | `tab-mine`（員工預設即在此分頁，點擊保留以確保『手動點過』路徑） | A1 | §2、§4.5。員工沒有 `tab-review`。 |
| A11 | `getByTestId('tab-leave').click()`（審核者看別人的請假單） | leave-employee.spec.ts:25；leave-supervisor.spec.ts:195；leave-characterization.spec.ts:200 | `tab-review` | A1 | §2、§4.5。V195 是老闆（reviewScope ALL）。 |
| A12 | `getByTestId('tab-leave')` `toContainText('請假管理 (N)')` | leave-employee.spec.ts:44；leave-mobile.spec.ts:27；leave-supervisor.spec.ts:39,58,65,120,171 | `getByTestId('tab-review')` `toContainText('待我審核 (N)')` | A1 | §2 分頁名「待我審核 (N)」。N＝請假待審＋排休待審（§3.4）；這些案例的世界只有請假，數字相同。 |
| A13 | `getByTestId('tab-leave')` `.not.toContainText('(')` | leave-mobile.spec.ts:34；leave-supervisor.spec.ts:133 | `tab-review` `.not.toContainText('(')` | A1 | 待審歸零後 label 不帶括號（§2）。 |
| A14 | `tab-leave` `evaluate(setAttribute('data-e2e-mark'))` 再 `toHaveAttribute('data-e2e-mark','alive')`（確認批准後分頁元件沒被卸載重建） | leave-supervisor.spec.ts:60,69 | 對 `tab-review` 做同樣記號 | A1 | 分頁列元件批准後不可重建（與 `spinnerSeen` 一起證明沒有整頁重載）。 |
| A15 | `getByTestId('tab-schedule').click()`（員工要去提交排班） | leave-schedule.spec.ts:17 | `tab-mine`（排休入口在「我的假」） | A1 | §2.1；入口按鈕見 D-2。 |
| A16 | `getByTestId('tab-schedule').click()`（看規則橫幅／月曆／今日卡） | leave-schedule.spec.ts:51；leave-characterization.spec.ts:97,132,238 | `tab-team` | A1 | §2.3 部門班表；C97/C132＝規則一行小字；C238＝月曆；S51＝員工看班表（roster-unknown）。 |
| A17 | `getByTestId('tab-schedule').click()`（審核者要去審排休） | leave-schedule.spec.ts:29,79；leave-supervisor.spec.ts:221,228；leave-characterization.spec.ts:86 | `tab-review`，再點 `inbox-filter-schedule` | A1 | §2.2、§4.5。S29/S79、C86 的審核者有待審，預設就在 `tab-review`，仍保留點擊（測『手動點過』）。V221/V228 無待審，預設在 `tab-mine`，必須點。 |
| A18 | `getByTestId('schedule-review-open').click()` | leave-schedule.spec.ts:31,80；leave-characterization.spec.ts:87 | `getByTestId('inbox-filter-schedule').click()` | A1 | §4.5 對照表。 |
| A19 | `getByTestId('schedule-review-open')` `toContainText('排假審核 (1)')`／`.not.toContainText('(')` | leave-schedule.spec.ts:30,42 | `getByTestId('tab-review')` `toContainText('待我審核 (1)')`／`.not.toContainText('(')` | A1 | §0 D2：「排假審核」按鈕消失（canris 知情同意），數字併進 `tab-review`。 |
| A20 | `getByTestId('schedule-review-open').click()`（員工看自己的排假卡） | leave-schedule.spec.ts:55 | 不用點：員工沒有收件匣，自己的排休直接在 `tab-mine` 的 `my-schedule-row` | A1 | §2.1、§4.5 補充規則；這步在新案例中刪除。 |
| A21 | `getByTestId('schedule-review-open')` `toBeVisible()`（可審核者才看得到這顆鈕） | leave-supervisor.spec.ts:222,229 | `getByTestId('inbox-filter-schedule')` `toBeVisible()`（位於 `tab-review`） | A1 | §2.2。無 APPROVE_LEAVES 與有 APPROVE_LEAVES 的主管 reviewScope 都≠NONE，皆有 `tab-review`。 |
| A22 | `getByTestId('dept-select')`（`toHaveCount(0)`／`toBeVisible()`） | leave-supervisor.spec.ts:223,230 | `dept-select` 不變；位置改在 `tab-review` 工具列（及 `tab-team`），僅 reviewScope=ALL 才有 | A1 | §4.5 不變。注意 strict mode：兩個分頁不可同時掛載，否則 `getByTestId('dept-select')` 命中兩個。 |
| A23 | `getByTestId('leave-apply-open').click()`（員工） | leave-employee.spec.ts:33,57,75 | `leave-apply-open` 不變，位於 `tab-mine` 的請假卡（文案 `我要請假`） | A1 | §2.1、§4.5 不變。A1 開啟的仍是現有 ApplyLeaveModal。 |
| A24 | `getByTestId('leave-apply-open')` `toBeVisible()`（用來證明「預設開在請假分頁」「批准後仍在請假分頁」） | leave-supervisor.spec.ts:38,67 | 無落點：`leave-apply-open` 只在 `tab-mine`，審核者落在 `tab-review` 時不可見 | A1 | 改用分頁選取狀態斷言（`tab-review` 的 `aria-selected`，見 D-14）；不得改成點去 `tab-mine` 再斷言（那會破壞測試目的）。 |
| A25 | `getByTestId('leave-apply-submit')`（click／dblclick） | leave-employee.spec.ts:38,66,78 | 不變 | 不變（A1、A2 都沿用同 id） | §4.5 不變。A2 面板內仍用此 id。 |
| A26 | `locator('input[type="date"]')`，再 `.nth(0)`＝開始日、`.nth(1)`＝結束日 | leave-employee.spec.ts:35,59 | A1 不變（modal 原樣沿用）；A2：先點「自訂」才出現兩個原生日期欄，順序仍是開始、結束 | A2 | §4.3。「自訂」按鈕尚無 testid（D-12）。 |
| A27 | `dates.nth(0)` `toHaveAttribute('min', 今天)`；`dates.nth(1)` `toHaveAttribute('min', 開始日)` | leave-employee.spec.ts:60,63 | A1 不變；A2 待確認（面板是否維持 min 屬性、結束日自動帶同一天後 min 是否仍＝開始日） | A2 | §4.3 未述 min；列疑點 D-12。 |
| A28 | `locator('input[type="number"][readonly]')` `toHaveValue('3')`（唯讀天數欄） | leave-employee.spec.ts:65 | A1 不變；A2：「天數唯讀自動算」，§4.5 要求改成 testid 但未命名 | A2 | D-12。 |
| A29 | `getByText(/你在這段期間已有假單/)`（後端 409 訊息的 toast） | leave-employee.spec.ts:80 | 文案不變（後端）。A2：同訊息同時出現在面板 `role=alert` 與 toast，`getByText` 會命中兩處而違反 strict mode | A2 | §4.3。改成 `getByRole('alert')` 或加 `.first()`。 |
| A30 | `getByTestId('leave-card')`（審核者看自己收件匣：count 0／count 1／`.first()` 含姓名） | leave-employee.spec.ts:26,42,43 | `leave-card` 不變，限 `tab-review` | A1 | §2.2、§4.5。E26：收件匣空時 count 0（另有空狀態）。 |
| A31 | `getByTestId('leave-card')`（員工看自己剛送出的單） | leave-employee.spec.ts:39,67,81,105 | `my-leave-row`（`tab-mine`）。E105 另需加斷言 `leave-card` count 0（員工沒有收件匣） | A1 | §4.5 補充規則第二點。 |
| A32 | `toHaveAttribute('data-status', PENDING／APPROVED／REJECTED／CONFLICT)`（E68 員工側、其餘收件匣） | leave-employee.spec.ts:68；leave-mobile.spec.ts:33；leave-supervisor.spec.ts:42,63,68,91,122,127,131,173,200；leave-characterization.spec.ts:202,222 | 不變（收件匣卡片與 `my-leave-row` 都保留 `data-status`） | A1 | §4.5 補充規則。E68 改打在 `my-leave-row`。注意：待審篩選下批准後卡片是否仍在畫面（D-1）。 |
| A33 | `getByTestId('leave-approve')`（`toBeVisible`／`click`／`tap`／V71 `toHaveCount(0)`） | leave-mobile.spec.ts:30,32；leave-supervisor.spec.ts:46,62,71,126,172,198,199 | 不變（收件匣內固定位置，§2.2） | 不變 | V71：批准後同一張卡 `leave-approve` count 0——若卡片整張消失則此斷言空過（D-1）。 |
| A34 | `c.getByTestId('leave-approve')`／`leave-reject` `toHaveCount(0)`（主管自己的單沒有批准／駁回鈕） | leave-supervisor.spec.ts:188,189 | 對 `my-leave-row`（`tab-mine`）做同樣斷言 | A1 | §2.1：審核者自己的待審單只出現在我的假。 |
| A35 | `getByTestId('leave-reject')` | leave-supervisor.spec.ts:47,82,128 | 不變 | 不變 |  |
| A36 | `getByTestId('leave-cancel')`（C203/C211 主管取消已批准請假；C223/C229 本人取消） | leave-characterization.spec.ts:203,211,223,229 | `leave-cancel-approved`（已批准）；待審改 `leave-withdraw`。C203/C211 在收件匣（⋯選單內，見 D-3）；C223/C229 在 `my-leave-row` 列尾 | A1 | §4.5 稱「沒有任何 spec 用舊名」不正確：這 4 處就在用（D-4）。 |
| A37 | `getByTestId('schedule-card')`（審核者收件匣；常接 `.filter({hasText: 姓名})`） | leave-schedule.spec.ts:32,81；leave-characterization.spec.ts:145,177,291,292 | `schedule-card` 不變，只在 `tab-review` | A1 | §4.5。C177/C291/C292 為已批准單，需切「已處理」（D-16）。 |
| A38 | `getByTestId('schedule-card')`（S33：主管自己的待審排休；S56/S67：員工自己的） | leave-schedule.spec.ts:33,56,67 | `my-schedule-row`（`tab-mine`） | A1 | §2.1：審核者自己的待審單只在我的假；§4.5 補充規則。S33 不能再用 `hasText: sup.name` 篩（我的紀錄列不顯示姓名，D-8/D-9）。 |
| A39 | `getByTestId('schedule-approve')`／`schedule-reject`（員工甲的待審排休） | leave-schedule.spec.ts:40,82 | 不變（位置固定，§2.2） | 不變 | §4.5 第三點：人力不足時批准鈕位置不變。 |
| A40 | `supCard.getByTestId('schedule-approve')`／`schedule-reject` `toHaveCount(0)` | leave-schedule.spec.ts:37,38 | 對 sup 的 `my-schedule-row` 斷言 count 0 | A1 | §2.1。 |
| A41 | `getByTestId('schedule-withdraw')` | leave-schedule.spec.ts:62 | id 不變；改在 `my-schedule-row` 列尾 | A1 | §4.5 補充規則。 |
| A42 | `getByTestId('roster-unknown')` | leave-schedule.spec.ts:53 | id 不變；改在 `tab-team` | A1 | §4.5 不變；§2.3：期 A 無端點時沿用現有「部門人員名單僅主管可查看」。 |
| A43 | `getByText('人力不足警告')` `toHaveCount(0)`（員工名單拿不到時不可誤報） | leave-schedule.spec.ts:54 | A1 若 `tab-team` 仍沿用今日卡：不變；若 §2.3 的「今天：在職 N 人／休 M 人」一行摘要已取代今日卡，文案消失 | A1／B（待裁） | §4.5 末點要求逐條改成 testid 或新文案；§2.3 摘要行在 A1 是否上線、有無 testid 未定（D-10）。 |
| A44 | `getByTestId('confirm-dialog')`／`confirm-ok` | leave-schedule.spec.ts:63,66；leave-characterization.spec.ts:181,185,204,206,224,225 | 不變 | 不變 | §4.1 沿用既有 `showConfirm`／`GlobalDialogs`。 |
| A45 | `getByTestId('reject-modal'／'reject-notes'／'reject-confirm')` | leave-schedule.spec.ts:83,84,85,86；leave-supervisor.spec.ts:83,84,85,86,87,88,89,90,129,130 | A1 不變（RejectModal 原樣沿用）；A2 改 RejectSheet，id 不變 | 不變 | §4.5 不變。 |
| A46 | `toContainText('待審核')`（狀態籤） | leave-schedule.spec.ts:35,58；leave-supervisor.spec.ts:45；leave-characterization.spec.ts:146 | 文案待裁：§4.4 稱「待審」（amber），§2.1 摘要用「待審中」；舊案例用「待審核」 | A1 | D-7。若改為「待審」，`toContainText('待審')` 仍可吃舊字串的前綴但反向不成立，建議斷言改 `data-status`。 |
| A47 | `toContainText('已批准')`（C188 為 `.not`） | leave-schedule.spec.ts:41；leave-supervisor.spec.ts:64；leave-characterization.spec.ts:178,188,294 | 不變（§2.1 已批准、§4.4 已批准 emerald） | 不變 | 批准後卡片是否仍在待審篩選下見 D-1。 |
| A48 | `toContainText('已駁回')`／`toContainText('已取消')` | leave-schedule.spec.ts:87；leave-supervisor.spec.ts:92；leave-characterization.spec.ts:187 | 不變（文案同 §4.4 狀態名） | 不變 | 已駁回、已取消的卡需在「已處理」篩選下（D-16）。 |
| A49 | `toContainText('需由上一層主管審核')` | leave-schedule.spec.ts:39；leave-supervisor.spec.ts:187 | 文案不變，位置改在 `my-schedule-row`／`my-leave-row`（審核者自己的待審單）；老闆自己的單另在收件匣也出現 | A1 | §0 現況補充、§2.1 末點。 |
| A50 | `c` `toContainText(emp.name)`／`.not.toContainText('未知用戶')`（員工自己的排假卡顯示自己姓名） | leave-schedule.spec.ts:60,61 | 無落點：`my-schedule-row` 格式 `1 月排休 · 5、12 日（共 2 天）` 不含姓名（§2.1） | A1 | D-9。ac054dc 的回歸保護會消失。 |
| A51 | `c` `toContainText(emp.name)`（收件匣卡含申請人姓名） | leave-supervisor.spec.ts:44 | 不變（§2.2 第一行：姓名、部門、類型籤、送出時間） | 不變 |  |
| A52 | `c` `toContainText('特休')`（卡片含假別） | leave-supervisor.spec.ts:43 | 不變；§2.2 第二行 `12/29（二）· 事假 · 1 天` 已含假別名 | A1 |  |
| A53 | `c.getByText('特休',{exact:true})`（舊 `leave_type='特休'` 單要有徽章） | leave-supervisor.spec.ts:150 | `exact:true` 在合併字串 `12/29（二）· 特休 · 1 天` 上不成立；需假別徽章獨立元素，或斷言改 `toContainText('特休')` | A1 | D-19。 |
| A54 | `locator('select').filter({has: locator('option',{hasText:'特休'})})` → `selectOption({label:'特休'})`（假別篩選） | leave-supervisor.spec.ts:152,153,154 | §2.2：「選『請假』時保留現有假別篩選」→ 先點 `inbox-filter-leave`，再同樣操作假別 select | A1 | 此 select 是否仍以 label 為選項文字、是否只在「請假」籤顯示，計畫只說「保留」。 |
| A55 | `toContainText('審核備註')`（請假卡上駁回備註的標題） | leave-supervisor.spec.ts:93 | §2.2：「已處理的單顯示審核人、審核時間、備註（同現況）」→ 標題字待確認 | A1 | D-7（文案歸類）。 |
| A56 | `toContainText('<駁回原因>')` | leave-schedule.spec.ts:88；leave-supervisor.spec.ts:94,132 | §2.2 已處理單顯示備註；請假卡仍可見原因，排休卡亦同 | A1 | 需在「已處理」篩選下或批准／駁回後卡片留在原位（D-1）。 |
| A57 | `toContainText('有衝突')`（CONFLICT 狀態籤） | leave-supervisor.spec.ts:123 | §2.2：CONFLICT 請假「顯示『有重疊』籤」 | A1 | D-7：舊字「有衝突」→ 新字「有重疊」。 |
| A58 | `toContainText('與本人另一張假單重疊')` | leave-supervisor.spec.ts:124 | §2.1 我的紀錄：「與其他假重疊，待主管決定」；§2.2 收件匣：重疊對象——精確字樣未定 | A1 | D-7。 |
| A59 | `getByText('覆蓋批准')` `toHaveCount(0)` | leave-supervisor.spec.ts:125 | 不變（不得出現） | 不變 | §2.2：CONFLICT 批准照現況帶 `conflict_override`，仍不出現「覆蓋批准」。 |
| A60 | `toContainText('休息天數: N 天')` | leave-characterization.spec.ts:147,160 | §2.2 第二行：`N 月 · 5、12、19 日（共 K 天）` → 斷言改成 `共 K 天` | A1 | D-6。 |
| A61 | `toContainText('休息日期: 3, 10, 17')` | leave-characterization.spec.ts:148,161 | 斷言改成 `3、10、17 日`（頓號） | A1 | D-6。 |
| A62 | `toContainText('<年> 年 <月> 月')`（卡片標示排班月份） | leave-characterization.spec.ts:293,297 | §2.2：`1 月 · …`，不含年份 → 斷言改 `<月> 月` | A1 | D-6。跨年（12 月→1 月）時月份數字相同的歧義由「過去／未來」分到不同卡片規避。 |
| A63 | `confirm` `toContainText('確定要刪除 <姓名> 的')` | leave-characterization.spec.ts:183 | 文案待裁：「刪除」vs「取消整月排休」（§2.2 兩者並列），且 D2 名詞統一 | A1 | D-3、D-5。 |
| A64 | `confirm` `toContainText('排班嗎')` | leave-characterization.spec.ts:184 | 名詞統一後多半變「排休嗎」 | A1 | D-5。 |
| A65 | `confirm` `toContainText('確定要取消這個假期申請嗎？')` | leave-characterization.spec.ts:205,224 | §2.1：`取消這張假`（確認視窗寫明日期）→ 新文案含日期，斷言需改 | A1 | D-5。 |
| A66 | `confirm` `toContainText('撤回')` | leave-schedule.spec.ts:65 | 撤回確認文案仍含「撤回」（沿用現有 `handleWithdrawSchedule`）；但「排假」→「排休」 | A1 | 斷言只比 `撤回`，不受名詞統一影響。 |
| A67 | `getByRole('dialog')` | leave-schedule.spec.ts:19；leave-characterization.spec.ts:103,151 | A1 不變（modal 沿用）；A2：BottomSheet 亦為 `role=dialog`（§4.1） | 不變 | 確認視窗 `confirm-dialog` 沒有 role=dialog（GlobalDialogs.tsx），不會被誤命中。A2 同時只能開一個面板。 |
| A68 | `dlg` `toContainText('部門排班規則設定')` | leave-characterization.spec.ts:104 | A1 不變（RulesModal）；A2 RulesSheet 標題可能因名詞統一（排班→排休）而變 | A2 | D-5。 |
| A69 | `dlg` `toContainText('調整排班')` | leave-characterization.spec.ts:152 | A1 不變（EditScheduleModal）；A2 與選日面板合併為 DayPickerSheet（§4.1），標題字待定 | A2 | D-5。 |
| A70 | `dlg.getByRole('button',{name:'<日>',exact:true})`（點選日期格） | leave-schedule.spec.ts:22；leave-characterization.spec.ts:154,155,156 | A1 不變；A2：`day-<n>`（§4.2、§4.5） | A2 | §4.2 日期格另有「剩 N／已滿」小標，可及名稱不再是純數字，`exact:true` 比對必失敗，所以 A2 必改。 |
| A71 | `dlg.getByRole('button',{name:/提交排班 \(3\/8 天\)/})` | leave-schedule.spec.ts:23,24 | A1 不變；A2：`schedule-submit`（已選數另有 `schedule-picked-count`） | A2 | §4.5。 |
| A72 | `getByRole('button',{name:'提交排班',exact:true}).first()`（開啟排班 modal） | leave-schedule.spec.ts:18 | §2.1 排休卡按鈕 `排 X 月的休`（testid `schedule-open`）；`schedule-open` 被 brief 列為 A2，但 A1 就沒有「提交排班」鈕，入口必須先有 | A1／A2（待裁） | D-2。 |
| A73 | `getByRole('button',{name:'規則設定',exact:true})`（頁首按鈕） | leave-characterization.spec.ts:102 | §2.3：規則一行小字旁的「修改規則」（可改規則者才有）；頁首「規則設定」鈕不再存在 | A1 | D-12。 |
| A74 | `dlg.locator('input[type="number"]')`，`.nth(0)`＝每月最多天數、`.nth(2)`＝最少在職 | leave-characterization.spec.ts:105 | A1 不變（RulesModal）；A2 RulesSheet 欄位順序需保持或改 testid | A2 |  |
| A75 | `dlg.getByRole('button',{name:'保存規則',exact:true})` | leave-characterization.spec.ts:108 | A1 不變；A2 待定 | A2 |  |
| A76 | `dlg.getByRole('button',{name:/保存調整 \(4 天\)/})` | leave-characterization.spec.ts:157 | A1 不變（EditScheduleModal）；A2 DayPickerSheet 以 `schedule-submit`（及 `schedule-picked-count`）取代 | A2 | §4.1 「新送／修改後重送／主管調整／調整後批准 共用」。 |
| A77 | `getByText('部門規則：')` | leave-characterization.spec.ts:99 | §2.3「規則一行小字」，字樣未定 | A1 | D-12。 |
| A78 | `getByText(/每月最多\s*N\s*天休息/)` | leave-characterization.spec.ts:100,111,133 | 同上：規則小字的字樣未定 | A1 | D-12。 |
| A79 | `getByText(/最少\s*N\s*人在職/)` | leave-characterization.spec.ts:112,134 | 同上 | A1 | D-12。 |
| A80 | `c.getByRole('button',{name:/調整/})`（C150 click；C179/C295 `toBeVisible`） | leave-characterization.spec.ts:150,179,295 | §2.2：「⋯」選單內的 `調整日期`（排休）→ 需先開選單；選單與選單項 testid 未定 | A1 | D-3。 |
| A81 | `c.getByRole('button',{name:/刪除/})`（click／`toHaveCount(0)`／`toBeVisible`） | leave-characterization.spec.ts:180,296,298 | §2.2：「⋯」選單內的 `刪除`（過去月份已批准不顯示）／`取消整月排休` | A1 | D-3。 |
| A82 | `c.getByRole('button',{name:/刪除\|調整/})` `toHaveCount(0)`（取消後無任何動作鈕） | leave-characterization.spec.ts:189 | 已取消的單沒有 ⋯ 選單或選單為空 | A1 | D-3。 |
| A83 | `getByRole('button',{name:/查看完整月曆/})` | leave-characterization.spec.ts:239 | §2.3：月曆直接顯示，不需點展開；此步驟刪除 | A1 |  |
| A84 | `locator('h2').filter({hasText:/\d+ 年 \d+ 月/}).first()`（月份標題） | leave-characterization.spec.ts:241 | §2.3 保留月份切換，但標題元素與字樣（現為 `N 年 M 月 排班表`）未定 | A1 | D-11。 |
| A85 | `locator('div.text-3xl.font-bold.text-blue-600')`（今日卡的日數）`toHaveText(今日)` | leave-characterization.spec.ts:245,246,264,269 | 今日卡由「今天：在職 N 人／休 M 人」一行摘要取代（§2.3）→ 此斷言無落點 | A1／B | D-10。 |
| A86 | `getByRole('button',{name:/下個月/})`／`/上個月/` | leave-characterization.spec.ts:251,252 | §2.3「保留上／下個月切換（同現況）」→ 名稱可能不變；手機只剩 ←→（現況即如此） | A1 | D-11。 |
| A87 | `title` `toContainText('<年> 年 <月> 月')`（含 12 月→隔年 1 月） | leave-characterization.spec.ts:258,263,266,268 | 同 C241：標題格式未定 | A1 | D-11。 |

### A 表補充：輔助函式與 fixtures（不計入涵蓋數）

| 輔助 | 位置 | 新版 | 期 |
|---|---|---|---|
| `openLeaves(page, mobile)` | H 238–245 | 步驟不變；但 `getByRole('button',{name:'假表管理',exact:true})` 在 A1 側欄數字籤下會失效（D-13）。建議加：`openLeaves` 結束時等待 `tab-mine` 或 `tab-review` 之一可見，避免預設分頁尚未決定就操作。 | A1 |
| `card(page,id)` | H 247–248 | 不變（只對收件匣）；新增 `myLeaveRow(page,id)`、`scheduleCard(page,id)`、`mySchedRow(page,id)`。 | A1 |
| `submitLogin(page,u,p,mobile)` | H 204–231 | 不變。A1 側欄數字需 App 層用現有端點抓排休（§5 A1 列），登入後會多一支 `GET /api/schedules`；helper 以「掛監聽後 pending 請求歸零」判斷，會自動涵蓋，但審核者的 60 秒輪詢（B 期）若落在等待窗內會多等一輪。 | A1／B |
| `uiLogin` | H 233–236 | 不變。 | 不變 |
| `noHorizontalScroll` | H 250–256 | 不變；A1 三分頁籤列在 375px 也要過（§6.3）。 | 不變 |
| `createLeave`／`createSchedule`／`insertLegacyLeave`／`call` 等 API 輔助 | H 31–197 | 不變（不經 UI，不受畫面影響；`insertSchedule` 在 C 檔內，同理）。 | 不變 |
| fixtures.ts：`guard`（console／pageerror／原生 dialog 掃描）、`watchSpinner`／`spinnerSeen`（偵測「載入中...」）、NOISE 清單 | fixtures.ts 全檔 | 不變。新畫面不得出現原生 alert／confirm（§6.4）與整頁「載入中...」。NOISE 的 `/api/users` 403 在員工端仍成立（B 期前）。 | 不變 |
## B. 案例對照表（22 列，與 `npx playwright test --list` 一一對應）

編號沿用舊案例名稱。「新版對應案例」保留舊編號與主旨（名稱後加路徑），A1 完成時案例數必須 ≥22。

| # | 舊案例（檔:行） | 新版對應案例（名稱＋新畫面路徑） | A1 需要改的地方 |
|---|---|---|---|
| B01 | 1. 登入表單登入→請假管理分頁直接開、看得到待審特休、分頁帶待審數（leave-supervisor.spec.ts:23） | 「1. 審核者登入且有待審 → 預設落在待我審核」：`uiLogin(sup)`→`openLeaves`→（不點分頁）`tab-review` 為選取狀態→文案 `待我審核 (1)`→`leave-card[data-leave-id]` PENDING→內含 特休／姓名／待審字樣→`leave-approve`／`leave-reject` 可見 | `leave-apply-open` 可見斷言（:38）改成分頁選取斷言（D-14）；`請假管理 (1)`→`待我審核 (1)`；`待審核` 字樣視 D-7；其餘不變 |
| B02 | 2. 批准：留在請假分頁、卡變 APPROVED、無全螢幕載入、待審數減一（:50） | 「2. 批准：留在待我審核、卡變 APPROVED、無整頁載入畫面、待審數減一」：`tab-review (2)`→`leave-approve`（id1）→id1 卡 `data-status=APPROVED`→`tab-review (1)`→id2 仍 PENDING | `tab-leave` 記號改打在 `tab-review`（:60,:69）；`leave-apply-open` 可見（:67）改成 `tab-review` 仍為選取；**id1 卡在「待審」篩選下批准後是否仍在畫面（D-1）**，否則 :63–64、:71 不成立，需改為切「已處理」再斷言 |
| B03 | 3. 駁回：頁內視窗、空白禁用、填原因後 REJECTED 並顯示備註（:74） | 「3. 駁回（收件匣）」：`tab-review`→`leave-reject`→`reject-modal`（A1 沿用現有 modal）→空白／全空格禁用→填原因→`reject-confirm`→卡 REJECTED（路徑視 D-1：留在原位，或切「已處理」） | 無 testid 變動；`已駁回`／`審核備註`／原因字串需在「已處理」可見的卡上斷言（D-1、D-7、D-16）；`guard.dialogs` 為空不變 |
| B04 | 4. 舊 CONFLICT 單：看得到、有重疊提示、可批准；另一張可駁回；沒有「覆蓋批准」鈕（:98） | 「4. 舊 CONFLICT 單」：`tab-review (2)`（CONFLICT 計入待審，D-18）→卡 `data-status=CONFLICT`→「有重疊」籤＋重疊對象→無「覆蓋批准」→批准 a、駁回 b | `有衝突`→`有重疊`（D-7）；`與本人另一張假單重疊` 新字樣未定（D-7）；批准／駁回後的卡位置同 B02（D-1）；`tab-review` 最後不含 `(` |
| B05 | 5. leave_type=「特休」舊單：有特休徽章，假別篩選「特休」仍看得到（:136） | 「5. 舊 leave_type 特休單」：`tab-review`→點 `inbox-filter-leave`→卡含「特休」→假別篩選 select 選「特休」→該卡仍在、另一張 SICK 不在 | 加一步 `inbox-filter-leave`（§2.2）；`getByText('特休',{exact:true})` 在新卡片字串 `12/29（二）· 特休 · 1 天` 下不成立（D-19）；假別 select 的 DOM 是否保留需確認 |
| B06 | 6. department_id=空字串的舊單：看得到、批得了（:159） | 「6. department_id 空字串舊單」：`tab-review (1)`→卡可見→批准→APPROVED | `請假管理 (1)`→`待我審核 (1)`；批准後斷言同 B02（D-1）。備註：DEPT 範圍依申請人分組（§2.2），空部門不影響分組鍵；ALL 範圍的「依部門分組」會把空部門歸成未知部門，A1 後續（C 期）再看 |
| B07 | 7. 主管自己的待審單：沒有批准／駁回鈕、有提示；老闆看得到並可批（:176） | 「7. 審核者自己的待審單只在我的假；老闆例外同時在收件匣」：主管 `tab-mine`（N=0 預設）→`my-leave-row[data-leave-id]`→含「需由上一層主管審核」→無 `leave-approve`／`leave-reject`；老闆 `tab-review`→`leave-card[data-leave-id]`→批准→APPROVED | 主管側 `tab-leave` 點擊（:184）與 `card()`（:185）改 `myLeaveRow`；老闆側 `tab-leave`→`tab-review`；另補「主管的 `tab-review` 內沒有這張」（§2.1 末點，對應 C 節 N15） |
| B08 | 8. 即時更新：員工在另一個 context 送出特休，主管畫面不重整數秒內多一張卡（leave-employee.spec.ts:16） | 「8. 即時更新」：主管先點 `tab-review`（N=0，空狀態；手動點過就不會被自動切走）→員工 `tab-mine`→`leave-apply-open`→填日期→`leave-apply-submit`→員工 `my-leave-row` count 1；主管 `leave-card` 15 秒內 count 1、`tab-review` 變 `待我審核 (1)`、無 reload 記號 | 主管 `tab-leave` 兩處→`tab-review`；員工 `leave-card`（:39）→`my-leave-row`；文案；依賴 WebSocket 的 `LEAVE_*` 推播不變（README 記錄此案例曾因 AUTH 缺失而紅，D-17） |
| B09 | 9. 員工申請：連點兩下只建一張；重疊日期被擋並顯示錯誤；起始日 min=今天（:48） | 「9. 員工申請（我的假）」：`tab-mine`→`leave-apply-open`→modal（A1 原樣）→`input[type=date]` nth(0)/nth(1)、min 屬性、readonly 天數欄→`leave-apply-submit` dblclick→`my-leave-row` count 1 且 PENDING→API 1 筆；再申請同日→toast「你在這段期間已有假單」→`my-leave-row` 仍 1 | 全部 `leave-card`→`my-leave-row`（:67,:68,:81）；`tab-leave`→`tab-mine`；其餘 A1 不動（modal 沿用）；A2 才動日期欄／readonly／toast 的選擇器（A 表） |
| B10 | 10. dept-select：沒有 APPROVE_LEAVES 的主管看不到；有的看得到（leave-supervisor.spec.ts:203） | 「10. dept-select 可見性」：兩位主管（N=0，預設 `tab-mine`）各自點 `tab-review`→`inbox-filter-schedule` 可見→`dept-select` 一個 count 0、一個可見；API 旁證不變 | `tab-schedule`→`tab-review`；`schedule-review-open`→`inbox-filter-schedule`；`dept-select` 以 `tab-review` 工具列為準，且 `tab-team` 另有一個（§2.3），兩分頁不可同時掛載 |
| B11 | 11. 登出再換另一個員工登入：看不到前一位（主管）看得到的別人假單（leave-employee.spec.ts:85） | 「11. 登出換人」：主管 `tab-review` 見員工的 `leave-card`→登出→他部員工登入→`tab-mine`→`my-leave-row`（otherLeave）可見、`my-leave-row`（empLeave）count 0、`my-leave-row` 總數 1、`leave-card` 總數 0 | 員工側 `leave-card`（:102–105）→`my-leave-row`，並加 `leave-card` count 0；新增 `myLeaveRow` helper；登出後 localStorage（鍵含使用者 id，§2.1）互不影響可順便驗 |
| B12 | 13. 手機 375x812：看得到卡、批准鈕點得到、頁面沒有橫向捲動（leave-mobile.spec.ts:13） | 「13. 手機 375」：`openLeaves(mobile)`→`tab-review (1)`→`leave-card` 可見→`leave-approve` 在視窗內→無橫向捲動→tap 批准→APPROVED（D-1）→`tab-review` 無 `(`→無橫向捲動 | `請假管理 (1)`→`待我審核 (1)`；批准後卡位置（D-1）；A1 的三分頁籤列在 375px 不得撐破寬度（§6.3，另加斷言）；`openLeaves(mobile)` 的漢堡選單選擇器不變，但側欄數字籤不可讓「假表管理」名稱比對失效（D-13） |
| B13 | 12a. 員工送出下個月假表→主管「排假審核 (1)」→打開批准；主管自己的假表沒有審核鈕（leave-schedule.spec.ts:5） | 「12a. 排休送審→批准」：員工 `tab-mine`→排休入口（D-2）→modal 選 3、10、17→提交（A1 modal 沿用）；主管 `tab-review`→`待我審核 (1)`→`inbox-filter-schedule`→員工 `schedule-card`（待審）→批准→已批准、`tab-review` 無 `(`；主管自己的排休改在 `tab-mine` 的 `my-schedule-row`：無批准／駁回、有「需由上一層主管審核」 | 這條改動最多：①入口按鈕（:18，D-2）②`排假審核 (1)`→`待我審核 (1)`③`supCard` 不再在收件匣，要換分頁斷言（§2.1）④`schedule-card` 無 `data-schedule-id`，定位靠姓名篩選（D-8）⑤審核者預設已在 `tab-review`，點擊保留 |
| B14 | 12b. 員工可撤回自己待審的假表（確認視窗為頁內元件，非原生）（:45） | 「12b. 員工撤回待審排休」：員工 `tab-team`→`roster-unknown` 可見、名單未知時無「人力不足」誤報（D-10）→`tab-mine`→`my-schedule-row` count 1 含待審字樣→`schedule-withdraw`→`confirm-dialog` 含「撤回」→`confirm-ok`→`my-schedule-row` count 0→API `/schedules` 為空→`guard.dialogs` 為空 | 兩段分頁（班表＋我的假）；`schedule-card`→`my-schedule-row`；「顯示自己姓名、不是未知用戶」斷言（:60–61）無落點（D-9）；`人力不足警告` 斷言（:54）改成新班表的對應 testid／字樣（D-10） |
| B15 | 12c. 主管駁回排假：頁內駁回視窗、原因必填（:72） | 「12c. 駁回排休」：主管 `tab-review`→`inbox-filter-schedule`→員工的 `schedule-card`→`schedule-reject`→`reject-modal`→`reject-confirm` 初始禁用→填原因→確認→卡顯示已駁回與原因 | `tab-schedule`＋`schedule-review-open` 兩步→`tab-review`＋`inbox-filter-schedule`；駁回後卡位置（D-1，需在「已處理」或原位）；`reject-*` id 不變 |
| B16 | C1. 規則設定：改每月最多天數／最少在職人數→存檔→橫幅新數字、重新整理後仍在（leave-characterization.spec.ts:91） | 「C1. 規則設定」：主管 `tab-team`→規則小字（預設 8 天／3 人）→`修改規則`→RulesModal（A1 沿用）→改兩個數字→保存→小字更新→API 驗證→reload→再 `tab-team`→仍是新數字 | `規則設定` 頁首鈕→`修改規則`（§2.3，D-12）；`部門規則：`、`每月最多 N 天休息`、`最少 N 人在職` 字樣（D-12）；`tab-schedule`→`tab-team`；dialog 內部不變 |
| B17 | C2. 主管「調整」待審排休：改選日期→存檔→卡片日期／天數更新，API selected_days 已變（:137） | 「C2. 調整待審排休」：主管 `tab-review`→`inbox-filter-schedule`→員工卡（摘要 `N 月 · 3、10、17 日（共 3 天）`）→「⋯」→`調整日期`→modal（A1 沿用，標題 `調整排班` 可能因名詞統一變，D-5）→取消 17、新增 5／20→`保存調整 (4 天)`→卡摘要更新為 `3、5、10、20 日（共 4 天）`→API 驗證 | 卡片文字格式（D-6）；`/調整/` 按鈕要先開「⋯」選單（D-3）；`openScheduleReview` 輔助改為 `tab-review`＋`inbox-filter-schedule` |
| B18 | C3. 刪除未來月份已批准排休：確認視窗→卡片變「已取消」；API 狀態 CANCELLED（:170） | 「C3. 取消／刪除已批准排休」：主管 `tab-review`→`inbox-filter-schedule`→「已處理」→員工卡已批准→「⋯」內有 `調整日期` 與 `刪除`（或 `取消整月排休`，D-3）→`confirm-dialog`（文案含姓名與月份，D-5）→`confirm-ok`→卡「已取消」、無動作鈕→API CANCELLED | 要切「已處理」（D-16）；選單；確認文案（D-5）；已取消卡上沒有 ⋯ 選單或選單為空（D-3） |
| B19 | C4a. 主管取消員工「已批准、未結束」的請假→狀態 CANCELLED（:194） | 「C4a. 審核者取消已批准請假」：主管 `tab-review`→（請假或全部、已處理）→`leave-card` APPROVED→`leave-cancel-approved`（§4.5；在「⋯」或卡面，D-3）→`confirm-dialog`（寫明日期，D-5）→`confirm-ok`→API CANCELLED→該卡上 `leave-cancel-approved` count 0 | `tab-leave`→`tab-review`；`leave-cancel`→`leave-cancel-approved`（D-4）；確認文案；「已處理」篩選 |
| B20 | C4b. 申請人本人取消自己「已批准、未結束」的請假→狀態 CANCELLED（:214） | 「C4b. 本人取消已批准請假」：員工 `tab-mine`→`my-leave-row` APPROVED→列尾 `leave-cancel-approved`→`confirm-dialog`→`confirm-ok`→API CANCELLED→`leave-cancel-approved` count 0 | `leave-card`→`my-leave-row`；`leave-cancel`→`leave-cancel-approved`；條件「結束日已過不可自取」維持現況（§2.1） |
| B21 | C5. 月曆上／下個月：標題年月正確（含 12 月→隔年 1 月）；今日卡日期不變（:232） | 「C5. 班表月份切換」：主管 `tab-team`（月曆直接顯示，不需「查看完整月曆」）→標題年月逐月到 12 月→下個月＝隔年 1 月→上個月回 12 月、11 月 | 刪 `查看完整月曆` 點擊；標題元素、上／下個月按鈕字樣待確認（D-11）；`div.text-3xl.font-bold.text-blue-600` 今日數字斷言無落點（D-10），建議改為 §2.3 摘要行「今天：在職 N 人／休 M 人」的 testid 斷言（待命名） |
| B22 | C6. 過去月份已批准排休沒有刪除鈕（有調整鈕）；對照未來月份已批准有刪除鈕（:272） | 「C6. 過去月份已批准排休」：主管 `tab-review`→`inbox-filter-schedule`→「已處理」→過去月卡：已批准、「⋯」有 `調整日期`、無 `刪除`；未來月卡：「⋯」有 `刪除`（或 `取消整月排休`） | 卡片月份字樣不含年（D-6）；選單項定位（D-3）；「已處理」（D-16）；§2.2 明寫「過去月份的已批准排休不顯示」刪除，與現況一致 |

> B 表恰好 22 列。對應 `npx playwright test --list` 的案例數：leave-employee 3＋leave-mobile 1＋leave-schedule 3＋leave-supervisor 8＋leave-characterization 7＝22（以 `grep -cE "^\s*test\(" tests/*.spec.ts` 數得 3、1、3、8、7）。計畫書 §5／§6.17 說的「21」是把 C4a／C4b 算成一條，**以 22 為「案例數不減」的基準**（D-15）。

## C. A1 新增案例清單（建議）

編號 N1 起；括號內是計畫依據。這些是「新增」，不取代 B 表。

1. N1 預設分頁：審核者且有待審 → 登入後直接在 `tab-review`，`待我審核 (N)`（§2）。
2. N2 預設分頁：一般員工、與「審核者但 N=0」→ 在 `tab-mine`（§2）；另含「審核者只有自己的待審單」→ N=0 → `tab-mine`（§2.1）。
3. N3 資料晚到只切一次：用 `page.route` 延遲 `GET /api/leaves` 回應，登入後先在 `tab-mine`，資料到達且 N>0 → 自動切到 `tab-review` 一次（§2、現有兩個 ref 行為）。
4. N4 手動點過後不再切：同樣延遲，使用者先手動點 `tab-mine`（或 `tab-team`），資料晚到後不得自動切走；另驗：自動切過一次後，使用者切回 `tab-mine`，之後再有新待審也不再切。
5. N5 類型籤 `inbox-filter-all／leave／schedule`：三種篩選各自顯示的卡片數；選「請假」才有假別 select；ALL 範圍另有 `dept-select`（預設全部）與姓名搜尋（§2.2）。
6. N6 `待審｜已處理` 切換：預設待審；批准後的單進入已處理；已處理一次最多 30 筆、`載入更多`（§2.2）。（30 筆需 API 預灌資料。）
7. N7 主管審一張請假＋一張排休不切分頁（§6.2）：全程 `tab-review` 為選取狀態，只用 `inbox-filter-*` 與 `待審｜已處理` 處理，驗 URL／分頁未變。
8. N8 我的紀錄排序與「較早的紀錄」：請假用 `start_date`、排休用該月 1 日合排；未來與進行中在上（由近到遠），已過去收進「較早的紀錄」摺疊區；每列格式 `12/29（二）· 事假 · 1 天`、`1 月排休 · 5、12 日（共 2 天）`（§2.1）。摺疊區與列狀態籤的 testid 未定（D-12）。
9. N9 列尾動作對照（§2.1 動作表）：待審請假→`撤回`（`leave-withdraw`）；已批准請假→`取消這張假`（`leave-cancel-approved`，確認視窗寫明日期）；待審排休→`撤回`（`schedule-withdraw`）；已批准排休→無按鈕；已駁回排休→`修改後重送`（範圍見 D-21）。
10. N10 已批准排休無按鈕、只有小字「已批准的排休要調整請找主管」（§2.1，現況員工取消會 403）。
11. N11 結果提示「新結果」：員工有一張待審單，審核者批准後，員工重新進頁／切回前景，該 `my-leave-row` 出現「新結果」，`tab-mine` 出現小圓點；停留或離開分頁後消失（§2.1、§6b 停留 3 秒）。
12. N12 全新瀏覽器不冒提示：用 `newCtx`（空 localStorage）登入有多張歷史單的帳號 → 一個「新結果」標籤也沒有，也沒有小圓點（§2.1、§6.10）。
13. N13 換人登入互不影響：同一瀏覽器先後登入兩人，localStorage 鍵含使用者 id，甲看過的結果乙仍會看到（§2.1）。
14. N14 側欄數字與 `tab-review (N)` 相同：桌面側欄、手機選單（開漢堡）各讀一次；審完歸零（§3.4、§6.9，brief A1 範圍「側欄待審數字」）。
15. N15 審核者自己的待審單（請假與排休）只在 `tab-mine`（`my-leave-row`／`my-schedule-row`，含「需由上一層主管審核」）、不在其 `tab-review`；**老闆例外**：同時出現在 `tab-review`，兩處 testid 不同、`tab-review (N)` 不重複計數（§2.1 末點；B07 只涵蓋他人的單）。
16. N16 名詞統一：頁面不再出現「排假審核」「月度排班」「排假」「提交排班」等舊字樣；含「排休」「請假」；h1 與側欄仍是「假表管理」（§0 D2）。
17. N17 請假「行事曆」佔位已刪：頁面不含「行事曆」「開發中」（§0 現況補充）。
18. N18 同月多張排休單的摘要卡優先序：PENDING > APPROVED > 最新 REJECTED；CANCELLED 視同沒有（§2.1；摘要卡是否在 A1，見 D-2）。
19. N19 CONFLICT 舊單在「我的假」顯示「與其他假重疊，待主管決定」（§2.1）。
20. N20 分頁可及性：`role="tablist"`、三個分頁為 `role="tab"` 且 `aria-selected` 正確；鍵盤可操作（§2；aria 細節 D-14）。
21. N21 375px 三分頁籤列：無橫向捲動、各分頁籤可點（§6.3）；與 B12 合併或拆開皆可。
22. N22 部門班表分頁：員工可進入（`tab-team` 對所有人）；ALL 範圍的 `dept-select` 預設自己的部門、自己部門為空時預設清單第一個（§2.3）。

## D. 疑點清單（只列，不自行決定）

1. **D-1 批准／駁回後卡片去向（最大風險）。** 舊案例 B02、B03、B04、B06、B12、B15、B13（12a）都在動作後斷言「同一張卡」`data-status`／文字（APPROVED、REJECTED、已駁回、備註），現況篩選預設「全部」所以成立。§2.2 預設「待審」，計畫沒說動作後卡是留在原位還是消失。若消失：`toHaveAttribute` 會逾時、`leave-approve` count 0（V71）會空過。需裁決：卡片動作後留在畫面直到下次載入？或測試一律改成「切『已處理』再斷言」？
2. **D-2 提交排休的入口與摘要卡屬哪一期。** brief 把 `schedule-open` 列為 A2；但 A1 就沒有頁首「提交排班」鈕（頁首改版），員工要如何開現有 SubmitScheduleModal？§2.1 的「摘要兩張小卡」（`排 X 月的休`／`我要請假`）brief 的 A1 清單也沒明列。建議：A1 就上摘要卡，並先掛 `schedule-open` testid（modal 仍舊）。
3. **D-3 「⋯」選單與選單項沒有 testid，且「刪除」與「取消整月排休」是否同一個動作不明。** §2.2：選單含 `調整日期`、`取消這張假`／`取消整月排休`、`刪除`。現況 `handleDeleteSchedule` 對已批准排休就是改 CANCELLED（C3 的「刪除」確認）。舊案例 C2、C3、C4a、C6 用 `getByRole('button',{name:/調整|刪除/})`，選單收起時按鈕不存在。需要：選單 trigger testid、各項 testid（例如 `card-menu`、`menu-adjust`、`menu-delete`、`menu-cancel-approved`），以及已取消卡片的選單行為。
4. **D-4 §4.5 說 `leave-cancel` 「沒有任何 spec 用舊名」，不正確。** `leave-characterization.spec.ts:203,211,223,229` 共 4 處用 `leave-cancel`（C4a、C4b）。新對應：已批准→`leave-cancel-approved`；待審→`leave-withdraw`。審核者在收件匣取消已批准請假時用哪個（`leave-cancel-approved` 在卡面還是選單）也要定。
5. **D-5 名詞統一與確認／標題文案。** D2 說「排班／排假」改「排休」，但 brief 說 A1 modal 原樣沿用。受影響斷言：`確定要刪除 X 的`＋`排班嗎`（C183–184）、`調整排班`（C152）、`部門排班規則設定`（C104）、`確定要取消這個假期申請嗎？`（§2.1 要求改寫明日期）、`保存調整`、`提交排班`。需裁決：A1 是否同時改 modal 標題與確認字樣；若改，列出新字串，測試才能先寫。
6. **D-6 卡片欄位格式改變使年份與「休息天數／休息日期」斷言失效。** §2.2 排休卡摘要 `1 月 · 5、12、19 日（共 3 天）`（無年份）；舊斷言 `休息天數: 3 天`、`休息日期: 3, 10, 17`、`2026 年 1 月`（C147–148、C160–161、C293、C297）需改。C6 靠年月區分過去／未來月：新卡片無年份，建議以「所在區塊／已過去」另行區分，或在卡片 `data-` 屬性提供 `year-month`。
7. **D-7 狀態籤／衝突文案。** 舊：`待審核`、`有衝突`、`與本人另一張假單重疊`、`審核備註`；新：§4.4 寫「待審」、§2.2「有重疊」、§2.1「與其他假重疊，待主管決定」。哪些字樣是定案？建議測試改斷言 `data-status`，字樣只留少數。
8. **D-8 `data-schedule-id`／`data-status` 在 `schedule-card` 上現況不存在。** §4.5 補充說「都保留」，但 `views/ScheduleListView.tsx:130` 的 `schedule-card` 只有 `data-testid`（`leave-card` 才有 `data-leave-id`、`data-status`）。實為新增。排休案例目前靠 `.filter({hasText: 姓名})`，在 `my-schedule-row`（不顯示姓名，§2.1）會失效；需要 `data-schedule-id`。
9. **D-9 12b「自己的假表要顯示自己的名字，不是未知用戶」沒有落點。** 這是 ac054dc 的回歸保護：員工拿不到使用者名單時，自己的卡名字不可顯示「未知用戶」。`my-schedule-row` 格式（§2.1）沒有姓名。選項：在 `tab-team` 的休假名單裡驗證自己的名字；或明定「我的紀錄」列不顯示姓名而放棄此斷言（需 canris 同意，因為會少一個回歸保護）。
10. **D-10 今日卡去留。** §2.3 以一行摘要「今天：在職 N 人／休 M 人」取代 400px 今日卡；A1 是否已換？C5 的 `div.text-3xl.font-bold.text-blue-600` 今日日數斷言、12b 的 `人力不足警告` 負向斷言、`roster-unknown` 掛載位置都取決於此。若 A1 換了摘要行，需為其命名 testid（計畫 §4.5 列了 `staffing-hint` 但用途是人力提示，非今日摘要）。
11. **D-11 部門班表的月份標題與切換按鈕。** C5 靠 `h2` 文字 `N 年 M 月` 與 `/上個月/`、`/下個月/` 名稱；§2.3 只說「保留上／下個月切換（同現況）」。需確認標題元素與字樣，建議給 testid（`team-month-title`、`team-prev`、`team-next`）。手機現況只剩 ←→ 沒有文字，名稱比對本就不通。
12. **D-12 字樣／testid 未定的集合。** ①規則一行小字：`部門規則：`、`每月最多 N 天休息`、`最少 N 人在職`（C1 全靠字樣）與「修改規則」鈕（取代頁首 `規則設定`）；②A2 請假面板的「自訂」按鈕、唯讀天數欄（§4.5 說要改 testid 卻沒命名）、結束日 `min` 屬性是否保留；③「較早的紀錄」摺疊區、「新結果」籤、小圓點、`我的紀錄` 狀態籤的 testid。建議在 A1 實作前由主對話一次定名。
13. **D-13 側欄數字籤會讓 `openLeaves` 失效。** `helpers.ts:243` 用 `getByRole('button',{name:'假表管理',exact:true})`；A1 的側欄數字（§3.4，brief A1 範圍）若把數字放進按鈕文字，可及名稱變成「假表管理 1」，`exact:true` 失敗；所有有待審的審核者案例（約一半）都會死在入口。需 `aria-label="假表管理"` 或專屬 testid（`App.tsx:1520` 目前只有聊天有數字特例）。
14. **D-14 分頁的選取狀態屬性未定。** 舊案例靠「申請鈕可見」判斷落在哪個分頁（V38、V67）；新版要判斷預設分頁（§2、§6）需要 `role="tab"` ＋ `aria-selected` 或 `data-active`，計畫只說 `role="tablist"`。
15. **D-15 案例數基準。** 計畫 §5、§6.17 寫「21 條」；實際 22 條（C4a、C4b 分開）。「案例數不減」請以 22 為準（B 表 22 列）。
16. **D-16 「已處理」的定義。** 是否含 APPROVED、REJECTED、CANCELLED 三者？CONFLICT 屬待審還是處理中？已批准的請假被取消後（CANCELLED）還在不在清單？C3、C6、C4a 都要在「已處理」找卡。
17. **D-17 案例 8 的基準狀態。** `tests/e2e-leave/README.md` 寫「案例 8 目前會失敗，因 websocketClient 未送 AUTH」，但 `utils/websocketClient.ts:28` 現已送 AUTH，README 可能過期。我沒有執行測試（brief 禁止），請在動工前跑一次舊 22 條確認基準是否全綠。
18. **D-18 待審 N 的組成。** 現況 `pendingLeaveCount` 把 CONFLICT 算進去（`LeaveManagementView.tsx:47`）；§3.4 說 `pendingScheduleCount` 只算我能審的。新 N 是否＝（PENDING＋CONFLICT 請假）＋（PENDING 排休），且排除自己的單、老闆例外？B04 `待我審核 (2)` 的預期取決於此。
19. **D-19 假別徽章的比對方式。** V150 `c.getByText('特休',{exact:true})`；§2.2 第二行把假別併在 `12/29（二）· 事假 · 1 天` 字串內，`exact` 比對會失敗。建議假別獨立 `<span>`，或測試改 `toContainText`。
20. **D-20 §4.5 說分頁 testid「e2e 經 helpers.ts 一處改」與現況不符。** 現況 `tab-leave`（19 處）、`tab-schedule`（10 處）、`schedule-review-open`（8 處）共 37 個呼叫點都散在 spec 裡，不是經 helpers。A1 需新增 `gotoTab` 之類的包裝並改掉這些點，否則改動分散。
21. **D-21 排休「修改」「修改後重送」屬哪一期。** §2.1 列為列尾動作並要求「撤回舊單→送新單」的兩步與 409／404 競態處理（§6.10b）；但它需要帶入原日子的選日面板（DayPickerSheet 是 A2），A1 modal 原樣沿用時如何帶入？brief 的 A1 清單只列「撤回／取消這張假」。建議 A1 只做撤回，修改／重送放 A2。
22. **D-22（次要）員工 `tab-team` 在 A1 的內容。** 員工在 A1 沒有 team-month 端點（B 期），§2.3 說沿用現有資料並顯示 `roster-unknown`；但「員工看到同部門同事姓名與休假日」（D1）要 B 期才有。A1 的 `tab-team` 員工視角是否仍等同現有「月曆查看」？（影響 B14、C5 在員工視角的預期。）


## E. 主對話裁決（12/7，對應 D-1～D-22；實作照此）

| 疑點 | 裁決 |
|---|---|
| D-1 | **動作後卡片留在原位**並顯示新狀態，直到使用者切換「待審｜已處理」、切類型籤、換分頁或重新載入才離開「待審」清單。做法：收件匣記一組「本次檢視中剛處理過的 id」，待審清單＝待審單 ∪ 這組 id；`tab-review (N)` 與側欄數字仍立即減少。舊案例動作後的斷言因此照舊成立。 |
| D-2 | A1 就做 §2.1 的兩張摘要卡，掛 `schedule-open` 與 `leave-apply-open`，按下去開**現有** modal。 |
| D-3 | 選單 trigger＝`card-menu`；選單項：`menu-adjust`（調整日期）、`leave-cancel-approved`（取消這張假）、`menu-delete-schedule`（沿用現有 `handleDeleteSchedule` 與其顯示條件；已批准時文字為「取消整月排休」，其餘狀態文字為「刪除」）。沒有任何可用選項時不顯示 `card-menu`（已取消的卡沒有選單）。 |
| D-4 | 計畫 §4.5 該句有誤，以本表為準：待審→`leave-withdraw`；已批准→`leave-cancel-approved`（我的紀錄在列尾、收件匣在選單內，同一個 testid）。 |
| D-5 | 名詞 A1 一次改完（modal 結構不動，只改字）：`提交排班`→`提交排休`、`調整排班`→`調整排休`、`部門排班規則設定`→`部門排休規則設定`、`保存調整` 不變；確認文案：排休「確定要取消 {姓名} 的 {M} 月排休嗎？」（非已批准的刪除：「確定要刪除 {姓名} 的 {M} 月排休申請嗎？」）、請假「確定要取消 {M/D}–{M/D} 的假嗎？」（單日只寫一個日期）。 |
| D-6 | 卡片與列的文字照計畫格式；年份只在「不是今年」時顯示（`2027 年 1 月`）。`schedule-card` 與 `my-schedule-row` 加 `data-year-month="YYYY-MM"`，測試用它區分月份。 |
| D-7 | 狀態籤定案：`待審`、`已批准`、`已駁回`、`已取消`、`有重疊`；籤的 testid＝`status-chip`。`審核備註`、`與本人另一張假單重疊` 字樣保留現況。測試以 `data-status` 為主，字樣斷言只留必要的。 |
| D-8 | `schedule-card`、`my-schedule-row` 新增 `data-schedule-id`、`data-status`。 |
| D-9 | 保留回歸保護：12b 改為斷言員工在 `tab-mine` 與 `tab-team` 整頁都不出現「未知用戶」。 |
| D-10 | A1 就把今日卡換成一行摘要，testid＝`team-today-summary`（名單拿不到時不顯示人數，改顯示 `roster-unknown`，且不得出現人力不足警示）。C5 改為斷言切月份後這一行不變。 |
| D-11 | `team-month-title`、`team-prev`、`team-next`；兩顆按鈕 `aria-label` 分別為「上個月」「下個月」（手機只顯示箭頭圖示也有名稱）。 |
| D-12 | A1 定名：規則小字 `team-rules-line`、修改規則鈕 `rules-open`、較早的紀錄摺疊鈕 `earlier-records`、新結果籤 `result-new`、分頁小圓點 `tab-mine-dot`。A2 的面板 testid 到 A2 再定。 |
| D-13 | 側欄與手機選單的假表按鈕加 `data-testid="nav-leaves"`，數字籤 testid＝`nav-leaves-badge`；可及名稱為「假表管理」或「假表管理，N 筆待審」。`openLeaves` 改用 `nav-leaves`。 |
| D-14 | 分頁為 `role="tab"`＋`aria-selected`，外層 `role="tablist"`，內容區 `role="tabpanel"`。 |
| D-15 | 基準為 **22 條**。 |
| D-16 | 待審＝PENDING＋CONFLICT；已處理＝APPROVED＋REJECTED＋CANCELLED。 |
| D-17 | 舊 22 條今天（12/7）在分支 `a159b45` 連跑三次全綠，案例 8 是綠的；README 該句過期，A1 一併更正。 |
| D-18 | N＝我**能審**的（PENDING＋CONFLICT 請假）＋（PENDING 排休），用現有 `canReview` 判斷（自己的單不計，老闆例外）。 |
| D-19 | 假別放獨立 `<span data-testid="leave-type">`。 |
| D-20 | helpers 新增 `gotoTab(page, 'mine'|'review'|'team')` 與 `myLeaveRow`／`myScheduleRow`，spec 內的分頁點擊一律改走它。 |
| D-21 | A1 只做「撤回」。排休的「修改」「修改後重送」移到 A2（要等選日面板）。A1 被駁回的排休可直接用 `schedule-open` 重新送一張（現有行為）。 |
| D-22 | 是。A1 的 `tab-team` 沿用現有月曆資料；員工視角與現況相同（看得到本部門已批准排休、名單未知時顯示 `roster-unknown`）。 |

## 涵蓋檢查

**選擇器呼叫總數**（`tests/e2e-leave/tests/*.ts`，含 helpers.ts、fixtures.ts；fixtures.ts 為 0）：

- 選擇器呼叫 pattern：`getByTestId\(|getByRole\(|getByText\(|getByPlaceholder\(|\.locator\(`
  - `grep -oE "<pattern>" tests/*.ts | wc -l` ＝ **163**（每次出現計一次，同一行多個計多次）。
- 文字／屬性斷言 pattern：`toContainText\(|toHaveText\(|toHaveAttribute\(|toHaveValue\(|selectOption\(`
  - `grep -oE "<pattern>" tests/*.ts | wc -l` ＝ **74**。
- 含上述任一 pattern 的行數：`grep -cE "<兩個 pattern 以 | 合併>" tests/*.ts` ＝ helpers 8＋employee 27＋mobile 5＋schedule 41＋supervisor 65＋characterization 75＝**221 行**（fixtures 0）。
- 選擇器呼叫的「種類」（去重，依呼叫名＋第一個引數＋同呼叫的 `{name…}` 選項字串）：**60 種**（getByTestId 20、getByRole 20、locator 10、getByText 8、getByPlaceholder 2）。

**A 表涵蓋**：A 表共 **87 列**（編號 A01–A87，不含補充的 7 列輔助函式）。每列以「檔:行」宣告所涵蓋的行；用腳本（暫存、未入 repo）對 221 行逐行比對，結果：**未被任何 A 列涵蓋的行 ＝ 0**，被涵蓋的行 ＝ 221 ＝ 163 個選擇器呼叫＋74 個斷言呼叫（同一行有多個呼叫者以行為單位計入，故兩邊總數相同）。同一行被多列涵蓋的情形存在（例如同一行同時含 testid 與文案斷言），這是刻意的。

涵蓋的限度：這是「每個呼叫點都有列」的涵蓋，不是「每種呼叫都有獨立的一列」；60 種之中，同一 testid 在不同情境（員工／審核者）落到不同新版，所以拆成多列（例如 `tab-leave` 拆成 A10–A14 共 5 列、`leave-card` 拆成 2 列）。其他沒有進 A 表的東西：`page.evaluate`、`fetch`（API 輔助）、`page.reload`、`waitForResponse` 等非選擇器動作——只在輔助函式列提及。

## F. A2 選擇器對照（五個面板改成 BottomSheet 之後）

A2 把五個 modal 換成 `parts/BottomSheet`（`role="dialog"`＋`aria-modal`）。**案例數不減**：下列每條現有案例原地改選擇器，另加新案例（見 F3）。

### F1. 會失效的選擇器 → 新對應

| # | 現有寫法（檔:行，A2 前） | 為何失效 | A2 後 |
|---|---|---|---|
| F01 | `ep.getByRole('dialog')` 用在排休面板（leave-schedule 12a、characterization C4a/C4b、a1 N16） | **沒失效**：BottomSheet 仍是 `role="dialog"`。但面板多了標題與按鈕，`dlg` 下的名稱比對要改 | 仍可用 `getByRole('dialog')` 當容器；排休面板另有 `schedule-sheet`、請假 `leave-apply-sheet`、規則 `rules-sheet`，駁回維持 `reject-modal` |
| F02 | `dlg.getByRole('button', { name: '3', exact: true })`（12a、C4a/C4b 點日期） | 日期格改成 `day-<n>`，已請假的格子名稱會多「已請假」，名稱比對不穩 | `dlg.getByTestId('day-3').click()`；選取狀態用 `aria-pressed` |
| F03 | `/提交排休 \(3\/8 天\)/`（12a）、`/保存調整 \(4 天\)/`（C4a/C4b） | 按鈕文字固定成 `送出`；已選數搬到固定列 | 按鈕 `schedule-submit`；數字用 `schedule-picked-count` 斷言 `已選 3／上限 8 天` |
| F04 | `input[type="date"]` 的 `nth(0)`／`nth(1)`（employee 8、9） | 日期欄只在選了「自訂」後才出現；預設是今天／明天快捷 | 先點 `leave-date-custom`；開始 `leave-start`、結束 `leave-end`（仍是原生日期欄，`min` 屬性維持：開始＝今天、結束＝開始日） |
| F05 | `input[type="number"][readonly]` toHaveValue('3')（employee 9） | 改成有 testid 的唯讀欄 | `leave-days`（仍是唯讀 `input type=number`，值為天數） |
| F06 | 申請假別 `select`（目前沒有 spec 直接選它；supervisor 5 的 `select` 是收件匣假別篩選，**不受影響**） | 申請面板假別改成三顆按鈕＋其他下拉 | `leave-type-ANNUAL`／`leave-type-SICK`／`leave-type-PERSONAL`（`aria-pressed`）；其他假別用 `leave-type-other`（`select`，`selectOption`） |
| F07 | `page.getByText(/你在這段期間已有假單/)`（employee 9，Toast） | 同一句話現在同時出現在 Toast 與面板內錯誤區，`getByText` 會 strict-mode 多筆 | 斷言 `sheet-error`（`role="alert"`）含該句；Toast 仍保留但不再用文字定位 |
| F08 | `dlg.locator('input[type="number"]')` 三個數字欄與 `保存規則`（C3 規則面板） | **沒失效**（欄位與按鈕文字不動），只是容器換成 BottomSheet | 不改；若日後要加 testid 另議 |
| F09 | `expect(dlg).toHaveCount(0)`（面板關閉） | 沒失效 | 不改 |
| F10 | 標題文字 `toContainText('調整排休')`／`部門排休規則設定`（C4a、C3） | 沒失效（標題文案保留） | 不改 |
| F11 | `page.keyboard.press('Escape')` 收面板（a1 N16） | BottomSheet 自己處理 Esc（原本是 LeavePage 的全域監聽，已移除） | 不改，行為相同 |
| F12 | `reject-modal`、`reject-notes`、`reject-confirm`（supervisor 3、schedule 12c） | 沒失效 | 不改（`reject-modal` 掛在 BottomSheet 的 dialog 元素上） |
| F13 | 申請送出 `leave-apply-submit`、`leave-apply-open`、`schedule-open` | 沒失效 | 不改 |
| F14 | 「選到哪個月」文字（目前沒有 spec 斷言） | 月份切換鈕改成 `schedule-month-prev`／`schedule-month-next`（`aria-label` 上個月／下個月），超出範圍時 disabled，不再跳 toast | 新案例才用 |

### F2. 新增的 testid（A2）

`day-<n>`、`schedule-submit`、`schedule-picked-count`、`schedule-month-prev`／`schedule-month-next`、`leave-type-ANNUAL`／`-SICK`／`-PERSONAL`／`leave-type-other`、`leave-date-today`／`-tomorrow`／`-custom`、`leave-start`／`leave-end`、`leave-days`、`sheet-error`、`schedule-edit`（待審排休「修改」）、`schedule-resubmit`（已駁回「修改後重送」）、`sheet-close`。另加：`schedule-sheet`、`leave-apply-sheet`、`rules-sheet`、`leave-schedule-hint`（請假面板的本人排休提示）、`day-removed-notice`（帶入時自動剔除已請假日的說明）、`mini-calendar`（≥640px 排休卡的純顯示迷你月曆條）。

### F3. A2 新案例

N23 明天＋特休三次點擊送出；N24 自訂日期結束日自動帶入；N25 選日面板已請假日不可選；N26 待審排休「修改」成功（舊單撤回、新單送出）；N27 「修改」時舊單已被主管批准 → 顯示訊息、不送新單、不留半套；N28 「修改後重送」帶入原日子（並剔除已請假日）；N29 重送新單失敗（POST 回 500）→ 面板不關、日子保留、再按一次成功；N30 BottomSheet Esc 關閉與焦點回復、點背景關閉；N31 375px 面板按鈕不被底部導覽遮住、主要按鈕 ≥44px、無橫向捲動；N32 收件匣 DEPT 範圍不重複顯示分組標題、排休卡 ≥640px 才有迷你月曆條。

### F4. 與計畫不同的備註

- 「修改」撤回舊單時，後端對「已被主管批准」的單回 **403**（本人不是審核者，`schedules.js` 的 DELETE 把 400 轉成 403），不是計畫寫的 409／404。前端把 400／403／404／409 一律當成「剛被處理」。
- 面板不顯示「剩 N／已滿」（B 期）；`schedule-picked-count` 只顯示 `已選 K／上限 M 天`。

## G. 已知限制

- M6（不修）：老闆修改自己的待審排休時，若同一時間被別人批准，「修改」的撤回舊單那一步會被後端以 403／409 拒絕，面板顯示「這張單剛被主管處理了」；老闆本人可審自己的單，這個競態與一般員工相同處理，沒有另外的補救流程。

## H. 12/7 加做 A–D

### H1. 新增的 testid

- A 排休推播：沿用既有 `tab-review`、`nav-leaves-badge`、`my-schedule-row`（`data-status`），不新增 testid。

### H2. 新案例

- `leave-ws.spec.ts`：ws1 員工送排休→審核者不重新整理、8 秒內待審數變 1；ws2 審核者批准→員工停在「我的假」、8 秒內該列變 APPROVED；ws3 員工撤回→審核者待審數歸零。等待上限遠小於 60 秒輪詢，證明是推播。

### H3. C 改期重送

- 新 testid：`leave-resubmit`（我的假，已駁回請假列的「改期重送」鈕；CANCELLED／CONFLICT／待審／已批准列沒有）、`leave-resubmit-notice`（請假面板頂端的「上次被駁回：…」提示）。
- `leave-resubmit.spec.ts`：rs1 駁回→面板帶入假別／原因／駁回原因／原日期→改期送出→新列 PENDING、舊列仍 REJECTED；rs2 原開始日已過→日期為空、送出鈕停用；rs3 待審與已批准列沒有此鈕。

### H4. B 批准後人力

- 新 testid：`staffing-hint`（待審的請假卡與排休卡，日期行下一行；`data-state` 為 `ok`／`short`／`unmeasurable`／`unknown`；已處理的卡與已處理檢視沒有）。
- 拿不到 `/api/users` 的審核者（只有 APPROVE_LEAVES 權限的一般員工）一律 `unknown`。
- `leave-staffing.spec.ts`：st1 2 人部門→unmeasurable、批准鈕仍可點（排休卡同）；st2 5 人部門最少 4→同日已有人批准為 short（文字含日期與「只剩 3 人（需 4 人）」）、其他日子為 ok、批准後提示消失；st3 APPROVE_LEAVES 員工→unknown。

### H5. D 批次批准

- 新 testid：`batch-approve`（待審檢視工具列一顆，文字「批准人力足夠的 N 張」，N=0 不顯示；只算目前篩選下看得到的單）。確認視窗沿用 `confirm-dialog`／`confirm-ok`。
- 批次進行中（`batchBusy`）鎖住批次鈕與所有單張批准／駁回鈕；進行中收到的排休推播延到批次結束後再重抓。
- 後端對「已非待審」的請假批准回 **400**（「無法再次操作」），不是 409；批次把 409／404／這個 400 都算「略過」，其他錯誤（網路、403、500）立即停止。
- `leave-batch.spec.ts`：bt1 三張其中一張人力不足→鈕顯示 2→視窗只列兩人→兩張 APPROVED、一張 PENDING；bt2 對話框開著時另一人先批准一張→略過 1、不報錯；bt3 其中一張回 500→前面已批准、該張與後面未處理、總結寫明；bt4 拿不到名單的審核者→沒有批次鈕。

### H6. 終審修正

- 規則載入有上限（`leaveModel.ts` 的 `pickRuleDeptsToLoad`／`loadRulesLimited`）：同時最多 2 個請求、每次進頁最多 15 個部門（待審單由舊到新第一次出現的部門），超過的部門 `staffing-hint` 維持 `unknown`、不納入批次；任何一次失敗（含 429）停止後續佇列。`leave-rules-cap.spec.ts`：老闆進待我審核，`/api/schedules/rules/` 請求 ≤ 20 次（含班表分頁自己約 4 次）、沒有 429。
- 批次的「略過」現在也涵蓋排休已非待審的 400（「只能審核待審的排班」）；確認按下後會再重抓重算一次，被剔除的算進「略過」，總結文案為「略過 N 張（已被處理或人力已變）」。新案例 `leave-batch.spec.ts` bt5（排休版）。
- `LEAVE_*` 推播的重抓加 500ms 尾端去抖（本人動作後的直接重抓不經去抖）。

## 出勤（attendance-upgrade 第 8、9 步新增；全部 `att-` 前綴）

依據：`docs/superpowers/plans/2026-12-07-attendance-upgrade.md` 4.7、4.9；後端 API 見 `2026-12-07-attendance-api.md`。這一段只列 testid 與行為，e2e 案例下一輪（commit 10）才寫。

共用：底部面板沿用假表的 `BottomSheet`，所以面板開著時 `sheet-backdrop`、`sheet-close` 這兩個 testid 與假表相同；每個出勤面板另有自己的 `data-testid`（dialog 本體）。確認視窗沿用 `confirm-dialog`／`confirm-ok`。一般提示用 toast（沒有 testid），錯誤一律在元件／面板內（`role="alert"`）。

### 員工打卡小工具（`components/AttendanceWidget.tsx`，儀表板）

| testid | 說明 |
|---|---|
| `att-widget` | 外框；`data-state` ＝ `idle`（沒有紀錄）／`working`（上班中）／`done`（已下班）／`pending`（待補登） |
| `att-widget-loading` | 載入骨架 |
| `att-widget-status` | 狀態籤文字（上班中…／已下班，本班 X 小時 Y 分／待補登…） |
| `att-widget-times` | 底部「上班 HH:mm　下班 HH:mm」 |
| `att-clock-in-btn` | 上班打卡（沒在上班時才有；已有紀錄時文字為「再次上班」） |
| `att-clock-out-btn` | 下班簽退（上班中才有） |
| `att-forgot-prev-link` | 「上一班忘了打下班？」（上班中才有，永遠在下班鈕下方）；點了出 `confirm-dialog`，確認後送 `forgotPrevious:true` |
| `att-widget-notice` | 一般提示（`role="status"`）：「你已在 HH:mm 上班」「你已在 HH:mm 下班」「打卡狀態剛剛已經變更…」 |
| `att-widget-error` | 打卡失敗的原因（`role="alert"`，顯示後端 `error`） |
| `att-widget-load-error` | 取不到狀態時的警示＋「重新載入」 |
| `att-widget-permission-guide` | 位置權限被封鎖時的說明（不擋打卡） |

行為：按下後先送出、成功立刻切換（toast「已上班打卡 HH:mm」「已下班，本班 X 小時 Y 分」），位置在背景用 `PATCH /:id/location` 補；連點由 ref 同步鎖擋；頁面回到前景（`visibilitychange`／`focus`）重抓 `/status`。

### 後台出勤（`components/DepartmentDataView.tsx` 的「出勤打卡」分頁）

頁面層（只在出勤分頁掛 testid）：`att-tab`（分頁鈕）、`att-manual-open`（補登整天紀錄）、`att-export`（匯出 Excel；只匯出「紀錄明細」，UX 優化後只在紀錄明細顯示）、`att-date-from`／`att-date-to`（日期範圍，只在「紀錄明細」顯示）、`att-dept-filter`（部門，BOSS／MANAGER 才有）。

| testid | 說明 |
|---|---|
| `att-subtab-today`／`att-subtab-detail` | 子分頁（`role="tab"`，`aria-selected`）；EMPLOYEE 沒有子分頁列、只有明細 |

今日總覽（預設子分頁）：

| testid | 說明 |
|---|---|
| `att-board` | 今日總覽容器 |
| `att-today-title` | 「今天 12/07（一）」 |
| `att-today-refresh` | 重新整理 |
| `att-shift-btn` | 上班時間設定（只有 BOSS／MANAGER） |
| `att-count-overdue`／`late`／`working`／`done`／`missing`／`leave` | 計數卡（`aria-pressed`；點了篩選名單，再點取消）；數字在 `att-count-<key>-value`。沒到＝`overdue`、休假＝休假＋排休。**待補登卡的數字是近 30 天筆數（橫幅）**，名單只篩今天的待補登 |
| `att-filter-note`／`att-filter-clear` | 篩選提示與「顯示全部」 |
| `att-fix-banner`／`att-fix-banner-title` | 待補登橫幅（近 30 天，有才顯示）；標題文字「有 N 筆忘記簽退待補登」 |
| `att-fix-<recordId>` | 橫幅裡的一筆 |
| `att-resolve-btn-<recordId>` | 橫幅（與紀錄明細的待補登列）上的「補登下班」 |
| `att-fix-more` | 橫幅超過 5 筆時的展開／收合 |
| `att-roster` | 名單（非休假）；`att-leave-toggle`（休假／排休折疊鈕，`aria-expanded`）、`att-leave-list`（展開後的名單） |
| `att-row-<userId>` | 名單一列；`data-state`＝後端 state（`WORKING`／`DONE`／`MISSING`／`ON_LEAVE`／`OFF_DUTY`／`NOT_YET`）、`data-group`＝`overdue`／`missing`／`late`／`notyet`／`working`／`done`／`leave` |
| `att-state-<userId>` | 狀態籤文字：沒到／待補登／尚未打卡／還沒到上班時間／上班中／已下班／休假／排休 |
| `att-late-<userId>` | 遲到籤「遲到 N 分」（只有後端判 late===true 才有） |
| `att-half-<userId>`／`att-prevday-<userId>`／`att-leave-type-<userId>` | 半天假籤／跨日班籤／假別文字 |
| `att-first-in-<userId>` | 第一次打卡 HH:mm（沒有顯示「—」） |
| `att-row-resolve-<userId>` | 名單列上的「補登下班」（只有今天待補登的人） |
| `att-today-loading`／`att-today-empty`／`att-today-filter-empty`／`att-today-error`＋`att-today-retry`／`att-today-stale-error` | 載入骨架／沒有人／篩選後沒有人／載入失敗＋重試／更新失敗（保留舊資料） |

補登下班面板（`att-resolve-sheet`）：`att-resolve-user`／`att-resolve-date`／`att-resolve-in`（唯讀）、`att-resolve-out-time`（**預設空白**）、`att-resolve-next-day`（下班在隔天）、`att-resolve-reason`、`att-resolve-preview`（`data-kind`＝`empty`／`ok`／`invalid`；文字「本班 X 小時 Y 分」）、`att-resolve-out-error`／`att-resolve-reason-error`（欄位錯誤）、`att-resolve-error`（後端回的錯誤，例如「下班要晚於上班（跨日請勾「隔天」）」「這筆已被處理，請重新整理」）、`att-resolve-submit`、`att-resolve-cancel`。

上班時間設定面板（`att-shift-sheet`）：`att-shift-hint`（含「跨午夜的夜班部門請不要設定」）、`att-shift-loading`、`att-shift-load-error`、`att-shift-empty`、`att-shift-row-<deptId>`、`att-shift-start-<deptId>`、`att-shift-grace-<deptId>`（沒填上班時間就停用）、`att-shift-error-<deptId>`（該部門的錯誤）、`att-shift-error`（整體錯誤）、`att-shift-save`、`att-shift-cancel`。

紀錄明細：

| testid | 說明 |
|---|---|
| `att-detail` | 容器；`att-detail-user`（員工下拉，只列有紀錄的人）、`att-filter-problem`（只看有問題的：待補登、遲到、工時不符、時間異常） |
| `att-sum-days`／`total`／`avg`／`pending`／`manual`／`late` | 統計卡（數字在 `att-sum-<id>-value`）：出勤天數／總工時／平均工時／待補登 N 筆／補登 N 筆／遲到 N 次。**已沒有「線上打卡／離線打卡」** |
| `att-day-list` | 一人一天列表 |
| `att-day-row-<userId>-<date>` | 一列；`data-pending`＝`1`／`0`。date 是 `YYYY-MM-DD` |
| `att-day-toggle-<userId>-<date>` | 展開／收合（`aria-expanded`） |
| `att-day-state-…`／`att-day-late-…`／`att-day-manual-…`／`att-day-mismatch-…`／`att-day-timeerror-…` | 狀態籤（待補登／上班中／已下班）／遲到籤／補登籤／「工時與時間不符」籤／「時間異常」籤（後綴同 `<userId>-<date>`） |
| `att-day-in-…`／`att-day-out-…`／`att-day-minutes-…` | 上班 HH:mm／下班（HH:mm、「待補登」、「未簽退」）／工時（`9h 12m`） |
| `att-day-shifts-<userId>-<date>` | 展開後的各筆清單；每筆 `att-day-shift-<recordId>`、地圖連結 `att-day-shift-map-<recordId>`（有座標才有）、該筆的「補登下班」`att-day-shift-resolve-<recordId>`、`att-edit-btn-<recordId>`（編輯，只有 BOSS）、`att-delete-btn-<recordId>`（刪除，BOSS／MANAGER／SUPERVISOR；刪除前出 `confirm-dialog`） |
| `att-detail-more` | 超過 100 列時「顯示更多」 |
| `att-detail-loading`／`att-detail-empty`／`att-detail-filter-empty`／`att-detail-load-error`＋`att-detail-retry`／`att-detail-stale-error`／`att-detail-range-error`／`att-detail-action-error` | 載入骨架／沒有紀錄／篩選後沒有／載入失敗＋重試／更新失敗／日期範圍錯誤（>93 天等；不發請求）／刪除失敗 |

編輯面板（`att-edit-sheet`，BOSS）：`att-edit-date`（唯讀；日期不能改）、`att-edit-in`、`att-edit-out`（**待補登的紀錄一律空白**）、`att-edit-out-date`（填了下班時間才出現）、`att-edit-note`、`att-edit-pending-hint`（待補登紀錄的說明）、`att-edit-ignored`（後端回 `clockOutIgnored` 時顯示「下班時間沒有被儲存，請用「補登下班」」，面板不自動關）、`att-edit-error`、`att-edit-submit`、`att-edit-cancel`。

整天補登（`ManualAttendanceModal`，用於整天沒打卡的新增）：`att-manual-modal`、`att-manual-close`、`att-manual-user`、`att-manual-date`、`att-manual-in`／`att-manual-out`（**預設空白、必填**；該員工當天已有未簽退或待補登的那筆時，上班欄自動帶入並停用）、`att-manual-reason`、`att-manual-error`（面板內錯誤）、`att-manual-submit`、`att-manual-cancel`。

### 舊測試是否受影響
（出勤 e2e 為第 10 步新增，見上節。）既有假表 e2e 不碰出勤。`上班打卡`／`下班簽退` 的文字還在，但按鈕多了圖示（lucide，不是 emoji）；舊的「再次上班」文字仍保留給已有紀錄的人。

### 出勤 e2e（`tests/attendance-*.spec.ts`；原 21 個＋UX 優化核心層 `attendance-ux` 12 個＋`attendance-widget-ux` 7 個）
- `attendance-widget`（A1–A7）：員工打卡小工具（連點、第二台裝置提示、下班時數、忘了打下班確認、跨午夜、待補登）。
- `attendance-board`（B1–B4）：今日總覽計數卡與名單、上班時間設定、員工看不到總覽。
- `attendance-resolve`（R1–R4）：待補登橫幅→補登下班面板、隔天跨日、主管權限邊界、補登打卡面板。
- `attendance-detail`（D1–D3）：紀錄明細一人一天一列、展開、篩選、匯出（攔截 `window.XLSX`）、老闆編輯待補登。
- `attendance-mobile`（M1–M3）：390px 手機版（無水平捲動、按鈕高度至少 44px）。

技巧與慣例：
- 遲到／沒到隨「現在幾點」變，所以上班時間規則用 `00:00`（寬限 0：今天打卡的一律遲到、沒打卡的一律沒到）與 `23:59`（一律還沒到上班時間）兩個極端值，測試不受執行時間影響。
- API 無法指定過去的打卡時間，所以 `insertAttendance()`（helpers.ts）直接寫測試資料庫 `attendance` 表（id 為 `att-e2e-…`）；`attendanceOf(user)` 直接讀回。這兩個函式只動 `C:/tmp/taskflow-test-data`。
- 後端刻意拒絕的請求（400／403）會在 console 留錯誤，這類測試要用 `guard.expectError(...)` 白名單。
- 手機進後台用底部導覽「📥 數據」（`openDataCenter(page, true)`）；桌機用側欄「部門數據中心」。
- 出勤部門數據頁手機寬度下，打卡小工具會移到儀表板最上方（寬螢幕在右欄）。

### 終審修正輪 e2e（`attendance-fixes.spec.ts`，F1–F5）
- F1 已刪除使用者（`deleteUserRowOnly()` 只刪 users 那一列，模擬 BOSS 強制刪除）；F2 匯出混合日；F3 連點確認框（用 `page.evaluate` 同一瞬間點兩下）；F4 補登視窗換日期／換員工清空；F5 主管看不到同部門其他主管的補登／刪除鈕（需要後端有 `canManage` 欄位，後端改完要重啟才會綠）。

### UX 優化（核心層）新增與改變的 testid／行為（`attendance-ux.spec.ts` U1–U9 後台、`attendance-widget-ux.spec.ts` W1–W7 員工小工具）

員工小工具：
- `att-widget-clock`：現在時間，24 小時制 `HH:mm:ss`。
- `att-widget-status`：狀態區（大區塊）。上班中＝「上班中」「已上班 HH:mm」「已上班 X 小時 Y 分」（**不再有「本次已上 07:01」**）；已下班＝「已下班，本班 X 小時 Y 分」。
- `att-widget-retry`：網路斷線後的「再試一次」（只在 `att-widget-error` 裡、同一列、高度至少 44px）；網路錯誤的訊息固定為「網路不穩，這次可能沒有打成功。請先不要重複按，畫面會自動確認。」，隨後自動重抓狀態，其實已成功就清掉錯誤並在 `att-widget-notice` 顯示「已確認：你已在 HH:mm 上班／下班…」。
- `att-widget-permission-guide`：改成**預設收合**（`<details>`，在打卡鈕下方），`att-widget-permission-summary` 是那一行「定位未開啟，仍可打卡｜怎麼開啟」。
- `att-clock-in-btn`：「再次上班」降為次要樣式（`bg-white … border-green-600`）；本頁剛簽退後 2 秒內 `disabled`（重新整理、回前景、隔天載入都不套冷卻）。

今日總覽：
- `att-updated-at`：「更新於 HH:mm」（取自後端 `nowIso`）。
- `att-rules-hint`：有部門沒設定上班時間時的提示（「有 N 個部門還沒設定上班時間，這些部門不會判定沒到與遲到」）；`att-rules-hint-set`＝「去設定」（只有 BOSS／MANAGER）。N＝名單中 `hasRule===false` 的列所屬的不重複部門數。
- `att-count-overdue`／`att-count-late`：整個範圍都沒設定上班時間時，數字（`-value`）是「—」、另有 `att-count-<key>-note`＝「未設定上班時間」，且 `aria-disabled="true"`、不可點。**數字為 0 的卡一律 `aria-disabled="true"`、不可點**。
- `att-count-missing`：標籤改「待補登（30 天）」；點了**不再篩名單**，改成展開待補登橫幅並捲到橫幅（用 `aria-expanded`，沒有 `aria-pressed`）。
- `att-filter-note`：「篩選中：遲到（N 人）｜清除」，裡面的清除鈕仍是 `att-filter-clear`（文字由「顯示全部」改「清除」）。
- `att-fix-banner`：**預設收成一行**，只有標題（`att-fix-banner-title`）與 `att-fix-toggle`（展開／收起，`aria-expanded`）；展開後才有 `att-fix-<recordId>`、`att-resolve-btn-<recordId>`、`att-fix-more`。既有 e2e 點補登鈕前要先 `openFixBanner(page)`（helpers.ts）。
- `att-group-overdue`／`missing`／`late`／`notyet`／`working`／`done`：分組小標（「沒到 2」…），渲染在**該組第一位 `li` 內部最上方**，不新增 `li`；`att-roster > li` 的第一個元素仍是名單第一位。**對整列做 `toHaveText`／`textContent` 比對的斷言要改成對 `att-state-…`、`att-first-in-…` 等內層 testid 斷言**（整列文字會多出小標）。休假折疊區沒有小標。
- `att-due-<userId>`：沒到列「應到 09:00（寬限到 09:10）」（`graceMinutes===0` 沒有括號）；`att-late-info-<userId>`：遲到列「09:00 上班　09:42 打卡」。`hasRule===false` 的列沒有這兩個，也**不顯示 `att-first-in-<userId>`（沒打過卡時）**。只選單一部門時，列上不再顯示部門名。
- `att-all-clear`：「目前沒有人沒到或遲到」，只在範圍內每一列都 `hasRule===true` 且沒到與遲到都是 0 時出現。
- 補登下班面板標題：「補登下班：王小明 12/05」。

頁首與明細：
- `att-export`：**只在紀錄明細顯示**（今日總覽沒有這顆鈕，不再用 toast 拒絕）。`att-manual-open` 文字改「補登整天紀錄」、次要樣式。出勤分頁在手機寬度（<md）會拿掉頁首副標、壓縮間距；其他分頁不變。
- `att-preset-today`／`last7`／`month`／`lastMonth`：明細的日期快選（高度至少 44px，`aria-pressed` 表示目前範圍剛好等於該快選）；一律用營業日（UTC+8），U9 用夏威夷時區的瀏覽器驗證。

幫手（helpers.ts）：`openFixBanner(page)`（展開待補登橫幅）、`bottomNavTop(page)`（手機底部導覽列上緣 y）。

新測試的慣例：全公司名單一次只顯示 100 列、測試資料庫會累積，所以凡要數人頭／對文字，一律先 `att-dept-filter` 選這次自己建的部門；A2 的「第一列完整可見」用 `boundingBox()` 判定（桌面底緣 ≤ 視窗高度；手機底緣 ≤ 底部導覽列上緣）。用 `page.route` 中斷請求的測試要 `guard.expectError(/Failed to fetch|ERR_FAILED|Request failed|net::ERR/)`。

## UX 優化（第二梯）新增與改變的 testid／行為

| 項目 | testid／行為 | 說明 |
|---|---|---|
| 修正 | `att-first-in-<id>` | 只在該列有實際打卡時間時才出現（沒到的列改只顯示「應到 HH:mm」） |
| C2 | 狀態 chip 顏色 | 一律 `bg-X-100 text-X-800`；補登 chip 白底描邊；異常 chip（工時與時間不符／時間異常）`bg-red-50 text-red-700 border-red-300` |
| A6 | 今日總覽每 60 秒靜默更新 | 背景分頁、有 `role="dialog"` 開著、10 秒內操作過都略過；內容不變不換資料；失敗沿用 `att-today-stale-error`。e2e 用 `window.__attRefreshMs` 縮短間隔（預設 60000）。「更新於」顯示最近一次檢查的時間 |
| A5 | `att-late-<id>`／`att-day-late-<key>` 文字 | 遲到滿 60 分顯示「遲到 X 小時 Y 分」（整點省略分）；匯出與 `fmtDuration` 不變 |
| A5 | `att-day-minutes-<key>` | 正在上班且還沒有已完成工時顯示「上班中」，不再是「0h 0m」 |
| B5 | `att-forgot-prev-link`／`confirm-dialog` | 連結文字不變、與下班鈕間距 20px（mt-5）、高 ≥44px；確認框內文改為「今天 HH:mm 開始的這一班／MM/DD HH:mm 開始的那一班，下班時間會交給主管補登，這段不計工時，並立刻開始新的一班。」（`forgotPrevConfirmText`） |
| B1b | `att-widget-slow` | 送出超過 8 秒顯示「網路較慢，仍在處理…」；25 秒放棄等待、解鎖按鈕並走 B1a 網路失敗流程（含重抓狀態）。逾時只在小工具內處理（`withSlowGuard`），e2e 用 `window.__attSlowMs`／`__attGiveUpMs` 縮短 |
| C4 | `att-resolve-reason-chip-0/1/2` | 補登原因快選（忘記簽退／手機沒電／外出公務），點了填入原因欄（可再改），不動下班時間 |
| C4 | `att-resolve-long-warning` | 本班超過 13 小時的軟警告（不擋送出；太短不警告）。送出有欄位錯誤時捲到並聚焦該欄 |
| C5 | `att-manual-modal` | 改成請假頁的 BottomSheet（`role="dialog"`、Esc／點背景關閉、焦點鎖定）；欄位都有 label；取消／確認補登固定在底部。`att-manual-close` 已移除，改用 BottomSheet 內建的 `sheet-close`；其餘 `att-manual-*` 與必填／帶入上班時間的行為不變 |
| C5 | `att-manual-user` 選項 | 跟著目前選的部門（`att-dept-filter`）；選「全部」才列全部（`manualCandidates`） |
| C3b | `att-sum-pending`／`att-sum-late` | 明細統計卡改成按鈕：點了篩名單（`aria-pressed`），再點取消；數量為 0 時 `aria-disabled` 不可點。其他統計卡不變 |
| C3b | `att-filter-problem` 的標籤 | 「只看有問題（N）」，N＝目前員工範圍內有問題的天數 |
| D1 | `att-dash-card`（`att-dash-overdue`／`-late`／`-missing`／`att-dash-unset`） | 主管（BOSS／MANAGER／SUPERVISOR）首頁「今日出勤」小卡，載入時抓一次、不輪詢；範圍內沒有任何一列 `hasRule===true` 時沒到／遲到顯示「—」並出現「尚未設定上班時間」；點卡片進部門資料（今日總覽）；員工看不到 |

## 終審修正（第三輪）新增與改變的 testid／行為

| 項目 | 說明 |
|---|---|
| I1 | 網路失敗後背景確認一定改寫 `att-widget-error`：已成功→`att-widget-notice`「已確認…」；確認沒成功→「確認過了，這次沒有打成功，請再按一次」；確認失敗→「目前無法確認是否打成功，請稍後按「再試一次」」。訊息還在時另在 5 秒、15 秒後各重抓一次。W1 的訊息斷言已改成最終訊息 |
| I2 | 放棄等待（25 秒）後立刻放開按鈕，確認在背景進行；確認用的狀態請求也套同一個逾時 |
| M1 | `window.__attRefreshMs`／`__attQuietMs`／`__attSlowMs`／`__attGiveUpMs`／`__attCooldownMs` 只在 `import.meta.env.DEV` 讀取，且不得低於 1000 ms（giveUp 至少 slow+500）；正式建置忽略。e2e 跑 vite dev（3000），所以測試仍可用 |
| M2 | 小工具把 SyntaxError（HTML 錯誤頁）與代理層 502／503／504／520–524 當成「結果不確定」，走網路失敗流程（W12） |
| M4 | `att-export` 文字：「匯出 N 列」／有篩選（員工、只看有問題、統計卡）時「匯出篩選後 N 列」；匯出內容規則不變 |
| M5/M6 | 首頁小卡的「—」改 slate-500；未設定／為 0 的計數卡不再整張 opacity，改虛線框＋slate-50 底 |
| M7/M8 | 首頁小卡標「待補登（30 天）」；整天補登面板標題改「補登整天紀錄」 |
| M13 | `att-today-refresh` 請求期間 disabled＋`aria-busy`＋圖示轉動 |

### e2e 限流（429）的根因與作法

- 根因：`helpers.ts` 的 `call()`（createUser／登入／打卡等 API 輔助呼叫）整個 worker 只用一個假來源位址（`API_IP` 在模組載入時決定一次），整套 e2e 約 16 分鐘所有輔助呼叫落在同一個後端限流桶（1000 次／15 分鐘／IP），後半段（leave-*）撞到 429（`建使用者失敗 429`、`登入失敗 429`）。瀏覽器請求本來就每個 context 一個假位址，不是原因。
- 作法（只動測試）：`fixtures.ts` 的 auto fixture 在每個測試開始時呼叫 `rotateApiIp()`，輔助呼叫每個測試換一個新位址；瀏覽器 context 沿用每測試一個假位址。設 `E2E_COUNT_FILE` 環境變數可在結束時寫出請求量統計（輔助呼叫、瀏覽器 API 請求、單一測試最大值）。

### e2e 不要跨午夜跑

- 出勤的測試用「上班時間 00:00（寬限 0–10 分）」製造遲到與沒到，並用 `twDayOffset()` 以當下的營業日建資料。台灣時間 23:40–00:15 之間執行會失敗：剛過午夜還在寬限內不算遲到（U4），或測試跑到一半換日（M1）。12/8 00:00 實際發生過，00:25 重跑即全過。
- 整套約 25 分鐘，開跑時間避開 23:30–00:15。

## 部門數據中心優化（`datacenter-core` D1–D8、`datacenter-perf` P1–P7、`datacenter-ui` U1–U6）

`playwright.config.ts` 的 `testMatch` 加了 `datacenter`（執行目錄與 repo 副本兩邊都要加）。報表、任務、公費、績效四個分頁改成「切到才抓、依條件抓」，不再吃 App 初次載入的資料。

### 新增 testid（前綴 `dc-`；出勤分頁沿用 `att-`）

- 分頁：`dc-tab-reports|tasks|finance|performance`（`role=tab`、`aria-selected`）；內容 `dc-panel-<分頁>`。
- 篩選：`dc-date-from`、`dc-date-to`、`dc-month-from`、`dc-month-to`、`dc-dept-filter`；日期快選 `dc-preset-today|last7|last30|month|lastMonth`；績效月份快選 `dc-pmonth-this|last|last3`；`dc-perf-note`；起迄顛倒 `dc-range-error`（`role=alert`）。
- 面板：`dc-scope-note`、`dc-refresh`、`dc-export`（非出勤分頁；沒資料時 disabled）、`dc-filter-empty`、`dc-clear-filter`。
- 狀態：`dc-loading`、`dc-load-error`、`dc-retry`、`dc-empty`、`dc-empty-condition`、`dc-empty-widen`。
- 摘要：`dc-summary`、`dc-sum-<卡片 id>`（可點的卡片有 `aria-pressed`）、`dc-sum-<id>-value`、`dc-truncated-note`、`dc-unparsed-note`。
- 表格與卡片：桌面 `dc-table`，手機 `dc-cards`（二選一，不會同時在 DOM）；每列 `dc-row-<id>`；長文字 `dc-expand-<id>-<欄>`；`dc-more`（每次多 100 列）。

### 要知道的事

- 資料庫會累積：數筆數、對數字的測試一律先把部門鎖在自己建的部門。
，負數是 `-$888`。
- 工作報表摘要卡 testid：`dc-sum-count|writers|withImg|avg`；只有 `dc-sum-withImg` 可點。任務的「未完成」卡仍是 `dc-sum-active`。
- 匯出合計列第一格是「合計（N 筆）」，N＝匯出的列數（篩選後）。
- 任務狀態欄位有 CHECK 限制，只能寫中文狀態；英文狀態只在 `datacenter-model.test.js` 驗。
- D8 會暫時寫入 2001 筆報表，結束時在 `finally` 刪除。
- U5 把 `cdn.sheetjs.com` 換成空檔並放假的 `window.XLSX`，只驗匯出的內容，不驗真的 xlsx 檔。
- U3、U1、U2 會把截圖存到 `DC_SHOTS`（沒設則用 scratchpad 的 `datacenter/shots`）。
- 「工作報表中心」分頁的資料是工作日誌（`/api/work-logs/range`）；舊 `/api/reports` 已於 2026-06-02 移除，e2e 不寫 `reports` 表。測試後端一律用標準指令啟動。
- 修正輪二：新增 `datacenter-round2`（R1 快取命中競態、R2 右緣捲動提示與固定欄、R3 放寬鈕只放寬、R4 分頁鍵盤與 ARIA、R5 回頭切換不重打 API、R6 友善錯誤訊息）。匯出鈕文字非出勤分頁改為「匯出 N 筆／匯出篩選後 N 筆」；任務未解析提示加「不限所選日期」。尺寸斷言的 44／16 門檻容許 0.5px 次像素誤差。後端啟動要帶 `PORT=3001`（.env 的 PORT 會蓋過 --port 以外的設定）。

## 補登打卡（`feat/punch-fix-requests`；`punch-fix-employee`、`punch-fix-review`、`punch-fix-wave`）

`playwright.config.ts` 的 `testMatch` 要含 `punch`（`/(leave|attendance|datacenter|punch)-.*\.spec\.ts/`；執行目錄與 repo 副本兩邊都要加）。

### 三支 spec
- `punch-fix-employee.spec.ts`（18 條）：員工端。昨天忘打下班卡 → 按上班打卡 → 面板跳出 → 送出 → 橫幅；晚點再補兩次後不再跳；夜班預覽「12 小時 10 分」；被退回改完重送；`GET fixes/mine` 回 500 時打卡照常；「補登打卡」選 20 天前的日期；中午才打上班卡補 08:30–12:00；斷線的各種情況；換帳號看不到對方橫幅；375px。
- `punch-fix-review.spec.ts`（15 條）：主管端。待我審核的補登卡片、確認、退回理由、黃標、紅字、重疊、員工剛改過的 409、老闆自行補登的筆數、375px。
- `punch-fix-wave.spec.ts`（20 條）：總檢查修正輪（I1 退回列有「撤回」、I2 請求卡住的逾時防護、M1–M8）。逾時的測試用 `page.clock.install()` 加 `fastForward(26000)`，不真的等 25 秒。

### 新增 testid
- 員工端：`fix-banner`、`fix-banner-more`、`fix-open`、`fix-later`、`fix-close`、`fix-submit`、`fix-in`、`fix-time`、`fix-nextday`、`fix-now`（用剛才按下班的時間）、`fix-preview`、`fix-reason-<key>`、`fix-reason-text`、`fix-error`、`fix-edit`、`fix-resend`、`fix-withdraw`、`fix-dismiss`、`fix-day-open|today|yesterday|other|date`（補登打卡）。
- 主管端：`punch-card`（`data-punch-id`、`data-status`）、`punch-approve`、`punch-reject`、`punch-flag`、`punch-waiting`、`punch-recent`、`punch-same-day`、`punch-note`、`punch-duration`、`punch-reason`、`punch-reject-sheet`、`punch-reject-text`、`punch-reject-confirm`、`punch-reject-error`、`inbox-filter-punch`。
- 總覽：`att-fix-review-line`（N 筆補登等你確認）、`att-fix-status-<recordId>`（已申請／等員工申請）、`att-boss-self`（本月老闆自行補登）。

### `insertPunch`（`helpers.ts`）
直接對測試資料庫寫一筆打卡紀錄（不經 API，所以不受「現在時間」限制），回傳紀錄編號。
- 上班時間二選一：`startedHoursAgo`（從現在往回推幾小時，可小數）或 `twDate` ＋ `twTime`（台灣日期與 `HH:mm`）。
- `out`：上班後幾分鐘下班（有下班才有工時）；沒給＝還在上班中。
- `missing: true`：標成「待補登」（下班時間複製上班時間、工時 0、`clockout_missing=1`，與後端標記的樣子一致）。
- 只寫 `TASKFLOW_TEST_DB` 指的資料庫；底層的 `insertAttendance` 可指定任意欄位（含無時區的舊格式字串）。
- 日期輔助：`twDate()`、`twDayOffset(n)`、`twIso(date, 'HH:mm')`，都以台灣時間（UTC+8）為準，與電腦時區無關。

### 測試部門累積會讓測試變慢（清理做法）
- 每個測試用 `createDept()` 建一個 `E2E部門-<亂數>` 部門與數個使用者，從不刪除。跑多輪之後，測試資料庫累積數千個部門（12/15 實測 6078 個 `E2E部門` 與 1264 個使用者），老闆與經理的畫面要列出全部部門，頁面越來越慢。`attendance-board` 的 B3 貼著 60 秒上限，就是因為這樣逾時（整套出現過 1 條失敗）。
- 數字相關的測試（筆數、待確認數量）一律只看自己建的部門，或用「補登前的筆數 + 1」，不要寫死總數。老闆與經理看到的「N 筆補登等你確認」會包含資料庫裡所有人的待確認，數字很大不代表有問題。
- 清理：**不要動 repo 的 `backend/data`**。把測試資料庫整個資料夾複製一份（含 `.db-key` 與 `taskflow.db`、`-wal`、`-shm`），在複本上用 better-sqlite3 在同一個交易裡刪掉名稱以 `E2E部門` 開頭的部門，以及這些部門與其使用者所屬的資料（假單、假額度、排班、排班規則、休假規則、批次、工作日誌、財務紀錄、上班時間設定、打卡紀錄、補登申請與提醒次數），最後 `vacuum`。清完部門只剩原本的幾個、使用者不動。後端用 `-d <複本路徑>` 啟動，`TASKFLOW_TEST_DB` 指向複本內的 `taskflow.db`。
- 建議：每跑完約三輪完整 e2e，或發現 B3 逾時，就重新複製乾淨的一份再跑。

### 其他
- 出勤 e2e 不要在台灣時間 23:30–00:15 跑（見上面「e2e 不要跨午夜跑」）。
- 後端 `PORT` 要用環境變數設 3001：`backend/.env` 裡的 `PORT` 比 `-p` 優先，不設會監聽在別的埠，globalSetup 會說「本機服務沒起來」。
