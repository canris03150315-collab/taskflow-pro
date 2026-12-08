// 由 datacenter-model.test.js 以子行程啟動（TZ 環境變數在行程啟動時生效）。
const path = require('path');
const { loadTs } = require('./loadTs');
const M = loadTs(
  path.join(__dirname, '..', '..', '..', 'components', 'datacenter', 'dataCenterModel.ts')
);
const at = Date.UTC(2026, 11, 7, 18, 0, 0); // 台灣 12/08 02:00
const out = {
  tzOffsetMinutes: new Date(Date.UTC(2026, 11, 7, 12)).getTimezoneOffset(),
  results: {
    def: M.defaultRange(at),
    presets: M.DC_PRESETS.map((p) => M.dcPresetRange(p.key, at)),
    months: M.PERF_PRESETS.map((p) => M.perfPresetRange(p.key, at)),
    monthOf: M.monthOf(at),
  },
};
process.stdout.write(JSON.stringify(out));
