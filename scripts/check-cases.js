// Validate the case library: required fields, duplicate ids, answer leaks,
// and aliases that would accept the wrong case.
import { library } from '../lib/cases.js';
import { allFindings } from '../lib/tests.js';
import { answerNames, leaksAnswer, matchDiagnosis } from '../lib/match.js';

let problems = 0;
const warn = (msg) => {
  problems++;
  console.warn('⚠️ ', msg);
};

const byNo = new Map();
for (const c of library) {
  if (byNo.has(c.no)) warn(`${c.id}: 病歷號 ${c.no} 和 ${byNo.get(c.no)} 重複`);
  byNo.set(c.no, c.id);
  // Findings the splitter can't name are still playable, but hard to find in the menu.
  for (const f of allFindings(c)) if (f.id === 'other') warn(`${c.id}: 有檢查分不出類別：${f.text}`);
  if (c.hints.length < 2) warn(`${c.id}: 提示少於 2 個`);
  if (!c.teaching) warn(`${c.id}: 缺少教學重點`);
  if (leaksAnswer(c, c.chiefComplaint)) warn(`${c.id}: 主訴洩漏答案`);
  c.hints.forEach((h, i) => leaksAnswer(c, h) && warn(`${c.id}: 提示 ${i + 1} 洩漏答案`));
  for (const other of library) {
    if (other === c) continue;
    for (const name of answerNames(other)) {
      if (matchDiagnosis(c, name) === 'exact') warn(`${c.id}: 別名「${name}」也是 ${other.id} 的答案`);
    }
  }
}

const byDiff = [1, 2, 3].map((d) => library.filter((c) => c.difficulty === d).length);
console.log(`共 ${library.length} 個病例（簡單 ${byDiff[0]}／普通 ${byDiff[1]}／困難 ${byDiff[2]}），${problems} 個問題。`);
process.exitCode = problems ? 1 : 0;
