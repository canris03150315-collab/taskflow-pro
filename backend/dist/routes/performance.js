"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.performanceRoutes = void 0;
const express_1 = __importDefault(require("express"));
const auth_1 = require("../middleware/auth");
const store = require("../utils/performance-store");
const router = express_1.default.Router();

// 績效權限（計畫 3.1）：
//  - 讀：BOSS／MANAGER 全部；SUPERVISOR 同部門一般員工；任何人看自己「已發布」的
//  - 寫：見 utils/performance-policy.js；總分與評級一律由後端算
//  - 同一（對象、月份）多列時只認 updated_at 最新的一列

// GET /api/performance/reviews?period=YYYY-MM&userId=xxx
router.get('/reviews', auth_1.authenticateToken, async (req, res) => {
    try {
        const { period, userId } = req.query;
        const list = store.listVisible(req.db, req.user, {
            period: typeof period === 'string' ? period : undefined,
            userId: typeof userId === 'string' ? userId : undefined
        });
        res.json(list);
    } catch (error) {
        console.error('[Performance] Get reviews error:', error);
        res.status(500).json({ error: '伺服器內部錯誤' });
    }
});

// GET /api/performance/reviews/range?periodFrom=YYYY-MM&periodTo=YYYY-MM&department=
// 數據中心用。回 { items, total, truncated }
router.get('/reviews/range', auth_1.authenticateToken, async (req, res) => {
    try {
        const { periodFrom, periodTo, department } = req.query;
        const p = store.parsePeriodRange(periodFrom, periodTo);
        if (p.error) {
            return res.status(400).json({ error: p.error });
        }
        const result = store.listRange(req.db, req.user, {
            periodFrom: p.from,
            periodTo: p.to,
            department: typeof department === 'string' ? department : undefined
        });
        res.json(result);
    } catch (error) {
        console.error('[Performance] Get reviews range error:', error);
        res.status(500).json({ error: '伺服器內部錯誤' });
    }
});

// POST /api/performance/reviews - 新增或更新（以「對象＋月份」為準，請求帶的 id 不採用）
router.post('/reviews', auth_1.authenticateToken, async (req, res) => {
    try {
        const result = store.saveReview(req.db, req.user, req.body);
        if (!result.ok) {
            return res.status(result.status).json({ error: result.error });
        }
        res.json(result.review);
    } catch (error) {
        console.error('[Performance] Save review error:', error);
        res.status(500).json({ error: '伺服器內部錯誤' });
    }
});

exports.performanceRoutes = router;
