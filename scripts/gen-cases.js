// Bulk-generate new cases with the configured LLM and save them into the library.
//   npm run gen-cases -- [count] [difficulty 1-3] [科別]
//   e.g. npm run gen-cases -- 10 3 急診
import fs from 'node:fs';
import path from 'node:path';

try {
  process.loadEnvFile();
} catch {
  // no .env
}

const { hasLLM, llm } = await import('../lib/llm.js');
const { library, CASES_DIR } = await import('../lib/cases.js');
const { generateCase } = await import('../lib/ai.js');

const [count = '5', difficulty, department = ''] = process.argv.slice(2);
if (!hasLLM) {
  console.error('請先在 .env 設定 LLM（見 README）。');
  process.exit(1);
}

const out = path.join(CASES_DIR, `generated-${new Date().toISOString().slice(0, 10)}.json`);
const existing = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : [];
let nextNo = Math.max(0, ...library.map((c) => c.no), ...existing.map((c) => c.no ?? 0)) + 1;
const avoid = [...library.map((c) => c.diagnosis), ...existing.map((c) => c.diagnosis)];

console.log(`使用 ${llm.provider}${llm.model ? ` (${llm.model})` : ''} 生成 ${count} 個病例 → ${path.relative(process.cwd(), out)}`);
for (let i = 0; i < Number(count); i++) {
  try {
    const c = await generateCase({ difficulty: Number(difficulty) || undefined, department, avoid });
    c.id = c.id.replace(/^ai-/, 'gen-');
    c.no = nextNo++;
    delete c.source;
    avoid.push(c.diagnosis);
    existing.push(c);
    fs.writeFileSync(out, JSON.stringify(existing, null, 2) + '\n');
    console.log(`  ✓ ${i + 1}. ${c.diagnosis}（難度 ${c.difficulty}，${c.department}）`);
  } catch (err) {
    console.warn(`  ✗ ${i + 1}. ${err.message}`);
  }
}
console.log('完成。執行 npm run check 檢查新病例，重新啟動伺服器即可加入題庫。');
