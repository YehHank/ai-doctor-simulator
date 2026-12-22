import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CASES_DIR } from '../lib/cases.js';
import { toTraditional } from '../lib/zh.js';

test('把混進來的簡體字改成繁體', () => {
  assert.equal(toTraditional('我住东邊，这里会痛'), '我住東邊，這裡會痛');
  assert.equal(toTraditional('头发一直掉，饭后口干，很忧郁'), '頭髮一直掉，飯後口乾，很憂鬱');
});

test('正確的繁體字不會被改壞', () => {
  for (const s of ['皇后', '里長', '干擾', '茶几', '濃郁', '拮据', '帶狀疱疹', '長征']) assert.equal(toTraditional(s), s);
  for (const f of fs.readdirSync(CASES_DIR)) {
    const text = fs.readFileSync(path.join(CASES_DIR, f), 'utf8');
    assert.equal(toTraditional(text), text, f);
  }
});
