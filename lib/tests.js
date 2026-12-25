// Turns a card's free-text findings (vitals / exam / labs) into tests the player orders one by one.
// Working from the text means library cards and AI-written cards need no extra fields.

const EXAM = [
  ['neuro', '神經與精神', /肌力|HINTS|精神病/],
  ['skin', '皮膚與四肢', /皮膚|紅斑|紅疹|丘疹|膨疹|焦痂|水泡|脫屑|指甲|杵狀指|關節|膝|足背|蹠|小腿|下肢|四肢|上肢血壓|椎|斜方肌|O 型腿|鼠蹊|波動感|捻髮音|止血帶|皮節|傷口|Wells|冒冷汗|蜘蛛痣/],
  ['chest', '胸部與心肺', /肺|呼吸音|呼氣|心音|心肺|心尖|囉音|哮鳴|心雜音|語顫|氣管|頸靜脈/],
  ['abdomen', '腹部', /腹|肝|脾|腸音|Murphy|McBurney|Rovsing|腰大肌徵象|肋脊角|恥骨|肛門|Cullen|睪丸/],
  ['neuro', '神經與精神', /神經|意識|神智|GCS|肌力|感覺|觸覺|腱反射|反射亢進|反射正常|Babinski|NIHSS|失語|顏面|眼振|Dix|Tinel|Phalen|顫抖|手抖|僵硬$|齒輪|面具臉|手指拍打|步|小腦|眼球運動|頸部僵硬|情緒|表情|焦慮|面無|坐立不安|躁動|昏暗/],
  ['head', '頭頸與五官', /咽|扁桃|鼻|耳|眼|結膜|口腔|口唇|口角|甲狀腺|頸|臉|淋巴|聽力|鼓膜|竇|黃疸|角膜|視力/],
];

const LABS = [
  // Imaging and procedures first: their reports mention organs that would match a blood test.
  ['cxr', '胸部 X 光', '影像', /胸部 ?X ?光|胸片|CXR/i],
  ['bone-xray', '骨骼關節 X 光', '影像', /(椎|關節|骨|膝|手|足|踝|髖|肩|骨盆|肋骨).{0,4}X ?光/],
  ['abd-xray', '腹部 X 光', '影像', /腹部 ?X ?光|KUB/i],
  ['leg-echo', '下肢與軟組織超音波', '影像', /(下肢|靜脈|軟組織|血管).{0,6}超音波/],
  ['heart-echo', '心臟超音波', '影像', /心臟超音波|心超/],
  ['gyn-echo', '婦科超音波', '影像', /(婦科|骨盆腔|陰道|子宮|產科).{0,4}超音波/],
  ['abd-echo', '腹部超音波', '影像', /超音波/],
  ['brain-ct', '腦部 CT', '影像', /(腦|頭).{0,8}(CT|電腦斷層)|CTA/i],
  ['chest-ct', '胸部 CT', '影像', /(胸|肺).{0,8}(CT|電腦斷層)|CTPA/i],
  ['abd-ct', '腹部 CT', '影像', /CT(?!A)|電腦斷層/],
  ['mri', '磁振造影 MRI', '影像', /MRI|磁振/i],
  ['nuclear', '核子醫學造影', '影像', /TRODAT|造影|核子/i],
  ['dxa', '骨密度', '影像', /骨密度|DXA/i],
  ['ecg', '心電圖', '其他檢查', /心電圖|ECG|EKG/i],
  ['scope', '內視鏡', '其他檢查', /胃鏡|內視鏡|大腸鏡|鼻咽鏡|支氣管鏡/],
  ['breath', '幽門桿菌呼氣試驗', '其他檢查', /呼氣試驗/],
  ['lung-function', '肺功能', '其他檢查', /肺功能|FEV1|尖峰呼氣/i],
  ['nerve', '神經傳導檢查', '其他檢查', /神經傳導|肌電圖/],
  ['hearing', '聽力檢查', '其他檢查', /聽力/],
  ['scale', '心理量表', '其他檢查', /量表|PHQ|GAD-7/i],
  ['joint-fluid', '關節液', '其他檢查', /關節液/],
  ['csf', '腦脊髓液', '其他檢查', /腦脊髓液|腰椎穿刺|CSF/i],
  ['other', '其他檢驗', '其他檢查', /皮膚鏡|其他檢驗/],
  ['smear', '刮片、切片與水泡液', '其他檢查', /刮片|切片|水泡液|病理/],
  ['sputum', '痰液檢查', '檢體', /痰|TB-|抗酸/],
  ['stool', '糞便檢查', '檢體', /糞便|潛血/],
  ['urine', '尿液檢查', '檢體', /尿液|尿糖|尿酮|尿蛋白|驗孕|尿沉渣|HPF|亞硝酸/],
  ['rapid', '感染快篩與抗體', '檢體', /快篩|流感|新冠|鏈球菌|NS1|IgM|HIV|梅毒|血液培養|PCR|螢光抗體|肝炎/i],
  ['cardiac', '心肌酵素', '抽血', /troponin|旋轉蛋白|CK-MB|BNP/i],
  ['pancreas', '胰臟酵素', '抽血', /lipase|amylase|脂肪酶|澱粉酶/i],
  ['clot', '凝血與 D-dimer', '抽血', /D-dimer|INR|aPTT|凝血/i],
  ['abg', '動脈血氣體', '抽血', /動脈血氣|PaO|PaCO|COHb|乳酸|HCO/i],
  ['thyroid', '甲狀腺功能', '抽血', /TSH|T4|T3|甲狀腺|TPO|TRAb/i],
  ['iron', '鐵與維生素', '抽血', /鐵蛋白|ferritin|血清鐵|TIBC|葉酸|B12|維生素/i],
  ['immune', '過敏與免疫抗體', '抽血', /IgE|過敏原|RF|ANA|anti-|類風濕|乳糜瀉|補體/],
  ['inflammation', '發炎指數', '抽血', /CRP|ESR|procalcitonin|發炎/i],
  ['glucose', '血糖', '抽血', /血糖|HbA1c|糖化/i],
  ['lipid', '血脂', '抽血', /膽固醇|LDL|HDL|三酸甘油酯|血脂/i],
  ['liver', '肝膽功能', '抽血', /AST|ALT|GGT|ALP|膽紅素|Albumin|白蛋白|肝功能/i],
  ['kidney', '腎功能與電解質', '抽血', /肌酸酐|creatinine|BUN|鈉|鉀|血氯|鈣|鎂|磷|電解質|尿酸|腎功能/i],
  ['muscle', '肌肉酵素 CK', '抽血', /CK/],
  ['cbc', '血球計數', '抽血', /血液常規|白血球|WBC|嗜中性|嗜酸性|血球|血色素|Hb|血小板|Hct|MCV|RDW/i],
];

export const VITALS = { id: 'vitals', label: '生命徵象', group: '生命徵象' };
/** Everything the player can order. Shown in full so the menu never hints at the answer. */
export const CATALOG = [
  VITALS,
  ...EXAM.slice(1).map(([id, label]) => ({ id, label, group: '理學檢查' })),
  ...['抽血', '檢體', '影像', '其他檢查'].flatMap((group) => LABS.filter((t) => t[2] === group).map(([id, label]) => ({ id, label, group }))),
];
const LABEL = new Map(CATALOG.map((t) => [t.id, t.label]));

/** Split on separators, but never inside brackets. Keeps each separator with the piece before it. */
function split(text, separators) {
  const out = [];
  let depth = 0;
  let piece = '';
  for (const ch of String(text)) {
    if ('（('.includes(ch)) depth++;
    if ('）)'.includes(ch)) depth = Math.max(0, depth - 1);
    piece += ch;
    if (!depth && separators.includes(ch)) {
      out.push(piece);
      piece = '';
    }
  }
  if (piece.trim()) out.push(piece);
  return out;
}

const NO_TEST_NEEDED = /(不需|不必).{0,4}(檢驗|檢查|影像)|臨床診斷|檢查診斷/;

// 「血糖、血球正常」: the first name has no result of its own and shares the next one's.
const BARE_NAME = /^[^\d：:正陽陰升降高低無]{1,20}、$/;
// 「TSH 與空腹血糖正常」: one sentence that clears several blood tests at once.
const SHARED_RESULT = /[與及含].{1,30}(正常|陰性)/;

function add(found, id, text) {
  found.set(id, (found.get(id) ?? '') + text);
}

/** A piece that names no body part belongs to the one before it. */
function splitExam(text) {
  const found = new Map();
  let current = 'general';
  for (const piece of split(text, '；;。，')) {
    current = EXAM.find((r) => r[2].test(piece))?.[0] ?? current;
    add(found, current, piece);
  }
  return found;
}

/** Same for lab reports, but only within one sentence (「骨刺形成」 stays with the X-ray). */
function splitLabs(text) {
  const found = new Map();
  for (const sentence of split(text, '；;。')) {
    const pieces = split(sentence, '、，');
    let current = null;
    for (let i = 0; i < pieces.length; i++) {
      let piece = pieces[i];
      const hits = LABS.filter((r) => r[3].test(piece));
      if (!hits.length && !current && NO_TEST_NEEDED.test(piece)) continue;
      current = hits[0]?.[0] ?? current ?? 'other';
      if (hits.length && BARE_NAME.test(piece) && pieces[i + 1]) piece += pieces[i + 1];
      const blood = hits.filter((r) => r[2] === '抽血');
      if (blood.length > 1 && blood.length === hits.length && SHARED_RESULT.test(piece)) {
        for (const r of blood) add(found, r[0], piece);
      } else add(found, current, piece);
    }
  }
  return found;
}

const tidy = (s) => s.trim().replace(/[；;，,、。]+$/, '');

/** Map of test id -> result text for one case. */
export function findingsOf(c) {
  const exam = splitExam(c.exam);
  const labs = splitLabs(c.labs);
  // How the patient looks is visible whichever part is examined; file it with the vitals.
  const look = exam.get('general');
  exam.delete('general');
  const out = new Map([['vitals', look ? `${tidy(c.vitals)}\n外觀：${tidy(look).replace(/^外觀/, '')}` : tidy(c.vitals)]]);
  for (const [id, text] of [...exam, ...labs]) out.set(id, tidy(text));
  return out;
}

export function orderTest(c, id) {
  if (!LABEL.has(id)) return null;
  return { id, label: LABEL.get(id), text: findingsOf(c).get(id) ?? '病歷上沒有記錄這項的異常。' };
}

export function allFindings(c) {
  return [...findingsOf(c)].map(([id, text]) => ({ id, label: LABEL.get(id), text }));
}
