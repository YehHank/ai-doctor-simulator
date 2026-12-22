import fs from 'node:fs';
import path from 'node:path';

export const CASES_DIR = path.resolve(import.meta.dirname, '..', 'data', 'cases');

const REQUIRED = ['diagnosis', 'aliases', 'difficulty', 'patient', 'chiefComplaint', 'history', 'vitals', 'exam', 'labs', 'hints'];

/** Normalize a case card from any source (library file or LLM). Throws if unusable. */
export function normalizeCase(c, fallbackId) {
  for (const f of REQUIRED) if (c?.[f] == null) throw new Error(`病例缺少欄位 ${f}`);
  const h = c.history || {};
  const list = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean) : v ? [String(v)] : []);
  return {
    id: String(c.id || fallbackId),
    no: Number(c.no) || 0, // 病歷號: the public number, so the id (which names the disease) stays secret
    diagnosis: String(c.diagnosis).trim(),
    aliases: list(c.aliases),
    department: String(c.department || ''),
    difficulty: Math.min(3, Math.max(1, Number(c.difficulty) || 2)),
    patient: {
      name: String(c.patient.name || '病人'),
      age: Number(c.patient.age) || 40,
      sex: String(c.patient.sex || ''),
      occupation: String(c.patient.occupation || ''),
    },
    chiefComplaint: String(c.chiefComplaint),
    persona: String(c.persona || ''),
    history: {
      onset: String(h.onset || ''),
      symptoms: list(h.symptoms),
      negatives: list(h.negatives),
      pastHistory: String(h.pastHistory || '無'),
      medications: String(h.medications || '無'),
      social: String(h.social || ''),
      family: String(h.family || '無'),
    },
    vitals: String(c.vitals),
    exam: String(c.exam),
    labs: String(c.labs),
    hints: list(c.hints).slice(0, 3),
    teaching: String(c.teaching || ''),
    source: c.source || 'library',
  };
}

function loadLibrary() {
  const cases = [];
  const seen = new Set();
  if (!fs.existsSync(CASES_DIR)) return cases;
  for (const file of fs.readdirSync(CASES_DIR).filter((f) => f.endsWith('.json')).sort()) {
    let arr;
    try {
      arr = JSON.parse(fs.readFileSync(path.join(CASES_DIR, file), 'utf8'));
    } catch (err) {
      console.warn(`[cases] 略過 ${file}：${err.message}`);
      continue;
    }
    for (const [i, raw] of (Array.isArray(arr) ? arr : [arr]).entries()) {
      try {
        const c = normalizeCase(raw, `${file}#${i}`);
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        c.source = 'library';
        cases.push(c);
      } catch (err) {
        console.warn(`[cases] ${file}#${i}：${err.message}`);
      }
    }
  }
  // Cards without a chart number still work, but only numbers written in the file stay the same forever.
  const used = new Set(cases.map((c) => c.no));
  let next = 1;
  for (const c of cases) {
    if (c.no) continue;
    while (used.has(next)) next++;
    c.no = next;
    used.add(next);
  }
  return cases;
}

export const library = loadLibrary();

/** What the player is allowed to see at the start of a round. */
export function publicView(c) {
  return {
    no: c.no,
    patient: c.patient,
    chiefComplaint: c.chiefComplaint,
    difficulty: c.difficulty,
    hintCount: c.hints.length,
    source: c.source,
  };
}

/** Full case card as prompt text (the secret side). */
export function caseBrief(c, { includeFindings = false } = {}) {
  const h = c.history;
  const lines = [
    `姓名：${c.patient.name}；${c.patient.age} 歲；${c.patient.sex}；職業：${c.patient.occupation}`,
    `個性與說話方式：${c.persona}`,
    `主訴：${c.chiefComplaint}`,
    `發病經過：${h.onset}`,
    `有的症狀：${h.symptoms.join('；')}`,
    `沒有的症狀：${h.negatives.join('；')}`,
    `過去病史：${h.pastHistory}`,
    `用藥：${h.medications}`,
    `生活與環境：${h.social}`,
    `家族史：${h.family}`,
  ];
  if (includeFindings) lines.push(`生命徵象：${c.vitals}`, `理學檢查：${c.exam}`, `檢驗：${c.labs}`);
  return lines.join('\n');
}
