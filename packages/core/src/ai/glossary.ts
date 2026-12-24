import type { GlossaryEntry } from '../types/index.js';

export const BUILTIN_ECONOMICS_GLOSSARY: readonly GlossaryEntry[] = [
  { term_en: 'DID', term_zh: '双重差分法', domain: 'econometrics' },
  { term_en: 'difference-in-differences', term_zh: '双重差分法', domain: 'econometrics' },
  { term_en: 'triple-differences', term_zh: '三重差分法', domain: 'econometrics' },
  { term_en: 'DDD', term_zh: '三重差分法', domain: 'econometrics' },
  { term_en: 'IV', term_zh: '工具变量', domain: 'econometrics' },
  { term_en: 'instrumental variable', term_zh: '工具变量', domain: 'econometrics' },
  { term_en: 'RDD', term_zh: '断点回归设计', domain: 'econometrics' },
  { term_en: 'regression discontinuity', term_zh: '断点回归', domain: 'econometrics' },
  { term_en: 'RCT', term_zh: '随机对照试验', domain: 'econometrics' },
  { term_en: 'randomized controlled trial', term_zh: '随机对照试验', domain: 'econometrics' },
  { term_en: 'fixed effects', term_zh: '固定效应', domain: 'econometrics' },
  { term_en: 'random effects', term_zh: '随机效应', domain: 'econometrics' },
  { term_en: 'parallel trends', term_zh: '平行趋势', domain: 'econometrics' },
  { term_en: 'event study', term_zh: '事件研究法', domain: 'econometrics' },
  { term_en: 'synthetic control', term_zh: '合成控制法', domain: 'econometrics' },
  { term_en: 'propensity score matching', term_zh: '倾向得分匹配', domain: 'econometrics' },
  { term_en: 'endogeneity', term_zh: '内生性', domain: 'econometrics' },
  { term_en: 'omitted variable bias', term_zh: '遗漏变量偏误', domain: 'econometrics' },
  { term_en: 'selection bias', term_zh: '选择偏误', domain: 'econometrics' },
  { term_en: 'exclusion restriction', term_zh: '排他性约束', domain: 'econometrics' },
  { term_en: 'first-stage', term_zh: '第一阶段回归', domain: 'econometrics' },
  { term_en: '2SLS', term_zh: '两阶段最小二乘法', domain: 'econometrics' },
  { term_en: 'OLS', term_zh: '普通最小二乘法', domain: 'econometrics' },
  { term_en: 'GMM', term_zh: '广义矩估计', domain: 'econometrics' },
  { term_en: 'LATE', term_zh: '局部平均处理效应', domain: 'econometrics' },
  { term_en: 'ATE', term_zh: '平均处理效应', domain: 'econometrics' },
  { term_en: 'heterogeneous treatment effects', term_zh: '异质性处理效应', domain: 'econometrics' },
  { term_en: 'clustered standard errors', term_zh: '聚类标准误', domain: 'econometrics' },
  { term_en: 'robustness check', term_zh: '稳健性检验', domain: 'econometrics' },
  { term_en: 'placebo test', term_zh: '安慰剂检验', domain: 'econometrics' },
  { term_en: 'panel data', term_zh: '面板数据', domain: 'econometrics' },
  { term_en: 'CBSA', term_zh: '核心统计区', domain: 'econometrics' },
  { term_en: 'QSBS', term_zh: '合格小企业股票', domain: 'vc_finance' },
  { term_en: 'carried interest', term_zh: '附带权益', domain: 'vc_finance' },
  { term_en: 'angel investor', term_zh: '天使投资人', domain: 'vc_finance' },
  { term_en: 'venture capital', term_zh: '风险投资', domain: 'vc_finance' },
  { term_en: 'seed round', term_zh: '种子轮融资', domain: 'vc_finance' },
  { term_en: 'liquidation preference', term_zh: '清算优先权', domain: 'vc_finance' },
  { term_en: 'term sheet', term_zh: '投资条款清单', domain: 'vc_finance' },
  { term_en: 'IPO', term_zh: '首次公开募股', domain: 'vc_finance' },
  { term_en: 'adverse selection', term_zh: '逆向选择', domain: 'micro' },
  { term_en: 'moral hazard', term_zh: '道德风险', domain: 'micro' },
  { term_en: 'information asymmetry', term_zh: '信息不对称', domain: 'micro' },
  { term_en: 'principal-agent', term_zh: '委托-代理', domain: 'micro' },
  { term_en: 'transaction cost', term_zh: '交易成本', domain: 'micro' },
  { term_en: 'property rights', term_zh: '产权', domain: 'micro' },
  { term_en: 'Nash equilibrium', term_zh: '纳什均衡', domain: 'micro' },
  { term_en: 'general equilibrium', term_zh: '一般均衡', domain: 'macro' },
  { term_en: 'deadweight loss', term_zh: '无谓损失', domain: 'micro' },
  { term_en: 'total factor productivity', term_zh: '全要素生产率', domain: 'macro' },
  { term_en: 'TFP', term_zh: '全要素生产率', domain: 'macro' },
  { term_en: 'human capital', term_zh: '人力资本', domain: 'macro' },
];

export function mergeGlossaryEntries(
  customEntries: readonly GlossaryEntry[] = []
): GlossaryEntry[] {
  const byKey = new Map<string, GlossaryEntry>();
  for (const entry of BUILTIN_ECONOMICS_GLOSSARY) {
    const key = entry.term_en.trim().toLowerCase();
    if (!key) continue;
    byKey.set(key, {
      term_en: entry.term_en.trim(),
      term_zh: entry.term_zh.trim(),
      ...(entry.note ? { note: entry.note } : {}),
      ...(entry.domain ? { domain: entry.domain } : {}),
    });
  }
  for (const custom of customEntries) {
    if (!custom || typeof custom.term_en !== 'string' || typeof custom.term_zh !== 'string') {
      continue;
    }
    const termEn = custom.term_en.trim();
    const termZh = custom.term_zh.trim();
    if (!termEn || !termZh) continue;
    byKey.set(termEn.toLowerCase(), {
      term_en: termEn,
      term_zh: termZh,
      ...(custom.note?.trim() ? { note: custom.note.trim() } : {}),
      ...(custom.domain?.trim() ? { domain: custom.domain.trim() } : {}),
    });
  }
  return Array.from(byKey.values());
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildTermRegex(termEn: string): RegExp {
  const normalized = termEn.trim();
  const pattern = escapeRegExp(normalized).replace(/[- ]+/g, '[-\\s]+');
  // Pure uppercase short acronyms (e.g. DID, IV, LATE, ATE, TFP, IPO) must match case-sensitively
  // so common English words like "did", "late", "ate", or lowercase roman "(iv)" do not false-match.
  const isUppercaseAcronym = /^[A-Z0-9]{2,6}$/.test(normalized) && /[A-Z]/.test(normalized);
  return new RegExp(`(?<![A-Za-z0-9])${pattern}(?![A-Za-z0-9])`, isUppercaseAcronym ? '' : 'i');
}

/**
 * 大小写不敏感词边界匹配，仅返回当前文本中实际命中的术语（最多 maxEntries 条）。
 */
export function matchRelevantGlossaryEntries(
  sourceText: string,
  entries: readonly GlossaryEntry[] = BUILTIN_ECONOMICS_GLOSSARY,
  maxEntries: number = 12
): GlossaryEntry[] {
  const text = sourceText.trim();
  if (!text || maxEntries <= 0) return [];

  const matched: Array<{ entry: GlossaryEntry; pos: number }> = [];
  const seenKeys = new Set<string>();

  for (const entry of entries) {
    const termEn = entry.term_en?.trim();
    const termZh = entry.term_zh?.trim();
    if (!termEn || !termZh) continue;
    const key = termEn.toLowerCase();
    if (seenKeys.has(key)) continue;

    const regex = buildTermRegex(termEn);
    const m = regex.exec(text);
    if (m) {
      seenKeys.add(key);
      matched.push({ entry, pos: m.index });
    }
  }

  matched.sort((a, b) => {
    if (a.pos !== b.pos) return a.pos - b.pos;
    return b.entry.term_en.length - a.entry.term_en.length;
  });

  return matched.slice(0, maxEntries).map((item) => item.entry);
}

/**
 * 格式化为紧凑单行提示词术语块（空列表返回空串）。
 */
export function formatGlossaryPromptBlock(matched: readonly GlossaryEntry[]): string {
  if (!matched || matched.length === 0) return '';
  const pairs = matched
    .map((e) => `${e.term_en.trim()}=${e.term_zh.trim()}`)
    .filter((p) => p.length > 1);
  if (pairs.length === 0) return '';
  return `[术语表] ${pairs.join('; ')}`;
}

export function computeGlossaryHash(entries: readonly GlossaryEntry[]): string {
  const canonical = entries
    .map((e) => `${e.term_en.trim().toLowerCase()}=${e.term_zh.trim()}`)
    .sort()
    .join('|');
  let hash = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i += 1) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${entries.length}_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}
