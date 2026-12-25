// 症狀偵探 — client game logic. No framework, no build step.

const ROUND_SECONDS = 300;          // 限時挑戰總時間
const CORRECT_TIME_BONUS = 5;       // 答對加時
const TEST_COST = { 生命徵象: 10, 理學檢查: 8, 抽血: 10, 檢體: 10, 影像: 15, 其他檢查: 15 }; // 秒（限時挑戰）
const TEST_PENALTY = 5;             // 分（看診模式，每項檢查）
const QUESTION_BONUS = 5;           // 分（看診模式，每個沒用到的問診次數）
const SKIP_TIME_COST = 15;
const HINT_PENALTY = 30;            // 分
const WRONG_PENALTY = 20;           // 分
const BASE_POINTS = { 1: 100, 2: 150, 3: 200 };
const GROUP_ICON = { 生命徵象: '🌡️', 理學檢查: '🔍', 抽血: '🩸', 檢體: '🧫', 影像: '🩻', 其他檢查: '🧪' };
const MAX_LISTED = 300;             // 候診區一次最多列幾位
const QUICK_QUESTIONS = [
  '什麼時候開始的？', '哪裡最不舒服？可以描述一下嗎？', '還有其他症狀嗎？', '有發燒嗎？',
  '以前有什麼慢性病嗎？', '最近有吃什麼藥嗎？', '最近有去哪裡或接觸什麼嗎？', '家人有類似的狀況嗎？',
];

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const store = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem(`sd:${key}`)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(`sd:${key}`, JSON.stringify(value)); } catch { /* storage unavailable */ }
  },
};

const S = {
  config: { hasLLM: false, tests: [], departments: [], modes: {} },
  settings: { mode: 'clinic', difficulty: '0', source: '', department: '', ...store.get('settings', {}) },
  done: store.get('done', {}), // 病歷號 -> solved / failed / skipped / timeout
  invited: 0,                  // 病歷號 from a shared link
  game: null,
};

/* ---------------- API ---------------- */

async function api(path, body) {
  // Relative URL so the app works under a sub-path (e.g. /doctor/).
  const res = await fetch(`api/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
  return data;
}

/* ---------------- patients already seen ---------------- */

const chartNo = (no) => `#${String(no).padStart(4, '0')}`;

function markDone(no, status) {
  if (S.done[no] === 'solved') return;
  S.done[no] = status;
  store.set('done', S.done);
}

/* ---------------- menu ---------------- */

function renderMenu() {
  for (const seg of $$('.seg')) {
    const key = seg.dataset.setting;
    for (const b of seg.querySelectorAll('button')) {
      b.disabled = b.hasAttribute('data-needs-llm') && !S.config.hasLLM;
      b.classList.toggle('on', b.dataset.value === S.settings[key]);
    }
  }
  const clinic = S.config.modes.clinic ?? {};
  $('[data-help="mode"]').textContent = {
    clinic: `不計時，病人看不完。每位最多問 ${clinic.questions} 次、診斷 ${clinic.attempts} 次，問得少分數高。`,
    timed: `共 ${ROUND_SECONDS / 60} 分鐘，答對 +${CORRECT_TIME_BONUS} 秒；安排檢查會耗時。`,
    practice: '不計時也不限次數，慢慢問、慢慢學，每題都會看到教學重點。',
  }[S.settings.mode];
  $('[data-help="source"]').textContent = !S.config.hasLLM
    ? '未設定 LLM：使用題庫與離線病人（設定 LLM 後可解鎖 AI 生成病例）。'
    : { library: `從 ${S.config.libraryCount} 個精選病例中出題。`,
        mix: '題庫和 AI 病例輪流出，看不完也不用等。',
        ai: '只出 AI 寫的新病例，題目無限。剛開始可能要等 AI 寫好。' }[S.settings.source];
  renderDepartments($('#department'), S.settings.department, S.settings.source === 'library');
  $('#invite').hidden = !S.invited;
  $('#invite-text').textContent = `🔗 朋友請你看病歷號 ${chartNo(S.invited)}`;
  $('#start-btn').textContent = S.invited ? `請 ${chartNo(S.invited)} 進診間` : '開始看診';
  const best = store.get(`best:${S.settings.mode}`, 0);
  $('#best-line').textContent = best ? `🏅 最佳紀錄：${best} 分` : '';
}

function renderDepartments(select, value, libraryOnly) {
  const d = Number(S.settings.difficulty);
  select.innerHTML = '';
  select.append(new Option('全部科別', ''));
  for (const { name, library } of S.config.departments) {
    const n = d ? library[d - 1] : library.reduce((a, b) => a + b, 0);
    const o = new Option(libraryOnly ? `${name}（${n}）` : name, name);
    o.disabled = libraryOnly && !n;
    select.append(o);
  }
  select.value = value;
  if (select.selectedIndex < 0 || select.selectedOptions[0].disabled) select.value = '';
}

function bindMenu() {
  for (const seg of $$('.seg')) {
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      S.settings[seg.dataset.setting] = b.dataset.value;
      store.set('settings', S.settings);
      renderMenu();
    });
  }
  $('#department').addEventListener('change', (e) => {
    S.settings.department = e.target.value;
    store.set('settings', S.settings);
  });
  $('#start-btn').addEventListener('click', () => startGame(S.invited));
  $('#invite-close').addEventListener('click', () => { clearInvite(); renderMenu(); });
  $('#waiting-btn').addEventListener('click', openWaitingRoom);
}

function clearInvite() {
  S.invited = 0;
  history.replaceState(null, '', location.pathname);
}

/* ---------------- waiting room ---------------- */

let waiting = [];

async function openWaitingRoom() {
  const btn = $('#waiting-btn');
  btn.disabled = true;
  try {
    waiting = (await api('cases')).cases;
    renderDepartments($('#waiting-dept'), '', false);
    renderWaiting();
    $('#waiting').showModal();
  } catch (err) {
    $('#status-line').textContent = `⚠️ 候診區打不開：${err.message}`;
  } finally {
    btn.disabled = false;
  }
}

function renderWaiting() {
  const state = { solved: '✅ 答對', failed: '❌ 誤診', skipped: '⏭ 跳過', timeout: '⏰ 沒看完' };
  const dept = $('#waiting-dept').value;
  const seen = waiting.filter((c) => S.done[c.no]).length;
  $('#waiting-sub').textContent = `看過 ${seen} 位・還有 ${waiting.length - seen} 位在等`;
  const list = waiting.filter((c) => (!dept || c.department === dept) && !($('#waiting-hide').checked && S.done[c.no]));
  const ul = $('#waiting-list');
  ul.innerHTML = '';
  for (const c of list.slice(0, MAX_LISTED)) {
    const li = document.createElement('li');
    li.innerHTML = `<button type="button"><span class="no">${chartNo(c.no)}</span>
      <span><b>${esc(c.name)}</b> <span class="muted">${esc(c.sex)}・${c.age} 歲${c.source === 'ai' ? '・✨ AI' : ''}</span></span>
      <span class="stars">${'★'.repeat(c.difficulty)}</span><span class="state muted">${state[S.done[c.no]] ?? '候診中'}</span></button>`;
    li.firstElementChild.addEventListener('click', () => {
      $('#waiting').close();
      startGame(c.no);
    });
    ul.append(li);
  }
  if (!list.length) ul.innerHTML = '<li class="empty">沒有符合的病人</li>';
  else if (list.length > MAX_LISTED) ul.insertAdjacentHTML('beforeend', `<li class="empty">還有 ${list.length - MAX_LISTED} 位，選科別可以縮小範圍</li>`);
}

function bindWaiting() {
  $('#waiting-dept').addEventListener('change', renderWaiting);
  $('#waiting-hide').addEventListener('change', renderWaiting);
  $('#waiting-close').addEventListener('click', () => $('#waiting').close());
  $('#waiting-reset').addEventListener('click', () => {
    if (!confirm('清除後，看過的病人會重新出現。分數紀錄不受影響。確定嗎？')) return;
    S.done = {};
    store.set('done', S.done);
    renderWaiting();
  });
}

/* ---------------- game ---------------- */

function startGame(no = 0) {
  if (!S.config.hasLLM && S.settings.source !== 'library') S.settings.source = 'library';
  if (S.invited) clearInvite();
  S.game = {
    mode: S.settings.mode,
    timed: S.settings.mode === 'timed',
    timeLeft: ROUND_SECONDS,
    timerId: null,
    score: 0,
    streak: 0,
    bestStreak: 0,
    results: [],
    firstNo: no, // a patient picked in the waiting room or from a shared link
    seenNames: [],
    round: null,
    over: false,
  };
  $('#menu').hidden = true;
  $('#game').hidden = false;
  $('#timer-stat').hidden = !S.game.timed;
  renderChips();
  updateStats();
  toggleTests(false);
  nextCase();
}

function updateStats() {
  const g = S.game;
  $('#timer').textContent = fmtTime(g.timeLeft);
  $('#timer-stat').classList.toggle('low', g.timed && g.timeLeft <= 30);
  $('#score').textContent = g.score;
  $('#streak').textContent = g.streak;
  $('#case-no').textContent = g.results.length + (g.round?.status === 'active' ? 1 : 0) || 1;
}

const fmtTime = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

function startTimer() {
  const g = S.game;
  if (!g.timed || g.timerId) return;
  g.timerId = setInterval(() => {
    if (busy) return; // waiting for the server, not for the player
    g.timeLeft = Math.max(0, g.timeLeft - 1);
    updateStats();
    if (g.timeLeft <= 0) timeUp();
  }, 1000);
}

function stopTimer() {
  clearInterval(S.game?.timerId);
  if (S.game) S.game.timerId = null;
}

function spendTime(sec) {
  const g = S.game;
  if (!g.timed) return;
  g.timeLeft = Math.max(0, g.timeLeft - sec);
  updateStats();
  if (g.timeLeft <= 0) timeUp();
}

async function nextCase() {
  const g = S.game;
  stopTimer();
  g.round = null;
  $('#messages').innerHTML = '';
  resetSide();
  setComposer(false);
  $('#next-bar').hidden = true;
  $('#composer').hidden = false;
  $('#attempts').textContent = '';

  const wantsAI = S.settings.source !== 'library';
  const loading = addMsg('system', wantsAI ? '✨ 正在準備下一位病人（AI 撰寫病例中，可能需要幾秒）…' : '正在準備下一位病人…');
  try {
    const data = await api('case', g.firstNo ? { no: g.firstNo, mode: g.mode } : {
      mode: g.mode,
      difficulty: S.settings.difficulty,
      source: S.settings.source,
      department: S.settings.department,
      done: Object.keys(S.done).map(Number),
      seen: g.seenNames,
    });
    if (S.game !== g || g.over) return;
    loading.remove();
    g.firstNo = 0;
    g.round = {
      id: data.roundId,
      info: data.case,
      rules: data.rules,
      status: 'active',
      wrong: 0,
      hints: 0,
      tests: new Set(),
      questions: 0,
      attemptsLeft: data.rules.attempts,
      startedAt: Date.now(),
    };
    renderPatient(data.case);
    if (data.notice) addMsg('system', `⚠️ ${data.notice}`);
    addMsg('patient', data.opening);
    setComposer(true);
    updateStats();
    updateLimits();
    startTimer();
    $('#input').focus();
  } catch (err) {
    loading.remove();
    if (err.status === 404) g.firstNo = 0; // that patient is gone: retry with anyone
    addCard('bad', `<h3>無法載入病例</h3><p>${esc(err.message)}</p>`);
    $('#composer').hidden = true;
    $('#next-bar').hidden = false;
    $('#share-btn').hidden = true;
    $('#next-btn').textContent = err.status === 404 ? '看別的病人 →' : '重試';
  }
}

function avatarFor(p) {
  if (p.age < 13) return '🧒';
  const female = p.sex.includes('女');
  if (p.age >= 65) return female ? '👵' : '👴';
  return female ? '👩' : '👨';
}

function renderPatient(c) {
  const p = c.patient;
  $('#p-avatar').textContent = avatarFor(p);
  $('#p-name').textContent = p.name;
  $('#p-meta').textContent = [chartNo(c.no), `${p.age} 歲`, p.sex, p.occupation].filter(Boolean).join('・');
  $('#p-diff').textContent = `${'★'.repeat(c.difficulty)}${'☆'.repeat(3 - c.difficulty)}`;
  $('#p-ai').hidden = c.source !== 'ai';
  $('#p-cc').textContent = c.chiefComplaint;
  updateHintButton();
}

function resetSide() {
  $('#findings').innerHTML = '<p class="empty">還沒有檢查結果。開對檢查才能拿到關鍵線索。</p>';
  renderTests();
  $('#skip-cost').textContent = S.game.timed ? `看答案・−${SKIP_TIME_COST} 秒` : '看答案';
  $('#p-name').textContent = '—';
  $('#p-meta').textContent = '';
  $('#p-cc').textContent = '—';
  $('#p-avatar').textContent = '🙂';
  $('#p-ai').hidden = true;
}

function updateHintButton() {
  const r = S.game.round;
  const left = r ? r.info.hintCount - r.hints : 0;
  if (!r) $('#hint-cost').textContent = '等病人進來…';
  else $('#hint-cost').textContent = left > 0 ? `−${HINT_PENALTY} 分・剩 ${left} 個` : '沒有提示了';
  $('#hint-btn').disabled = !r || r.status !== 'active' || left <= 0;
}

function setComposer(enabled) {
  const active = enabled && S.game.round?.status === 'active';
  const r = S.game.round;
  const canAsk = active && !(r.rules.questions && r.questions >= r.rules.questions);
  for (const el of [$('#ask-btn'), ...$$('#chips button')]) el.disabled = !canAsk;
  for (const el of [$('#input'), $('#dx-btn'), $('#tests-btn'), $('#skip-btn')]) el.disabled = !active;
  for (const b of $$('.test-list button')) b.disabled = !active || r.tests.has(b.dataset.test);
  updateHintButton();
}

/** The line under the input: questions and diagnoses left. */
function updateLimits() {
  const r = S.game.round;
  const parts = [];
  if (r.rules.questions) {
    const left = r.rules.questions - r.questions;
    parts.push(left > 0 ? `還能問 ${left} 次` : '問診次數用完了，可以開檢查或下診斷');
  }
  if (r.rules.questions || r.wrong) parts.push(`剩下 ${r.attemptsLeft} 次診斷機會，答錯每次 −${WRONG_PENALTY} 分`);
  $('#attempts').textContent = parts.join('・');
}

function testCost(group) {
  if (S.game.timed) return `−${TEST_COST[group]} 秒`;
  return S.game.mode === 'clinic' ? `−${TEST_PENALTY} 分` : '免費';
}

function renderTests() {
  $('#tests-cost').textContent = S.game.timed ? '每項會花時間' : S.game.mode === 'clinic' ? `每項 −${TEST_PENALTY} 分` : '免費';
  const box = $('#tests');
  box.innerHTML = '';
  for (const group of new Set(S.config.tests.map((t) => t.group))) {
    const el = document.createElement('div');
    el.className = 'test-group';
    el.innerHTML = `<span class="label"><span>${GROUP_ICON[group] ?? ''} ${esc(group)}</span><span>${S.game.timed ? testCost(group) : ''}</span></span><div class="test-list"></div>`;
    for (const t of S.config.tests.filter((x) => x.group === group)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.test = t.id;
      b.textContent = t.label;
      b.addEventListener('click', () => orderTest(t));
      el.lastElementChild.append(b);
    }
    box.append(el);
  }
}

function toggleTests(open = $('#tests').hidden) {
  $('#tests').hidden = !open;
  $('#tests-btn').setAttribute('aria-expanded', open);
}

function renderChips() {
  $('#chips').innerHTML = '';
  for (const q of QUICK_QUESTIONS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = q;
    b.addEventListener('click', () => ask(q));
    $('#chips').append(b);
  }
}

/* ---------------- messages ---------------- */

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

function scrollDown() {
  const m = $('#messages');
  m.scrollTop = m.scrollHeight;
}

function addMsg(kind, text) {
  const el = document.createElement('div');
  el.className = `msg ${kind}`;
  const who = kind === 'patient' ? avatarFor(S.game.round?.info.patient ?? { age: 30, sex: '' }) : kind === 'doctor' ? '🩺' : '';
  el.innerHTML = `${who ? `<div class="who">${who}</div>` : ''}<div class="bubble"></div>`;
  el.querySelector('.bubble').textContent = text;
  $('#messages').append(el);
  scrollDown();
  return el;
}

function addCard(kind, html) {
  const el = document.createElement('div');
  el.className = `msg card ${kind}`;
  el.innerHTML = `<div class="bubble">${html}</div>`;
  $('#messages').append(el);
  scrollDown();
  return el;
}

function addTyping() {
  const el = addMsg('patient', '');
  el.querySelector('.bubble').innerHTML = '<span class="typing"><span></span><span></span><span></span></span>';
  return el;
}

/* ---------------- actions ---------------- */

let busy = false;

// The input is locked while we wait for the server (an AI reply can take a while),
// so the clock (see startTimer) and the speed bonus stop too: waiting is not the player's fault.
async function withBusy(fn) {
  if (busy) return;
  busy = true;
  const g = S.game;
  const r = g.round;
  const waitFrom = Date.now();
  setComposer(false);
  try {
    await fn();
  } finally {
    busy = false;
    r.startedAt += Date.now() - waitFrom;
    // The player may have left for the menu, or started another game, in the meantime.
    if (S.game === g && !g.over) setComposer(true);
  }
}

function handleRoundError(err) {
  if (err.status === 404) {
    addCard('bad', `<p>${esc(err.message)}</p>`);
    S.game.round.status = 'lost';
    showNext();
  } else {
    addMsg('system', `⚠️ ${err.message}`);
  }
}

function ask(question) {
  const g = S.game;
  const r = g.round;
  question = question.trim();
  if (!question || !r || r.status !== 'active') return;
  if (r.rules.questions && r.questions >= r.rules.questions) return updateLimits();
  return withBusy(async () => {
    addMsg('doctor', question);
    $('#input').value = '';
    const typing = addTyping();
    try {
      const { reply } = await api('ask', { roundId: r.id, question });
      r.questions++;
      updateLimits();
      typing.querySelector('.bubble').textContent = reply;
      scrollDown();
    } catch (err) {
      typing.remove();
      handleRoundError(err);
    }
  });
}

function orderTest(test) {
  const r = S.game.round;
  if (!r || r.status !== 'active' || r.tests.has(test.id)) return;
  return withBusy(async () => {
    try {
      const { label, text } = await api('exam', { roundId: r.id, test: test.id });
      r.tests.add(test.id);
      spendTime(TEST_COST[test.group]);
      $(`.test-list [data-test="${test.id}"]`).classList.add('done');
      $('#findings .empty')?.remove();
      const f = addFinding(`${GROUP_ICON[test.group] ?? ''} ${label}`, text);
      $('#findings').prepend(f);
      addMsg('system', `${label}：${text}`);
    } catch (err) {
      handleRoundError(err);
    }
  });
}

function addFinding(label, text) {
  const f = document.createElement('div');
  f.className = 'finding';
  f.innerHTML = `<span class="label">${esc(label)}</span><p></p>`;
  f.querySelector('p').textContent = text;
  return f;
}

function useHint() {
  const r = S.game.round;
  if (!r || r.status !== 'active') return;
  return withBusy(async () => {
    try {
      const { hint, used, total } = await api('hint', { roundId: r.id });
      r.hints = used;
      addCard('hint', `<h3>💡 提示 ${used}/${total}</h3><p>${esc(hint)}</p>`);
    } catch (err) {
      handleRoundError(err);
    }
  });
}

function diagnose() {
  const r = S.game.round;
  const guess = $('#input').value.trim();
  if (!guess || !r || r.status !== 'active') {
    if (!guess) {
      $('#input').placeholder = '在這裡輸入病名，再按「診斷」';
      $('#input').focus();
    }
    return;
  }
  return withBusy(async () => {
    addMsg('doctor', `我的診斷是：${guess}`);
    $('#input').value = '';
    try {
      const res = await api('diagnose', { roundId: r.id, guess });
      if (res.correct) return finishRound('solved', res.reveal, res.feedback);
      r.wrong++;
      r.attemptsLeft = res.attemptsLeft;
      if (res.finished) return finishRound('failed', res.reveal, res.feedback);
      addCard('bad', `<h3>❌ 不對喔</h3><p>${esc(res.feedback)}</p>`);
      updateLimits();
    } catch (err) {
      handleRoundError(err);
    }
  });
}

function skip() {
  const r = S.game.round;
  if (!r || r.status !== 'active') return;
  return withBusy(async () => {
    try {
      const { reveal } = await api('reveal', { roundId: r.id });
      spendTime(SKIP_TIME_COST);
      finishRound('skipped', reveal);
    } catch (err) {
      handleRoundError(err);
    }
  });
}

function casePoints(r) {
  const base = BASE_POINTS[r.info.difficulty] ?? 100;
  const elapsed = (Date.now() - r.startedAt) / 1000;
  const speed = S.game.timed ? Math.max(0, Math.round(50 * (1 - elapsed / 180))) : 0;
  const clinic = S.game.mode === 'clinic';
  const saved = clinic ? (r.rules.questions - r.questions) * QUESTION_BONUS : 0;
  const tests = clinic ? r.tests.size * TEST_PENALTY : 0;
  const raw = Math.max(Math.round(base * 0.2), base + speed + saved - tests - r.wrong * WRONG_PENALTY - r.hints * HINT_PENALTY);
  const mult = 1 + 0.1 * Math.min(S.game.streak, 5);
  return { total: Math.round(raw * mult), base, speed, saved, tests, mult };
}

function finishRound(status, reveal, feedback) {
  const g = S.game;
  const r = g.round;
  if (!r || r.status !== 'active') return;
  r.status = status;
  markDone(r.info.no, status);
  toggleTests(false);
  stopTimer();

  let points = 0;
  let head;
  let kind;
  if (status === 'solved') {
    const p = casePoints(r);
    points = p.total;
    g.score += points;
    g.streak++;
    g.bestStreak = Math.max(g.bestStreak, g.streak);
    if (g.timed) g.timeLeft += CORRECT_TIME_BONUS;
    kind = 'good';
    head = `<h3>✅ 診斷正確！${feedback && feedback !== '完全正確！' ? ` ${esc(feedback)}` : ''}</h3>`;
    head += `<div class="pts">+${points} 分（基本 ${p.base}${p.speed ? ` + 速度 ${p.speed}` : ''}${p.saved ? ` + 少問 ${p.saved}` : ''}${p.tests ? ` − 檢查 ${p.tests}` : ''}${r.wrong ? ` − 誤診 ${r.wrong * WRONG_PENALTY}` : ''}${r.hints ? ` − 提示 ${r.hints * HINT_PENALTY}` : ''}${p.mult > 1 ? `）× 連勝 ${p.mult.toFixed(1)}` : '）'}${g.timed ? `・時間 +${CORRECT_TIME_BONUS} 秒` : ''}</div>`;
  } else {
    g.streak = 0;
    kind = status === 'failed' ? 'bad' : 'info';
    head = status === 'failed'
      ? `<h3>❌ 診斷機會用完了</h3>${feedback ? `<p>${esc(feedback)}</p>` : ''}`
      : '<h3>⏭ 已跳過</h3>';
  }

  if (reveal) {
    g.seenNames.push(reveal.diagnosis);
    addCard(kind, `${head}
      <p>正確答案：<span class="answer">${esc(reveal.diagnosis)}</span>${reveal.department ? `　<span class="muted">（${esc(reveal.department)}）</span>` : ''}</p>
      ${reveal.teaching ? `<p class="teach">📘 ${esc(reveal.teaching)}</p>` : ''}`);
    fillFindings(reveal);
  }

  g.results.push({
    status,
    points,
    diagnosis: reveal?.diagnosis ?? '（未知）',
    teaching: reveal?.teaching ?? '',
    patient: r.info.patient,
    chiefComplaint: r.info.chiefComplaint,
    questions: r.questions,
  });
  $('#attempts').textContent = '';
  updateStats();
  if (g.timed && g.timeLeft <= 0) return timeUp();
  showNext();
}

function fillFindings(reveal) {
  for (const { id, label, text } of reveal.findings) {
    if (S.game.round.tests.has(id)) continue;
    $('#findings .empty')?.remove();
    const f = addFinding(`${label}（未安排）`, text);
    f.classList.add('muted');
    $('#findings').append(f);
  }
}

/** Invite a friend to the same patient, without giving anything away. */
async function sharePatient() {
  const { info, status, questions, tests, wrong } = S.game.round;
  const how = status === 'solved'
    ? `我問了 ${questions} 題、開了 ${tests.size} 項檢查，${wrong ? `診斷 ${wrong + 1} 次才` : '一次就'}猜中！`
    : '這位我沒猜出來，換你試試？';
  const url = `${location.origin}${location.pathname}?case=${info.no}`;
  const text = `症狀偵探 ${chartNo(info.no)}（${info.patient.name}，${info.patient.age} 歲）\n主訴：${info.chiefComplaint}\n${how}`;
  const btn = $('#share-btn');
  try {
    if (navigator.share) await navigator.share({ text, url });
    else {
      await navigator.clipboard.writeText(`${text}\n${url}`);
      btn.textContent = '✅ 已複製';
      setTimeout(() => { btn.textContent = '🔗 分享這位病人'; }, 2000);
    }
  } catch (err) {
    // Closing the share sheet is not an error. Without clipboard access (plain http), show the link instead.
    if (err.name !== 'AbortError') prompt('複製這個連結給朋友：', url);
  }
}

function showNext() {
  setComposer(false);
  $('#composer').hidden = true;
  $('#next-bar').hidden = false;
  $('#share-btn').hidden = S.game.round.status === 'lost';
  $('#next-btn').textContent = '下一位病人 →';
  $('#next-btn').focus();
}

/* ---------------- game over ---------------- */

async function timeUp() {
  const g = S.game;
  if (g.over) return;
  stopTimer();
  const r = g.round;
  if (r?.status === 'active') {
    r.status = 'timeout';
    markDone(r.info.no, 'timeout');
    try {
      const { reveal } = await api('reveal', { roundId: r.id });
      g.results.push({ status: 'timeout', points: 0, diagnosis: reveal.diagnosis, teaching: reveal.teaching, patient: r.info.patient, chiefComplaint: r.info.chiefComplaint });
    } catch { /* round lost on server — nothing to review */ }
  }
  endGame('⏰ 時間到！');
}

function endGame(title) {
  const g = S.game;
  g.over = true;
  stopTimer();
  setComposer(false);

  const solved = g.results.filter((x) => x.status === 'solved').length;
  const bestKey = `best:${g.mode}`;
  const prevBest = store.get(bestKey, 0);
  const isRecord = g.score > prevBest;
  if (isRecord) store.set(bestKey, g.score);

  $('#over-title').textContent = isRecord && g.score > 0 ? '🎉 新紀錄！' : title;
  $('#over-score').textContent = g.score;
  $('#over-sub').textContent = `看了 ${g.results.length} 位病人，正確診斷 ${solved} 位・最長連勝 ${g.bestStreak}${isRecord || !prevBest ? "" : `・最佳紀錄 ${prevBest}`}`;

  const icon = { solved: '✅', failed: '❌', skipped: '⏭', timeout: '⏰', lost: '⚠️' };
  $('#review').innerHTML = g.results.length
    ? g.results.map((x) => `<li><details><summary>${icon[x.status] ?? '•'} <b>${esc(x.diagnosis)}</b><span class="muted">${x.points ? `+${x.points}` : ''}</span></summary>
        <p class="teach">${esc(x.patient.name)}（${x.patient.age} 歲）：${esc(x.chiefComplaint)}</p>
        ${x.teaching ? `<p class="teach">📘 ${esc(x.teaching)}</p>` : ''}</details></li>`).join('')
    : '<li class="muted">這局還沒有看完任何病人。</li>';
  $('#over').showModal();
}

function backToMenu() {
  stopTimer();
  if ($('#over').open) $('#over').close();
  S.game = null;
  $('#game').hidden = true;
  $('#menu').hidden = false;
  renderMenu();
}

/* ---------------- wiring ---------------- */

function bindGame() {
  $('#ask-form').addEventListener('submit', (e) => {
    e.preventDefault();
    ask($('#input').value);
  });
  $('#dx-btn').addEventListener('click', diagnose);
  $('#tests-btn').addEventListener('click', () => toggleTests());
  $('#share-btn').addEventListener('click', sharePatient);
  $('#hint-btn').addEventListener('click', useHint);
  $('#skip-btn').addEventListener('click', skip);
  $('#next-btn').addEventListener('click', nextCase);
  $('#finish-btn').addEventListener('click', () => {
    if (S.game.round?.status === 'active' && !confirm('結束這局？目前這位病人不會計分。')) return;
    endGame('🏁 本局結束');
  });
  $('#menu-btn').addEventListener('click', () => {
    if (S.game.results.length && !S.game.over && !confirm('回主選單會放棄這一局，確定嗎？')) return;
    backToMenu();
  });
  $('#over-menu').addEventListener('click', backToMenu);
  $('#over-again').addEventListener('click', () => {
    $('#over').close();
    startGame();
  });
  $('#over').addEventListener('cancel', (e) => e.preventDefault());
}

async function init() {
  bindMenu();
  bindWaiting();
  bindGame();
  try {
    S.config = await api('config');
    // Settings saved by an older version may no longer exist.
    if (!S.config.modes[S.settings.mode]) S.settings.mode = 'clinic';
    if (!S.settings.source) S.settings.source = S.config.hasLLM ? 'mix' : 'library';
    if (!S.config.departments.some((d) => d.name === S.settings.department)) S.settings.department = '';
    S.invited = Math.max(0, parseInt(new URLSearchParams(location.search).get('case'), 10) || 0);
    $('#status-line').textContent = S.config.hasLLM
      ? `🤖 AI 病人：${S.config.provider}${S.config.model ? `・${S.config.model}` : ''}`
      : '🔌 離線模式：病人以規則式回答（設定 LLM 可獲得完整 AI 對話體驗）';
  } catch {
    $('#status-line').textContent = '⚠️ 無法連線到伺服器';
    $('#start-btn').disabled = true;
    $('#waiting-btn').disabled = true;
  }
  renderMenu();
}

init();
