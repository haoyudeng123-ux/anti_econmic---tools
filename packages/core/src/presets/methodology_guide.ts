export interface MethodologySupplement {
  recommendedStarterSequence: Array<{
    presetId: number;
    suggestedOrder: number;
    phase: string;
    reason: string;
  }>;
  paradigmComparison: {
    westernStrength: string;
    marxistStrength: string;
    post2008Reflection: string;
  };
  retrievalNotes: {
    chineseIntroStrategy: string;
    acceptedManuscriptTip: string;
    referenceManagerTip: string;
  };
  noteCompletionRules: {
    targetLength: string;
    coreColumnsCount: number;
    seventhColumnRule: string;
    milestoneBatchSize: number;
  };
}

export const ECONOMICS_METHODOLOGY_GUIDE: MethodologySupplement = {
  recommendedStarterSequence: [
    {
      presetId: 1,
      suggestedOrder: 1,
      phase: '热身必读（故事性强、零公式）',
      reason: '从战俘营香烟货币理解市场自发秩序与通胀',
    },
    {
      presetId: 4,
      suggestedOrder: 2,
      phase: '热身必读（极低数学）',
      reason: '从二手车“柠檬市场”建立信息不对称与逆向选择直觉',
    },
    {
      presetId: 9,
      suggestedOrder: 3,
      phase: '热身必读（微观调查数据）',
      reason: '结合 13 国微观调研理解真实世界中的贫困约束条件',
    },
    {
      presetId: 8,
      suggestedOrder: 7,
      phase: '同步宏观课程进阶',
      reason: '配合货币政策与通胀预期章节对照阅读',
    },
    {
      presetId: 6,
      suggestedOrder: 8,
      phase: '同步初级计量进阶',
      reason: '通过快餐业自然实验理解双重差分（DID）',
    },
    {
      presetId: 7,
      suggestedOrder: 9,
      phase: '同步初级计量进阶',
      reason: '建立 IV / RDD / RCT 现代因果推断全景地图',
    },
  ],
  paradigmComparison: {
    westernStrength:
      '现代西方经济学的强项是“既定制度下的资源配置与量化分析”，擅长抽象为最优化、博弈或因果推断模型，回答定价、激励与净效应测算等可测量问题。',
    marxistStrength:
      '马克思主义政治经济学的强项是“制度演进、生产关系与长期结构矛盾”，聚焦所有制、分配格局、资本积累与长期结构性矛盾。',
    post2008Reflection:
      '2008 年全球金融危机后，现代主流经济学也重新吸收制度分析、历史视角及分配与政治经济学议题（如贫富差距与科技垄断讨论）。',
  },
  retrievalNotes: {
    chineseIntroStrategy:
      '优先翻阅《经济研究》《经济学（季刊）》《管理世界》《世界经济》《中国工业经济》的引言和文献综述部分，快速建立规范的中文学术表达与思考框架。',
    acceptedManuscriptTip:
      '遇正式期刊付费墙时，可把英文论文标题放入搜索引擎检索作者个人主页公开版（Accepted Manuscript）或 NBER 工作论文 PDF，并通过高校图书馆 VPN / CARSI 使用 EconLit、JSTOR 与五大顶刊数据库。',
    referenceManagerTip:
      '下载后的 PDF 建议配合 Zotero（免费开源）同步整理文献库，为学年论文与毕业论文积累资产。',
  },
  noteCompletionRules: {
    targetLength: '半页至一页 A4 纸，第 6 栏“我的批判与疑问”最具学术训练价值',
    coreColumnsCount: 6,
    seventhColumnRule:
      '累计完成 ≥ 4 栏（第 1–6 栏非空，或第 7 栏“其他”有文字/勾选“无其他补充”），且第 4/5/6 核心栏（核心机制/识别策略、核心结论、我的批判与疑问）至少完成 2 项，即判定为“已读”。',
    milestoneBatchSize: 6,
  },
};
