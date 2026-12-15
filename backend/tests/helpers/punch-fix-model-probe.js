// 子行程用：在不同 TZ 環境變數下載入模型並印出 sampleOutputs 的 JSON
const { loadPunchFixModel, sampleOutputs } = require('./load-punch-fix-model');
const { P } = loadPunchFixModel();
process.stdout.write(JSON.stringify(sampleOutputs(P)));
