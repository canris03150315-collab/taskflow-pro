const { createTestApp, taipeiToday } = require('./helpers/testApp');

let t;
let U;
const T = taipeiToday();
const ty = parseInt(T.slice(0, 4), 10);
const tm = parseInt(T.slice(5, 7), 10);
const NY = tm === 12 ? ty + 1 : ty;
const NM = tm === 12 ? 1 : tm + 1;
const KEYS = ['departmentId', 'scheduleId', 'status', 'timestamp'];

let calls;
const fakeWs = () => ({
  broadcastToAll: (type, payload) => calls.push({ type, payload }),
});

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  calls = [];
  t.setWsServer(fakeWs());
  t.db.db.prepare('DELETE FROM schedules').run();
  t.db.db.prepare('DELETE FROM schedule_rules').run();
  t.db.db.prepare('DELETE FROM users').run();
  U = {
    supA: await t.makeUser({ role: 'SUPERVISOR', department: 'A' }),
    empA: await t.makeUser({ role: 'EMPLOYEE', department: 'A' }),
    emp2: await t.makeUser({ role: 'EMPLOYEE', department: 'A' }),
    emp3: await t.makeUser({ role: 'EMPLOYEE', department: 'A' }),
  };
});
afterEach(() => t.setWsServer(null));

const post = (who, body) => t.api('POST', '/api/schedules', who.token, body);
const approve = (who, id) => t.api('POST', `/api/schedules/${id}/approve`, who.token, {});
const reject = (who, id) =>
  t.api('POST', `/api/schedules/${id}/reject`, who.token, { review_notes: '不行' });
const put = (who, id, body) => t.api('PUT', `/api/schedules/${id}`, who.token, body);
const del = (who, id) => t.api('DELETE', `/api/schedules/${id}`, who.token);
const submit = (days = [3], who = U.empA) => post(who, { year: NY, month: NM, selectedDays: days });

describe('排休 WS 推播', () => {
  test('POST 發 SCHEDULE_CREATED，payload 鍵恰為四個', async () => {
    const r = await submit();
    expect(r.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].type).toBe('SCHEDULE_CREATED');
    expect(Object.keys(calls[0].payload).sort()).toEqual(KEYS);
    expect(calls[0].payload).toMatchObject({
      scheduleId: r.body.schedule.id,
      departmentId: 'A',
      status: 'PENDING',
    });
    expect(Number.isNaN(Date.parse(calls[0].payload.timestamp))).toBe(false);
  });

  test('approve／reject／PUT 各發一次 SCHEDULE_UPDATED', async () => {
    const id1 = (await submit([3])).body.schedule.id;
    calls = [];
    await approve(U.supA, id1);
    expect(calls.map((c) => c.type)).toEqual(['SCHEDULE_UPDATED']);
    expect(calls[0].payload.status).toBe('APPROVED');

    const id2 = (await submit([5], U.emp2)).body.schedule.id;
    calls = [];
    await reject(U.supA, id2);
    expect(calls.map((c) => c.type)).toEqual(['SCHEDULE_UPDATED']);
    expect(calls[0].payload.status).toBe('REJECTED');

    const id3 = (await submit([7], U.emp3)).body.schedule.id;
    calls = [];
    const r = await put(U.supA, id3, { selectedDays: [8] });
    expect(r.status).toBe(200);
    expect(calls.map((c) => c.type)).toEqual(['SCHEDULE_UPDATED']);
    expect(calls[0].payload.scheduleId).toBe(id3);
  });

  test('本人撤回待審發 SCHEDULE_DELETED', async () => {
    const id = (await submit()).body.schedule.id;
    calls = [];
    const r = await del(U.empA, id);
    expect(r.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].type).toBe('SCHEDULE_DELETED');
    expect(calls[0].payload.scheduleId).toBe(id);
    expect(calls[0].payload.departmentId).toBe('A');
    expect(Object.keys(calls[0].payload).sort()).toEqual(KEYS);
  });

  test('主管取消已批准發 SCHEDULE_DELETED', async () => {
    const id = (await submit()).body.schedule.id;
    await approve(U.supA, id);
    calls = [];
    const r = await del(U.supA, id);
    expect(r.status).toBe(200);
    expect(calls.map((c) => c.type)).toEqual(['SCHEDULE_DELETED']);
    expect(calls[0].payload.scheduleId).toBe(id);
  });

  test('payload 不含敏感欄位', async () => {
    const r = await submit([3, 4]);
    await approve(U.supA, r.body.schedule.id);
    const text = JSON.stringify(calls);
    for (const k of ['review_notes', 'selected_days', 'user_id', 'userId']) {
      expect(text).not.toContain(k);
    }
  });

  test('假 ws 丟例外仍回 200 且資料已寫入', async () => {
    t.setWsServer({
      broadcastToAll: () => {
        throw new Error('boom');
      },
    });
    const r = await submit();
    expect(r.status).toBe(200);
    expect(t.dbGet('SELECT * FROM schedules WHERE id = ?', [r.body.schedule.id])).toBeTruthy();
    const a = await approve(U.supA, r.body.schedule.id);
    expect(a.status).toBe(200);
    const d = await del(U.supA, r.body.schedule.id);
    expect(d.status).toBe(200);
  });

  test('req.wsServer 為 null 仍回 200', async () => {
    t.setWsServer(null);
    const r = await submit();
    expect(r.status).toBe(200);
    expect((await del(U.empA, r.body.schedule.id)).status).toBe(200);
  });

  test('wsServer 沒有 broadcastToAll（舊的 broadcast）也不致 500', async () => {
    t.setWsServer({ broadcast: () => {} });
    expect((await submit()).status).toBe(200);
  });

  test('真實 ChatWebSocketServer 有 broadcastToAll 方法', () => {
    const ChatWebSocketServer = require('../dist/websocket-server');
    expect(typeof ChatWebSocketServer.prototype.broadcastToAll).toBe('function');
  });
});
