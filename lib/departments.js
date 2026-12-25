// One list of departments for the menu. Cards use many names (腸胃科／腸胃內科), so each maps to one of these.
export const DEPARTMENTS = [
  '家醫內科', '胸腔科', '心臟科', '腸胃科', '新陳代謝科', '血液腫瘤科', '感染科', '神經科', '精神科',
  '外科', '骨科', '風濕免疫科', '皮膚科', '眼科', '耳鼻喉科', '泌尿科', '婦產科', '兒科', '急診',
];

// First match wins, so the specific names come before 外科 and 內科.
const RULES = [
  [/兒/, '兒科'],
  [/婦|產科/, '婦產科'],
  [/急診外科|一般外科|整形外科|大腸直腸/, '外科'],
  [/急診/, '急診'],
  [/胸腔/, '胸腔科'],
  [/心臟|心血管/, '心臟科'],
  [/腸胃|消化|肝膽/, '腸胃科'],
  [/新陳代謝|內分泌/, '新陳代謝科'],
  [/血液|腫瘤/, '血液腫瘤科'],
  [/感染/, '感染科'],
  [/神經/, '神經科'],
  [/精神|身心/, '精神科'],
  [/風濕|免疫/, '風濕免疫科'],
  [/骨|復健/, '骨科'],
  [/皮膚/, '皮膚科'],
  [/眼/, '眼科'],
  [/耳鼻喉/, '耳鼻喉科'],
  [/泌尿/, '泌尿科'],
  [/外科/, '外科'],
];

export function departmentOf(name) {
  return RULES.find(([re]) => re.test(name))?.[1] ?? '家醫內科';
}
