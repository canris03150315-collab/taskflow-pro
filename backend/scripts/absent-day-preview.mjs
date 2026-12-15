// 「整天沒打卡」上線前預覽（唯讀）。
//
// 用法：node backend/scripts/absent-day-preview.mjs <資料庫檔路徑> [--now=<ISO 時間>]
//
// 用 better-sqlite3 以 readonly 開檔，只呼叫 loadAbsentInputs 與 findAbsentDays（與正式功能讀同一份邏輯），
// 所以沒有回覆表也能跑。印出：應到條件齊全的人數、會被問的人數、總天數、每人天數分布、
// 缺上班時間的部門數、當月缺核准排休表的人數、被問人數最多的前 5 個日期。
// 最後一項用來看有沒有漏掉的休息日、要不要設起算日（ABSENT_REMINDER=YYYY-MM-DD）。
// 只印日期與數字，不印姓名。
import { createRequire } from 'module';
import Database from 'better-sqlite3';

const require = createRequire(import.meta.url);
const calc = require('../dist/utils/attendance-calc');
const store = require('../dist/utils/absent-day-store');

const args = process.argv.slice(2);
const nowArg = args.find((a) => a.startsWith('--now='));
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
  console.error('用法：node backend/scripts/absent-day-preview.mjs <資料庫檔路徑> [--now=<ISO 時間>]');
  process.exit(1);
}

let nowMs = Date.now();
if (nowArg) {
  nowMs = Date.parse(nowArg.slice('--now='.length));
  if (!Number.isFinite(nowMs)) {
    console.error('--now 不是有效的時間（例：--now=2026-12-15T14:00:00+08:00）');
    process.exit(1);
  }
}

const db = new Database(file, { readonly: true, fileMustExist: true });
try {
  const inputs = store.loadAbsentInputs(db, nowMs);
  const found = calc.findAbsentDays({ ...inputs, nowMs, windowDays: store.WINDOW_DAYS });

  // 帳號建立日能不能解析（與 attendance-calc 的 accountCreatedDay 同規則：空值＝舊帳號可用；
  // 沒有時區標記的字串是 SQLite 的 UTC 時間，先補 Z）。該函式沒有 export，這裡只需要「解不解析得出來」。
  const createdOk = (value) => {
    if (value === null || value === undefined || value === '') return true;
    if (typeof value !== 'string') return false;
    const s = value.trim();
    const hasZone = /[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(s);
    return calc.parseStored(hasZone ? s : `${s}Z`, null) !== null;
  };

  // 應到條件齊全：在職、要打卡、帳號建立日可解析、部門有可用的上班時間（findAbsentDays 的規則 1–3）
  const eligible = inputs.users.filter(
    (u) =>
      Number(u.is_active) !== 0 &&
      Number(u.exclude_from_attendance) !== 1 &&
      createdOk(u.created_at) &&
      inputs.rules[u.department] &&
      calc.parseHm(inputs.rules[u.department].startTime) !== null
  );

  const today = calc.bizToday(nowMs);
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const withSchedule = new Set(
    inputs.schedules.filter((s) => Number(s.year) === year && Number(s.month) === month).map((s) => s.user_id)
  );
  const noSchedule = eligible.filter((u) => !withSchedule.has(u.id)).length;

  const activeDepts = new Set(
    inputs.users
      .filter((u) => Number(u.is_active) !== 0 && Number(u.exclude_from_attendance) !== 1)
      .map((u) => u.department)
  );
  const noRuleDepts = [...activeDepts].filter(
    (d) => !inputs.rules[d] || calc.parseHm(inputs.rules[d].startTime) === null
  ).length;

  const perUser = new Map();
  const perDate = new Map();
  for (const x of found) {
    perUser.set(x.userId, (perUser.get(x.userId) || 0) + 1);
    perDate.set(x.date, (perDate.get(x.date) || 0) + 1);
  }
  const dist = new Map();
  for (const n of perUser.values()) dist.set(n, (dist.get(n) || 0) + 1);

  console.log(`現在時間：${new Date(nowMs).toISOString()}`);
  console.log(`應到條件齊全的人數：${eligible.length}`);
  console.log(`會被問的人數：${perUser.size}`);
  console.log(`總天數：${found.length}`);
  console.log('每人天數分布：');
  for (const [days, people] of [...dist].sort((a, b) => a[0] - b[0])) console.log(`  ${days} 天：${people} 人`);
  console.log(`缺上班時間的部門數：${noRuleDepts}`);
  console.log(`當月缺核准排休表的人數：${noSchedule}`);
  console.log('被問人數最多的前 5 個日期：');
  const top = [...perDate].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0)).slice(0, 5);
  for (const [date, people] of top) console.log(`  ${date}：${people} 人`);
} finally {
  db.close();
}
