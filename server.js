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
const { library, pickCase, publicView } = await import('./lib/cases.js');
const { matchDiagnosis } = await import('./lib/match.js');
const { patientReply, judgeDiagnosis, generateCase } = await import('./lib/ai.js');

const PORT = process.env.PORT || 3000; // may be a named pipe under iisnode
const PUBLIC_DIR = path.resolve(import.meta.dirname, 'public');
const MAX_ATTEMPTS = 3;
const ROUND_TTL_MS = 2 * 60 * 60 * 1000;

/* ---------- rounds (in memory) ---------- */

const rounds = new Map();

function newRound(c) {
  const id = crypto.randomUUID();
  const cc = c.chiefComplaint.replace(/[。.]$/, '');
  const opening = /^[（(]/.test(cc) ? `醫生好……${cc}。` : `醫生好……我${cc}。`;
  rounds.set(id, {
    id,
    case: c,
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
    vitals: c.vitals,
    exam: c.exam,
    labs: c.labs,
  };
}

/* ---------- AI case pool: pre-generate so the next AI case is instant ---------- */

const POOL_SIZE = 2;
const pools = new Map(); // key -> { ready: Case[], inflight: number }
const generatedNames = []; // avoid repeats across the server's lifetime

function poolFor(key) {
  if (!pools.has(key)) pools.set(key, { ready: [], inflight: 0 });
  return pools.get(key);
}

function avoidList(seen = []) {
  return [...library.map((c) => c.diagnosis), ...generatedNames, ...seen];
}

async function generateAndRemember(opts) {
  const c = await generateCase(opts);
  generatedNames.push(c.diagnosis);
  if (generatedNames.length > 200) generatedNames.shift();
  return c;
}

function refill(difficulty, department, seen) {
  const pool = poolFor(`${difficulty}|${department}`);
  while (pool.ready.length + pool.inflight < POOL_SIZE) {
    pool.inflight++;
    generateAndRemember({ difficulty, department, avoid: avoidList(seen) })
      .then((c) => pool.ready.push(c))
      .catch((err) => console.warn('[pool] 生成失敗：', err.message))
      .finally(() => pool.inflight--);
  }
}

async function takeAICase(difficulty, department, seen) {
  const pool = poolFor(`${difficulty}|${department}`);
  const c = pool.ready.shift() ?? (await generateAndRemember({ difficulty, department, avoid: avoidList(seen) }));
  refill(difficulty, department, seen);
  return c;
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
    maxAttempts: MAX_ATTEMPTS,
  }),

  'POST /api/case': async (body) => {
    const difficulty = [1, 2, 3].includes(Number(body.difficulty)) ? Number(body.difficulty) : 0;
    const department = str(body.department, 20);
    const seen = Array.isArray(body.seen) ? body.seen.map((s) => str(s, 40)).slice(-50) : [];
    // The client only knows opaque round ids; map them back to case ids here so answers never leave the server.
    const exclude = Array.isArray(body.exclude) ? body.exclude.map((rid) => rounds.get(String(rid))?.case.id).filter(Boolean) : [];
    const source = body.source === 'ai' || body.source === 'mix' ? body.source : 'library';
    const wantAI = hasLLM && (source === 'ai' || (source === 'mix' && Math.random() < 0.5));

    let c;
    let notice;
    if (wantAI) {
      try {
        c = await takeAICase(difficulty, department, seen);
      } catch (err) {
        console.warn('[case] AI 生成失敗，改用題庫：', err.message);
        notice = 'AI 生成病例失敗，這題改從題庫出題。';
      }
    } else if (source !== 'library' && !hasLLM) {
      notice = '未設定 LLM，只能使用題庫病例。';
    }
    c ??= pickCase({ difficulty, exclude });
    if (!c) throw httpError(500, '題庫是空的，請檢查 data/cases/。');
    const { roundId, opening } = newRound(c);
    return { roundId, case: publicView(c), opening, notice };
  },

  'POST /api/ask': async (body) => {
    const r = getRound(body);
    const question = str(body.question, 300);
    if (!question) throw httpError(400, '請輸入問題');
    if (r.finished) throw httpError(409, '這個病例已經結束了');
    const reply = await patientReply(r, question);
    r.history.push({ role: 'doctor', text: question }, { role: 'patient', text: reply });
    return { reply };
  },

  'POST /api/exam': (body) => {
    const r = getRound(body);
    const kind = String(body.kind);
    if (!['vitals', 'exam', 'labs'].includes(kind)) throw httpError(400, '未知的檢查');
    return { kind, text: r.case[kind] };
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

    const attemptsLeft = MAX_ATTEMPTS - r.attempts;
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
  console.log(`  題庫病例：${library.length}　LLM：${llmInfo}`);
});
