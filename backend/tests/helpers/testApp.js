// 後端測試共用 setup：獨立 tmp 資料庫＋迷你 express＋listen(0)＋自簽 JWT
// 每個測試檔呼叫一次 createTestApp()；測完 close() 會關 server、關 db、刪資料夾。
// 不碰 backend/data/、不連 3001、不連遠端。
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');
const { SecureDatabase } = require('../../dist/database-v2');

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production';

// 日期工具：以 YYYY-MM-DD 字串加減天數（純 UTC 運算，避免時區干擾）
function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * @param {object} [opts]
 * @param {(app: import('express').Express, db: any) => void} [opts.mount] 自訂掛載路由；預設掛 leaves + schedules
 */
async function createTestApp(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskflow-test-'));
  const db = new SecureDatabase(path.join(dir, 'test.db'));
  await db.initialize();
  // 正式站由 knex migration 加上 is_active；這裡補上以貼近正式站
  try {
    db.db.prepare('ALTER TABLE users ADD COLUMN is_active INTEGER DEFAULT 1').run();
  } catch (e) {
    /* 已存在 */
  }

  // 出勤相關欄位同樣只存在於正式站的 knex migration；測試環境補上
  for (const sql of [
    'ALTER TABLE attendance_records ADD COLUMN clockout_missing INTEGER DEFAULT 0',
    'ALTER TABLE users ADD COLUMN exclude_from_attendance INTEGER DEFAULT 0',
  ]) {
    try {
      db.db.prepare(sql).run();
    } catch (e) {
      /* 已存在 */
    }
  }

  // 數據中心／績效：正式站由 knex migration 建立的表與欄位，測試庫補上以貼近正式站
  // （欄位照 migrations/20260417000000_initial_schema_baseline.js 的 performance_reviews）
  for (const sql of [
    'ALTER TABLE departments ADD COLUMN parent_department_id TEXT',
    `CREATE TABLE IF NOT EXISTS performance_reviews (
      id TEXT PRIMARY KEY,
      target_user_id TEXT NOT NULL,
      period TEXT NOT NULL,
      reviewer_id TEXT,
      updated_at DATETIME,
      task_completion_rate REAL DEFAULT 0,
      sop_completion_rate REAL DEFAULT 0,
      attendance_rate REAL DEFAULT 0,
      rating_work_attitude INTEGER DEFAULT 0,
      rating_professionalism INTEGER DEFAULT 0,
      rating_teamwork INTEGER DEFAULT 0,
      manager_comment TEXT DEFAULT '',
      total_score REAL DEFAULT 0,
      grade TEXT DEFAULT 'C',
      status TEXT DEFAULT 'DRAFT',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
  ]) {
    try {
      db.db.prepare(sql).run();
    } catch (e) {
      /* 已存在 */
    }
  }

  // 可注入的假 wsServer；預設 null（與既有測試行為相同）
  let injectedWs = null;
  const setWsServer = (ws) => {
    injectedWs = ws;
  };

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.db = db;
    req.wsServer = injectedWs;
    next();
  });

  if (opts.mount) {
    opts.mount(app, db);
  } else {
    const { leavesRoutes } = require('../../dist/routes/leaves');
    const { schedulesRoutes } = require('../../dist/routes/schedules');
    app.use('/api/leaves', leavesRoutes);
    app.use('/api/schedules', schedulesRoutes(db, null));
  }

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = server.address().port;

  let userSeq = 0;

  // 以 Node 內建 http 發請求（jest 環境不保證有 fetch）
  // token 可為 null（不帶驗證）、字串（Bearer）、或 { raw: 'ServiceToken xxx' }
  function api(method, urlPath, token, body) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? null : JSON.stringify(body);
      const headers = {};
      if (payload !== null) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }
      if (token && typeof token === 'object' && token.raw) headers.Authorization = token.raw;
      else if (token) headers.Authorization = `Bearer ${token}`;
      const req = http.request(
        { host: '127.0.0.1', port, path: urlPath, method, headers, agent: false },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (c) => {
            data += c;
          });
          res.on('end', () => {
            let json = null;
            try {
              json = data ? JSON.parse(data) : null;
            } catch (e) {
              /* 非 JSON */
            }
            resolve({ status: res.statusCode, body: json });
          });
        }
      );
      req.on('error', reject);
      if (payload !== null) req.write(payload);
      req.end();
    });
  }

  // 建立使用者，回 { id, token, name, role, department }
  async function makeUser({
    role = 'EMPLOYEE',
    department = 'A',
    permissions = null,
    name,
    createdAt,
  } = {}) {
    userSeq += 1;
    const id = `u-${userSeq}-${Math.random().toString(36).slice(2, 7)}`;
    const uname = name || `${role.toLowerCase()}${userSeq}`;
    await db.run(
      'INSERT INTO users (id,name,role,department,username,password,permissions) VALUES (?,?,?,?,?,?,?)',
      [
        id,
        uname,
        role,
        department,
        `${uname}-${id}`,
        'x',
        permissions ? JSON.stringify(permissions) : null,
      ]
    );
    // createdAt 選用：沒給時沿用資料庫預設值（行為不變）
    if (createdAt !== undefined)
      await db.run('UPDATE users SET created_at = ? WHERE id = ?', [createdAt, id]);
    return { id, token: jwt.sign({ id }, JWT_SECRET), name: uname, role, department };
  }

  async function setDepartment(userId, department) {
    await db.run('UPDATE users SET department = ? WHERE id = ?', [department, userId]);
  }

  async function deactivate(userId) {
    await db.run('UPDATE users SET is_active = 0 WHERE id = ?', [userId]);
  }

  let leaveSeq = 0;
  // 直接寫入一張假單（繞過 API，用來造舊資料／特殊狀態）
  async function insertLeave(
    user,
    { dept = '', type = 'ANNUAL', status = 'PENDING', start, end, days = 1 } = {}
  ) {
    const id = `L${++leaveSeq}-${Math.random().toString(36).slice(2, 6)}`;
    await db.run(
      `INSERT INTO leave_requests (id,user_id,department_id,leave_type,start_date,end_date,days,reason,status,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        user.id,
        dept,
        type,
        start,
        end || start,
        days,
        'r',
        status,
        new Date(Date.now() + leaveSeq).toISOString(),
        new Date().toISOString(),
      ]
    );
    return id;
  }

  async function insertSchedule(user, { dept, year, month, days = [1], status = 'PENDING' }) {
    const id = `S${++leaveSeq}-${Math.random().toString(36).slice(2, 6)}`;
    const now = new Date().toISOString();
    await db.run(
      `INSERT INTO schedules (id,user_id,department_id,year,month,selected_days,total_days,status,submitted_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        user.id,
        dept === undefined ? user.department : dept,
        year,
        month,
        JSON.stringify(days),
        days.length,
        status,
        now,
        now,
        now,
      ]
    );
    return id;
  }

  const dbGet = (sql, params = []) => db.db.prepare(sql).get(...params);
  const dbAll = (sql, params = []) => db.db.prepare(sql).all(...params);

  async function close() {
    await new Promise((resolve) => {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      server.close(() => resolve());
    });
    try {
      db.db.close();
    } catch (e) {
      /* 已關 */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }

  return {
    api,
    makeUser,
    setWsServer,
    setDepartment,
    deactivate,
    insertLeave,
    insertSchedule,
    dbGet,
    dbAll,
    db,
    dir,
    close,
    addDays,
    JWT_SECRET,
  };
}

// 取得相對今天（UTC+8）的日期字串；與產品碼 todayTaipei 一致
function taipeiToday() {
  return require('../../dist/utils/leave-policy').todayTaipei();
}

module.exports = { createTestApp, addDays, taipeiToday, JWT_SECRET };
