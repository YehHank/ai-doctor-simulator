# 症狀偵探 — AI 醫療診斷遊戲

和 AI 扮演的病人對話、安排檢查、推理出病因。能在時限內看完幾位病人？

v2 打掉重練：從 Next.js + shadcn + Genkit 換成**零框架**的 Node 伺服器加純 HTML／CSS／JS，沒有 build 步驟。原本的玩法都保留，另外加入結構化病例、檢查、提示、計分與 AI 生成病例。

## 快速開始

```bash
cp .env.example .env   # 可選；不設定也能玩（離線模式）
npm install            # 只會安裝選用的 Anthropic SDK，伺服器本身沒有任何相依套件
npm start              # http://localhost:3000
```

需要 Node.js 20.12 以上版本。開發時可用 `npm run dev`，改檔後會自動重啟。

## 玩法

| 動作 | 效果 |
|---|---|
| **問診** | 向病人提問。病人只回答被問到的部分，問得好才拿得到關鍵線索。可用快捷問題 chip 起手。 |
| 🧪 **開檢查** | 從 48 項檢查裡挑（生命徵象、理學檢查各部位、抽血、檢體、影像…），只會拿到那一項的結果。 |
| 💡 **提示** | 每題 2 個，每個 −30 分。 |
| **診斷** | 在輸入框打病名後按「診斷」。答錯一次 −20 分。 |
| ⏭ **跳過** | 直接看答案和教學重點（限時模式 −15 秒），連勝歸零。 |
| 🪑 **候診區** | 列出所有病人和你看過誰，點名字就能請他進來。 |
| 🔗 **分享這位病人** | 看完後把病歷號連結傳給朋友，看同一位病人，不會透露答案。 |

**模式**

| 模式 | 時間 | 問診 | 診斷 | 開檢查 |
|---|---|---|---|---|
| 🩺 **看診模式**（預設） | 不計時，病人看不完 | 10 次 | 5 次 | 每項 −5 分 |
| ⏱ **限時挑戰** | 5 分鐘，答對 +5 秒。等 AI 回答時不計時 | 不限 | 3 次 | 每項 −8 到 −15 秒 |
| 📖 **練習** | 不計時 | 不限 | 3 次 | 免費 |

**計分**：基本分（簡單 100／普通 150／困難 200），看診模式每個沒用到的問診次數 +5，限時模式加速度獎勵（最多 50），扣掉提示、誤診與檢查，再乘以連勝倍率（每連勝 1 題 ×0.1，最高 ×1.5）。最佳紀錄、看過的病人都存在瀏覽器。

每題結束都會揭曉答案、教學重點，以及沒安排到的檢查結果。整局結束後可回顧所有病例。

## 病例

### 題庫（`data/cases/*.json`）
內建 51 個病例（簡單 20／普通 20／困難 11），涵蓋家醫科常見病、慢性病、身心科、急症，以及登革熱、恙蟲病、一氧化碳中毒等台灣特有情境。每個病例都是一張結構化病例卡：

```jsonc
{
  "id": "common-cold",
  "no": 1,                                       // 病歷號，不能重複，發出去的分享連結靠它
  "diagnosis": "普通感冒",
  "aliases": ["感冒", "上呼吸道感染", "URI"],   // 輸入任一個都算對（不需呼叫 LLM）
  "department": "家醫科",
  "difficulty": 1,
  "patient": { "name": "林小姐", "age": 28, "sex": "女", "occupation": "行銷企劃" },
  "chiefComplaint": "喉嚨痛、流鼻水兩天",
  "persona": "語氣輕鬆、帶點鼻音…",              // 病人的個性與說話方式
  "history": { "onset", "symptoms", "negatives", "pastHistory", "medications", "social", "family" },
  "vitals": "…",
  "exam": "…",                                   // 用「；」分隔不同部位
  "labs": "白血球 …；胸部 X 光：…",               // 用「；」分隔不同檢查，開頭寫檢查名稱
  "hints": ["…", "…"],
  "teaching": "…"                                // 揭曉答案後的教學重點
}
```

把新的 `.json` 放進 `data/cases/`，重啟伺服器就會載入。用 `npm run check` 可以檢查欄位、病歷號、答案外洩、別名是否跟別的病例撞名，以及有沒有分不出類別的檢查。

檢查選單的項目和關鍵字在 `lib/tests.js`，伺服器會自動把 `exam` 和 `labs` 的文字拆成一項一項，病例不用另外標。

### AI 生成病例
有設定 LLM 時，主選單可以把「病例來源」切到 **🎲 混合**（預設，題庫和 AI 輪流出，不用等）或 **✨ AI 生成**（只出 AI 的）。

AI 寫好的病例會編上病歷號（10001 起），存進 `data/ai-cases.jsonl`，之後給每位玩家輪流用。玩家快把 AI 病例看完時，伺服器才在背景補新的，所以題目沒有上限，人多也不會每個人都要模型現寫一題。

- 同時只會生成 `LLM_GENERATE_CONCURRENCY` 題（預設 1），其他排隊，避免把本機 LLM 塞爆。
- 沒有存貨時，玩家最多等 `AI_CASE_WAIT_MS`（預設 45 秒），還沒好就先從題庫出題，寫好的留給後面。
- 不想要某一題，刪掉 `data/ai-cases.jsonl` 裡那一行再重啟即可。

要批次擴充題庫：

```bash
npm run gen-cases -- 20          # 生成 20 個
npm run gen-cases -- 10 3 急診   # 10 個難度 3 的急診病例
```

結果會存到 `data/cases/generated-YYYY-MM-DD.json`，請人工檢查後再保留。

## LLM 設定

LLM 負責三件事：扮演病人、判定非標準寫法的診斷、生成病例。完全不設定時會使用**離線模式**：病人改用關鍵字規則回答，診斷只比對病名與別名。

| Provider | 必要環境變數 | 備註 |
|---|---|---|
| `n8n` | `N8N_WEBHOOK_URL`（`N8N_MODEL` 選填） | 相容 v1 的 webhook，見下方說明 |
| `anthropic` | `ANTHROPIC_API_KEY` | 預設模型 `claude-opus-5-5`，可用 `LLM_MODEL` 改；`ANTHROPIC_EFFORT` 預設 `low`（回應較快） |
| `openai` | `OPENAI_BASE_URL`、`OPENAI_API_KEY` | 任何 OpenAI 相容 API，例如 Ollama 用 `http://localhost:11434/v1` |

`LLM_PROVIDER` 可以省略，會依序自動偵測 n8n → anthropic → openai。

| 時間設定 | 預設 | 說明 |
|---|---|---|
| `LLM_TIMEOUT_MS` | 50000 | 病人回答與診斷判定的上限，同樣要比反向代理的逾時短 |
| `LLM_GENERATE_TIMEOUT_MS` | 180000 | 在背景生成一個病例的上限 |
| `AI_CASE_WAIT_MS` | 45000 | 玩家等 AI 病例的上限，要比反向代理的逾時短（nginx 預設 60 秒），否則會出現 504 |
| `LLM_GENERATE_CONCURRENCY` | 1 | 同時生成幾個病例。用 vLLM 這種併發好的後端可以調高 |

### n8n webhook 介面

請求格式與 v1 相同：`POST { flowName, input, modelName }`，回應 `{ result: {...} }` 或 `{ error }`。

| flowName | input | 預期 result |
|---|---|---|
| `generatePatientResponse` | `userInput`、`medicalCondition`、`chatHistory` | `{ patientResponse }` |
| `provideDiagnosisFeedback` | `diagnosisAttempt`、`correctDiagnosis`、`patientClues` | `{ feedback, isCorrect }` |
| `chat`（v2 新增） | `system`、`messages: [{role, content}]`、`maxTokens` | `{ text }` |

v1 的兩個 flow 不用修改就能用。`medicalCondition` 現在除了病名，還會帶上整張病例卡和角色扮演規則。只有 **AI 生成病例** 需要用到 `chat`：在 n8n 的 Switch 加一條 `flowName = chat` 的分支，把 `system` 和 `messages` 交給 LLM，再回傳 `{ "result": { "text": "<模型輸出>" } }`。沒有這條分支時，AI 病例會自動退回題庫出題。

## 部署

```bash
docker compose up -d --build   # 讀取 .env；data/ 會掛載進容器，新增病例重啟即生效
```

容器用 uid 1000 執行，`data/` 要讓它寫得進去，AI 病例才存得下來。寫不進去也能玩，只是重啟後 AI 病例會消失，log 會出現「AI 病例存檔失敗」。

Azure App Service（Linux）直接執行 `npm start` 即可；Windows／iisnode 可參考 `web.config`。

### 架在子路徑（例如 `https://diguayeh.org/doctor/`）

不需要任何設定：前端一律使用相對路徑，伺服器只看路徑的最後一段，所以反向代理保留或剝掉前綴都能運作。

```nginx
location /doctor {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_read_timeout 120s;              # 要比 LLM_TIMEOUT_MS 和 AI_CASE_WAIT_MS 長
}
```

## 專案結構

```
server.js            HTTP 伺服器、API 路由、回合狀態、選題
lib/llm.js           LLM provider（openai / anthropic / n8n / none）
lib/ai.js            病人角色扮演、診斷判定、病例生成的 prompt
lib/pool.js          在背景排隊生成 AI 病例
lib/bank.js          所有病例（題庫＋存下來的 AI 病例）與病歷號
lib/tests.js         把檢查結果拆成一項一項
lib/departments.js   科別對照
lib/zh.js            把模型混進來的簡體字改成繁體
lib/cases.js         題庫載入與正規化
lib/match.js         本地診斷比對（病名／別名）
lib/offline.js       離線規則式病人
public/              前端（index.html、style.css、app.js）
data/cases/          病例題庫
scripts/             check-cases.js、gen-cases.js
test/                自動測試（npm test）
```

病例答案只存在伺服器端，前端只拿得到病人基本資料、主訴、科別和難度，所以無法從瀏覽器開發者工具偷看答案。
