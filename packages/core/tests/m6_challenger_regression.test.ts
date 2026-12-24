import { describe, expect, it } from 'vitest';
import {
  AiClient,
  buildRollingPrompt,
  ECONOMICS_PRESET_DATA,
  generateRollingBatchReport,
  selectEligibleRollingBatchPapers,
  type AiHttpRequest,
  type AiProviderConfig,
  type AiTransport,
  type RollingBatchPaperInput,
  type RollingBatchReport,
} from '@anti-economic/core';

function makeRollingPaper(index: number): RollingBatchPaperInput {
  return {
    paper_id: `p_${String(index).padStart(3, '0')}`,
    title: index === 1 ? 'Tracing Chinese Economics' : `Economic Study ${index}`,
    author: index === 1 ? '叶坦' : `Economist ${index}`,
    year: index === 1 ? 1998 : 1990 + index,
    tags: index <= 6 ? ['经济思想史'] : index <= 12 ? ['因果推断'] : index <= 18 ? ['宏观增长'] : ['发展经济学'],
    total_minutes: 30 + index,
    notes_user: {
      basic_info: `CANARY_BASIC_${index}_TOKEN`,
      research_question: `CANARY_RQ_${index}_TOKEN`,
      marginal_contribution: `CANARY_MC_${index}_TOKEN`,
      mechanism_or_identification: `CANARY_MECH_${index}_TOKEN`,
      key_findings: `CANARY_FIND_${index}_TOKEN`,
      critical_thinking: `CANARY_CRIT_${index}_TOKEN?`,
      other_text: `CANARY_OTHER_${index}_TOKEN`,
    },
    ai_ref_summary: `CANARY_AIREF_${index}_TOKEN`,
  };
}

describe('Gate 2 Challenger Regression: Rolling 6->12->18->24 Anti-Leakage & Fallback Isolation', () => {
  it('reaches batch 4 (24 papers) with zero canary leakage from papers 1..18 and blocks re-entry', async () => {
    const papers24 = Array.from({ length: 24 }, (_, i) => makeRollingPaper(i + 1));
    const candidates24 = papers24.map((p, i) => ({
      paper_id: p.paper_id,
      is_read: true,
      first_completed_at: `2026-12-${String(i + 1).padStart(2, '0')}T10:00:00.000Z`,
    }));

    const requests: AiHttpRequest[] = [];
    const transport: AiTransport = {
      async request(req) {
        requests.push(req);
        const body = JSON.parse(req.body!) as { messages: Array<{ content: string }> };
        const userPrompt = body.messages[1]!.content;
        const batchNo = userPrompt.includes('第 19-24 篇')
          ? 4
          : userPrompt.includes('第 13-18 篇')
            ? 3
            : userPrompt.includes('第 7-12 篇')
              ? 2
              : 1;
        const slice = papers24.slice((batchNo - 1) * 6, batchNo * 6);
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    markdown_report: `## 第 ${batchNo} 期报告`,
                    recommendations: [
                      {
                        title: `Rec_${batchNo}`,
                        reason: '深化研究',
                        suggested_source_name: 'NBER',
                        search_url: 'https://www.nber.org',
                      },
                    ],
                    carry_over_summary: {
                      topic_counts: { 经济思想史: batchNo },
                      methodology_profile: [`M_${batchNo}`],
                      unresolved_questions_focus: [`Q_${batchNo}`],
                      recommended_titles_history: [`Rec_${batchNo}`],
                      paper_one_line_fingerprints: slice.map((p) => ({
                        paper_id: p.paper_id,
                        line: `FP_${p.paper_id}`,
                      })),
                      evolution_narrative: `EVOL_${batchNo}`,
                    },
                  }),
                },
              },
            ],
          }),
        };
      },
    };

    const client = new AiClient({ transport });
    const cfg: AiProviderConfig = {
      id: 'o1',
      provider: 'openai_compatible',
      label: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    };

    const reports: RollingBatchReport[] = [];
    for (let b = 0; b < 4; b += 1) {
      const prevReport = b === 0 ? null : reports[b - 1]!;
      const sel = selectEligibleRollingBatchPapers(candidates24, reports);
      expect(sel.nextBatchIndex).toBe(b + 1);
      expect(sel.readyBatch6).toHaveLength(6);
      const batch6Papers = sel.readyBatch6!.map(
        (s) => papers24.find((p) => p.paper_id === s.paper_id)!
      );
      const report = await generateRollingBatchReport(client, cfg, 'sk-test', {
        prevReport,
        batch6Papers,
        officialSources: ECONOMICS_PRESET_DATA.paper_sources,
      });
      reports.push(report);
    }

    const report4 = reports[3]!;
    expect(report4.batch_index).toBe(4);
    expect(report4.paper_range).toEqual([19, 24]);
    expect(report4.carry_over_summary.cumulative_read_count).toBe(24);
    expect(report4.carry_over_summary.all_included_paper_ids).toHaveLength(24);

    const batch4Body = requests[3]!.body!;
    for (let i = 1; i <= 18; i += 1) {
      for (const prefix of ['BASIC', 'RQ', 'MC', 'MECH', 'FIND', 'CRIT', 'OTHER']) {
        expect(batch4Body).not.toContain(`CANARY_${prefix}_${i}_TOKEN`);
      }
      expect(batch4Body).not.toContain(`CANARY_AIREF_${i}_TOKEN`);
    }
    for (let i = 19; i <= 24; i += 1) {
      expect(batch4Body).toContain(`CANARY_BASIC_${i}_TOKEN`);
    }

    for (const oldIdx of [1, 7, 18]) {
      const poisoned = [
        makeRollingPaper(25),
        makeRollingPaper(26),
        makeRollingPaper(27),
        makeRollingPaper(28),
        makeRollingPaper(29),
        makeRollingPaper(oldIdx),
      ];
      expect(() =>
        buildRollingPrompt({
          prevReport: report4,
          batch6Papers: poisoned,
          officialSources: ECONOMICS_PRESET_DATA.paper_sources,
        })
      ).toThrow(/防重校验失败/);
    }
  });

  it('must NOT leak raw notes_user.basic_info into carry_over_summary or subsequent batch prompts when AI omits paper_one_line_fingerprints', async () => {
    const papers12 = Array.from({ length: 12 }, (_, i) => makeRollingPaper(i + 1));
    const requests: AiHttpRequest[] = [];
    const transport: AiTransport = {
      async request(req) {
        requests.push(req);
        return {
          status: 200,
          bodyText: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    markdown_report: '## 期次报告',
                    recommendations: [],
                    carry_over_summary: {
                      topic_counts: { 经济思想史: 6 },
                      methodology_profile: ['史料考证'],
                      unresolved_questions_focus: ['概念演变'],
                      recommended_titles_history: [],
                      // Model omits paper_one_line_fingerprints
                      evolution_narrative: '已完成本批分析。',
                    },
                  }),
                },
              },
            ],
          }),
        };
      },
    };

    const client = new AiClient({ transport });
    const cfg: AiProviderConfig = {
      id: 'o1',
      provider: 'openai_compatible',
      label: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    };

    const report1 = await generateRollingBatchReport(client, cfg, 'sk-test', {
      prevReport: null,
      batch6Papers: papers12.slice(0, 6),
      officialSources: ECONOMICS_PRESET_DATA.paper_sources,
    });

    await generateRollingBatchReport(client, cfg, 'sk-test', {
      prevReport: report1,
      batch6Papers: papers12.slice(6, 12),
      officialSources: ECONOMICS_PRESET_DATA.paper_sources,
    });

    const batch2Payload = requests[1]!.body!;
    for (let i = 1; i <= 6; i += 1) {
      expect(batch2Payload).not.toContain(`CANARY_BASIC_${i}_TOKEN`);
    }
  });
});
