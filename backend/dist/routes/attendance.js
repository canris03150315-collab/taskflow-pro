"use strict";
const express = require('express');
const { authenticateToken } = require('../middleware/auth');
const router = express.Router();
const attendanceStore = require('../utils/attendance-store');
const calc = require('../utils/attendance-calc');
const { todayTaipei } = require('../utils/leave-policy');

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

router.post('/clock-in', authenticateToken, async (req, res) => {
    try {
        const db = req.db;
        const currentUser = req.user;
        const { location_lat, location_lng, location_address, is_offline = false, client_timestamp } = req.body;
        
        const today = getTaiwanToday();
        console.log(`[Attendance V37.3] Clock-in attempt by ${currentUser.name} (${currentUser.id}) for date ${today}`);

        // 先標記殘留（可能忘記簽退）紀錄，解開死鎖（見 flagStaleOpenRecords 註解）
        await flagStaleOpenRecords(db, currentUser.id);

        const activeRecord = await dbCall(db, 'get',
            'SELECT id FROM attendance_records WHERE user_id = ? AND clock_out IS NULL AND date = ? ORDER BY clock_in DESC LIMIT 1',
            [currentUser.id, today]
        );

        if (activeRecord) {
            console.log(`[Attendance V37.3] Already clocked in today for ${currentUser.name}`);
            return res.status(400).json({ success: false, error: '今日已打卡，請先簽退' });
        }

        const id = 'att-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9);
        const clockInTime = client_timestamp ? new Date(client_timestamp) : new Date();
        
        // 同步寫入（錯誤同步拋出，由下方 try/catch 回 500）
        attendanceStore.getRawDb(db).prepare(
            "INSERT INTO attendance_records (id, user_id, date, clock_in, status, location_lat, location_lng, location_address, is_offline) VALUES (?, ?, ?, ?, 'ONLINE', ?, ?, ?, ?)"
        ).run(id, currentUser.id, today, clockInTime.toISOString(), location_lat || null, location_lng || null, location_address || '', is_offline ? 1 : 0);
        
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
                message: '偵測到此筆開卡已超過 12 小時未簽退，已標記為「可能未打卡」，實際工時請聯絡主管於後台補登。',
                record: { ...activeRecord, clock_out: flaggedClockOut, duration_minutes: 0, status: 'OFFLINE', clockout_missing: 1 }
            });
        }

        const clockOutTime = client_timestamp ? new Date(client_timestamp) : new Date();
        const durationMinutes = calc.minutesBetween(activeClockInMs, clockOutTime.getTime());

        attendanceStore.getRawDb(db).prepare(
            "UPDATE attendance_records SET clock_out = ?, duration_minutes = ?, status = 'OFFLINE', location_lat = ?, location_lng = ?, location_address = ?, is_offline = ? WHERE id = ?"
        ).run(clockOutTime.toISOString(), durationMinutes, location_lat || activeRecord.location_lat, location_lng || activeRecord.location_lng, location_address || activeRecord.location_address, is_offline ? 1 : 0, activeRecord.id);
        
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

        let record = await dbCall(db, 'get',
            'SELECT * FROM attendance_records WHERE user_id = ? AND date = ? ORDER BY clock_in DESC LIMIT 1',
            [currentUser.id, today]
        );
        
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
        } else {
            const openRecord = await dbCall(db, 'get',
                'SELECT * FROM attendance_records WHERE user_id = ? AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1',
                [currentUser.id]
            );
            if (openRecord) {
                record = openRecord;
                status = 'CLOCKED_IN';
                canClockIn = false;
                canClockOut = true;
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
router.post('/manual', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const currentUser = req.user;
    const { userId, date, clockIn, clockOut, reason } = req.body;
    
    // Permission check
    if (currentUser.role !== 'BOSS' && currentUser.role !== 'MANAGER' && currentUser.role !== 'SUPERVISOR') {
      return res.status(403).json({ error: '\u6b0a\u9650\u4e0d\u8db3' });
    }
    
    // Validate required fields
    if (!userId || !date || !clockIn || !clockOut || !reason) {
      return res.status(400).json({ error: '\u7f3a\u5c11\u5fc5\u8981\u6b04\u4f4d' });
    }
    
    // Check if user exists
    const targetUser = await dbCall(db, 'get', 'SELECT * FROM users WHERE id = ?', [userId]);
    if (!targetUser) {
      return res.status(404).json({ error: '\u7528\u6236\u4e0d\u5b58\u5728' });
    }
    
    // SUPERVISOR permission check
    if (currentUser.role === 'SUPERVISOR') {
      if (targetUser.department !== currentUser.department) {
        return res.status(403).json({ error: '\u53ea\u80fd\u70ba\u540c\u90e8\u9580\u4e0b\u5c6c\u88dc\u767b' });
      }
      if (targetUser.role !== 'EMPLOYEE') {
        return res.status(403).json({ error: '\u53ea\u80fd\u70ba\u4e00\u822c\u54e1\u5de5\u88dc\u767b' });
      }
    }
    
    // Check for existing record
    const existing = await dbCall(db, 'get', 'SELECT * FROM attendance_records WHERE user_id = ? AND date = ?', [userId, date]);
    
    if (existing) {
      // Check if record already has clock_out
      if (existing.clock_out) {
        return res.status(400).json({ error: '\u8a72\u65e5\u671f\u5df2\u6709\u5b8c\u6574\u6253\u5361\u8a18\u9304' });
      }
      
      // Record exists but no clock_out - UPDATE mode
      console.log('[Manual Attendance] Updating existing record:', existing.id);
      
      // 時間一律用營業時區（+8）解析；新寫入存 UTC ISO（計畫 4.1）
      const clockOutMs = wallToMs(date, clockOut);
      const clockInMs = calc.parseStored(existing.clock_in, date);
      if (clockOutMs === null || clockInMs === null) {
        return res.status(400).json({ error: BAD_TIME_MSG });
      }
      const durationMinutes = calc.minutesBetween(clockInMs, clockOutMs);
      const workHours = (durationMinutes / 60).toFixed(2);
      const now = new Date().toISOString();
      
      // Update existing record - status stays as is (ONLINE or OFFLINE)
      attendanceStore.getRawDb(db).prepare(
        'UPDATE attendance_records SET clock_out = ?, duration_minutes = ?, work_hours = ?, status = ?, is_manual = ?, manual_by = ?, manual_reason = ?, manual_at = ? WHERE id = ?'
      ).run(new Date(clockOutMs).toISOString(), durationMinutes, workHours, 'OFFLINE', 1, currentUser.id, reason, now, existing.id);
      
      const updated = await dbCall(db, 'get', 'SELECT * FROM attendance_records WHERE id = ?', [existing.id]);
      
      return res.json({
        success: true,
        mode: 'update',
        record: {
          id: updated.id,
          userId: updated.user_id,
          date: updated.date,
          clockIn: updated.clock_in,
          clockOut: updated.clock_out,
          durationMinutes: updated.duration_minutes,
          workHours: updated.work_hours,
          status: updated.status,
          isManual: Boolean(updated.is_manual),
          manualBy: updated.manual_by,
          manualReason: updated.manual_reason,
          manualAt: updated.manual_at
        }
      });
    }
    
    // No existing record - CREATE mode
    const newInMs = wallToMs(date, clockIn);
    const newOutMs = wallToMs(date, clockOut);
    if (newInMs === null || newOutMs === null) {
      return res.status(400).json({ error: BAD_TIME_MSG });
    }
    const durationMinutes = calc.minutesBetween(newInMs, newOutMs);
    const workHours = (durationMinutes / 60).toFixed(2);
    
    const id = 'attendance-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9);
    const now = new Date().toISOString();
    
    // Insert new record - status must be 'OFFLINE' (manual entry is offline)；時間存 UTC ISO
    attendanceStore.getRawDb(db).prepare(
      'INSERT INTO attendance_records (id, user_id, date, clock_in, clock_out, duration_minutes, work_hours, status, is_manual, manual_by, manual_reason, manual_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, userId, date, new Date(newInMs).toISOString(), new Date(newOutMs).toISOString(), durationMinutes, workHours, 'OFFLINE', 1, currentUser.id, reason, now, now);
    
    const record = await dbCall(db, 'get', 'SELECT * FROM attendance_records WHERE id = ?', [id]);
    
    res.json({
      success: true,
      mode: 'create',
      record: {
        id: record.id,
        userId: record.user_id,
        date: record.date,
        clockIn: record.clock_in,
        clockOut: record.clock_out,
        durationMinutes: record.duration_minutes,
        workHours: record.work_hours,
        status: record.status,
        isManual: Boolean(record.is_manual),
        manualBy: record.manual_by,
        manualReason: record.manual_reason,
        manualAt: record.manual_at
      }
    });
    
  } catch (error) {
    console.error('Manual attendance error:', error);
    res.status(500).json({ error: '\u4f3a\u670d\u5668\u5167\u90e8\u932f\u8aa4' });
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
    if (currentUser.role === 'SUPERVISOR') {
      rules = currentUser.department ? attendanceStore.getShiftRules(req.db, currentUser.department) : [];
    } else {
      rules = attendanceStore.getShiftRules(req.db);
    }
    res.json({ success: true, rules });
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
    const { startTime, graceMinutes } = req.body || {};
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
      return res.status(403).json({ error: '\u6b0a\u9650\u4e0d\u8db3' });
    }
    
    // Get existing record
    const existing = await dbCall(db, 'get', 'SELECT * FROM attendance_records WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: '\u8a18\u9304\u4e0d\u5b58\u5728' });
    }
    
    // Only allow editing manual records
    if (!existing.is_manual) {
      return res.status(400).json({ error: '\u53ea\u80fd\u4fee\u6539\u88dc\u767b\u8a18\u9304' });
    }
    
    // SUPERVISOR can only edit records for their department
    if (currentUser.role === 'SUPERVISOR') {
      const targetUser = await dbCall(db, 'get', 'SELECT * FROM users WHERE id = ?', [existing.user_id]);
      if (targetUser && targetUser.department !== currentUser.department) {
        return res.status(403).json({ error: '\u53ea\u80fd\u4fee\u6539\u540c\u90e8\u9580\u7684\u8a18\u9304' });
      }
    }
    
    // Calculate new duration
    const date = existing.date;
    // 有送新時間就用營業時區（+8）解析並存 UTC ISO；沒送就保留原值
    const inMs = clockIn ? wallToMs(date, clockIn) : calc.parseStored(existing.clock_in, date);
    const outMs = clockOut ? wallToMs(date, clockOut) : calc.parseStored(existing.clock_out, date);
    if (inMs === null || outMs === null) {
      return res.status(400).json({ error: BAD_TIME_MSG });
    }
    const newClockIn = clockIn ? new Date(inMs).toISOString() : existing.clock_in;
    const newClockOut = clockOut ? new Date(outMs).toISOString() : existing.clock_out;
    const durationMinutes = calc.minutesBetween(inMs, outMs);
    const workHours = (durationMinutes / 60).toFixed(2);
    const now = new Date().toISOString();
    
    // Update record
    attendanceStore.getRawDb(db).prepare(
      'UPDATE attendance_records SET clock_in = ?, clock_out = ?, duration_minutes = ?, work_hours = ?, status = ?, manual_reason = ?, manual_at = ? WHERE id = ?'
    ).run(newClockIn, newClockOut, durationMinutes, workHours, 'OFFLINE', reason || existing.manual_reason, now, id);
    
    const updated = await dbCall(db, 'get', 'SELECT * FROM attendance_records WHERE id = ?', [id]);
    
    res.json({
      success: true,
      record: {
        id: updated.id,
        userId: updated.user_id,
        date: updated.date,
        clockIn: updated.clock_in,
        clockOut: updated.clock_out,
        durationMinutes: updated.duration_minutes,
        workHours: updated.work_hours,
        status: updated.status,
        isManual: Boolean(updated.is_manual),
        manualBy: updated.manual_by,
        manualReason: updated.manual_reason,
        manualAt: updated.manual_at
      }
    });
    
  } catch (error) {
    console.error('Update manual attendance error:', error);
    res.status(500).json({ error: '\u4f3a\u670d\u5668\u5167\u90e8\u932f\u8aa4' });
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
      return res.status(403).json({ error: '\u6b0a\u9650\u4e0d\u8db3' });
    }
    
    // Get existing record
    const existing = await dbCall(db, 'get', 'SELECT * FROM attendance_records WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: '\u8a18\u9304\u4e0d\u5b58\u5728' });
    }
    
    // SUPERVISOR can only delete records for their department
    if (currentUser.role === 'SUPERVISOR') {
      const targetUser = await dbCall(db, 'get', 'SELECT * FROM users WHERE id = ?', [existing.user_id]);
      if (targetUser && targetUser.department !== currentUser.department) {
        return res.status(403).json({ error: '\u53ea\u80fd\u522a\u9664\u540c\u90e8\u9580\u7684\u8a18\u9304' });
      }
    }
    
    // Delete record
    await dbCall(db, 'run', 'DELETE FROM attendance_records WHERE id = ?', [id]);
    
    console.log('[Attendance] Deleted record:', id, 'by:', currentUser.name);
    
    res.json({
      success: true,
      message: '\u6253\u5361\u8a18\u9304\u5df2\u522a\u9664'
    });
    
  } catch (error) {
    console.error('Delete attendance error:', error);
    res.status(500).json({ error: '\u4f3a\u670d\u5668\u5167\u90e8\u932f\u8aa4' });
  }
});


// PUT /api/attendance/:id - ???????????? BOSS ?????
router.put('/:id', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const currentUser = req.user;
    const { id } = req.params;
    const { clock_in, clock_out, notes } = req.body;

    // ????????? BOSS ?????
    if (currentUser.role !== 'BOSS') {
      return res.status(403).json({ error: '\u53ea\u6709\u8001\u95c6\u53ef\u4ee5\u7de8\u8f2f\u6253\u5361\u8a18\u9304' });
    }

    // ????????????
    const existing = await db.get('SELECT * FROM attendance_records WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: '\u6253\u5361\u8a18\u9304\u4e0d\u5b58\u5728' });
    }

    // ??????
    // 時間字串一律以營業時區（+8）解析（無時區者當 +8），新寫入存 UTC ISO
    let newIn = existing.clock_in;
    let newOut = existing.clock_out;
    let inMs = null;
    let outMs = null;
    if (clock_in) {
      inMs = calc.parseStored(String(clock_in), existing.date);
      if (inMs === null) return res.status(400).json({ error: BAD_TIME_MSG });
      newIn = new Date(inMs).toISOString();
    }
    if (clock_out) {
      outMs = calc.parseStored(String(clock_out), existing.date);
      if (outMs === null) return res.status(400).json({ error: BAD_TIME_MSG });
      newOut = new Date(outMs).toISOString();
    }
    let durationMinutes = existing.duration_minutes;
    if (clock_in && clock_out) {
      durationMinutes = calc.minutesBetween(inMs, outMs);
    }

    attendanceStore.getRawDb(db).prepare(
      'UPDATE attendance_records SET clock_in = ?, clock_out = ?, duration_minutes = ? WHERE id = ?'
    ).run(newIn, newOut, durationMinutes, id);

    // ????????????
    const updated = await db.get('SELECT * FROM attendance_records WHERE id = ?', [id]);

    res.json({
      message: '\u6253\u5361\u8a18\u9304\u5df2\u66f4\u65b0',
      record: updated
    });

  } catch (error) {
    console.error('\u7de8\u8f2f\u6253\u5361\u8a18\u9304\u932f\u8aa4:', error);
    res.status(500).json({ error: '\u4f3a\u670d\u5668\u5167\u90e8\u932f\u8aa4' });
  }
});

exports.attendanceRoutes = router;
console.log('[Attendance V37.3] Module export complete. Exported as attendanceRoutes.');


