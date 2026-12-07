# 打卡優化：後端 API 速查（給前端實作者）

分支 `feat/attendance-upgrade`，對應計畫 `2026-12-07-attendance-upgrade.md`。全部掛在 `/api/attendance`，需 `Authorization: Bearer <token>`。
時間一律 UTC+8（營業時區）。時間欄位回傳的字串可能是 UTC ISO（新寫入）或舊格式，前端顯示用 `new Date(x)` 取 +8 的 `HH:mm`，不要自己切字串。
錯誤一律 `{ success:false, error:'中文原因' }`（舊端點部分只有 `{ error }`），HTTP 4xx／5xx；前端直接顯示 `error`。

## GET /today　今日出勤總覽（唯讀）
權限：BOSS／MANAGER 全部（可 `?department=A`）；SUPERVISOR 只回自己部門（忽略 `?department`）；EMPLOYEE 403。

```json
{
  "success": true,
  "date": "2026-12-07",
  "nowIso": "2026-12-07T02:00:00.000Z",
  "summary": {
    "expected": 9, "working": 1, "done": 1, "onLeave": 1, "offDuty": 0,
    "notYet": 5, "notDue": 0, "overdue": 1, "late": 1,
    "missing": 2,
    "missingToday": 0
  },
  "rows": [
    {
      "userId": "u-1", "name": "王小明", "department": "A",
      "state": "WORKING",
      "firstClockInAt": "2026-12-07T01:30:00.000Z", "lastClockOutAt": null, "minutes": 0,
      "hasRule": true, "late": true, "lateMinutes": 30,
      "notDue": false, "overdue": false,
      "halfLeave": false, "leave": null, "offDuty": false,
      "fromPrevDay": false, "openRecordId": "att-123", "missingRecordId": null
    }
  ],
  "pendingFixes": [
    { "recordId": "att-9", "userId": "u-2", "name": "李大華", "department": "A",
      "date": "2026-12-05", "clockIn": "2026-12-05T00:00:00.000Z", "clockInAt": "2026-12-05T00:00:00.000Z" }
  ],
  "rules": { "A": { "startTime": "09:00", "graceMinutes": 10 } }
}
```
- `state`：`WORKING` 上班中｜`DONE` 已下班｜`MISSING` 待補登（今天只有待補登）｜`ON_LEAVE` 休假（整天、已批准）｜`OFF_DUTY` 排休｜`NOT_YET` 沒紀錄。
- `NOT_YET` 的細分：`overdue:true` ＝ 紅字「沒到」（部門有設定且已過上班時間加寬限）；`notDue:true` ＝「還沒到上班時間」；兩個都 false ＝ 灰字「尚未打卡」（沒設定部門，不稱缺勤）。
- `late`：`true` 遲到／`false` 準時／`null` 不判（部門沒規則、半天假、或沒有今天的打卡）。`lateMinutes` 從上班時間起算（不扣寬限）。
- `halfLeave:true`：半天假，只顯示「半天假」小籤，不判遲到與沒到。`leave:{type,half}` 有請假時帶。
- `fromPrevDay:true`：昨天開卡、仍未簽退、未滿 13 小時的跨午夜班，算今天上班中。
- `summary.missing`＝`pendingFixes.length`（近 30 天待補登筆數，橫幅與計數卡用這個）；`missingToday`＝今天狀態為 `MISSING` 的人數。
- `canManage`（`rows[]` 與 `pendingFixes[]` 都有）：目前登入者能不能處理這個人的紀錄，規則同 `checkManagePermission`（BOSS／MANAGER 全 true；SUPERVISOR 只對同部門 EMPLOYEE 為 true）。前端只在 `canManage !== false` 時顯示「補登下班／刪除」。`/days` 的每列同樣有 `canManage`。
- `/days` 的 `name`：使用者已被刪除（紀錄還在）時回 `"已刪除的使用者"`（不再是 null）、`department` 回 `""`；前端仍容忍 null。
- `pendingFixes`：近 30 天待補登（含資料庫還沒被標記、但已開卡超過 13 小時的未簽退）。每顆「補登下班」按鈕用 `recordId` 呼叫 `/resolve`。
- 名單不含停用者與免打卡者。排序由前端依計畫 4.9 做。

## GET /days?from&to&department&userId　一人一天一列（唯讀）
權限同既有 `GET /`：EMPLOYEE 只看自己（`userId` 參數無效），其餘看全部。`from`／`to` 預設近 30 天（`to`＝今天、`from`＝`to`−29 天），最長 93 天；格式錯、起日晚於迄日、超過 93 天回 400。

```json
{
  "success": true, "from": "2026-11-08", "to": "2026-12-07",
  "rows": [
    {
      "userId": "u-1", "name": "王小明", "department": "A", "date": "2026-12-07",
      "firstClockIn": "2026-12-07T00:00:00.000Z", "lastClockOut": "2026-12-07T09:00:00.000Z",
      "minutes": 480, "working": false, "done": true,
      "pending": false, "pendingCount": 0, "manualCount": 0, "hasManual": false,
      "mismatch": false, "timeError": false,
      "late": true, "lateMinutes": 30, "halfLeave": false,
      "shifts": [
        { "id": "att-1", "clockIn": "2026-12-07T00:00:00.000Z", "clockOut": "2026-12-07T04:00:00.000Z",
          "minutes": 240, "open": false, "pending": false, "manual": false, "mismatch": false, "timeError": false }
      ]
    }
  ],
  "summary": { "attendanceDays": 1, "totalMinutes": 480, "avgMinutes": 480, "pendingCount": 0, "manualCount": 0, "lateCount": 1 },
  "byUser": { "u-1": { "attendanceDays": 1, "totalMinutes": 480, "avgMinutes": 480, "pendingCount": 0, "manualCount": 0, "lateCount": 1 } }
}
```
- 日期新到舊排序。`pending:true` ＝ 當天有待補登（顯示「待補登」＋補登鈕）；待補登那筆工時算 0、不進總工時與平均。
- `mismatch:true` ＝ 工時與時間不符；`timeError:true` ＝ 時間壞掉（顯示「—」）。兩者與 `pending`、`late` 一起組成「只看有問題的」。
- `summary`／`byUser`：出勤天數＝有至少一筆非待補登的日數；avgMinutes 只除以「已下班」的日數。

## POST /:id/resolve　補登下班
權限：BOSS／MANAGER 任何人；SUPERVISOR 限同部門一般員工（不能補自己或其他主管）；EMPLOYEE 403。

請求：`{ "clockOut": "18:00", "clockOutDate": "2026-12-06"（選填，只能是紀錄當天或隔天，預設當天；勾「隔天」就帶隔天日期）, "reason": "忘記簽退" }`

```json
{ "success": true,
  "record": { "id": "att-9", "userId": "u-2", "date": "2026-12-06", "clockIn": "...", "clockOut": "2026-12-06T10:00:00.000Z",
              "durationMinutes": 600, "workHours": 10, "status": "OFFLINE", "isManual": true,
              "manualBy": "u-boss", "manualReason": "忘記簽退", "manualAt": "...", "clockoutMissing": false },
  "before": { "id": "att-9", "clock_in": "...", "clock_out": "...", "duration_minutes": 0, "clockout_missing": 1 } }
```
錯誤（HTTP／`error`）：400 請填寫補登原因／下班時間格式需為 HH:mm／下班日期只能是上班當天或隔天／下班要晚於上班（跨日請勾「隔天」）／本班超過 16 小時，請確認日期與時間／下班時間不可晚於現在／這筆已有下班時間／上班時間損毀，請老闆用編輯修正；403 權限；404 記錄不存在；409 這筆已被處理，請重新整理（重複送出）。
即時顯示「本班 X 小時 Y 分」由前端算（上班時間唯讀、下班時間空白不預填）。

## 既有補登／編輯端點的變化（回應欄位只增不減）
- `POST /manual`：同日有待補登或未簽退的那筆時內部轉 resolve（回 `mode:'update'`）；新增與更新都驗證（下班晚於上班、≤16 小時、不晚於現在、時間格式），失敗 400。回應 `record` 多了 `clockoutMissing`。
- `PUT /manual/:id`、`PUT /:id`：待補登紀錄（`clockout_missing=1`）送來的下班時間空白，或與該筆原本的上班時間同一分鐘，或與該筆目前存的 clock_out（佔位值本身；只改過上班時間的待補登紀錄，clock_out 仍是舊佔位值）同一分鐘 → 視為沒提供下班：只改上班時間、旗標保留、工時 0，回應多帶 **`clockOutIgnored:true`**（前端提示「下班時間沒有被儲存，請用補登下班」）。新前端對待補登紀錄的下班欄請留空。
- `PUT /:id`（老闆）：不動 `is_manual`／`manual_by`／`manual_at`；有送非空白的 `notes` 才寫進 `manual_reason`。下班有效時待補登旗標歸零並算工時。時間壞掉、下班不晚於上班等一律 400。
- `PUT /manual/:id`、`DELETE /:id`：SUPERVISOR 只能動同部門一般員工，不能動自己或其他主管的（403）。

## POST /clock-in　上班（冪等）
請求（全部選填）：`{ location_lat, location_lng, location_address, is_offline, client_timestamp, forgotPrevious, forgotPreviousId }`。新前端先送、不帶位置，再用 PATCH 補位置。

- 一般成功：`{ "success":true, "message":"打卡成功", "record":{ "id","user_id","date","clock_in","status":"ONLINE" } }`
- 已在上班中（任何日期、未滿 13 小時的未簽退）：**HTTP 200** `{ "success":true, "alreadyClockedIn":true, "message":"你已經上班打卡了", "record":{ ...整列 snake_case... } }`。前端顯示「你已在 HH:mm 上班」並切成下班鈕。
- `forgotPreviousId`（選填，搭配 `forgotPrevious:true`）：使用者按下確認當下看到的那一筆未簽退紀錄 id。**帶了就只對這一筆生效**：該 id 不是此人目前未簽退的紀錄（已被簽退、已被標記成待補登、別人的、不存在）→ 一律走下面的「放棄」分支，什麼都不改、不開新班；用來擋「兩個確認框都按確定」把剛開的新班也標掉。沒帶 id 的請求維持舊行為（全部未簽退者）。帶了 id 而此人已沒有任何未簽退紀錄時也是放棄（不是當一般上班卡）。
- `forgotPrevious:true`（沒帶 `forgotPreviousId` 時，只在存在上班中的紀錄時有效，否則忽略）：上一筆（若有多筆重複全部）變待補登（工時 0），並開新的一班：
  `{ "success":true, "message":"打卡成功", "forgotPrevious":true, "flaggedRecordIds":["att-1"], "record":{ ...新的一班... } }`
  如果標記時發現別台裝置剛簽退（沒改到列）→ 整個放棄、不開新班：`{ "success":true, "forgotPreviousAborted":true, "alreadyClockedIn":false, "record":null, "message":"狀態已變更，請確認目前打卡狀態" }`，前端收到就重抓 `/status`。
  確認文案請寫明「上一班的下班時間會交給主管補登，這段不計工時」。

## PATCH /:id/location　背景補位置
請求：`{ "lat": 25.03, "lng": 121.56, "address": "台北"（選填，≤200 字） }`　回應：`{ "success":true, "updated":true }`；該筆原本已有座標則 `updated:false`（不覆蓋）。
只有紀錄本人（否則 403）、紀錄日期為今天或昨天（否則 400）、`lat∈[-90,90]`、`lng∈[-180,180]` 且必須是數字（否則 400）。失敗前端靜默即可。

## GET /status
回應形狀不變（`today:{date,status,record,canClockIn,canClockOut}`、`week`）。改法：先找任何「上班中」（未簽退、未滿 13 小時）的紀錄，再找今天最新一筆。所以昨天開卡的跨午夜班會是目前這一班（`status:'CLOCKED_IN'`）。

## GET /shift-rules、PUT /shift-rules/:departmentId　各部門上班時間
- `GET`：非 EMPLOYEE（EMPLOYEE 403）；SUPERVISOR 只回自己部門。`{ "success":true, "rules":[ { "departmentId":"A","startTime":"09:00","graceMinutes":10,"updatedBy":"u-boss","updatedAt":"..." } ] }`
- `PUT`：只有 BOSS／MANAGER。請求 `{ "startTime":"09:00", "graceMinutes":10 }`（`graceMinutes` 0–120 整數，省略＝0）；`{ "startTime": null }` ＝ 取消該部門設定。回應 `{ "success":true, "rule":{...} | null }`。400：時間格式需為 HH:mm（00:00–23:59）／寬限分鐘需為 0 到 120 的整數。
- 設定面板上要寫明：跨午夜的夜班部門不要設定。

## 其他
- 稽核寫在既有 `system_logs`：`ATTENDANCE_RESOLVE`／`ATTENDANCE_CREATE`／`ATTENDANCE_EDIT`／`ATTENDANCE_DELETE`／`ATTENDANCE_RULE_SET`／`ATTENDANCE_SELF_FLAG`，前端不需處理。
- 總部 `GET /api/service/context` 的 `attendanceSummary.today:{total,present,rate}`（rate 0–100、一位小數）。
- 舊分頁相容：`POST /clock-in` 已在上班中時由 400 變 200（舊前端收到會照常顯示上班中）；補登視窗若是舊的仍會預填 09:00／18:00，部署後請主管重新整理。
