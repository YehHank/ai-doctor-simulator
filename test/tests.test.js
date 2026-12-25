import test from 'node:test';
import assert from 'node:assert/strict';
import { library } from '../lib/cases.js';
import { CATALOG, allFindings, orderTest } from '../lib/tests.js';

const byDx = (name) => library.find((c) => c.diagnosis === name);
const text = (c, id) => orderTest(c, id).text;

test('關鍵檢查拿得到關鍵結果', () => {
  assert.match(text(byDx('社區型肺炎'), 'cxr'), /右下肺葉實質化/);
  assert.match(text(byDx('急性心肌梗塞'), 'ecg'), /ST 段上升/);
  assert.match(text(byDx('急性胰臟炎'), 'pancreas'), /lipase 2,860/);
  assert.match(text(byDx('深部靜脈栓塞'), 'leg-echo'), /無法壓扁/);
  assert.match(text(byDx('缺血性中風'), 'neuro'), /肌力 2\/5/);
  assert.match(text(byDx('一氧化碳中毒'), 'abg'), /COHb 28%/);
});

test('開錯檢查不會洩漏別項的結果', () => {
  const c = byDx('社區型肺炎');
  assert.doesNotMatch(text(c, 'cbc'), /X 光|CRP/);
  assert.equal(text(c, 'mri'), '病歷上沒有記錄這項的異常。');
  assert.equal(orderTest(c, 'nope'), null);
});

test('拆開後沒有任何檢查結果不見', () => {
  for (const c of library) {
    const all = allFindings(c).map((f) => f.text).join('');
    for (const piece of `${c.exam}；${c.labs}`.split(/[；，、。]/).map((s) => s.trim())) {
      if (!piece || /不需|臨床診斷|檢查診斷/.test(piece)) continue;
      assert.ok(all.includes(piece.replace(/^外觀/, '')), `${c.id}: ${piece}`);
    }
  }
});

test('每個結果都對得到選單上的檢查', () => {
  const ids = new Set(CATALOG.map((t) => t.id));
  assert.equal(ids.size, CATALOG.length);
  for (const c of library) for (const f of allFindings(c)) assert.ok(ids.has(f.id) && f.label && f.text, `${c.id} ${f.id}`);
});
