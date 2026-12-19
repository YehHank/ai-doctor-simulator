// Rule-based patient used when no LLM is configured (or the LLM call fails).
// Crude by design: it answers from the case card by keyword and bigram overlap.

const STOP = /(醫生|請問|你|妳|您|有沒有|會不會|是不是|有無|最近|的|了|嗎|呢|吧|啊|呀|一下|什麼|怎麼|情況|狀況|感覺|覺得|會|有|是|在|嗎)/g;

// Collapse common lay synonyms so "有發燒嗎" can find "突然高燒".
const SYNONYMS = [
  [/高燒|發熱|燒到|燒起來/g, '發燒'],
  [/拉肚子|拉稀|水瀉/g, '腹瀉'],
  [/想吐|作嘔|反胃/g, '噁心'],
  [/肚子|腹部/g, '肚子'],
  [/喘不過氣|呼吸困難|很喘|會喘/g, '喘'],
  [/頭暈|暈眩|天旋地轉/g, '暈'],
  [/疼痛|疼|痠痛/g, '痛'],
  [/咳嗽|乾咳/g, '咳'],
  [/疲倦|疲勞|倦怠|沒力|無力|很累/g, '累'],
];

function canon(s) {
  return SYNONYMS.reduce((t, [re, to]) => t.replace(re, to), String(s));
}

function bigrams(s) {
  const clean = canon(s).replace(/[^\p{Script=Han}a-z0-9]/giu, '');
  const out = new Set();
  for (let i = 0; i < clean.length - 1; i++) out.add(clean.slice(i, i + 2));
  return out;
}

function overlap(q, text) {
  const B = bigrams(text);
  let n = 0;
  for (const x of q) if (B.has(x)) n++;
  return n;
}

const TOPICS = [
  { re: /(多久|什麼時候|何時|幾天|開始|發生|經過)/, field: (h) => h.onset },
  { re: /(病史|以前|過去|慢性|開過刀|手術|住院)/, field: (h) => `以前的話……${h.pastHistory}。` },
  { re: /(藥|吃什麼|治療|看過)/, field: (h) => `藥的話，${h.medications}。` },
  { re: /(家人|家族|遺傳|爸|媽|父|母|兄|姊|弟|妹)/, field: (h) => `家裡的話，${h.family}。` },
  { re: /(工作|抽菸|吸菸|喝酒|旅遊|出國|去哪|環境|住|寵物|吃了|飲食|接觸|運動|作息)/, field: (h) => h.social },
];

export function offlinePatientReply(c, question, round) {
  const h = c.history;
  const q = String(question);

  if (/(什麼病(?!史)|診斷|得了什麼|你覺得是)/.test(q)) return '我也不知道啊，就是不知道才來給醫生看的……';
  if (/(血壓|體溫|心跳|發燒幾度|抽血|檢查|報告|數值)/.test(q))
    return '這個我不太清楚耶，醫生要不要幫我量量看或安排檢查？';

  for (const topic of TOPICS) if (topic.re.test(q)) return topic.field(h) || '這個我沒特別注意耶。';

  const qb = bigrams(q.replace(STOP, ''));
  const candidates = [
    ...h.symptoms.map((t) => ({ t, kind: 'pos' })),
    ...h.negatives.map((t) => ({ t, kind: 'neg' })),
  ];
  let best = null;
  let bestScore = 0;
  for (const cand of candidates) {
    const s = overlap(qb, cand.t);
    if (s > bestScore) {
      best = cand;
      bestScore = s;
    }
  }
  if (best) {
    round.offlineSaid.add(best.t);
    return best.kind === 'pos' ? `有，${best.t}。` : `${best.t}。`;
  }

  if (/(哪裡|不舒服|症狀|還有|其他|別的|說說|描述)/.test(q)) {
    const next = h.symptoms.find((t) => !round.offlineSaid.has(t));
    if (next) {
      round.offlineSaid.add(next);
      return `嗯……還有就是${next}。`;
    }
    return '大概就這些了吧。';
  }

  if (/(有|會)/.test(q)) return '好像沒有耶，我沒注意到。';
  return '嗯……我不太確定醫生的意思，可以問得具體一點嗎？';
}
