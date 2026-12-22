// LLM provider layer. One small interface for every backend:
//   chat({ system, messages, maxTokens, timeoutMs }) -> Promise<string>
// Providers: openai (any OpenAI-compatible endpoint: OpenAI, Ollama, LM Studio, vLLM…),
//            anthropic (official SDK), n8n (webhook), none (offline mode).

const env = process.env;
// Below nginx's 60 s default, so a slow reply falls back to the offline patient instead of a 504.
const TIMEOUT_MS = Number(env.LLM_TIMEOUT_MS || 50000);

function detectProvider() {
  const p = (env.LLM_PROVIDER || '').trim().toLowerCase();
  if (p) return p;
  if (env.N8N_WEBHOOK_URL) return 'n8n';
  if (env.ANTHROPIC_API_KEY) return 'anthropic';
  if (env.OPENAI_API_KEY || env.OPENAI_BASE_URL) return 'openai';
  return 'none';
}

async function postJSON(url, body, headers = {}, timeoutMs = TIMEOUT_MS) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${url} -> ${res.status} ${text.slice(0, 300)}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function openaiProvider() {
  const base = (env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = env.LLM_MODEL || 'gpt-4o-mini';
  const headers = env.OPENAI_API_KEY ? { Authorization: `Bearer ${env.OPENAI_API_KEY}` } : {};
  return {
    provider: 'openai',
    model,
    async chat({ system, messages, maxTokens = 1024, timeoutMs }) {
      const data = await postJSON(
        `${base}/chat/completions`,
        {
          model,
          max_tokens: maxTokens,
          temperature: 0.8,
          messages: [{ role: 'system', content: system }, ...messages],
        },
        headers,
        timeoutMs,
      );
      return data?.choices?.[0]?.message?.content ?? '';
    },
  };
}

// Models that accept server-side refusal fallbacks (fallbacks: "default").
const FALLBACK_MODELS = new Set(['claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);

function anthropicProvider() {
  const model = env.LLM_MODEL || 'claude-opus-5-5';
  const effort = env.ANTHROPIC_EFFORT || 'low';
  let clientPromise;
  const getClient = () =>
    (clientPromise ??= import('@anthropic-ai/sdk')
      .then(({ default: Anthropic }) => new Anthropic({ timeout: TIMEOUT_MS, maxRetries: 1 }))
      .catch((err) => {
        clientPromise = undefined;
        throw new Error(`LLM_PROVIDER=anthropic 需要先執行 npm install（${err.message}）`);
      }));

  return {
    provider: 'anthropic',
    model,
    async chat({ system, messages, maxTokens = 1024, timeoutMs }) {
      const client = await getClient();
      const params = {
        model,
        // Thinking tokens count toward max_tokens, so leave headroom above the visible reply.
        max_tokens: maxTokens + 4000,
        system,
        messages,
        output_config: { effort },
      };
      if (FALLBACK_MODELS.has(model)) {
        params.betas = ['server-side-fallback-2026-07-01'];
        params.fallbacks = 'default';
      }
      const res = await client.beta.messages.create(params, timeoutMs ? { timeout: timeoutMs } : undefined);
      if (res.stop_reason === 'refusal') throw new Error('模型拒絕回應');
      return res.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('');
    },
  };
}

function n8nProvider() {
  const url = env.N8N_WEBHOOK_URL;
  const model = env.N8N_MODEL || env.LLM_MODEL || 'n8n-proxy';
  if (!url) throw new Error('LLM_PROVIDER=n8n 但未設定 N8N_WEBHOOK_URL');

  // Contract (unchanged from v1): POST { flowName, input, modelName } -> { result: {...} } | { error }
  async function flow(flowName, input, timeoutMs) {
    const data = await postJSON(url, { flowName, input, modelName: model }, {}, timeoutMs);
    if (data?.error) throw new Error(data.error);
    return data?.result ?? data;
  }

  return {
    provider: 'n8n',
    model,
    flow,
    // Generic flow used for features the legacy flows don't cover (case generation).
    async chat({ system, messages, maxTokens = 1024, timeoutMs }) {
      const r = await flow('chat', { system, messages, maxTokens }, timeoutMs);
      if (typeof r === 'string') return r;
      return String(r?.text ?? r?.output ?? r?.content ?? '');
    },
  };
}

function createLLM() {
  const provider = detectProvider();
  switch (provider) {
    case 'openai':
      return openaiProvider();
    case 'anthropic':
      return anthropicProvider();
    case 'n8n':
      return n8nProvider();
    case 'none':
      return { provider: 'none', model: null, chat: null };
    default:
      throw new Error(`未知的 LLM_PROVIDER：${provider}（可用：openai、anthropic、n8n、none）`);
  }
}

export const llm = createLLM();
export const hasLLM = llm.provider !== 'none';

/** Pull the first JSON object out of a model reply (tolerates ```json fences and chatter). */
export function extractJSON(text) {
  if (text && typeof text === 'object') return text;
  const s = String(text ?? '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('回應中找不到 JSON');
  return JSON.parse(s.slice(start, end + 1));
}
