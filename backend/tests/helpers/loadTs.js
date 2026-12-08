// 測試用 TypeScript 載入器（只給數據中心的新測試用）。
// 把一個 .ts 檔轉譯成 CommonJS 後執行；遇到相對路徑的 require，
// 若對應的 .ts／.tsx 存在就遞迴轉譯（帶快取），否則交給 Node 的 require。
// 不改 attendance-model.test.js 的單檔載入法。
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const cache = new Map();

function resolveTs(fromDir, request) {
  const base = path.resolve(fromDir, request);
  for (const cand of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
    if (/\.tsx?$/.test(cand) && fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
  }
  return null;
}

function loadTs(file) {
  const abs = path.resolve(file);
  if (cache.has(abs)) return cache.get(abs).exports;
  const code = ts.transpileModule(fs.readFileSync(abs, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
  }).outputText;
  const m = { exports: {} };
  cache.set(abs, m); // 先放進快取，容許循環引用
  const localRequire = (request) => {
    if (request.startsWith('.')) {
      const dep = resolveTs(path.dirname(abs), request);
      if (dep) return loadTs(dep);
      return require(path.resolve(path.dirname(abs), request));
    }
    return require(request);
  };
  new Function('module', 'exports', 'require', code)(m, m.exports, localRequire);
  return m.exports;
}

module.exports = { loadTs };
