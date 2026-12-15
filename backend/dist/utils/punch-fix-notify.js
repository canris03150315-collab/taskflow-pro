"use strict";
// 補登申請的即時推播：寫法比照排休的 notifySchedule（routes/schedules.js）。
// 內容只有 requestId 與 status，不含原因、時間或姓名；失敗只記 log，不影響請求。
// 沒有 req.wsServer（例如 AI 助手的執行函式拿不到 req）就直接略過。

const EVENT = 'ATTENDANCE_FIX_UPDATED';

function notifyPunchFix(req, requestId, status) {
  try {
    const ws = req && req.wsServer;
    if (ws && typeof ws.broadcastToAll === 'function' && requestId && status) {
      ws.broadcastToAll(EVENT, { requestId, status });
    }
  } catch (e) {
    console.error('PunchFix notify error:', e && e.message);
  }
}

// 自動結案的申請（主管直接處理了紀錄）：每個 id 推一次 SUPERSEDED
function notifyPunchFixClosed(req, closedFixIds) {
  if (!Array.isArray(closedFixIds)) return;
  for (const id of closedFixIds) notifyPunchFix(req, id, 'SUPERSEDED');
}

module.exports = { EVENT, notifyPunchFix, notifyPunchFixClosed };
