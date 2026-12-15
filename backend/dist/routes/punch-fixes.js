"use strict";
// 補登申請 API（掛在 /api/attendance/fixes）。
// 這裡只做 HTTP：驗證輸入、呼叫 punch-fix-store、整理回應、推播。規則與寫入全部在 store 內（同步交易）。
const express = require('express');
const { authenticateToken } = require('../middleware/auth');
const store = require('../utils/punch-fix-store');
const absentStore = require('../utils/absent-day-store');
const { notifyPunchFix, notifyPunchFixClosed } = require('../utils/punch-fix-notify');

const router = express.Router();

const MSG_NO_PERM = '沒有權限處理這筆';
const MSG_NEED_VERSION = '缺少版本資訊，請重新整理後再試';
const MSG_SERVER = '伺服器內部錯誤';
const MSG_ABSENT_UNAVAILABLE = '暫時無法回覆，請稍後再試';

router.use(authenticateToken);

const isReviewer = (user) =>
  Boolean(user) && (user.role === 'BOSS' || user.role === 'MANAGER' || user.role === 'SUPERVISOR');

// 確認、退回與主管清單：一般員工一律擋掉
const reviewerOnly = (req, res, next) => {
  if (!isReviewer(req.user)) return res.status(403).json({ success: false, error: MSG_NO_PERM });
  next();
};

// version 必須是整數（數字或數字字串）；通過回 Number，否則回 null
function parseVersion(value) {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

// store 的失敗結果 -> HTTP 錯誤。只帶 error、code、item，不帶其他內部欄位。
function sendFail(res, result) {
  const body = { success: false, error: result.error };
  if (result.code) body.code = result.code;
  if (result.item) body.item = result.item;
  return res.status(result.status).json(body);
}

function sendServerError(res, label, error) {
  console.error(`[PunchFix] ${label} error:`, error && error.message);
  return res.status(500).json({ success: false, error: MSG_SERVER });
}

// 成功後推播：本張申請的新狀態，加上順便被自動結案的申請
function notifyResult(req, result) {
  notifyPunchFix(req, result.request.id, result.request.status);
  notifyPunchFixClosed(req, result.closedFixIds);
}

// ---------------------------------------------------------------------------
// 員工端
// ---------------------------------------------------------------------------
router.get('/mine', (req, res) => {
  try {
    const nowMs = Date.now();
    const mine = store.listMine(req.db, { actor: req.user, nowMs });
    // 整天沒打卡（第二期）：自己的 try/catch，壞了只回空陣列，不影響第一期的欄位
    let absent = [];
    try {
      absent = absentStore
        .listAbsentDays(req.db, { userIds: [req.user.id], nowMs })
        .filter((x) => x.status === 'WAITING')
        .map((x) => x.date);
    } catch (absentErr) {
      console.error('[PunchFix] mine absent error:', absentErr && absentErr.message);
      absent = [];
    }
    res.json({
      success: true,
      nowIso: new Date(nowMs).toISOString(),
      missing: mine.missing,
      requests: mine.requests,
      absent,
    });
  } catch (error) {
    sendServerError(res, 'mine', error);
  }
});

router.post('/', (req, res) => {
  try {
    const b = req.body || {};
    const result = store.submit(req.db, {
      actor: req.user,
      kind: b.kind,
      recordId: b.recordId,
      date: b.date,
      clockIn: b.clockIn,
      clockOut: b.clockOut,
      clockOutDate: b.clockOutDate,
      reason: b.reason,
      nowMs: Date.now(),
    });
    if (!result.ok) return sendFail(res, result);
    notifyResult(req, result);
    res.json({ success: true, request: result.request });
  } catch (error) {
    sendServerError(res, 'submit', error);
  }
});

// 固定路徑要放在 /:id 之前
router.post('/prompt', (req, res) => {
  try {
    const recordId = req.body && req.body.recordId;
    if (typeof recordId !== 'string' || !recordId) {
      return res.status(400).json({ success: false, error: '缺少紀錄編號' });
    }
    const result = store.countPrompt(req.db, { actor: req.user, recordId, nowMs: Date.now() });
    if (!result.ok) return sendFail(res, result);
    res.json({ success: true, count: result.count });
  } catch (error) {
    sendServerError(res, 'prompt', error);
  }
});

// 員工對「整天沒打卡」回覆「不是漏打」。只用 req.user，忽略 body 裡的其他欄位。
router.post('/absent-reply', (req, res) => {
  try {
    const b = req.body || {};
    const result = absentStore.replyAbsence(req.db, {
      actor: req.user,
      date: b.date,
      reply: b.reply,
      note: b.note,
      nowMs: Date.now(),
    });
    if (!result.ok) return sendFail(res, result);
    res.json({ success: true });
  } catch (error) {
    console.error('[PunchFix] absent-reply error:', error && error.message);
    res.status(503).json({ success: false, error: MSG_ABSENT_UNAVAILABLE });
  }
});

// ---------------------------------------------------------------------------
// 主管端
// ---------------------------------------------------------------------------
router.get('/review', reviewerOnly, (req, res) => {
  try {
    const status = req.query.status === undefined ? 'pending' : req.query.status;
    if (status !== 'pending' && status !== 'done') {
      return res.status(400).json({ success: false, error: 'status 只能是 pending 或 done' });
    }
    const result = store.listForReview(req.db, { actor: req.user, status, nowMs: Date.now() });
    if (!result.ok) return sendFail(res, result);
    res.json({ success: true, requests: result.requests });
  } catch (error) {
    sendServerError(res, 'review', error);
  }
});

// 確認與退回：呼叫前後各看一次申請狀態，若這次呼叫失敗但把申請改成「主管已直接處理」，也要推播
function decide(label, run) {
  return (req, res) => {
    try {
      const version = parseVersion(req.body && req.body.version);
      if (version === null) return res.status(400).json({ success: false, error: MSG_NEED_VERSION });
      const before = store.statusOf(req.db, req.params.id);
      const result = run(req, version);
      if (!result.ok) {
        const after = store.statusOf(req.db, req.params.id);
        if (after === 'SUPERSEDED' && before !== 'SUPERSEDED') notifyPunchFix(req, req.params.id, 'SUPERSEDED');
        return sendFail(res, result);
      }
      notifyResult(req, result);
      res.json({ success: true, request: result.request });
    } catch (error) {
      sendServerError(res, label, error);
    }
  };
}

router.post(
  '/:id/approve',
  reviewerOnly,
  decide('approve', (req, version) =>
    store.approve(req.db, { actor: req.user, id: req.params.id, version, nowMs: Date.now() })
  )
);

router.post(
  '/:id/reject',
  reviewerOnly,
  decide('reject', (req, version) =>
    store.reject(req.db, {
      actor: req.user,
      id: req.params.id,
      version,
      reason: req.body && req.body.reason,
      nowMs: Date.now(),
    })
  )
);

// ---------------------------------------------------------------------------
// 員工端（需要版本號）
// ---------------------------------------------------------------------------
router.put('/:id', (req, res) => {
  try {
    const b = req.body || {};
    const version = parseVersion(b.version);
    if (version === null) return res.status(400).json({ success: false, error: MSG_NEED_VERSION });
    const result = store.edit(req.db, {
      actor: req.user,
      id: req.params.id,
      version,
      clockIn: b.clockIn,
      clockOut: b.clockOut,
      clockOutDate: b.clockOutDate,
      reason: b.reason,
      nowMs: Date.now(),
    });
    if (!result.ok) return sendFail(res, result);
    notifyResult(req, result);
    res.json({ success: true, request: result.request });
  } catch (error) {
    sendServerError(res, 'edit', error);
  }
});

router.post('/:id/withdraw', (req, res) => {
  try {
    const version = parseVersion(req.body && req.body.version);
    if (version === null) return res.status(400).json({ success: false, error: MSG_NEED_VERSION });
    const result = store.withdraw(req.db, { actor: req.user, id: req.params.id, version, nowMs: Date.now() });
    if (!result.ok) return sendFail(res, result);
    notifyResult(req, result);
    res.json({ success: true, request: result.request });
  } catch (error) {
    sendServerError(res, 'withdraw', error);
  }
});

router.post('/:id/seen', (req, res) => {
  try {
    const result = store.markSeen(req.db, { actor: req.user, id: req.params.id, nowMs: Date.now() });
    if (!result.ok) return sendFail(res, result);
    res.json({ success: true });
  } catch (error) {
    sendServerError(res, 'seen', error);
  }
});

exports.punchFixRoutes = router;
