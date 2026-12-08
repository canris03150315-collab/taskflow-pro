"use strict";
/**
 * 限流分桶。
 *
 * 已登入（token 簽章驗證通過）→ 按使用者；其餘 → 按來源 IP。
 *
 * 為什麼：公司有人走 VPN，同一個出口 IP 上會有很多人。只按 IP 分桶時，
 * 他們共用同一份額度，十人左右同時在線就會全體被擋。
 *
 * 一定要「驗證」簽章而不是只解開來讀：不驗的話，任何人都能編造不同的 id
 * 每次換一個桶子，限流就形同虛設。驗不過（偽造、過期、格式不對）一律落回 IP。
 *
 * 密鑰讀法與 middleware/auth.js 相同，兩邊要一致。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.rateLimitKey = rateLimitKey;
const jwt = require("jsonwebtoken");
const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production';
function rateLimitKey(req) {
    const header = req && req.headers ? req.headers.authorization : undefined;
    const token = typeof header === 'string' ? header.split(' ')[1] : undefined;
    if (token) {
        try {
            const decoded = jwt.verify(token, JWT_SECRET);
            if (decoded && typeof decoded === 'object' && decoded.id) {
                return `user:${decoded.id}`;
            }
        }
        catch (_err) {
            // 驗不過就當作沒登入
        }
    }
    return `ip:${(req && req.ip) || 'unknown'}`;
}
