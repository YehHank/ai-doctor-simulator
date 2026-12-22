// Writes new AI cases in the background without ever flooding the LLM.
//
// Rules that matter when the backend is one local GPU:
//  - one generation per filter, and callers join it instead of starting another;
//  - at most `concurrency` generations run at once, the rest queue;
//  - background refills wait until no other generation is running;
//  - a player waits at most `waitMs`. The generation keeps going, so a slow case is
//    kept for later instead of being thrown away.

export class StillGenerating extends Error {}

export function createGenerator({ generate, waitMs, concurrency = 1 }) {
  const pending = new Map(); // key -> Promise
  const queue = [];
  let running = 0;

  async function runInTurn(opts) {
    if (running >= concurrency) await new Promise((resolve) => queue.push(resolve));
    else running++;
    try {
      return await generate(opts);
    } finally {
      // Hand the slot straight to the next in line, or free it.
      if (queue.length) queue.shift()();
      else running--;
    }
  }

  function start(key, opts) {
    if (!pending.has(key)) {
      const job = runInTurn(opts)
        .catch((err) => {
          console.warn('[pool] 生成失敗：', err.message);
          throw err;
        })
        .finally(() => pending.delete(key));
      pending.set(key, job);
    }
    return pending.get(key);
  }

  return {
    /** A new case for this filter. Throws StillGenerating after `waitMs`, or the generation's own error. */
    wait: (key, opts) => withDeadline(start(key, opts), waitMs),
    /** Write one more case for later, unless the LLM is already writing one. */
    refill(key, opts) {
      if (!pending.size) start(key, opts).catch(() => {}); // already logged
    },
  };
}

function withDeadline(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new StillGenerating('AI 病例還在生成')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
