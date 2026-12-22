// 症狀偵探 — client game logic. No framework, no build step.

const ROUND_SECONDS = 300;          // 限時挑戰總時間
const CORRECT_TIME_BONUS = 5;       // 答對加時
const EXAM_COST = { vitals: 10, exam: 20, labs: 30 }; // 秒
const SKIP_TIME_COST = 15;
const HINT_PENALTY = 30;            // 分
const WRONG_PENALTY = 20;           // 分
const BASE_POINTS = { 1: 100, 2: 150, 3: 200 };
const EXAM_LABEL = { vitals: '🌡️ 生命徵象', exam: '🔍 理學檢查', labs: '🧪 檢驗 / 影像' };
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
  config: { hasLLM: false, maxAttempts: 3 },
  settings: { mode: 'timed', difficulty: '0', source: 'library', department: '', ...store.get('settings', {}) },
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

/* ---------------- menu ---------------- */

function renderMenu() {
  for (const seg of $$('.seg')) {
    const key = seg.dataset.setting;
    for (const b of seg.querySelectorAll('button')) {
      b.disabled = b.hasAttribute('data-needs-llm') && !S.config.hasLLM;
      b.classList.toggle('on', b.dataset.value === S.settings[key]);
    }
  }
  $('[data-help="mode"]').textContent = S.settings.mode === 'timed'
    ? `共 ${ROUND_SECONDS / 60} 分鐘，答對 +${CORRECT_TIME_BONUS} 秒；安排檢查會耗時。`
    : '不計時，慢慢問、慢慢學，每題都會看到教學重點。';
  $('[data-help="source"]').textContent = !S.config.hasLLM
    ? '未設定 LLM：使用題庫與離線病人（設定 LLM 後可解鎖 AI 生成病例）。'
    : { library: `從 ${S.config.libraryCount} 個精選病例中出題。`,
        mix: '題庫與 AI 現場生成的新病例各半。',
        ai: 'AI 每題現場設計一個全新病例，題目無限。' }[S.settings.source];
  $('#department-field').hidden = S.settings.source === 'library' || !S.config.hasLLM;
  $('#department').value = S.settings.department;
  const best = store.get(`best:${S.settings.mode}`, 0);
  $('#best-line').textContent = best ? `🏅 最佳紀錄：${best} 分` : '';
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
  $('#start-btn').addEventListener('click', startGame);
}

/* ---------------- game ---------------- */

function startGame() {
  if (!S.config.hasLLM && S.settings.source !== 'library') S.settings.source = 'library';
  S.game = {
    mode: S.settings.mode,
    timed: S.settings.mode === 'timed',
    timeLeft: ROUND_SECONDS,
    timerId: null,
    score: 0,
    streak: 0,
    bestStreak: 0,
    results: [],
    seenIds: [],
    seenNames: [],
    round: null,
    over: false,
  };
  $('#menu').hidden = true;
  $('#game').hidden = false;
  $('#timer-stat').hidden = !S.game.timed;
  renderChips();
  updateStats();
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
    const data = await api('case', {
      difficulty: S.settings.difficulty,
      source: S.settings.source,
      department: S.settings.department,
      exclude: g.seenIds,
      seen: g.seenNames,
    });
    if (S.game !== g || g.over) return;
    loading.remove();
    g.round = {
      id: data.roundId,
      info: data.case,
      status: 'active',
      wrong: 0,
      hints: 0,
      exams: new Set(),
      questions: 0,
      startedAt: Date.now(),
    };
    g.seenIds.push(data.roundId);
    renderPatient(data.case);
    if (data.notice) addMsg('system', `⚠️ ${data.notice}`);
    addMsg('patient', data.opening);
    setComposer(true);
    updateStats();
    startTimer();
    $('#input').focus();
  } catch (err) {
    loading.remove();
    addCard('bad', `<h3>無法載入病例</h3><p>${esc(err.message)}</p>`);
    $('#composer').hidden = true;
    $('#next-bar').hidden = false;
    $('#next-btn').textContent = '重試';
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
  $('#p-meta').textContent = [`${p.age} 歲`, p.sex, p.occupation].filter(Boolean).join('・');
  $('#p-diff').textContent = `${'★'.repeat(c.difficulty)}${'☆'.repeat(3 - c.difficulty)}`;
  $('#p-ai').hidden = c.source !== 'ai';
  $('#p-cc').textContent = c.chiefComplaint;
  updateHintButton();
}

function resetSide() {
  $('#findings').innerHTML = '<p class="empty">還沒有檢查結果。安排檢查會花時間，但能拿到關鍵線索。</p>';
  for (const b of $$('.action[data-exam]')) {
    b.classList.remove('done');
    b.querySelector('small').textContent = S.game.timed ? `−${EXAM_COST[b.dataset.exam]} 秒` : '免費';
  }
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
  for (const el of [$('#input'), $('#ask-btn'), $('#dx-btn'), ...$$('#chips button')]) el.disabled = !active;
  for (const b of $$('.action[data-exam]')) b.disabled = !active || S.game.round.exams.has(b.dataset.exam);
  $('#skip-btn').disabled = !active;
  updateHintButton();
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
  return withBusy(async () => {
    addMsg('doctor', question);
    $('#input').value = '';
    const typing = addTyping();
    try {
      const { reply } = await api('ask', { roundId: r.id, question });
      r.questions++;
      typing.querySelector('.bubble').textContent = reply;
      scrollDown();
    } catch (err) {
      typing.remove();
      handleRoundError(err);
    }
  });
}

function orderExam(kind) {
  const r = S.game.round;
  if (!r || r.status !== 'active' || r.exams.has(kind)) return;
  return withBusy(async () => {
    try {
      const { text } = await api('exam', { roundId: r.id, kind });
      r.exams.add(kind);
      spendTime(EXAM_COST[kind]);
      const btn = $(`.action[data-exam="${kind}"]`);
      btn.classList.add('done');
      btn.querySelector('small').textContent = '已完成';
      $('#findings .empty')?.remove();
      const f = document.createElement('div');
      f.className = 'finding';
      f.innerHTML = `<span class="label">${EXAM_LABEL[kind]}</span><p></p>`;
      f.querySelector('p').textContent = text;
      $('#findings').append(f);
      addMsg('system', `${EXAM_LABEL[kind]} 結果已出爐，請看左側。`);
    } catch (err) {
      handleRoundError(err);
    }
  });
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
      if (res.finished) return finishRound('failed', res.reveal, res.feedback);
      addCard('bad', `<h3>❌ 不對喔</h3><p>${esc(res.feedback)}</p>`);
      $('#attempts').textContent = `剩下 ${res.attemptsLeft} 次診斷機會，答錯每次 −${WRONG_PENALTY} 分。`;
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
  const raw = Math.max(Math.round(base * 0.2), base + speed - r.wrong * WRONG_PENALTY - r.hints * HINT_PENALTY);
  const mult = 1 + 0.1 * Math.min(S.game.streak, 5);
  return { total: Math.round(raw * mult), base, speed, mult };
}

function finishRound(status, reveal, feedback) {
  const g = S.game;
  const r = g.round;
  if (!r || r.status !== 'active') return;
  r.status = status;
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
    head += `<div class="pts">+${points} 分（基本 ${p.base}${p.speed ? ` + 速度 ${p.speed}` : ''}${r.wrong ? ` − 誤診 ${r.wrong * WRONG_PENALTY}` : ''}${r.hints ? ` − 提示 ${r.hints * HINT_PENALTY}` : ''}${p.mult > 1 ? `）× 連勝 ${p.mult.toFixed(1)}` : '）'}${g.timed ? `・時間 +${CORRECT_TIME_BONUS} 秒` : ''}</div>`;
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
  for (const kind of ['vitals', 'exam', 'labs']) {
    if (S.game.round.exams.has(kind) || !reveal[kind]) continue;
    $('#findings .empty')?.remove();
    const f = document.createElement('div');
    f.className = 'finding muted';
    f.innerHTML = `<span class="label">${EXAM_LABEL[kind]}（未安排）</span><p></p>`;
    f.querySelector('p').textContent = reveal[kind];
    $('#findings').append(f);
  }
}

function showNext() {
  setComposer(false);
  $('#composer').hidden = true;
  $('#next-bar').hidden = false;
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
  for (const b of $$('.action[data-exam]')) b.addEventListener('click', () => orderExam(b.dataset.exam));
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
  bindGame();
  try {
    S.config = await api('config');
    $('#status-line').textContent = S.config.hasLLM
      ? `🤖 AI 病人：${S.config.provider}${S.config.model ? `・${S.config.model}` : ''}`
      : '🔌 離線模式：病人以規則式回答（設定 LLM 可獲得完整 AI 對話體驗）';
  } catch {
    $('#status-line').textContent = '⚠️ 無法連線到伺服器';
    $('#start-btn').disabled = true;
  }
  renderMenu();
}

init();
