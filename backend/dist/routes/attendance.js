"use strict";
const express = require('express');
const { authenticateToken } = require('../middleware/auth');
const router = express.Router();
const attendanceStore = require('../utils/attendance-store');
const calc = require('../utils/attendance-calc');
const { todayTaipei } = require('../utils/leave-policy');
const punchFixStore = require('../utils/punch-fix-store');
const absentStore = require('../utils/absent-day-store');
const { punchFixRoutes } = require('./punch-fixes');
const { notifyPunchFixClosed } = require('../utils/punch-fix-notify');

console.log('[Attendance V37.3] Module loading (With History Route)...');

// 「今天」一律是營業時區（UTC+8）的日期，與容器時區無關；重用 leave-policy 的 todayTaipei
const getTaiwanToday = todayTaipei;

// 營業時區的牆上時間（日期 + HH:mm 或 HH:mm:ss）-> 毫秒；解析不出來回 null
const wallToMs = (date, hhmm) =>
    typeof hhmm === 'string' ? calc.parseStored(date + 'T' + hhmm.trim(), date) : null;
const BAD_TIME_MSG = '\u6642\u9593\u683c\u5f0f\u4e0d\u6b63\u78ba';

// 忘記簽退門檻：公司正常班為 12 小時（10 工作 + 2 休息）。開卡超過此門檻仍未簽退
// ＝判定「可能忘記簽退」。加 1 小時緩衝（=13h），讓「準時上滿 12h、只是晚幾分鐘按簽退」
// 或「跨午夜的 12h 班」不會被誤判。要調整判準改這個常數即可。
const FORGOT_CLOCKOUT_MS = calc.FORGOT_CLOCKOUT_MS;

// 標記殘留（可能忘記簽退）紀錄：
// 依 canris 決策——**不補任何工時**（duration = 0），只標記 clockout_missing = 1（前端顯示
// 「可能未打卡」），並把 clock_out 設為 clock_in（工時 0、且非 NULL 以解開死鎖），
// 由主管用手動補登填真實時數。不再像舊版補 8 小時（不合公司 12h 班現實）。
//
// 為何要在「所有讀取路徑」跑（status / clock-in）：殘留紀錄一存在，status 會回報
// 「工作中」、canClockIn=false → 前端隱藏打卡鈕 → 清理永不觸發 → 死鎖。改在 status
// 讀取前先標記即解開。門檻用「開卡時長 > 13h」而非「date < today」，才不會把跨午夜的
// 進行中 12h 班誤標。
const flagStaleOpenRecords = async (db, userId) => {
    try {
        const openRecords = await dbCall(db, 'all',
            'SELECT id, clock_in, date FROM attendance_records WHERE user_id = ? AND clock_out IS NULL',
            [userId]
        );
        const now = Date.now();
        for (const rec of openRecords) {
            // 無時區的字串一律當 +8（與容器時區無關）；解析不出來視同損毀
            const clockInMs = calc.parseStored(rec.clock_in, rec.date);
            if (clockInMs === null || now - clockInMs > FORGOT_CLOCKOUT_MS) {
                // clock_out = clock_in → 工時 0；clock_in 損毀時退回用現在時間（仍記 0 工時）
                const clockOut = clockInMs !== null ? rec.clock_in : new Date(now).toISOString();
                // 同步寫入：不走 dbCall('run')（runAsync 不等待、錯誤會變成沒人接的 rejection）
                attendanceStore.getRawDb(db).prepare(
                    "UPDATE attendance_records SET clock_out = ?, duration_minutes = 0, status = 'OFFLINE', clockout_missing = 1 WHERE id = ?"
                ).run(clockOut, rec.id);
                console.log(`[Attendance] Flagged missing-clockout record ${rec.id} (clock_in ${rec.clock_in})`);
            }
        }
    } catch (staleErr) {
        // 標記失敗不能擋住原本的讀取/打卡流程
        console.error('[Attendance] Stale flag error:', staleErr.message);
    }
};

const dbCall = async (db, method, sql, params = []) => {
    if (!db) throw new Error('Database connection missing in request object');
    const asyncMethod = method + 'Async';
    try {
        if (typeof db[asyncMethod] === 'function') return await db[asyncMethod](sql, params);
        if (typeof db[method] === 'function') {
            if (db.constructor.name === 'Database' && typeof db.prepare === 'function') {
                const stmt = db.prepare(sql);
                if (method === 'run') return stmt.run(...params);
                if (method === 'get') return stmt.get(...params);
                if (method === 'all') return stmt.all(...params);
            }
            return await db[method](sql, params);
        }
    } catch (err) {
        console.error(`[Attendance V37.3] DB Error (${method}):`, err.message, 'SQL:', sql);
        throw err;
    }
    throw new Error(`Database method ${method} or ${asyncMethod} not found`);
};

// 補登申請 API：必須在所有帶參數的路由（/:id/resolve、PUT /:id、DELETE /:id…）之前掛上
router.use('/fixes', punchFixRoutes);

// GET / - Get attendance history (Missing in V37.2)
router.get('/', authenticateToken, async (req, res) => {
    try {
        const db = req.db;
        const currentUser = req.user;
        
        console.log(`[Attendance V37.3] History request by ${currentUser.name} (${currentUser.role})`);
        
        // Return recent records (last 3 months) to avoid overloading
        // This is necessary because the frontend fetches ALL history
        const dateLimit = calc.addDaysStr(getTaiwanToday(), -90);

        // B1 fix: EMPLOYEE can only see own records; BOSS/MANAGER can see all
        let records;
        if (currentUser.role === 'EMPLOYEE') {
            records = await dbCall(db, 'all',
                'SELECT * FROM attendance_records WHERE date >= ? AND user_id = ? ORDER BY date DESC, clock_in DESC',
                [dateLimit, currentUser.id]
            );
        } else {
            records = await dbCall(db, 'all',
                'SELECT * FROM attendance_records WHERE date >= ? ORDER BY date DESC, clock_in DESC',
                [dateLimit]
            );
        }

        res.json({
            success: true,
            records: records || []
        });
    } catch (error) {
        console.error('[Attendance V37.3] History error:', error.message);
        res.status(500).json({ success: false, error: '取得出勤記錄失敗' });
    }
});

// 目前「上班中」的紀錄：未簽退且不是待補登（待補登＝13 小時以上，不算上班中）
const openRecordsOf = (raw, userId) =>
    raw.prepare('SELECT * FROM attendance_records WHERE user_id = ? AND clock_out IS NULL ORDER BY clock_in DESC').all(userId)
        .filter((r) => !calc.isPendingFix(r, Date.now()));

// 修改／刪除打卡紀錄的「寫入＋稽核＋結案」：一個同步交易區塊（裡面不得有 await）。
// 結案（補登申請被主管直接處理）在同一個交易內，任何一步丟例外就整個回復。
// 先在交易外 ensureFixTables；建不起來只是略過結案，既有流程照常。回結案的申請 id（給推播用，HTTP 回應不帶）。
function writeAndClose(db, actor, recordId, userId, write) {
    const raw = attendanceStore.getRawDb(db);
    attendanceStore.ensureFixTables(db);
    let closedFixIds = [];
    raw.transaction(() => {
        write(raw);
        closedFixIds = punchFixStore.afterRecordWrite(raw, {
            recordId,
            userId,
            actor,
            nowMs: Date.now()
        });
    })();
    if (closedFixIds.length) console.log('[Attendance] auto-closed fix requests:', closedFixIds.join(','));
    return closedFixIds;
}

// 員工自己把「上一班」標成忘了簽退時，在交易裡丟這個以整個放棄
const SELF_FLAG_ABORT = { abort: true };

router.post('/clock-in', authenticateToken, async (req, res) => {
    try {
        const db = req.db;
        const currentUser = req.user;
        const { location_lat, location_lng, location_address, is_offline = false, client_timestamp, forgotPrevious, forgotPreviousId } = req.body;

        const today = getTaiwanToday();
        console.log(`[Attendance V37.3] Clock-in attempt by ${currentUser.name} (${currentUser.id}) for date ${today}`);

        // 先標記殘留（可能忘記簽退）紀錄，解開死鎖（見 flagStaleOpenRecords 註解）
        await flagStaleOpenRecords(db, currentUser.id);

        const raw = attendanceStore.getRawDb(db);
        // 不限日期：只要有任何「上班中」的紀錄（含昨天開卡、未滿 13 小時的跨午夜班）
        const opens = openRecordsOf(raw, currentUser.id);

        const id = 'att-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9);
        const clockInTime = client_timestamp ? new Date(client_timestamp) : new Date();
        const insertSql = "INSERT INTO attendance_records (id, user_id, date, clock_in, status, location_lat, location_lng, location_address, is_offline) VALUES (?, ?, ?, ?, 'ONLINE', ?, ?, ?, ?)";
        const insertParams = [id, currentUser.id, today, clockInTime.toISOString(), location_lat || null, location_lng || null, location_address || '', is_offline ? 1 : 0];

        // forgotPreviousId：確認當下使用者看到的那一筆。帶了就只對那一筆生效（id 不符、或已簽退／已被標記 → 放棄）；
        // 沒帶則維持舊行為（全部未簽退者）。
        const fpId = typeof forgotPreviousId === 'string' && forgotPreviousId ? forgotPreviousId : null;
        if (forgotPrevious === true && (opens.length > 0 || fpId)) {
            const targets = fpId ? opens.filter((o) => o.id === fpId) : opens;
            // 「上一班忘了打下班」：同步交易 ①把上一筆（全部未簽退者）標成待補登 ②開新的一班。
            // better-sqlite3 的交易只接受同步函式；任何一筆沒改到（changes≠1，例如別台裝置剛簽退）就整個放棄。
            const flagStmt = raw.prepare(
                "UPDATE attendance_records SET clock_out = clock_in, duration_minutes = 0, status = 'OFFLINE', clockout_missing = 1 WHERE id = ? AND clock_out IS NULL"
            );
            const insStmt = raw.prepare(insertSql);
            let aborted = targets.length === 0;
            try {
                if (!aborted) raw.transaction(() => {
                    for (const o of targets) {
                        if (flagStmt.run(o.id).changes !== 1) throw SELF_FLAG_ABORT;
                    }
                    insStmt.run(...insertParams);
                })();
            } catch (txErr) {
                if (txErr !== SELF_FLAG_ABORT) throw txErr;
                aborted = true;
            }
            if (aborted) {
                const current = openRecordsOf(raw, currentUser.id)[0] || null;
                return res.json({ success: true, message: '狀態已變更，請確認目前打卡狀態', forgotPreviousAborted: true, alreadyClockedIn: Boolean(current), record: current });
            }
            attendanceStore.audit(db, currentUser, 'ATTENDANCE_SELF_FLAG', {
                userId: currentUser.id,
                flaggedRecordIds: targets.map((o) => o.id),
                before: targets.map((o) => attendanceStore.snapshot(o)),
                newRecordId: id,
                date: today,
                reason: 'forgotPrevious',
            });
            return res.json({
                success: true,
                message: '打卡成功',
                forgotPrevious: true,
                flaggedRecordIds: targets.map((o) => o.id),
                record: { id, user_id: currentUser.id, date: today, clock_in: clockInTime.toISOString(), status: 'ONLINE' }
            });
        }

        if (opens.length > 0) {
            // 冪等：已在上班中就回 200，不新增（舊版前端收到會照常顯示上班中）
            console.log(`[Attendance V37.3] Already clocked in for ${currentUser.name}`);
            return res.json({ success: true, alreadyClockedIn: true, message: '你已經上班打卡了', record: opens[0] });
        }

        // 同步寫入（錯誤同步拋出，由下方 try/catch 回 500）
        raw.prepare(insertSql).run(...insertParams);

        console.log(`[Attendance V37.3] Clock-in success for ${currentUser.name}`);
        res.json({
            success: true,
            message: '打卡成功',
            record: { id, user_id: currentUser.id, date: today, clock_in: clockInTime.toISOString(), status: 'ONLINE' }
        });
    } catch (error) {
        console.error('[Attendance V37.3] Clock-in error:', error.message);
        res.status(500).json({ success: false, error: '打卡時發生伺服器錯誤' });
    }
});

router.post('/clock-out', authenticateToken, async (req, res) => {
    try {
        const db = req.db;
        const currentUser = req.user;
        const { location_lat, location_lng, location_address, is_offline = false, client_timestamp } = req.body;
        
        console.log(`[Attendance V37.3] Clock-out attempt by ${currentUser.name}`);

        const activeRecord = await dbCall(db, 'get',
            'SELECT * FROM attendance_records WHERE user_id = ? AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1',
            [currentUser.id]
        );

        if (!activeRecord) {
            console.log(`[Attendance V37.3] No active record found for ${currentUser.name}`);
            return res.status(400).json({ success: false, error: '尚未打卡，請先簽到' });
        }

        // 若最近一筆開卡已超過 12 小時（+緩衝）＝可能忘記簽退：不記十幾小時工時，
        // 標記「可能未打卡」（0 工時），實際時數由主管手動補登。
        const activeClockInMs = calc.parseStored(activeRecord.clock_in, activeRecord.date);
        if (activeClockInMs === null || Date.now() - activeClockInMs > FORGOT_CLOCKOUT_MS) {
            const flaggedClockOut = activeClockInMs !== null ? activeRecord.clock_in : new Date().toISOString();
            attendanceStore.getRawDb(db).prepare(
                "UPDATE attendance_records SET clock_out = ?, duration_minutes = 0, status = 'OFFLINE', clockout_missing = 1 WHERE id = ?"
            ).run(flaggedClockOut, activeRecord.id);
            await flagStaleOpenRecords(db, currentUser.id); // 其他更舊的殘留一併標記
            console.log(`[Attendance] Clock-out on stale record ${activeRecord.id} → flagged missing-clockout`);
            return res.json({
                success: true,
                message: '已超過 13 小時沒有下班卡，請補上下班時間',
                attemptedAt: new Date(Date.now()).toISOString(),
                record: { ...activeRecord, clock_out: flaggedClockOut, duration_minutes: 0, status: 'OFFLINE', clockout_missing: 1 }
            });
        }

        const clockOutTime = client_timestamp ? new Date(client_timestamp) : new Date();
        const durationMinutes = calc.minutesBetween(activeClockInMs, clockOutTime.getTime());

        attendanceStore.getRawDb(db).prepare(
            "UPDATE attendance_records SET clock_out = ?, duration_minutes = ?, status = 'OFFLINE', location_lat = ?, location_lng = ?, location_address = ?, is_offline = ? WHERE id = ?"
        ).run(clockOutTime.toISOString(), durationMinutes, activeRecord.location_lat != null ? activeRecord.location_lat : (location_lat || null), activeRecord.location_lng != null ? activeRecord.location_lng : (location_lng || null), activeRecord.location_address || location_address || null, is_offline ? 1 : 0, activeRecord.id);
        
        console.log(`[Attendance V37.3] Clock-out success for ${currentUser.name}, duration: ${durationMinutes} mins`);

        // B9 fix: Warn if shift exceeds 16 hours (960 minutes)
        const response = {
            success: true,
            message: '簽退成功',
            record: { ...activeRecord, clock_out: clockOutTime.toISOString(), duration_minutes: durationMinutes, status: 'OFFLINE' }
        };
        if (durationMinutes > 960) {
            response.warning = '班次超過16小時，請確認是否正確';
        }
        res.json(response);
    } catch (error) {
        console.error('[Attendance V37.3] Clock-out error:', error.message);
        res.status(500).json({ success: false, error: '簽退時發生伺服器錯誤' });
    }
});

router.get('/status', authenticateToken, async (req, res) => {
    try {
        // Prevent caching
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');
        res.set('Surrogate-Control', 'no-store');

        const db = req.db;
        const currentUser = req.user;
        const today = getTaiwanToday();

        // 死鎖修復核心：status 讀取前先標記殘留（可能忘記簽退）紀錄，
        // 否則舊的未簽退紀錄會讓前端永遠顯示「工作中 已上 N 小時」且無法打卡
        await flagStaleOpenRecords(db, currentUser.id);

        // 先找任何「上班中」的紀錄（含昨天開卡、尚未簽退的跨午夜班），再找今天最新一筆
        const raw = attendanceStore.getRawDb(db);
        let record = openRecordsOf(raw, currentUser.id)[0] || null;
        if (!record) {
            record = await dbCall(db, 'get',
                'SELECT * FROM attendance_records WHERE user_id = ? AND date = ? ORDER BY clock_in DESC LIMIT 1',
                [currentUser.id, today]
            );
        }

        let status = 'NOT_CLOCKED_IN';
        let canClockIn = true;
        let canClockOut = false;

        if (record) {
            if (!record.clock_out) {
                status = 'CLOCKED_IN';
                canClockIn = false;
                canClockOut = true;
            } else {
                status = 'CLOCKED_OUT';
                canClockIn = true;
                canClockOut = false;
            }
        }

        // 週日起算（維持現行行為），以營業日計算、不受容器時區影響
        const weekStartStr = calc.weekStartSunday(today);
        
        const weekStats = await dbCall(db, 'get',
            'SELECT COUNT(DISTINCT date) as total_days, SUM(duration_minutes) as total_minutes FROM attendance_records WHERE user_id = ? AND date >= ?',
            [currentUser.id, weekStartStr]
        );
        
        const totalMinutes = weekStats ? (weekStats.total_minutes || 0) : 0;
        const totalHours = Math.floor(totalMinutes / 60);
        const remainingMinutes = totalMinutes % 60;
        
        res.json({
            success: true,
            today: { date: today, status, record: record || null, canClockIn, canClockOut },
            week: { total_days: weekStats ? (weekStats.total_days || 0) : 0, total_minutes: totalMinutes, total_work_time: totalHours + 'h ' + remainingMinutes + 'm' }
        });
    } catch (error) {
        console.error('[Attendance V37.3] Status error:', error.message);
        res.status(500).json({ success: false, error: '取得狀態失敗' });
    }
});


// POST /manual - Manual attendance entry by supervisor
// 同日有「待補登或未簽退」的那筆時，內部轉 resolveMissing（不再回「已有完整打卡記錄」）。
router.post('/manual', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const currentUser = req.user;
    const { userId, date, clockIn, clockOut, reason } = req.body;

    // Permission check
    if (currentUser.role !== 'BOSS' && currentUser.role !== 'MANAGER' && currentUser.role !== 'SUPERVISOR') {
      return res.status(403).json({ error: '權限不足' });
    }

    // Validate required fields
    if (!userId || !date || !clockIn || !clockOut || !reason) {
      return res.status(400).json({ error: '缺少必要欄位' });
    }

    // Check if user exists
    const targetUser = await dbCall(db, 'get', 'SELECT * FROM users WHERE id = ?', [userId]);
    if (!targetUser) {
      return res.status(404).json({ error: '用戶不存在' });
    }

    // 角色細則只寫在 checkManagePermission（BOSS／MANAGER／SUPERVISOR 各自的處理範圍）
    const perm = attendanceStore.checkManagePermission(currentUser, targetUser);
    if (!perm.ok) return res.status(perm.status).json({ error: perm.error });

    // 同日要處理的那筆：待補登／未簽退優先，其次最晚的
    const raw = attendanceStore.getRawDb(db);
    const existing = raw
      .prepare(
        'SELECT * FROM attendance_records WHERE user_id = ? AND date = ? ORDER BY (clock_out IS NULL OR clockout_missing = 1) DESC, clock_in DESC'
      )
      .get(userId, date);

    if (existing) {
      if (existing.clock_out && Number(existing.clockout_missing) !== 1) {
        return res.status(400).json({ error: '該日期已有完整打卡記錄' });
      }
      const result = attendanceStore.resolveMissing(db, {
        id: existing.id,
        clockOut,
        reason,
        actor: currentUser,
      });
      if (!result.ok) return res.status(result.status).json({ error: result.error });
      notifyPunchFixClosed(req, result.closedFixIds);
      return res.json({ success: true, mode: 'update', record: attendanceStore.formatRecord(result.row) });
    }

    // No existing record - CREATE mode
    const created = attendanceStore.insertManual(db, { userId, date, clockIn, clockOut, reason, actor: currentUser });
    if (!created.ok) return res.status(created.status).json({ error: created.error });
    notifyPunchFixClosed(req, created.closedFixIds);
    res.json({ success: true, mode: 'create', record: attendanceStore.formatRecord(created.row) });
  } catch (error) {
    console.error('Manual attendance error:', error);
    res.status(500).json({ error: '伺服器內部錯誤' });
  }
});

// POST /:id/resolve - 補登下班（待補登或未簽退的那一筆）
// body: { clockOut:'HH:mm', clockOutDate?:'YYYY-MM-DD'（只能是紀錄當天或隔天，預設當天）, reason }
router.post('/:id/resolve', authenticateToken, (req, res) => {
  try {
    const { clockOut, clockOutDate, reason } = req.body || {};
    const result = attendanceStore.resolveMissing(req.db, {
      id: req.params.id,
      clockOut,
      clockOutDate,
      reason,
      actor: req.user,
    });
    if (!result.ok) return res.status(result.status).json({ success: false, error: result.error });
    notifyPunchFixClosed(req, result.closedFixIds);
    res.json({ success: true, record: attendanceStore.formatRecord(result.row), before: result.before });
  } catch (error) {
    console.error('[Attendance] resolve error:', error.message);
    res.status(500).json({ success: false, error: '伺服器內部錯誤' });
  }
});


// ---------------------------------------------------------------------------
// GET /today - 今日出勤總覽（唯讀）。BOSS／MANAGER 全部（可帶 ?department=）；
// SUPERVISOR 只回自己部門；EMPLOYEE 403。判定全在 attendance-calc.buildRoster。
// ---------------------------------------------------------------------------
router.get('/today', authenticateToken, (req, res) => {
  try {
    const currentUser = req.user;
    if (currentUser.role !== 'BOSS' && currentUser.role !== 'MANAGER' && currentUser.role !== 'SUPERVISOR') {
      return res.status(403).json({ success: false, error: '權限不足' });
    }
    const raw = attendanceStore.getRawDb(req.db);
    const nowMs = Date.now();
    const today = calc.bizToday(nowMs);

    let dept = null; // null＝不限部門
    if (currentUser.role === 'SUPERVISOR') dept = currentUser.department || '';
    else if (typeof req.query.department === 'string' && req.query.department) dept = req.query.department;

    const users = dept === null ? raw.prepare('SELECT * FROM users').all() : dept === '' ? [] : raw.prepare('SELECT * FROM users WHERE department = ?').all(dept);
    const rosterUsers = users.map((u) => ({
      id: u.id,
      name: u.name,
      department: u.department,
      role: u.role,
      is_active: u.is_active,
      exclude_from_attendance: u.exclude_from_attendance,
    }));

    // 今天的紀錄，加上近 30 天內「待補登或未簽退」的候選（再由 isPendingFix 過濾，不依賴當事人有沒有再開 app）
    const records = raw
      .prepare('SELECT * FROM attendance_records WHERE date = ? OR ((clockout_missing = 1 OR clock_out IS NULL) AND date >= ?)')
      .all(today, calc.addDaysStr(today, -30));
    const leaves = raw
      .prepare("SELECT * FROM leave_requests WHERE status = 'APPROVED' AND start_date <= ? AND end_date >= ?")
      .all(today, today);
    const schedules = raw
      .prepare("SELECT * FROM schedules WHERE status = 'APPROVED' AND year = ? AND month = ?")
      .all(Number(today.slice(0, 4)), Number(today.slice(5, 7)));

    const allRules = attendanceStore.getShiftRules(raw);
    const rules = {};
    for (const r of allRules) {
      if (dept === null || r.departmentId === dept) rules[r.departmentId] = { startTime: r.startTime, graceMinutes: r.graceMinutes };
    }

    // 標記「不用設時間」的部門，範圍與 rules 相同（dept === null 不限；'' 為 []）
    const noFixedDepartments = dept === null ? attendanceStore.getNoFixedDepts(raw) : attendanceStore.getNoFixedDepts(raw, dept);

    const roster = calc.buildRoster({ users: rosterUsers, records, leaves, schedules, rules, nowMs });
    const deptOf = new Map(rosterUsers.map((u) => [u.id, u.department || '']));
    // canManage：目前登入者能不能補登／處理這個人的紀錄（規則與 checkManagePermission 一致），前端據此顯示按鈕
    const userById = new Map(rosterUsers.map((u) => [u.id, u]));
    const canManageUser = (uid) => attendanceStore.checkManagePermission(currentUser, userById.get(uid)).ok === true;

    // 補登申請的新欄位：查詢失敗不得讓 /today 變 500。失敗時 fixReview 回 0、其餘新欄位省略。
    let fixReview = { pending: 0, overdue: 0 };
    let requestedIds = null; // 已有「等確認」申請的待補登紀錄 id
    let bossSelfCount = null;
    try {
      const review = punchFixStore.countForReview(req.db, { actor: currentUser, nowMs });
      const ids = punchFixStore.pendingRecordIds(
        req.db,
        roster.pendingFixes.map((p) => p.recordId)
      );
      const self =
        currentUser.role === 'BOSS' || currentUser.role === 'MANAGER'
          ? punchFixStore.bossSelfCount(req.db, { nowMs })
          : null;
      fixReview = review;
      requestedIds = ids;
      bossSelfCount = self;
    } catch (fixErr) {
      console.error('[Attendance] today fix fields error:', fixErr && fixErr.message);
    }
    const daysAgoOf = (date) =>
      Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(date + 'T00:00:00Z')) / 86400000);

    // 整天沒打卡（第二期）：只列登入者有權處理、且在目前部門篩選內的人。
    // 查詢失敗時省略整個欄位，其他欄位照常。
    let absentDays = null;
    try {
      const visibleIds = rosterUsers.filter((u) => canManageUser(u.id)).map((u) => u.id);
      absentDays = absentStore.listAbsentDays(req.db, { userIds: visibleIds, nowMs }).map((a) => ({
        userId: a.userId,
        name: userById.get(a.userId).name,
        department: deptOf.get(a.userId) || '',
        date: a.date,
        daysAgo: daysAgoOf(a.date),
        status: a.status,
        reply: a.reply,
        note: a.note,
      }));
    } catch (absentErr) {
      console.error('[Attendance] today absentDays error:', absentErr && absentErr.message);
      absentDays = null;
    }

    res.json({
      success: true,
      date: roster.date,
      nowIso: new Date(nowMs).toISOString(),
      summary: roster.summary,
      rows: roster.rows.map((r) => ({ ...r, canManage: canManageUser(r.userId) })),
      pendingFixes: roster.pendingFixes.map((p) => ({
        recordId: p.recordId,
        userId: p.userId,
        name: p.name,
        department: deptOf.get(p.userId) || '',
        date: p.date,
        clockIn: p.clockIn,
        clockInAt: p.clockInMs === null ? null : new Date(p.clockInMs).toISOString(),
        canManage: canManageUser(p.userId),
        ...(requestedIds
          ? { requestStatus: requestedIds.has(p.recordId) ? 'PENDING' : null, daysAgo: daysAgoOf(p.date) }
          : {}),
      })),
      rules,
      noFixedDepartments,
      fixReview,
      ...(bossSelfCount !== null ? { bossSelfCount } : {}),
      ...(absentDays !== null ? { absentDays } : {}),
    });
  } catch (error) {
    console.error('[Attendance] today error:', error.message);
    res.status(500).json({ success: false, error: '取得今日出勤失敗' });
  }
});

// ---------------------------------------------------------------------------
// GET /days?from&to&department&userId - 一人一天一列（唯讀）。
// 權限與範圍同既有 GET /（EMPLOYEE 只看自己，其餘看全部）。預設近 30 天、最長 93 天。
// ---------------------------------------------------------------------------
router.get('/days', authenticateToken, (req, res) => {
  try {
    const currentUser = req.user;
    const raw = attendanceStore.getRawDb(req.db);
    const nowMs = Date.now();
    const today = calc.bizToday(nowMs);
    const to = typeof req.query.to === 'string' && req.query.to ? req.query.to : today;
    const from = typeof req.query.from === 'string' && req.query.from ? req.query.from : calc.addDaysStr(to, -29);
    if (!calc.isValidDateStr(from) || !calc.isValidDateStr(to)) {
      return res.status(400).json({ success: false, error: '日期格式需為 YYYY-MM-DD' });
    }
    if (from > to) return res.status(400).json({ success: false, error: '起日不能晚於迄日' });
    const span = Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000) + 1;
    if (span > 93) return res.status(400).json({ success: false, error: '查詢區間最長 93 天' });

    const userId = currentUser.role === 'EMPLOYEE' ? currentUser.id : (typeof req.query.userId === 'string' && req.query.userId ? req.query.userId : null);
    const department = currentUser.role !== 'EMPLOYEE' && typeof req.query.department === 'string' && req.query.department ? req.query.department : null;

    const users = new Map(raw.prepare('SELECT * FROM users').all().map((u) => [u.id, u]));
    let records = userId
      ? raw.prepare('SELECT * FROM attendance_records WHERE date >= ? AND date <= ? AND user_id = ?').all(from, to, userId)
      : raw.prepare('SELECT * FROM attendance_records WHERE date >= ? AND date <= ?').all(from, to);
    if (department) records = records.filter((r) => users.get(r.user_id) && users.get(r.user_id).department === department);

    const rules = {};
    for (const r of attendanceStore.getShiftRules(raw)) rules[r.departmentId] = r;
    const leaves = raw
      .prepare("SELECT * FROM leave_requests WHERE status = 'APPROVED' AND start_date <= ? AND end_date >= ?")
      .all(to, from);
    const isHalfLeave = (uid, date) =>
      leaves.some(
        (l) =>
          l.user_id === uid &&
          l.start_date <= date &&
          date <= l.end_date &&
          ((l.start_date === date && l.start_period && l.start_period !== 'FULL') ||
            (l.end_date === date && l.end_period && l.end_period !== 'FULL'))
      );

    const groups = calc.groupUserDays(records, nowMs);
    const rows = groups.map((g) => {
      const u = users.get(g.userId);
      const rule = u ? rules[u.department] : null;
      const half = isHalfLeave(g.userId, g.date);
      let late = null;
      let lateMinutes = null;
      if (rule && !half && g.firstInMs !== null && calc.bizDate(g.firstInMs) === g.date) {
        late = calc.isLate(g.firstInMs, rule);
        lateMinutes = late ? calc.lateMinutes(g.firstInMs, rule) : null;
      }
      return {
        userId: g.userId,
        name: u && u.name ? u.name : '已刪除的使用者',
        department: u ? u.department || '' : '',
        canManage: attendanceStore.checkManagePermission(currentUser, u).ok === true,
        date: g.date,
        firstClockIn: g.firstClockIn,
        lastClockOut: g.lastClockOut,
        minutes: g.minutes,
        working: g.working,
        done: g.done,
        pending: g.pending,
        pendingCount: g.pendingCount,
        manualCount: g.manualCount,
        hasManual: g.hasManual,
        mismatch: g.mismatch,
        timeError: g.timeError,
        late,
        lateMinutes,
        halfLeave: half,
        shifts: g.shifts.map((x) => ({
          id: x.id,
          clockIn: x.clockIn,
          clockOut: x.clockOut,
          minutes: x.minutes,
          open: x.open,
          pending: x.pending,
          manual: x.manual,
          mismatch: x.mismatch,
          timeError: x.timeError,
        })),
      };
    });
    rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.userId < b.userId ? -1 : 1));

    // 數字（計畫 4.5）：出勤天數＝依日期去重且至少一筆非待補登；總工時與平均工時排除待補登
    const tally = (list) => {
      const attended = list.filter((r) => r.done || r.working);
      const doneDays = list.filter((r) => r.done);
      const totalMinutes = list.reduce((n, r) => n + r.minutes, 0);
      return {
        attendanceDays: attended.length,
        totalMinutes,
        avgMinutes: doneDays.length ? Math.round(totalMinutes / doneDays.length) : 0,
        pendingCount: list.reduce((n, r) => n + r.pendingCount, 0),
        manualCount: list.reduce((n, r) => n + r.manualCount, 0),
        lateCount: list.filter((r) => r.late === true).length,
      };
    };
    const byUser = {};
    for (const r of rows) (byUser[r.userId] = byUser[r.userId] || []).push(r);
    const perUser = {};
    for (const k of Object.keys(byUser)) perUser[k] = tally(byUser[k]);

    res.json({ success: true, from, to, rows, summary: tally(rows), byUser: perUser });
  } catch (error) {
    console.error('[Attendance] days error:', error.message);
    res.status(500).json({ success: false, error: '取得出勤明細失敗' });
  }
});

// ---------------------------------------------------------------------------
// PATCH /:id/location - 員工打卡後在背景補上位置。只有紀錄本人、只限今天或昨天的紀錄、
// 座標範圍檢查；只在該筆原本沒有座標時寫入，不覆蓋。
// ---------------------------------------------------------------------------
router.patch('/:id/location', authenticateToken, (req, res) => {
  try {
    const currentUser = req.user;
    const raw = attendanceStore.getRawDb(req.db);
    const rec = raw.prepare('SELECT * FROM attendance_records WHERE id = ?').get(req.params.id);
    if (!rec) return res.status(404).json({ success: false, error: '記錄不存在' });
    if (rec.user_id !== currentUser.id) return res.status(403).json({ success: false, error: '只能更新自己的打卡位置' });
    const today = getTaiwanToday();
    if (rec.date !== today && rec.date !== calc.addDaysStr(today, -1)) {
      return res.status(400).json({ success: false, error: '只能補今天或昨天的打卡位置' });
    }
    const { lat, lng, address } = req.body || {};
    if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return res.status(400).json({ success: false, error: '座標不正確' });
    }
    const addr = typeof address === 'string' ? address.slice(0, 200) : '';
    const info = raw
      .prepare('UPDATE attendance_records SET location_lat = ?, location_lng = ?, location_address = ? WHERE id = ? AND user_id = ? AND location_lat IS NULL')
      .run(lat, lng, addr, rec.id, currentUser.id);
    res.json({ success: true, updated: info.changes === 1 });
  } catch (error) {
    console.error('[Attendance] location error:', error.message);
    res.status(500).json({ success: false, error: '更新位置失敗' });
  }
});

// GET /shift-rules - 各部門上班時間設定（遲到判定用）
// 非 EMPLOYEE 可讀；SUPERVISOR 只回自己的部門（部門為空則回空）。表不存在視為沒有規則。
router.get('/shift-rules', authenticateToken, (req, res) => {
  try {
    const currentUser = req.user;
    if (currentUser.role === 'EMPLOYEE') {
      return res.status(403).json({ success: false, error: '權限不足' });
    }
    let rules;
    let noFixedDepartments;
    if (currentUser.role === 'SUPERVISOR') {
      rules = currentUser.department ? attendanceStore.getShiftRules(req.db, currentUser.department) : [];
      noFixedDepartments = currentUser.department ? attendanceStore.getNoFixedDepts(req.db, currentUser.department) : [];
    } else {
      rules = attendanceStore.getShiftRules(req.db);
      noFixedDepartments = attendanceStore.getNoFixedDepts(req.db);
    }
    res.json({ success: true, rules, noFixedDepartments });
  } catch (error) {
    console.error('[Attendance] shift-rules read error:', error.message);
    res.status(500).json({ success: false, error: '取得上班時間設定失敗' });
  }
});

// PUT /shift-rules/:departmentId - 設定或取消（startTime=null）某部門的上班時間；只有 BOSS／MANAGER
router.put('/shift-rules/:departmentId', authenticateToken, (req, res) => {
  try {
    const currentUser = req.user;
    if (currentUser.role !== 'BOSS' && currentUser.role !== 'MANAGER') {
      return res.status(403).json({ success: false, error: '只有老闆或經理可以設定上班時間' });
    }
    const { departmentId } = req.params;
    const body = req.body || {};
    const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
    // 有 noFixedHours 或 replaceTime 任一鍵＝新路徑（標記／復原）；其餘走原本的時間設定，行為不變
    if (has('noFixedHours') || has('replaceTime')) {
      if (has('startTime') || has('graceMinutes')) {
        return res.status(400).json({ success: false, error: 'noFixedHours 不能與 startTime、graceMinutes 同時送出' });
      }
      const r = attendanceStore.setNoFixedHours(req.db, {
        departmentId,
        noFixedHours: body.noFixedHours,
        replaceTime: has('replaceTime') ? body.replaceTime : undefined,
        actor: currentUser,
      });
      if (!r.ok) {
        return res.status(r.status).json({ success: false, error: r.error, ...(r.rule !== undefined ? { rule: r.rule } : {}) });
      }
      // 沒有實際變更（重複標記、復原不存在的）不寫稽核
      if (r.changed) {
        attendanceStore.audit(req.db, currentUser, 'ATTENDANCE_RULE_SET', {
          departmentId,
          before: r.before,
          after: r.after,
        });
      }
      return res.json({ success: true, rule: r.after });
    }
    const { startTime, graceMinutes } = body;
    const result = attendanceStore.setShiftRule(req.db, { departmentId, startTime, graceMinutes, actor: currentUser });
    if (!result.ok) {
      return res.status(400).json({ success: false, error: result.error });
    }
    // 稽核失敗不影響主要操作（audit 內部已吞掉錯誤並記錄）
    attendanceStore.audit(req.db, currentUser, 'ATTENDANCE_RULE_SET', {
      departmentId,
      before: result.before,
      after: result.after,
    });
    res.json({ success: true, rule: result.after });
  } catch (error) {
    console.error('[Attendance] shift-rules write error:', error.message);
    res.status(500).json({ success: false, error: '儲存上班時間設定失敗' });
  }
});

// PUT /manual/:id - Update manual attendance record
router.put('/manual/:id', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const currentUser = req.user;
    const { id } = req.params;
    const { clockIn, clockOut, reason } = req.body;

    // Permission check
    if (currentUser.role !== 'BOSS' && currentUser.role !== 'MANAGER' && currentUser.role !== 'SUPERVISOR') {
      return res.status(403).json({ error: '權限不足' });
    }

    // Get existing record
    const existing = await dbCall(db, 'get', 'SELECT * FROM attendance_records WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: '記錄不存在' });
    }

    // Only allow editing manual records
    if (!existing.is_manual) {
      return res.status(400).json({ error: '只能修改補登記錄' });
    }

    // 處理範圍依角色，規則只寫在 checkManagePermission（與補登規則一致）
    {
      const targetUser = await dbCall(db, 'get', 'SELECT * FROM users WHERE id = ?', [existing.user_id]);
      const perm = attendanceStore.checkManagePermission(currentUser, targetUser);
      if (!perm.ok) return res.status(perm.status).json({ error: perm.error });
    }

    const date = existing.date;
    const existingInMs = calc.parseStored(existing.clock_in, date);
    const inProvided = Boolean(clockIn);
    const outProvided = Boolean(clockOut);
    const inMs = inProvided ? wallToMs(date, clockIn) : existingInMs;
    let outMs = outProvided ? wallToMs(date, clockOut) : null;
    if ((inProvided && inMs === null) || (outProvided && outMs === null)) {
      return res.status(400).json({ error: BAD_TIME_MSG });
    }

    const now = new Date().toISOString();
    const newReason = reason || existing.manual_reason;

    // 佔位值不算下班：待補登紀錄的 clock_out 是複製 clock_in 的佔位值（見計畫 4.4）
    if (attendanceStore.isPlaceholderOut(existing, outProvided ? outMs : null)) {
      if (inProvided && inMs === null) return res.status(400).json({ error: BAD_TIME_MSG });
      let updatedPh;
      const closedPh = writeAndClose(db, currentUser, id, existing.user_id, (tx) => {
        tx
          .prepare('UPDATE attendance_records SET clock_in = ?, manual_reason = ?, manual_at = ? WHERE id = ?')
          .run(inProvided ? new Date(inMs).toISOString() : existing.clock_in, newReason, now, id);
        updatedPh = tx.prepare('SELECT * FROM attendance_records WHERE id = ?').get(id);
        attendanceStore.audit(tx, currentUser, 'ATTENDANCE_EDIT', {
          recordId: id,
          userId: existing.user_id,
          date: existing.date,
          before: attendanceStore.snapshot(existing),
          after: attendanceStore.snapshot(updatedPh),
          reason: reason || null,
          clockOutIgnored: true,
        });
      });
      notifyPunchFixClosed(req, closedPh);
      return res.json({
        success: true,
        clockOutIgnored: true,
        record: attendanceStore.formatRecord(updatedPh),
      });
    }

    let update;
    if (!inProvided && !outProvided) {
      // 只改原因：不動任何時間與工時
      update = { sql: 'UPDATE attendance_records SET manual_reason = ?, manual_at = ? WHERE id = ?', params: [newReason, now, id] };
    } else {
      if (!outProvided) outMs = calc.parseStored(existing.clock_out, date);
      if (inMs === null || outMs === null) return res.status(400).json({ error: BAD_TIME_MSG });
      const bad = attendanceStore.validateTimes(inMs, outMs, Date.now());
      if (bad) return res.status(400).json({ error: bad });
      const durationMinutes = calc.minutesBetween(inMs, outMs);
      update = {
        sql: 'UPDATE attendance_records SET clock_in = ?, clock_out = ?, duration_minutes = ?, work_hours = ?, status = ?, clockout_missing = 0, manual_reason = ?, manual_at = ? WHERE id = ?',
        params: [
          inProvided ? new Date(inMs).toISOString() : existing.clock_in,
          outProvided ? new Date(outMs).toISOString() : existing.clock_out,
          durationMinutes,
          (durationMinutes / 60).toFixed(2),
          'OFFLINE',
          newReason,
          now,
          id,
        ],
      };
    }
    let updated;
    const closedIds = writeAndClose(db, currentUser, id, existing.user_id, (tx) => {
      tx.prepare(update.sql).run(...update.params);
      updated = tx.prepare('SELECT * FROM attendance_records WHERE id = ?').get(id);
      attendanceStore.audit(tx, currentUser, 'ATTENDANCE_EDIT', {
        recordId: id,
        userId: existing.user_id,
        date: existing.date,
        before: attendanceStore.snapshot(existing),
        after: attendanceStore.snapshot(updated),
        reason: reason || null,
      });
    });

    notifyPunchFixClosed(req, closedIds);
    res.json({ success: true, record: attendanceStore.formatRecord(updated) });
  } catch (error) {
    console.error('Update manual attendance error:', error);
    res.status(500).json({ error: '伺服器內部錯誤' });
  }
});


// DELETE /:id - Delete attendance record
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const currentUser = req.user;
    const { id } = req.params;

    // Permission check - only BOSS, MANAGER, SUPERVISOR can delete
    if (currentUser.role !== 'BOSS' && currentUser.role !== 'MANAGER' && currentUser.role !== 'SUPERVISOR') {
      return res.status(403).json({ error: '權限不足' });
    }

    // Get existing record
    const existing = await dbCall(db, 'get', 'SELECT * FROM attendance_records WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: '記錄不存在' });
    }

    // 處理範圍依角色，規則只寫在 checkManagePermission（與補登規則一致）
    {
      const targetUser = await dbCall(db, 'get', 'SELECT * FROM users WHERE id = ?', [existing.user_id]);
      const perm = attendanceStore.checkManagePermission(currentUser, targetUser);
      if (!perm.ok) return res.status(perm.status).json({ error: perm.error });
    }

    // 同步刪除，成功後留稽核（含整筆刪除前的內容，可供備查還原）
    let deleted = false;
    const closedDel = writeAndClose(db, currentUser, id, existing.user_id, (tx) => {
      const info = tx.prepare('DELETE FROM attendance_records WHERE id = ?').run(id);
      deleted = info.changes > 0;
      if (!deleted) return;
      attendanceStore.audit(
        tx,
        currentUser,
        'ATTENDANCE_DELETE',
        { recordId: id, userId: existing.user_id, date: existing.date, before: existing, after: null },
        'DANGER'
      );
    });
    notifyPunchFixClosed(req, closedDel);
    if (!deleted) return res.status(404).json({ error: '記錄不存在' });

    console.log('[Attendance] Deleted record:', id, 'by:', currentUser.name);

    res.json({
      success: true,
      message: '打卡記錄已刪除'
    });

  } catch (error) {
    console.error('Delete attendance error:', error);
    res.status(500).json({ error: '伺服器內部錯誤' });
  }
});


// PUT /api/attendance/:id - 編輯打卡紀錄（只有 BOSS）
router.put('/:id', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const currentUser = req.user;
    const { id } = req.params;
    const { clock_in, clock_out, notes } = req.body;

    if (currentUser.role !== 'BOSS') {
      return res.status(403).json({ error: '只有老闆可以編輯打卡記錄' });
    }

    const existing = await db.get('SELECT * FROM attendance_records WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: '打卡記錄不存在' });
    }

    // 時間字串一律以營業時區（+8）解析（無時區者當 +8），新寫入存 UTC ISO
    let inMs = null;
    let outMs = null;
    if (clock_in) {
      inMs = calc.parseStored(String(clock_in), existing.date);
      if (inMs === null) return res.status(400).json({ error: BAD_TIME_MSG });
    }
    if (clock_out) {
      outMs = calc.parseStored(String(clock_out), existing.date);
      if (outMs === null) return res.status(400).json({ error: BAD_TIME_MSG });
    }

    // 佔位值不算下班：待補登紀錄的 clock_out 是複製 clock_in 的佔位值，
    // 送來的下班時間空白或等於原本的 clock_in（到分鐘）→ 視為沒提供下班
    const clockOutIgnored = attendanceStore.isPlaceholderOut(existing, clock_out ? outMs : null);

    let newIn = existing.clock_in;
    let newOut = existing.clock_out;
    let durationMinutes = existing.duration_minutes;
    let clearFlag = false;
    if (clock_in) newIn = new Date(inMs).toISOString();

    if (!clockOutIgnored) {
      if (clock_out) newOut = new Date(outMs).toISOString();
      const effIn = clock_in ? inMs : calc.parseStored(existing.clock_in, existing.date);
      const effOut = clock_out ? outMs : null;
      if (clock_in || clock_out) {
        // 有改時間才驗證（下班晚於上班、不超過 16 小時、不晚於現在）；沒有下班（仍未簽退）就不驗
        const finalOut = clock_out ? outMs : calc.parseStored(existing.clock_out, existing.date);
        if (finalOut !== null && effIn !== null) {
          const bad = attendanceStore.validateTimes(effIn, finalOut, Date.now());
          if (bad) return res.status(400).json({ error: bad });
        }
        if (clock_in && clock_out) {
          durationMinutes = calc.minutesBetween(inMs, outMs);
        } else if (effOut !== null && Number(existing.clockout_missing) === 1 && effIn !== null) {
          // 待補登紀錄補上有效下班：工時一併算出，旗標歸零
          durationMinutes = calc.minutesBetween(effIn, effOut);
        } else if (effOut !== null && effIn !== null && (existing.clock_out === null || existing.clock_out === undefined)) {
          // 還沒簽退（非漏卡標記）的紀錄補上下班：工時一併算出，否則 duration 會維持 NULL
          durationMinutes = calc.minutesBetween(effIn, effOut);
        }
        if (Number(existing.clockout_missing) === 1 && clock_out) clearFlag = true;
      }
    }

    // 老闆編輯不動 is_manual／manual_by／manual_at；有送非空白的 notes 才寫進 manual_reason
    const note = typeof notes === 'string' ? notes.trim() : '';
    // 寫入＋稽核＋結案是同一個同步交易（上面最後一個 await 之後到這裡都沒有 await）
    let updated;
    const closedPut = writeAndClose(db, currentUser, id, existing.user_id, (tx) => {
      tx
        .prepare(
          'UPDATE attendance_records SET clock_in = ?, clock_out = ?, duration_minutes = ?, clockout_missing = ?, manual_reason = ? WHERE id = ?'
        )
        .run(
          newIn,
          newOut,
          durationMinutes,
          clearFlag ? 0 : existing.clockout_missing === undefined ? 0 : existing.clockout_missing,
          note ? note : existing.manual_reason,
          id
        );
      updated = tx.prepare('SELECT * FROM attendance_records WHERE id = ?').get(id);
      attendanceStore.audit(tx, currentUser, 'ATTENDANCE_EDIT', {
        recordId: id,
        userId: existing.user_id,
        date: existing.date,
        before: attendanceStore.snapshot(existing),
        after: attendanceStore.snapshot(updated),
        reason: note || null,
        clockOutIgnored: clockOutIgnored && Boolean(clock_out) ? true : undefined,
      });
    });

    notifyPunchFixClosed(req, closedPut);
    const body = { message: '打卡記錄已更新', record: updated };
    if (clockOutIgnored) body.clockOutIgnored = true;
    res.json(body);

  } catch (error) {
    console.error('編輯打卡記錄錯誤:', error);
    res.status(500).json({ error: '伺服器內部錯誤' });
  }
});

exports.attendanceRoutes = router;
console.log('[Attendance V37.3] Module export complete. Exported as attendanceRoutes.');


