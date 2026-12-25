import test from 'node:test';
import assert from 'node:assert/strict';
import { createGenerator, StillGenerating } from '../lib/pool.js';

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
    f.written.push(n);
    return { id: n };
  };
  return Object.assign(f, { calls: 0, active: 0, maxActive: 0, written: [] });
}

test('同一個條件的人共用一次生成', async () => {
  const generate = fakeLLM(20);
  const g = createGenerator({ generate, waitMs: 1000 });
  const [a, b] = await Promise.all([g.wait('3|', {}), g.wait('3|', {})]);
  assert.equal(a, b);
  assert.equal(generate.calls, 1);
});

test('不同條件排隊生成，不會同時塞給模型', async () => {
  const generate = fakeLLM(20);
  const g = createGenerator({ generate, waitMs: 1000 });
  const all = await Promise.all(['1|', '2|', '3|', '0|眼科'].map((k) => g.wait(k, {})));
  assert.deepEqual(all.map((c) => c.id), [1, 2, 3, 4]);
  assert.equal(generate.maxActive, 1);
});

test('併發數可以調高', async () => {
  const generate = fakeLLM(20);
  const g = createGenerator({ generate, waitMs: 1000, concurrency: 2 });
  await Promise.all(['1|', '2|', '3|', '0|'].map((k) => g.wait(k, {})));
  assert.equal(generate.maxActive, 2);
});

test('等太久就先放棄，但病例還是會寫完', async () => {
  const generate = fakeLLM(60);
  const g = createGenerator({ generate, waitMs: 10 });
  await assert.rejects(g.wait('3|', {}), StillGenerating);
  await sleep(80);
  assert.deepEqual(generate.written, [1]);
});

test('失敗後位子會讓出來，下一個照樣能寫', async () => {
  const generate = fakeLLM(10, { failFirst: 1 });
  const g = createGenerator({ generate, waitMs: 1000 });
  const [a, b] = await Promise.allSettled([g.wait('1|', {}), g.wait('2|', {})]);
  assert.match(a.reason.message, /壞掉了/);
  assert.equal(b.value.id, 2);
});

test('模型在忙的時候，背景補題不會插隊', async () => {
  const generate = fakeLLM(20);
  const g = createGenerator({ generate, waitMs: 1000 });
  const job = g.wait('3|', {});
  g.refill('1|', {});
  await job;
  await sleep(40);
  assert.equal(generate.calls, 1);
});
