/**
 * 載入前端純函式檔（components/attendance/punchFixModel.ts）給 jest 與子行程用。
 * 作法同 attendance-model.test.js：用 TypeScript 單檔轉譯成 CommonJS；
 * punchFixModel.ts 會 import './attendanceModel'，所以這裡先載入它並接進 require。
 */
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const DIR = path.join(__dirname, '..', '..', '..', 'components', 'attendance');

function transpile(name, requireFn) {
  const code = ts.transpileModule(fs.readFileSync(path.join(DIR, name), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
  }).outputText;
  const m = { exports: {} };
  new Function('module', 'exports', 'require', code)(m, m.exports, requireFn);
  return m.exports;
}

function loadPunchFixModel() {
  const attendance = transpile('attendanceModel.ts', require);
  const fakeRequire = (id) => {
    if (id === './attendanceModel') return attendance;
    return require(id);
  };
  return { P: transpile('punchFixModel.ts', fakeRequire), A: attendance };
}

/** 固定輸入跑過每個函式，輸出可 JSON 化的結果（比對不同 TZ 下是否一致） */
function sampleOutputs(P) {
  const mine = {
    nowIso: '2026-12-15T06:00:00.000Z',
    missing: [
      {
        recordId: 'r1',
        date: '2026-12-14',
        clockIn: '2026-12-14T12:00:00.000Z',
        promptCount: 0,
        request: null,
      },
      {
        recordId: 'r0',
        date: '2026-12-13',
        clockIn: '2026-12-13T00:30:00.000Z',
        promptCount: 1,
        request: null,
      },
    ],
    requests: [],
  };
  return {
    fmt: [
      P.fmtFixDateTime('2026-12-14T12:00:00.000Z'),
      P.fmtFixDateTime('2026-12-31T16:30:00.000Z'),
      P.fmtFixDateTime(null),
    ],
    suggest: [
      P.attemptSuggestion({
        clockInIso: '2026-12-14T12:00:00.000Z',
        date: '2026-12-14',
        attemptedAt: '2026-12-15T01:30:00.000Z',
      }),
      P.attemptSuggestion({
        clockInIso: '2026-12-14T00:30:00.000Z',
        date: '2026-12-14',
        attemptedAt: '2026-12-14T23:30:00.000Z',
      }),
    ],
    auto: [
      P.autoNextDay('2026-12-14T12:00:00.000Z', '2026-12-14', '08:10'),
      P.autoNextDay('2026-12-14T00:32:00.000Z', '2026-12-14', '21:00'),
    ],
    preview: [
      P.previewFix({
        clockInIso: '2026-12-14T12:00:00.000Z',
        date: '2026-12-14',
        hhmm: '08:10',
        nextDay: true,
      }),
      P.previewFix({
        clockInIso: '2026-12-31T12:00:00.000Z',
        date: '2026-12-31',
        hhmm: '08:10',
        nextDay: true,
      }),
      P.previewFix({
        clockInIso: '2026-12-14T12:00:00.000Z',
        date: '2026-12-14',
        hhmm: '',
        nextDay: true,
      }),
    ],
    pick: P.pickPromptTarget(mine),
    banner: P.bannerItems(mine),
    warn: [P.shouldWarnClockOut(689), P.shouldWarnClockOut(690)],
    reason: [P.resolveReason('其他', ' 寫的字 '), P.resolveReason('忘了打', 'x')],
  };
}

module.exports = { loadPunchFixModel, sampleOutputs };
