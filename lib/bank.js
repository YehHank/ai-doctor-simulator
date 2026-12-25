// Every case the server knows, by chart number: the hand-checked library plus AI cases it has kept.
// Keeping AI cases is what makes endless play cheap: one generation serves every player once.
import fs from 'node:fs';
import path from 'node:path';
import { normalizeCase } from './cases.js';
import { departmentOf } from './departments.js';

const AI_FIRST_NO = 10001;

export function createBank({ library, file }) {
  const cases = new Map(library.map((c) => [c.no, c]));
  let nextNo = AI_FIRST_NO;

  if (file && fs.existsSync(file)) {
    for (const [i, line] of fs.readFileSync(file, 'utf8').split('\n').entries()) {
      if (!line.trim()) continue;
      try {
        const c = normalizeCase(JSON.parse(line));
        if (!(c.no >= AI_FIRST_NO)) throw new Error('缺少病歷號');
        cases.set(c.no, c);
        nextNo = Math.max(nextNo, c.no + 1);
      } catch (err) {
        console.warn(`[bank] 略過 ${path.basename(file)} 第 ${i + 1} 行：${err.message}`);
      }
    }
  }

  /** Keep an AI case. It is playable right away even if the disk is read-only. */
  function add(c) {
    c.no = nextNo++;
    cases.set(c.no, c);
    if (file) {
      try {
        fs.appendFileSync(file, `${JSON.stringify(c)}\n`);
      } catch (err) {
        console.warn('[bank] AI 病例存檔失敗，重新啟動後會消失：', err.message);
      }
    }
    return c;
  }

  function find({ source, difficulty = 0, department = '' }) {
    return [...cases.values()].filter(
      (c) =>
        (!source || c.source === source) &&
        (!difficulty || c.difficulty === difficulty) &&
        (!department || departmentOf(c.department) === department),
    );
  }

  return { add, find, get: (no) => cases.get(Number(no)), all: () => [...cases.values()] };
}

export function pickRandom(list) {
  return list[Math.floor(Math.random() * list.length)];
}
