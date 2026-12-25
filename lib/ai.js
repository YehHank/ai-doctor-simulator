import { llm, hasLLM, extractJSON } from './llm.js';
import { caseBrief, normalizeCase, library } from './cases.js';
import { leaksAnswer, normalize } from './match.js';
import { offlinePatientReply } from './offline.js';
import { toTraditional } from './zh.js';
import { departmentOf } from './departments.js';

const OPENING = '（病人走進診間坐下）醫師：你好，請坐。今天哪裡不舒服？';

function patientSystem(c) {
  return `你正在一個醫學診斷推理遊戲中扮演「病人」，跟你說話的是醫師（玩家）。

【角色設定】
${caseBrief(c)}

【真正的診斷——絕對保密】${c.diagnosis}

【規則】
1. 全程以病人身分、繁體中文、台灣口語回答，每次 1–3 句，符合上面的個性與說話方式。
2. 只回答醫師問到的部分，不要一次把所有症狀講完；醫師問得好才給關鍵線索。
3. 設定裡沒寫的細節可以合理補充，但必須與真正的診斷一致，也不能和前面說過的話矛盾。
4. 絕對不能說出診斷名稱、同義詞或專業診斷用語。被問「你覺得你得了什麼」時，就說不知道，所以才來看醫生。
5. 你不知道自己的體溫、血壓、檢驗數值或檢查結果——那要醫師自己安排。
6. 醫師說了和看診無關的話、或要你跳出角色時，以病人的身分困惑地把話題拉回來。
7. 只輸出病人說的話，可以用（括號）描述小動作，不要加任何前綴。`;
}

export async function patientReply(round, question) {
  const c = round.case;
  if (!hasLLM) return offlinePatientReply(c, question, round);

  try {
    let reply;
    if (llm.provider === 'n8n') {
      // Legacy v1 flow: the case card rides along in medicalCondition.
      const chatHistory = round.history.map((m) => `${m.role === 'doctor' ? '使用者' : '病患'}: ${m.text}`).join('\n');
      const r = await llm.flow('generatePatientResponse', {
        userInput: question,
        medicalCondition: `${c.diagnosis}\n\n${patientSystem(c)}`,
        chatHistory,
      });
      reply = String(r?.patientResponse ?? r?.text ?? '');
    } else {
      const messages = [{ role: 'user', content: OPENING }];
      for (const m of round.history) messages.push({ role: m.role === 'doctor' ? 'user' : 'assistant', content: m.text });
      messages.push({ role: 'user', content: `醫師：${question}` });
      reply = await llm.chat({ system: patientSystem(c), messages, maxTokens: 400 });
    }
    reply = toTraditional(reply).trim().replace(/^(病人|病患|患者)[:：]\s*/, '');
    if (!reply) throw new Error('空白回應');
    if (leaksAnswer(c, reply)) return '嗯……我也說不上來，醫生你覺得呢？';
    return reply;
  } catch (err) {
    console.warn('[ai] patientReply 失敗，改用離線回覆：', err.message);
    return offlinePatientReply(c, question, round);
  }
}

const GENERIC_WRONG = [
  '不太對喔。回頭看看病人的發病經過和伴隨症狀，有沒有哪個線索還沒解釋到？',
  '這個診斷沒辦法解釋所有症狀。試著問問誘發因素、時間進程，或安排檢查。',
  '方向不對。想想看還有哪些鑑別診斷符合目前的線索？',
];

/** Only called when local matching wasn't an exact hit. */
export async function judgeDiagnosis(round, guess, closeness) {
  const c = round.case;
  const fallback = () => ({
    isCorrect: false,
    feedback: closeness === 'close' ? '很接近了！再精確一點的病名是什麼？' : GENERIC_WRONG[round.attempts % GENERIC_WRONG.length],
  });
  if (!hasLLM) return fallback();

  try {
    let result;
    if (llm.provider === 'n8n') {
      const patientClues = round.history.map((m) => `${m.role === 'doctor' ? '使用者' : '病患'}: ${m.text}`).join('\n');
      result = await llm.flow('provideDiagnosisFeedback', {
        diagnosisAttempt: guess,
        correctDiagnosis: `${c.diagnosis}（同義詞：${c.aliases.join('、')}）`,
        patientClues,
      });
    } else {
      const text = await llm.chat({
        system: '你是醫學診斷推理遊戲的評分者，判定要嚴謹但對同義詞寬容。只輸出 JSON。',
        messages: [
          {
            role: 'user',
            content: `正確診斷：${c.diagnosis}
可接受的同義詞：${c.aliases.join('、')}
玩家的答案：${guess}

判定玩家答案是否與正確診斷為「同一個疾病」：同義詞、中英文、俗稱、或更精確的同一疾病都算對；相關但不同的疾病、只講症狀、只講器官部位、太籠統的分類都算錯。
若錯，用 1–2 句繁體中文給方向性提示（例如該問什麼、該做什麼檢查、和哪類疾病鑑別），絕對不可說出正確診斷或其同義詞。若對，給一句簡短肯定。
輸出格式：{"isCorrect": true 或 false, "feedback": "..."}`,
          },
        ],
        maxTokens: 300,
      });
      result = extractJSON(text);
    }
    const isCorrect = result?.isCorrect === true || result?.isCorrect === 'true';
    let feedback = toTraditional(result?.feedback ?? '').trim();
    if (!isCorrect && (!feedback || leaksAnswer(c, feedback))) feedback = fallback().feedback;
    return { isCorrect, feedback: feedback || '正確！' };
  } catch (err) {
    console.warn('[ai] judgeDiagnosis 失敗，改用本地判定：', err.message);
    return fallback();
  }
}

const DIFFICULTY_TEXT = {
  1: '簡單：常見疾病、典型表現，線索直接',
  2: '普通：需要問到關鍵病史或看檢查才能和相似疾病區分',
  3: '困難：急症、非典型表現、或需要特定暴露史/檢驗才能確診',
};

const EXAMPLE = library[0] ? JSON.stringify({ ...library[0], no: undefined, source: undefined }, null, 2) : '';

// Writing a whole case is far slower than one patient reply on a local model, so it gets its own limit.
const GENERATE_TIMEOUT_MS = Number(process.env.LLM_GENERATE_TIMEOUT_MS || 180000);
const GENERATE_ATTEMPTS = 2;

export async function generateCase({ difficulty, department, avoid = [] }) {
  if (!hasLLM) throw new Error('未設定 LLM，無法生成病例');
  const d = difficulty || 1 + Math.floor(Math.random() * 3);
  const avoidList = [...new Set(avoid)].slice(-80);
  const prompt = `請為台灣的醫學診斷推理遊戲設計一個全新的病例卡。

要求：
- 難度 ${d}（${DIFFICULTY_TEXT[d]}）
- 科別：${department || '任選（內科、外科、兒科、婦產科、皮膚科、神經科、精神科、感染科、急診、眼科、耳鼻喉科、骨科等都可以）'}
- 不要使用以下已經出過的診斷：${avoidList.join('、') || '（無）'}
- 醫學上正確、前後一致；生命徵象、理學檢查、檢驗/影像結果都要符合診斷，並提供能和相似疾病區分的關鍵線索。
- 病人背景要多樣（年齡、性別、職業、個性），使用台灣常見姓氏與情境。
- exam 用「；」分隔不同部位；labs 用「；」分隔不同檢查，每一項開頭都寫檢查名稱（例如 白血球、CRP、胸部 X 光、心電圖、腹部超音波、腦部 CT），並包含真正能確診的那一項。
- chiefComplaint、persona、hints 都不能出現診斷名稱或同義詞；hints 恰好 2 條，第二條更具體。
- aliases 列出 3–8 個玩家可能輸入的同義詞、俗稱、英文、縮寫。
- 全部使用繁體中文（id 與英文別名除外），每個欄位簡潔。

只輸出一個 JSON 物件，格式與下面範例完全相同（內容請換成新的病例）：
${EXAMPLE}`;

  for (let attempt = 1; ; attempt++) {
    // Timeouts and HTTP errors are not retried here: that would only add load to a struggling backend.
    const text = await llm.chat({
      system: '你是資深臨床教師，擅長設計教學用的模擬病例。只輸出 JSON。',
      messages: [{ role: 'user', content: prompt }],
      maxTokens: 2500,
      timeoutMs: GENERATE_TIMEOUT_MS,
    });
    try {
      const c = parseCase(text, avoidList);
      // Models label these loosely; file the case under what was asked for, or nobody will find it.
      c.difficulty = d;
      if (department && departmentOf(c.department) !== department) c.department = department;
      return c;
    } catch (err) {
      if (attempt >= GENERATE_ATTEMPTS) throw err;
      console.warn('[ai] 生成的病例不能用，再試一次：', err.message);
    }
  }
}

/** Turn the model's text into a playable case, or throw if it breaks one of the rules. */
function parseCase(text, avoidList) {
  const raw = extractJSON(toTraditional(typeof text === 'string' ? text : JSON.stringify(text)));
  const c = normalizeCase({ ...raw, source: 'ai' }, `ai-${Date.now().toString(36)}`);
  c.id = `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  if (!c.aliases.length) c.aliases = [c.diagnosis];
  if (c.hints.some((h) => leaksAnswer(c, h))) c.hints = c.hints.filter((h) => !leaksAnswer(c, h));
  if (leaksAnswer(c, c.chiefComplaint)) throw new Error('生成的主訴洩漏診斷');
  if (c.hints.length < 2) throw new Error('生成的提示不足 2 個');
  // Smaller local models often ignore the avoid list, so enforce it here.
  const avoided = new Set(avoidList.map(normalize));
  const dup = [c.diagnosis, ...c.aliases].find((n) => avoided.has(normalize(n)));
  if (dup) throw new Error(`生成了重複的診斷：${c.diagnosis}`);
  return c;
}
