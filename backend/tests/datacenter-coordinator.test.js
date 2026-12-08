/**
 * 請求協調（components/datacenter/requestCoordinator.ts）：用 loadTs 直接載入 TS，不靠 React。
 * 重點是評審抓到的競態：先看過 A（已快取）→ 切到 B（請求在飛）→ 在 B 回來前切回 A → B 回來不可蓋掉 A。
 */
const path = require('path');
const { loadTs } = require('./helpers/loadTs');
const C = loadTs(path.join(__dirname, '../../components/datacenter/requestCoordinator.ts'));

const deferred = () => {
  let resolve, reject;
  const p = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return { p, resolve, reject };
};
const setup = () => {
  const states = [];
  const co = C.createCoordinator('EMPTY', (s) => states.push(s));
  return { co, states, last: () => states[states.length - 1] };
};
const tick = () => new Promise((r) => setImmediate(r));

describe('請求協調', () => {
  test('競態：快取命中分支也換序號，在飛的別組回應不會把畫面蓋回載入中', async () => {
    const { co, last } = setup();
    co.request('A', () => Promise.resolve('dataA'));
    await tick();
    expect(last()).toMatchObject({ key: 'A', status: 'ready', data: 'dataA' });

    const slowB = deferred();
    co.request('B', () => slowB.p); // B 在飛
    expect(last()).toMatchObject({ key: 'B', status: 'loading' });
    co.request('A', () => Promise.reject(new Error('不該重抓'))); // 切回已快取的 A
    expect(last()).toMatchObject({ key: 'A', status: 'ready', data: 'dataA' });

    slowB.resolve('dataB'); // B 回來
    await tick();
    expect(last()).toMatchObject({ key: 'A', status: 'ready', data: 'dataA' }); // 仍是 A
    expect(co.has('B')).toBe(false); // 過期回應也不進快取
  });

  test('過期回應丟棄：條件連換兩次，只認最後一次', async () => {
    const { co, last } = setup();
    const d1 = deferred();
    const d2 = deferred();
    co.request('k1', () => d1.p);
    co.request('k2', () => d2.p);
    d2.resolve('two');
    await tick();
    d1.resolve('one'); // 舊的才回來
    await tick();
    expect(last()).toMatchObject({ key: 'k2', status: 'ready', data: 'two' });
  });

  test('失敗不快取：同條件再請求會重抓；失敗訊息走通用文字或中文原訊息', async () => {
    const { co, last } = setup();
    let n = 0;
    const f = () =>
      ++n === 1 ? Promise.reject(new Error('Failed to fetch')) : Promise.resolve('ok');
    co.request('k', f);
    await tick();
    expect(last()).toMatchObject({ status: 'error', errorMessage: C.GENERIC_LOAD_ERROR });
    expect(co.has('k')).toBe(false);
    co.request('k', f);
    await tick();
    expect(n).toBe(2);
    expect(last()).toMatchObject({ status: 'ready', data: 'ok' });
  });

  test('成功會快取：同條件不重抓；reload 清快取並強制重抓', async () => {
    const { co, last } = setup();
    let n = 0;
    const f = () => Promise.resolve(`v${++n}`);
    co.request('k', f);
    await tick();
    co.request('k', f);
    expect(n).toBe(1);
    expect(last().data).toBe('v1');
    co.reload('k', f);
    expect(last().status).toBe('loading');
    await tick();
    expect(n).toBe(2);
    expect(last()).toMatchObject({ status: 'ready', data: 'v2' });
  });

  test('dispose 之後不再通知', async () => {
    const { co, states } = setup();
    const d = deferred();
    co.request('k', () => d.p);
    const before = states.length;
    co.dispose();
    d.resolve('x');
    await tick();
    expect(states.length).toBe(before);
  });

  // 回歸：React StrictMode（開發模式與 e2e）會「掛載→卸載(dispose)→再掛載」，再掛載後一定要能繼續通知，
  // 否則畫面永遠停在「載入資料中」。hook 的 effect 順序就是 resume → request。
  test('StrictMode 序列：dispose 之後 resume，再 request 仍會通知 ready', async () => {
    const { co, last } = setup();
    co.resume();
    co.request('k', () => Promise.resolve('a')); // 第一次掛載
    co.dispose(); // 假卸載
    co.resume(); // 再掛載
    co.request('k', () => Promise.resolve('a'));
    await tick();
    expect(last()).toMatchObject({ key: 'k', status: 'ready', data: 'a' });
  });
});

describe('friendlyError（F5）', () => {
  const G = () => C.GENERIC_LOAD_ERROR;
  test('後端中文訊息原樣顯示', () => {
    expect(C.friendlyError(new Error('日期區間最長 366 天'))).toBe('日期區間最長 366 天');
  });
  test('斷線、非 JSON、API Error、空訊息、非 Error 一律通用文字', () => {
    for (const e of [
      new Error('Failed to fetch'),
      new TypeError('NetworkError when attempting to fetch resource.'),
      new Error('Unexpected token \'<\', "<html>…" is not valid JSON'),
      new Error('API Error: Bad Gateway'),
      new Error(''),
      'boom',
      undefined,
      null,
      { message: '日期' },
    ]) {
      expect(C.friendlyError(e)).toBe(G());
    }
  });
  test('中英混雜但含技術字串的也走通用文字', () => {
    expect(C.friendlyError(new Error('伺服器 Failed to fetch 失敗'))).toBe(G());
  });
});
