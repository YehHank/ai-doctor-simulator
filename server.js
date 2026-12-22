// 症狀偵探 — zero-dependency game server (node:http + static files).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

try {
  process.loadEnvFile();
} catch {
  // no .env file — fine, rely on real environment variables
}

const { llm, hasLLM } = await import('./lib/llm.js');
const { library, publicView } = await import('./lib/cases.js');
const { matchDiagnosis } = await import('./lib/match.js');
const { patientReply, judgeDiagnosis, generateCase } = await import('./lib/ai.js');
const { createGenerator, StillGenerating } = await import('./lib/pool.js');
const { createBank, pickRandom } = await import('./lib/bank.js');
const { DEPARTMENTS, departmentOf } = await import('./lib/departments.js');
const { CATALOG, allFindings, orderTest } = await import('./lib/tests.js');

const PORT = process.env.PORT || 3000; // may be a named pipe under iisnode
const PUBLIC_DIR = path.resolve(import.meta.dirname, 'public');
// questions: 0 = no limit
const MODES = {
  clinic: { questions: 10, attempts: 5 },
  timed: { questions: 0, attempts: 3 },
  practice: { questions: 0, attempts: 3 },
};
const ROUND_TTL_MS = 2 * 60 * 60 * 1000;

/* ---------- rounds (in memory) ---------- */

const rounds = new Map();

function newRound(c, rules) {
  const id = crypto.randomUUID();
  const cc = c.chiefComplaint.replace(/[。.]$/, '');
  const opening = /^[（(]/.test(cc) ? `醫生好……${cc}。` : `醫生好……我${cc}。`;
  rounds.set(id, {
    id,
    case: c,
    rules,
    asked: 0,
    history: [{ role: 'patient', text: opening }],
    attempts: 0,
    hintsUsed: 0,
    finished: false,
    offlineSaid: new Set(),
    createdAt: Date.now(),
  });
  return { roundId: id, opening };
}

setInterval(() => {
  const cutoff = Date.now() - ROUND_TTL_MS;
  for (const [id, r] of rounds) if (r.createdAt < cutoff) rounds.delete(id);
}, 10 * 60 * 1000).unref();

function reveal(r) {
  r.finished = true;
  const c = r.case;
  return {
    diagnosis: c.diagnosis,
    aliases: c.aliases,
    department: c.department,
    teaching: c.teaching,
    findings: allFindings(c),
  };
}

/* ---------- choosing a case ---------- */

// Stay under the 60 s default of nginx's proxy_read_timeout, or the player gets a 504.
const AI_CASE_WAIT_MS = Number(process.env.AI_CASE_WAIT_MS || 45000);
const AI_CASES_FILE = path.resolve(process.env.AI_CASES_FILE || path.join(import.meta.dirname, 'data', 'ai-cases.jsonl'));
const AI_STOCK = 2; // write another AI case when a player has this few unseen ones left

const bank = createBank({ library, file: AI_CASES_FILE });
const generator = createGenerator({
  generate: writeCase,
  waitMs: AI_CASE_WAIT_MS,
  concurrency: Math.max(1, Number(process.env.LLM_GENERATE_CONCURRENCY) || 1),
});

async function writeCase({ difficulty, department, seen }) {
  // Only recent diagnoses are off limits: a department has a finite number of diseases, and a new
  // patient with an old disease is still a new puzzle.
  const known = bank.find({ department }).map((c) => c.diagnosis);
  const avoid = [...known.slice(department ? -12 : -80), ...seen.slice(-12)];
  return bank.add(await generateCase({ difficulty, department, avoid }));
}

/** Unseen cases first, AI when asked for, and always something to play. */
async function chooseCase({ source, difficulty, department, done, seen }) {
  const unseen = (src) => bank.find({ source: src, difficulty, department }).filter((c) => !done.has(c.no));
  const fromLibrary = unseen('library');
  let notice;

  if (source !== 'library' && hasLLM) {
    const fromAI = unseen('ai');
    const key = `${difficulty}|${department}`;
    const opts = { difficulty, department, seen };
    try {
      // 混合 never waits while there is anything unseen to play.
      if (source === 'mix' && fromLibrary.length && (!fromAI.length || Math.random() < 0.5)) return { c: pickRandom(fromLibrary) };
      return { c: pickRandom(fromAI) ?? (await generator.wait(key, opts)) };
    } catch (err) {
      console.warn('[case] 改用題庫：', err.message);
      notice = err instanceof StillGenerating
        ? 'AI 還在寫病例，這題先從題庫出題，寫好會排到後面。'
        : 'AI 生成病例失敗，這題改從題庫出題。';
    } finally {
      if (fromAI.length <= AI_STOCK) generator.refill(key, opts);
    }
  } else if (source !== 'library') {
    notice = '未設定 LLM，只能使用題庫病例。';
  }

  if (fromLibrary.length) return { c: pickRandom(fromLibrary), notice };
  const anyone = [
    [bank.find({ difficulty, department }), '這個範圍的病人你都看過了，這位是複習。'],
    [bank.find({ department }), '這一科沒有這個難度的病人，先換個難度。'],
    [bank.find({}), '這一科還沒有病人，先看別科的。'],
  ];
  const [list, why] = anyone.find(([l]) => l.length) ?? [[]];
  return { c: pickRandom(list), notice: [notice, why].filter(Boolean).join('') };
}

/* ---------- API ---------- */

const str = (v, max) => String(v ?? '').trim().slice(0, max);

function getRound(body) {
  const r = rounds.get(String(body.roundId));
  if (!r) throw httpError(404, '找不到這個病例，可能伺服器重新啟動過，請開始新病例。');
  return r;
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

const routes = {
  'GET /api/config': () => ({
    provider: llm.provider,
    model: llm.model,
    hasLLM,
    libraryCount: library.length,
    modes: MODES,
    tests: CATALOG,
    departments: DEPARTMENTS.map((name) => ({
      name,
      library: [1, 2, 3].map((difficulty) => bank.find({ source: 'library', difficulty, department: name }).length),
    })),
  }),

  // The waiting room. Nothing here says what anyone has.
  'GET /api/cases': () => ({
    cases: bank.all().map((c) => ({
      no: c.no,
      name: c.patient.name,
      age: c.patient.age,
      sex: c.patient.sex,
      difficulty: c.difficulty,
      department: departmentOf(c.department),
      source: c.source,
    })),
  }),

  'POST /api/case': async (body) => {
    const rules = MODES[body.mode] ?? MODES.practice;
    let c;
    let notice;
    if (body.no) {
      c = bank.get(body.no);
      if (!c) throw httpError(404, '找不到這個病歷號，可能已經被清掉了。');
    } else {
      const list = (v) => (Array.isArray(v) ? v : []);
      ({ c, notice } = await chooseCase({
        source: ['ai', 'mix'].includes(body.source) ? body.source : 'library',
        difficulty: [1, 2, 3].includes(Number(body.difficulty)) ? Number(body.difficulty) : 0,
        department: DEPARTMENTS.includes(body.department) ? body.department : '',
        done: new Set(list(body.done).slice(-5000).map(Number)),
        seen: list(body.seen).slice(-50).map((s) => str(s, 40)),
      }));
    }
    if (!c) throw httpError(500, '題庫是空的，請檢查 data/cases/。');
    const { roundId, opening } = newRound(c, rules);
    return { roundId, case: publicView(c), rules, opening, notice };
  },

  'POST /api/ask': async (body) => {
    const r = getRound(body);
    const question = str(body.question, 300);
    if (!question) throw httpError(400, '請輸入問題');
    if (r.finished) throw httpError(409, '這個病例已經結束了');
    if (r.rules.questions && r.asked >= r.rules.questions) throw httpError(409, '問診次數用完了，可以開檢查或下診斷。');
    r.asked++;
    const reply = await patientReply(r, question);
    r.history.push({ role: 'doctor', text: question }, { role: 'patient', text: reply });
    return { reply, asked: r.asked };
  },

  'POST /api/exam': (body) => {
    const r = getRound(body);
    const result = orderTest(r.case, String(body.test));
    if (!result) throw httpError(400, '未知的檢查');
    return result;
  },

  'POST /api/hint': (body) => {
    const r = getRound(body);
    if (r.hintsUsed >= r.case.hints.length) throw httpError(409, '沒有更多提示了');
    const hint = r.case.hints[r.hintsUsed++];
    return { hint, used: r.hintsUsed, total: r.case.hints.length };
  },

  'POST /api/diagnose': async (body) => {
    const r = getRound(body);
    const guess = str(body.guess, 60);
    if (!guess) throw httpError(400, '請輸入診斷');
    if (r.finished) throw httpError(409, '這個病例已經結束了');

    const local = matchDiagnosis(r.case, guess);
    const verdict = local === 'exact' ? { isCorrect: true, feedback: '完全正確！' } : await judgeDiagnosis(r, guess, local);
    r.attempts++;

    const attemptsLeft = r.rules.attempts - r.attempts;
    const finished = verdict.isCorrect || attemptsLeft <= 0;
    return {
      correct: verdict.isCorrect,
      feedback: verdict.feedback,
      attemptsLeft,
      finished,
      reveal: finished ? reveal(r) : undefined,
    };
  },

  'POST /api/reveal': (body) => ({ reveal: reveal(getRound(body)) }),
};

/* ---------- HTTP plumbing ---------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 64 * 1024) {
        reject(httpError(413, '請求太大'));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(httpError(400, 'JSON 格式錯誤'));
      }
    });
    req.on('error', reject);
  });
}

// public/ is flat, so only the last path segment matters. That makes the app work under any
// sub-path (/doctor/, /games/doctor/…) whether or not the reverse proxy strips the prefix.
function serveStatic(req, res, pathname) {
  const name = decodeURIComponent(pathname.slice(pathname.lastIndexOf('/') + 1));
  if (name && !path.extname(name)) {
    // "/doctor" -> "/doctor/" so relative asset URLs resolve under the prefix
    res.writeHead(301, { Location: `${pathname}/` });
    return res.end();
  }
  const file = path.join(PUBLIC_DIR, path.basename(name || 'index.html'));
  fs.readFile(file, (err, data) => {
    if (err) {
      console.warn(`[static] 404 ${req.url}`);
      return send(res, 404, { error: 'not found', path: req.url });
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  let { pathname } = new URL(req.url, 'http://localhost');
  const apiAt = pathname.lastIndexOf('/api/');
  if (apiAt > 0) pathname = pathname.slice(apiAt); // e.g. /doctor/api/case -> /api/case
  if (!pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method not allowed' });
    return serveStatic(req, res, pathname);
  }
  const handler = routes[`${req.method} ${pathname}`];
  if (!handler) return send(res, 404, { error: '找不到 API' });
  try {
    const body = req.method === 'POST' ? await readBody(req) : {};
    send(res, 200, await handler(body));
  } catch (err) {
    if (!err.status) console.error(err);
    send(res, err.status || 500, { error: err.status ? err.message : '伺服器錯誤，請再試一次。' });
  }
});

server.listen(PORT, () => {
  const llmInfo = hasLLM ? `${llm.provider}${llm.model ? ` (${llm.model})` : ''}` : '無（離線模式）';
  console.log(`症狀偵探 running at http://localhost:${PORT}/`);
  console.log(`  題庫病例：${library.length}　AI 病例：${bank.find({ source: 'ai' }).length}　LLM：${llmInfo}`);
});
