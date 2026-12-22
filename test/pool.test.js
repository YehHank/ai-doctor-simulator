import test from 'node:test';
import assert from 'node:assert/strict';
import { createCasePool, StillGenerating } from '../lib/pool.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Fake generator that records how many calls overlap. */
function fakeLLM(ms, { failFirst = 0 } = {}) {
  const f = async () => {
    const n = ++f.calls;
    f.active++;
    f.maxActive = Math.max(f.maxActive, f.active);
    await sleep(ms);
    f.active--;
    if (n <= failFirst) throw new Error('壞掉了');
    return { id: n };
  };
  return Object.assign(f, { calls: 0, active: 0, maxActive: 0 });
}

test('同一時間只生成一個病例', async () => {
  const generate = fakeLLM(20);
  const pool = createCasePool({ generate, waitMs: 1000 });
  for (let i = 1; i <= 4; i++) assert.equal((await pool.take('3|', {})).id, i);
  await sleep(30);
  assert.equal(generate.maxActive, 1);
});

test('下一題已預先生成好，不用等', async () => {
  const pool = createCasePool({ generate: fakeLLM(40), waitMs: 1000 });
  await pool.take('3|', {});
  await sleep(60);
  const t = Date.now();
  await pool.take('3|', {});
  assert.ok(Date.now() - t < 20);
});

test('等太久就先放棄，但寫好的病例留給下一題', async () => {
  const generate = fakeLLM(80);
  const pool = createCasePool({ generate, waitMs: 20 });
  await assert.rejects(pool.take('3|', {}), StillGenerating);
  await sleep(80);
  assert.equal((await pool.take('3|', {})).id, 1);
});

test('生成失敗後會在背景再補一題', async () => {
  const pool = createCasePool({ generate: fakeLLM(10, { failFirst: 1 }), waitMs: 1000 });
  await assert.rejects(pool.take('3|', {}), /壞掉了/);
  await sleep(30);
  assert.equal((await pool.take('3|', {})).id, 2);
});

test('兩位玩家同時等，不會拿到同一題', async () => {
  const generate = fakeLLM(20);
  const pool = createCasePool({ generate, waitMs: 1000 });
  const [a, b] = await Promise.all([pool.take('3|', {}), pool.take('3|', {})]);
  assert.notEqual(a.id, b.id);
  assert.equal(generate.maxActive, 1);
});
