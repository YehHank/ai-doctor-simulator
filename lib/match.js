// Local diagnosis matching: instant, free, and works offline.
// Returns 'exact' (accepted), 'close' (similar but not accepted), or 'none'.

const FILLER = /(我的診斷是|我的診斷|診斷為|診斷是|診斷|我覺得是|我認為是|我猜是|應該是|可能是|我覺得|我認為|我猜|應該|可能|是不是|吧|喔|啦|呢|嗎)/g;

export function normalize(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[臺]/g, '台')
    .replace(FILLER, '')
    .replace(/[\s\p{P}\p{S}]/gu, '')
    .replace(/^是/, '');
}

function bigrams(s) {
  const out = new Set();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  if (s.length === 1) out.add(s);
  return out;
}

function dice(a, b) {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let common = 0;
  for (const x of A) if (B.has(x)) common++;
  return (2 * common) / (A.size + B.size);
}

export function answerNames(c) {
  return [c.diagnosis, ...c.aliases].map(normalize).filter(Boolean);
}

export function matchDiagnosis(c, guess) {
  const g = normalize(guess);
  if (!g) return 'none';
  const names = answerNames(c);
  if (names.includes(g)) return 'exact';
  const best = Math.max(...names.map((n) => dice(g, n)));
  return best >= 0.5 ? 'close' : 'none';
}

/** True if the text leaks the answer (used to scrub LLM hints). */
export function leaksAnswer(c, text) {
  const t = normalize(text);
  return answerNames(c).some((n) => n.length >= 2 && t.includes(n));
}
