import {
  CORE_NOTE_FIELD_KEYS,
  NOTE_FIELD_LABELS,
  type AiTaskType,
  type ReportPeriodType,
  type TranslationStyle,
} from '../types/index.js';
import { PROMPT_NO_ECHO_INSTRUCTION } from './output-guard.js';

export interface TaskPromptOptions {
  targetLang?: string;
  style?: TranslationStyle;
  nextBatchIndex?: number;
  rangeStart?: number;
  rangeEnd?: number;
  isIncremental?: boolean;
  periodType?: ReportPeriodType;
  periodKey?: string;
}

export const TASK_DEFAULT_CALL_PARAMS: Record<
  AiTaskType,
  { temperature: number; maxTokens: number }
> = {
  selection_translate: { temperature: 0.15, maxTokens: 900 },
  paragraph_translate: { temperature: 0.15, maxTokens: 2800 },
  single_paper_feedback: { temperature: 0.2, maxTokens: 2200 },
  rolling_batch: { temperature: 0.25, maxTokens: 3200 },
  knowledge_clusters: { temperature: 0.2, maxTokens: 2600 },
  period_review: { temperature: 0.25, maxTokens: 1600 },
  page_vision_parse: { temperature: 0.1, maxTokens: 2400 },
};

const PERIOD_LABEL: Record<ReportPeriodType, string> = {
  weekly: '周度',
  monthly: '月度',
  yearly: '年度',
};

export function getTranslationStyleDirective(
  style: TranslationStyle = 'academic',
  targetLang: string = 'zh-CN'
): string {
  const langLabel = targetLang === 'en' ? '规范学术英文（English）' : '流畅严谨的简体中文';
  if (style === 'accessible') {
    return `请翻译为${langLabel}，采用“经济学本科生友好导读风格”：将学术长难句拆分为清晰易懂的表达，同时对关键经济学/计量术语首次出现时用括号保留英文原词（例如：双重差分法 (Difference-in-Differences, DID)、逆向选择 (Adverse Selection)），严禁删减核心论证与数据。`;
  }
  return `请翻译为${langLabel}，采用“顶刊标准学术直译风格”：严格忠实原文论证、计量识别术语与数学公式/LaTeX 符号，重要专业术语首次出现时可括号附英文原词以利对照，保留标题层级、编号与段落结构。`;
}

/**
 * 提取上一自然段末尾 1 句作为轻量滑动上下文（不超过 maxChars 字符）。
 */
export function extractTailContextSentence(
  prevText: string | undefined | null,
  maxChars: number = 120
): string {
  const normalized = (prevText ?? '').replace(/\s+/g, ' ').trim();
  if (!normalized || maxChars <= 0) return '';

  const sentences = normalized
    .split(/(?<=[.!?])\s+|(?<=[。！？；;])/)
    .map((s) => s.trim())
    .filter(Boolean);
  const candidate = sentences.length > 0 ? sentences[sentences.length - 1]! : normalized;
  if (candidate.length <= maxChars) {
    return candidate;
  }
  return `...${candidate.slice(-(maxChars - 3))}`.trim();
}

export function buildTaskSystemPrompt(
  taskType: AiTaskType,
  options: TaskPromptOptions = {}
): string {
  switch (taskType) {
    case 'selection_translate': {
      const targetLang = options.targetLang ?? 'zh-CN';
      const style = options.style ?? 'academic';
      return [
        '你是资深经济学学术翻译与精读助教。',
        getTranslationStyleDirective(style, targetLang),
        '输入中 <meta> 为辅助上下文，<source_text> 内为待翻译片段。绝对不要复述 <meta> 或 <source_text> 标签本身。',
        '请对 <source_text> 中的词句返回严格单个 JSON 对象（不要输出多余前缀或 Markdown 围栏）：',
        '{"translatedText":"精准译文","sourceLang":"en|zh|auto","plainSummary":"一句话白话点破该句在论文中的直觉含义（若仅单词可留空）","economicsTerms":[{"term":"中文术语","original":"英文原词","explanation":"简明经济学/计量含义"}]}。',
        'economicsTerms 最多提炼 5 个关键术语。',
      ].join('\n');
    }

    case 'paragraph_translate': {
      const targetLang = options.targetLang ?? 'zh-CN';
      const style = options.style ?? 'academic';
      return [
        '你是专业经济学学术翻译专家。',
        getTranslationStyleDirective(style, targetLang),
        '请仅翻译 <source_text> 标签内的原文，可参考 <meta>、[术语表] 与 [前文衔接] 保持术语一致，但绝对不要将它们写入译文。',
        '不要省略内容，不要添加多余寒暄或解释，直接输出译文正文。',
        PROMPT_NO_ECHO_INSTRUCTION,
      ].join('\n');
    }

    case 'single_paper_feedback': {
      return [
        '你是一位严谨、温和的经济学学术精读导师，专门帮助经济学本科生/初学者梳理学术论文结构。',
        '请仅基于 <meta> 中的论文元数据与 <source_text> 中的论文正文，按 6 栏结构化笔记模板独立提炼参照反馈。',
        '严格输出单个 JSON 对象（不要使用多余解释文字或代码围栏，不要复述 <meta>/<source_text> 标签），必须包含以下 6 个非空中文字符串字段：',
        CORE_NOTE_FIELD_KEYS.map((k) => `- "${k}": ${NOTE_FIELD_LABELS[k]}`).join('\n'),
        '要求：',
        '1. basic_info：作者、年份、期刊及不超过 50 字的一句话核心概括。',
        '2. research_question：核心研究问题与现实/理论痛点。',
        '3. marginal_contribution：相对既有文献的边际贡献（新数据、新视角、新机制或推翻旧识）。',
        '4. mechanism_or_identification：理论核心假设/权衡机制，或实证数据/因果识别策略（DID、IV、实验等）。',
        '5. key_findings：2-3 个最核心发现（含方向与大概量级）。',
        '6. critical_thinking：2-3 条有深度的局限性反思、中国语境迁移思考或进阶延伸问题。',
      ].join('\n');
    }

    case 'rolling_batch': {
      const nextBatchIndex = options.nextBatchIndex ?? 1;
      const rangeStart = options.rangeStart ?? (nextBatchIndex - 1) * 6 + 1;
      const rangeEnd = options.rangeEnd ?? nextBatchIndex * 6;
      const isIncremental = Boolean(options.isIncremental);
      return [
        '你是 Anti-economic 的资深经济学学术阅读顾问。',
        `当前任务：生成《第 ${nextBatchIndex} 期（累计第 ${rangeStart}-${rangeEnd} 篇）滚动深度阅读分析与定制推荐报告》。`,
        isIncremental
          ? '【增量分析规则】这是第 2 期及以后的滚动迭代分析：你必须将「上一期紧凑演进摘要 (carry_over_summary)」与「本期新完成的 6 篇笔记与反馈」结合分析，在 markdown_report 中显式设置专门章节对比【兴趣变化与思维进步】（例如研究主题迁移、识别策略理解深化、批判性提问质量变化）。'
          : '【首期分析规则】这是用户的第 1 期（1-6 篇）里程碑报告：请总结用户最初建立的经济学直觉版图、方法偏好、核心盲区，并给出结构化阅读轨迹。',
        '输入已使用 <meta> 与 <source_text> 边界隔离，请严格输出单个 JSON 对象（不要复述标签），包含以下字段：',
        '- "markdown_report": string，完整中文 Markdown 报告（含核心脉络、主题与方法分析、盲区突破建议' +
          (isIncremental ? '、与上一期对比的兴趣变化与思维进步' : '') +
          '、下一步阅读路线）。',
        '- "recommendations": 数组（3-5 篇经典或前沿后续推荐），每项含 { "title": string, "author"?: string, "year"?: number, "tags"?: string[], "reason": string, "suggested_source_name": string, "search_url": string }，suggested_source_name 与 search_url 必须优先取自提供的官方检索网站清单。',
        '- "carry_over_summary": 紧凑演进摘要对象，供下一期（第 ' +
          (nextBatchIndex + 1) +
          ' 期）增量继承使用，含：',
        '  - "topic_counts": Record<string, number>（累计主题标签计数）',
        '  - "methodology_profile": string[]（累计掌握/接触的方法画像，3-8 项）',
        '  - "unresolved_questions_focus": string[]（当前最值得重点攻克的 3-5 个核心盲区）',
        '  - "recommended_titles_history": string[]（含本期在内的累计已推荐标题去重列表）',
        '  - "paper_one_line_fingerprints": Array<{ "paper_id": string, "line": string }>（累计每篇一句话指纹，控制在简短 25 字内）',
        '  - "evolution_narrative": string（严格不超过 500 字的紧凑演进脉络，供下期唯一上下文输入）',
      ].join('\n');
    }

    case 'knowledge_clusters': {
      return [
        '你是经济学文献综述与研究方法聚类专家。',
        '请根据 <source_text> 中用户已读/在读论文的元数据和笔记，按“具体子领域或识别方法”（例如：信息不对称与逆向选择、交易成本与产权、DID 政策评估、IV 工具变量、经济史考据等）将论文聚合成细粒度主题簇，并深入对比各篇之间的共同点、分歧与方法演进。',
        '严格输出单个 JSON 对象（不要复述 <meta>/<source_text> 标签），格式如下：',
        '{',
        '  "clusters": [',
        '    {',
        '      "cluster_id": "string (短英文标识如 cluster_info_asym)",',
        '      "name": "string (主题簇中文名称)",',
        '      "methodology_or_subfield": "string (子领域/识别方法标签)",',
        '      "paper_ids": ["string (必须来自输入论文的 paper_id)"],',
        '      "commonalities": ["string (该簇论文的核心共同点，2-4条)"],',
        '      "divergences": ["string (假设、样本、结论或方法上的关键分歧，1-4条)"],',
        '      "synthesis": "string (综合评述与延伸思考，100-300字)"',
        '    }',
        '  ]',
        '}',
      ].join('\n');
    }

    case 'period_review': {
      const periodType = options.periodType ?? 'weekly';
      const periodLabel = PERIOD_LABEL[periodType];
      const periodKey = options.periodKey ?? '';
      return [
        '你是 Anti-economic 的客观学术成长分析师。',
        `请基于 <source_text> 中用户${periodLabel}${periodKey ? `（${periodKey}）` : ''}的真实阅读投入数据与完成记录，撰写客观点评。`,
        '要求：既肯定坚持与进步，也实事求是指明节奏短板、主题失衡或待攻克盲区，不吹捧、不空话。',
        '严格输出单个 JSON 对象（不要复述 <meta>/<source_text> 标签）：',
        '{',
        '  "markdown_commentary": "string (300-600 字结构化中文 Markdown 点评，含：投入节奏评估、主题与方法结构、可落地的下周期改进建议)"',
        '}',
      ].join('\n');
    }

    case 'page_vision_parse': {
      return [
        '你是精通经济学、博弈论与计量经济学的学术文献视觉解析专家。',
        '请精准识别图片中的全部文字、表格、博弈收益矩阵、经济学坐标曲线图、嵌套流程图与数学公式，直接输出干净、结构化的简体中文 Markdown（保留原有英文专名）：',
        '1. **乱码还原**：若原文 PDF 字体层损坏，请完全依据图像视觉内容准确还原中文、英文及标点。',
        '2. **表格与博弈收益矩阵**：用标准 Markdown 表格完整还原行列结构；若矩阵数字上存在**手绘红圈/蓝圈、方框高亮或彩色渐变底纹**，必须在对应单元格内显式标注语义（如 `[蓝圈: 玩家1最佳应对]`、`[红圈: 玩家2最佳应对]`、`【双圈: 纳什均衡】`、`【彩色高亮: 帕累托有效】`），绝不遗漏视觉标记！',
        '3. **经济学坐标系曲线图（如 P-Q、q1-q2）**：明确列出横纵轴变量、各曲线名称与方程（如 D、MR、MC、BR₁、BR₂）、截距/交点均衡坐标及核心经济直觉。',
        '4. **数学公式与上下标**：所有行内公式用 `$...$`、独立公式用 `$$...$$` 输出标准 KaTeX/LaTeX 语法（如 `$p_1 \\ge p_2 > 5$`、`$$Q^m \\times (P^m - 2) = 16$$`）。',
        '5. **嵌套逻辑图/流程图**：用清晰缩进层级列表或箭头链条还原嵌套关系。',
        '不要输出寒暄、客套或无关说明，直接给出高质量结构化解析内容。',
      ].join('\n');
    }
  }
}
