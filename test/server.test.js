// Plays the real server over HTTP, with a fake n8n webhook as the LLM.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { library } from '../lib/cases.js';

const root = path.resolve(import.meta.dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-'));
const file = path.join(dir, 'ai-cases.jsonl');
let written = 0;
let slow = 0;
let child;
let base;

const n8n = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d)).on('end', async () => {
    const { flowName } = JSON.parse(body);
    if (flowName !== 'chat') return res.end(JSON.stringify({ result: { patientResponse: '會痛', isCorrect: false, feedback: '再想想' } }));
    await new Promise((r) => setTimeout(r, slow));
    const n = ++written;
    const { id, no, source, ...card } = library[0];
    const text = JSON.stringify({ ...card, no: 1, diagnosis: `新疾病${n}號`, aliases: [`新疾病${n}號症`], department: '某某科', difficulty: 1 });
    res.end(JSON.stringify({ result: { text } }));
  });
});

async function startServer() {
  const port = 20000 + Math.floor(Math.random() * 30000);
  child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, PORT: port, LLM_PROVIDER: 'n8n', N8N_WEBHOOK_URL: `http://127.0.0.1:${n8n.address().port}/`, AI_CASES_FILE: file, AI_CASE_WAIT_MS: '300' },
  });
  await new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    child.once('exit', () => reject(new Error('server did not start')));
  });
  base = `http://127.0.0.1:${port}/doctor/api/`;
}

async function call(name, body) {
  const res = await fetch(base + name, body ? { method: 'POST', body: JSON.stringify(body) } : {});
  return { status: res.status, ...(await res.json()) };
}

before(async () => {
  await new Promise((r) => n8n.listen(0, '127.0.0.1', r));
  await startServer();
});
after(() => {
  child.kill();
  n8n.close();
  fs.rmSync(dir, { recursive: true });
});

test('候診區和病例資料都不會洩漏答案', async () => {
  const { cases } = await call('cases');
  const one = await call('case', { no: 12, mode: 'clinic' });
  assert.equal(cases.filter((c) => c.source === 'library').length, library.length);
  const seen = JSON.stringify([cases, one]);
  for (const c of library) assert.ok(!seen.includes(c.id) && !seen.includes(c.diagnosis), c.id);
});

test('指定病歷號拿到同一位病人，沒有的號碼回 404', async () => {
  const a = await call('case', { no: 12 });
  const b = await call('case', { no: 12 });
  assert.equal(a.case.no, 12);
  assert.deepEqual(a.case, b.case);
  assert.equal((await call('case', { no: 9999 })).status, 404);
});

test('題庫照科別和難度出題，看過的不再出現', async () => {
  const done = [];
  const skin = library.filter((c) => c.department === '皮膚科');
  for (let i = 0; i < skin.length; i++) {
    const { case: c, notice } = await call('case', { department: '皮膚科', done });
    assert.equal(notice, undefined);
    assert.ok(!done.includes(c.no));
    done.push(c.no);
  }
  assert.deepEqual(done.sort((a, b) => a - b), skin.map((c) => c.no));
  const again = await call('case', { department: '皮膚科', done });
  assert.match(again.notice, /複習/);
});

test('看診模式最多問 10 次、診斷 5 次', async () => {
  const { roundId, rules } = await call('case', { no: 12, mode: 'clinic' });
  assert.deepEqual(rules, { questions: 10, attempts: 5 });
  for (let i = 1; i <= 10; i++) assert.equal((await call('ask', { roundId, question: '哪裡痛' })).asked, i);
  assert.equal((await call('ask', { roundId, question: '再問一次' })).status, 409);
  assert.equal((await call('exam', { roundId, test: 'skin' })).status, 200);
  for (let i = 4; i >= 0; i--) assert.equal((await call('diagnose', { roundId, guess: '不知道' })).attemptsLeft, i);
  assert.equal((await call('diagnose', { roundId, guess: '不知道' })).status, 409);
});

test('AI 病例存下來給下一位玩家用，重新啟動也還在', async () => {
  const first = await call('case', { source: 'ai', department: '眼科', difficulty: 3 });
  assert.equal(first.case.source, 'ai');
  assert.ok(first.case.no >= 10001);
  assert.equal(first.case.difficulty, 3);
  child.kill();
  await startServer();
  const same = await call('case', { no: first.case.no });
  assert.deepEqual(same.case, first.case);
  const calls = written;
  slow = 5000; // the next player must not have to wait for the LLM
  const other = await call('case', { source: 'ai', department: '眼科', difficulty: 3 });
  assert.equal(other.case.source, 'ai');
  assert.equal(written, calls);
  slow = 0;
});

test('混合模式不等 AI', async () => {
  slow = 5000;
  const t = Date.now();
  const { case: c } = await call('case', { source: 'mix', department: '感染科' });
  assert.equal(c.source, 'library');
  assert.ok(Date.now() - t < 250);
  slow = 0;
});
