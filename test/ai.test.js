// Runs generateCase / patientReply against a fake n8n webhook.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const replies = [];
let calls = 0;
const n8n = http.createServer((req, res) => {
  req.resume().on('end', () => {
    calls++;
    res.end(JSON.stringify({ result: replies.shift() }));
  });
});
await new Promise((r) => n8n.listen(0, '127.0.0.1', r));
after(() => n8n.close());

process.env.LLM_PROVIDER = 'n8n';
process.env.N8N_WEBHOOK_URL = `http://127.0.0.1:${n8n.address().port}/`;
const { generateCase, patientReply } = await import('../lib/ai.js');
const { library } = await import('../lib/cases.js');

const card = (diagnosis) => ({
  text: JSON.stringify({ ...library[0], diagnosis, aliases: [`${diagnosis}症候群`], chiefComplaint: '不太舒服', hints: ['提示一', '提示二'] }),
});

test('第一次生成到重複的診斷時會再試一次', async () => {
  calls = 0;
  replies.push(card('普通感冒'), card('新疾病'));
  const c = await generateCase({ difficulty: 3, avoid: ['普通感冒'] });
  assert.equal(c.diagnosis, '新疾病');
  assert.equal(calls, 2);
});

test('一直重複就放棄，不會無限重試', async () => {
  calls = 0;
  replies.push(card('普通感冒'), card('普通感冒'));
  await assert.rejects(generateCase({ difficulty: 3, avoid: ['普通感冒'] }), /重複/);
  assert.equal(calls, 2);
});

test('病人回答裡的簡體字會被改掉', async () => {
  replies.push({ patientResponse: '病人：我住东邊' });
  const round = { case: library[0], history: [], offlineSaid: new Set() };
  assert.equal(await patientReply(round, '你住哪裡？'), '我住東邊');
});
