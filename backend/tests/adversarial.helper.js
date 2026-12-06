// C 席（對抗式測試）自用 setup：不依賴 A 席的 helpers/testApp.js
// 每次 createEnv() 在 os.tmpdir() 開獨立資料夾建 SecureDatabase，不碰 backend/data/、不連 3000/3001
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');
const { SecureDatabase } = require('../dist/database-v2');
const { todayTaipei } = require('../dist/utils/leave-policy');

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production';

function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

// schedulesRoutes 的 router 是模組層級單例，同一個 jest 模組登錄表只能呼叫一次工廠
async function createEnv({ withAi = false, withDepartments = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leave-adv-'));
  const db = new SecureDatabase(path.join(dir, 'test.db'));
  await db.initialize();
  try {
    db.db.prepare('ALTER TABLE users ADD COLUMN is_active INTEGER DEFAULT 1').run();
  } catch (e) {
    /* 已存在 */
  }
  // 正式站由 knex baseline migration 建出 departments.parent_department_id（刪部門路由會查）
  try {
    db.db.prepare('ALTER TABLE departments ADD COLUMN parent_department_id TEXT').run();
  } catch (e) {
    /* 已存在 */
  }

  const { leavesRoutes } = require('../dist/routes/leaves');
  const { schedulesRoutes } = require('../dist/routes/schedules');

  const app = express();
  app.use(express.json({ limit: '10mb' })); // 與 server.js:87 一致
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));
  app.use((req, res, next) => {
    req.db = db;
    req.wsServer = null;
    next();
  });
  app.use('/api/leaves', leavesRoutes);
  app.use('/api/schedules', schedulesRoutes(db, null));
  if (withAi) app.use('/api/ai', require('../dist/routes/ai-assistant'));
  if (withDepartments)
    app.use('/api/departments', require('../dist/routes/departments').departmentRoutes);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = server.address().port;

  const U = {};
  async function addUser(key, role, dept, perms, extra = {}) {
    const id = `u-${key}`;
    const permStr =
      perms === undefined || perms === null
        ? null
        : typeof perms === 'string'
          ? perms
          : JSON.stringify(perms);
    await db.run(
      'INSERT INTO users (id,name,role,department,username,password,permissions) VALUES (?,?,?,?,?,?,?)',
      [id, key, role, dept, key, 'x', permStr]
    );
    if (extra.is_active !== undefined)
      db.db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(extra.is_active, id);
    U[key] = { id, token: jwt.sign({ id }, JWT_SECRET) };
    return U[key];
  }

  // 低階 HTTP：可送任意 raw body／content-type
  function rawCall(method, url, who, { body, contentType } = {}) {
    return new Promise((resolve, reject) => {
      const headers = {};
      if (who) headers.Authorization = `Bearer ${U[who] ? U[who].token : who}`;
      let payload;
      if (body !== undefined) {
        payload = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
        headers['Content-Type'] = contentType || 'application/json';
        headers['Content-Length'] = payload.length;
      }
      const req = http.request(
        { host: '127.0.0.1', port, path: encodeURI(url), method, headers },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json = null;
            try {
              json = JSON.parse(text);
            } catch (e) {
              /* 非 JSON */
            }
            resolve({ status: res.statusCode, json, text });
          });
        }
      );
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }
  const call = (method, url, who, body) => rawCall(method, url, who, { body });

  let seq = 0;
  async function insertLeave(
    userId,
    { dept = '', type = 'ANNUAL', status = 'PENDING', start, end, days = 1 }
  ) {
    const id = `L${++seq}-${Math.random().toString(36).slice(2, 7)}`;
    await db.run(
      `INSERT INTO leave_requests (id,user_id,department_id,leave_type,start_date,end_date,days,reason,status,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        userId,
        dept,
        type,
        start,
        end,
        days,
        'r',
        status,
        new Date(Date.now() + seq).toISOString(),
        new Date().toISOString(),
      ]
    );
    return id;
  }
  async function insertSchedule(
    userId,
    { dept = '', year, month, days = [1], status = 'PENDING' }
  ) {
    const id = `S${++seq}-${Math.random().toString(36).slice(2, 7)}`;
    await db.run(
      `INSERT INTO schedules (id,user_id,department_id,year,month,selected_days,total_days,status,submitted_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        userId,
        dept,
        year,
        month,
        JSON.stringify(days),
        days.length,
        status,
        new Date().toISOString(),
        new Date().toISOString(),
        new Date().toISOString(),
      ]
    );
    return id;
  }
  const leaveRow = (id) => db.db.prepare('SELECT * FROM leave_requests WHERE id = ?').get(id);
  const scheduleRow = (id) => db.db.prepare('SELECT * FROM schedules WHERE id = ?').get(id);

  async function close() {
    await new Promise((r) => server.close(r));
    try {
      db.db.close();
    } catch (e) {
      /* ignore */
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      /* Windows 檔案鎖，忽略 */
    }
  }

  return {
    db,
    U,
    addUser,
    call,
    rawCall,
    insertLeave,
    insertSchedule,
    leaveRow,
    scheduleRow,
    close,
    port,
  };
}

// 下個月（以台北今天為準）與再下個月
function futureMonths() {
  const T = todayTaipei();
  const yy = parseInt(T.slice(0, 4), 10);
  const mm = parseInt(T.slice(5, 7), 10);
  const next = (y, m, k) => {
    const t = m - 1 + k;
    return { year: y + Math.floor(t / 12), month: (t % 12) + 1 };
  };
  return {
    T,
    m1: next(yy, mm, 1),
    m2: next(yy, mm, 2),
    m3: next(yy, mm, 3),
    prev: next(yy, mm, -1),
  };
}

module.exports = { createEnv, addDays, futureMonths, todayTaipei, JWT_SECRET };
