// AI case pool: keep the next AI case ready, without ever flooding the LLM.
//
// Rules that matter when the backend is one local GPU:
//  - one generation per pool at a time, and callers join it instead of starting another;
//  - background refills wait until no other generation is running;
//  - a player waits at most `waitMs`. The generation keeps going, so a slow case is
//    served on the next round instead of being thrown away.

export class StillGenerating extends Error {}

export function createCasePool({ generate, waitMs, size = 1 }) {
  const pools = new Map(); // key -> { ready: Case[], pending: Promise | null }
  let running = 0;

  function poolFor(key) {
    if (!pools.has(key)) pools.set(key, { ready: [], pending: null });
    return pools.get(key);
  }

  function start(pool, opts) {
    if (pool.pending) return pool.pending;
    running++;
    pool.pending = Promise.resolve()
      .then(() => generate(opts))
      .then((c) => void pool.ready.push(c))
      .catch((err) => {
        console.warn('[pool] 生成失敗：', err.message);
        throw err;
      })
      .finally(() => {
        running--;
        pool.pending = null;
      });
    return pool.pending;
  }

  function refill(pool, opts) {
    if (running || pool.ready.length >= size) return;
    start(pool, opts).catch(() => {}); // already logged
  }

  /** Next case for `key`. Throws StillGenerating after `waitMs`, or the generation's own error. */
  async function take(key, opts) {
    const pool = poolFor(key);
    const deadline = Date.now() + waitMs;
    try {
      // Loop: another player may take the case we were both waiting for.
      while (!pool.ready.length) await withDeadline(start(pool, opts), deadline - Date.now());
      return pool.ready.shift();
    } finally {
      refill(pool, opts);
    }
  }

  return { take };
}

function withDeadline(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new StillGenerating('AI 病例還在生成')), Math.max(0, ms));
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
