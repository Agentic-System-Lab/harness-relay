/*
 * Pure web-client helpers for the Hierarchical Workflow Whiteboard (`components/WhiteboardPanel.tsx`):
 * zoom clamping, starter blueprint templates, and browser download helpers (SVG, PNG, Markdown, JSON).
 */

import type { Lang, WhiteboardGraph } from '../shared/types';
import { defaultWhiteboardLegend } from '../shared/whiteboard';

export const WHITEBOARD_ZOOM = { min: 0.45, max: 1.8, step: 0.15 } as const;

export function clampWhiteboardZoom(scale: number): number {
  return Math.min(WHITEBOARD_ZOOM.max, Math.max(WHITEBOARD_ZOOM.min, Math.round(scale * 100) / 100));
}

export function whiteboardFitZoom(contentW: number, contentH: number, viewW: number, viewH: number): number {
  if (contentW <= 0 || contentH <= 0 || viewW <= 0 || viewH <= 0) return 1;
  const pad = 24;
  const scale = Math.min((viewW - pad) / contentW, (viewH - pad) / contentH, 1);
  return clampWhiteboardZoom(scale);
}

/** Sample multi-stage Agent Workflow blueprint (with hollow/solid mix + 3-actor encoding + feedback loop). */
export function starterWhiteboardGraph(lang: Lang): {
  title: string;
  rootTitle: string;
  graph: WhiteboardGraph;
  childPages: { targetId: string; title: string; graph: WhiteboardGraph }[];
} {
  if (lang === 'zh-TW') {
    return {
      title: 'AI Agent 全流程全景圖',
      rootTitle: '全景流程',
      graph: {
        subtitle: '從資料蒐集、AI 篩選，到人工定案與回饋循環。實心代表已完成，空心代表待施工。',
        legend: defaultWhiteboardLegend('zh-TW'),
        groups: [
          { id: 'g_radar', title: '① 雷達', order: 0 },
          { id: 'g_gate', title: '② 門檻', order: 1 },
          { id: 'g_pick', title: '③ 挑素材', order: 2 },
          { id: 'g_select', title: '④ 選案', order: 3 },
          { id: 'g_draft', title: '⑤ 定稿', order: 4 },
          { id: 'g_build', title: '⑥ 製作', order: 5 },
          { id: 'g_after', title: '⑦ 上線後', order: 6 },
        ],
        nodes: [
          { id: 'n_1', groupId: 'g_radar', label: '追蹤來源帳號', actor: 'code', status: 'done', evidence: 'scripts/radar-people.ts' },
          { id: 'n_2', groupId: 'g_radar', label: '監控關鍵組織', actor: 'code', status: 'done', evidence: 'scripts/radar-orgs.ts' },
          { id: 'n_3', groupId: 'g_radar', label: '掃描熱門議題', actor: 'code', status: 'done', evidence: 'scripts/radar-topics.ts' },
          { id: 'n_4', groupId: 'g_gate', label: '只留有觀點的內容', actor: 'ai', status: 'done', evidence: 'prompts/filter-opinion.md' },
          { id: 'n_5', groupId: 'g_gate', label: '過分數門檻', actor: 'code', status: 'done', evidence: 'src/gate/score.ts' },
          { id: 'n_6', groupId: 'g_gate', label: '剔除無關項目', actor: 'ai', status: 'done', evidence: 'prompts/drop-irrelevant.md' },
          { id: 'n_7', groupId: 'g_pick', label: 'AI 讀完整內容', actor: 'ai', status: 'done' },
          { id: 'n_8', groupId: 'g_pick', label: '觀察熱度趨勢', actor: 'ai', status: 'done' },
          { id: 'n_9', groupId: 'g_pick', label: '挑出最好的幾組', actor: 'ai', status: 'done' },
          { id: 'n_10', groupId: 'g_select', label: '發散很多切角', actor: 'ai', status: 'planned' },
          { id: 'n_11', groupId: 'g_select', label: '分組整合', actor: 'ai', status: 'done' },
          { id: 'n_12', groupId: 'g_select', label: '只看包裝淘汰', actor: 'code', status: 'planned' },
          { id: 'n_13', groupId: 'g_select', label: '人選題目', actor: 'human', status: 'planned' },
          { id: 'n_14', groupId: 'g_draft', label: '先定標題和封面', actor: 'ai', status: 'done' },
          { id: 'n_15', groupId: 'g_draft', label: '決定節奏結構', actor: 'ai', status: 'planned' },
          { id: 'n_16', groupId: 'g_draft', label: '照節奏產出初稿', actor: 'ai', status: 'planned' },
          { id: 'n_17', groupId: 'g_draft', label: '人定稿', actor: 'human', status: 'planned' },
          { id: 'n_18', groupId: 'g_build', label: '語音／素材合成', actor: 'code', status: 'planned' },
          { id: 'n_19', groupId: 'g_build', label: '各組同時製作', actor: 'ai', status: 'planned' },
          { id: 'n_20', groupId: 'g_build', label: '交叉審核驗收', actor: 'ai', status: 'planned' },
          { id: 'n_21', groupId: 'g_build', label: '人按公開發布', actor: 'human', status: 'planned' },
          { id: 'n_22', groupId: 'g_after', label: '回覆受眾反饋', actor: 'human', status: 'done' },
          { id: 'n_23', groupId: 'g_after', label: 'AI 診斷成效數據', actor: 'ai', status: 'done' },
          { id: 'n_24', groupId: 'g_after', label: '人定下一個改進點', actor: 'human', status: 'done' },
          { id: 'n_25', groupId: 'g_after', label: '寫回經驗知識庫', actor: 'ai', status: 'done' },
        ],
        edges: [
          { id: 'e_1', from: 'g_radar', to: 'g_gate', label: '新資料' },
          { id: 'e_2', from: 'g_gate', to: 'g_pick', label: '過門檻項目' },
          { id: 'e_3', from: 'g_pick', to: 'g_select', label: '精選素材' },
          { id: 'e_4', from: 'g_select', to: 'g_draft', label: '選題' },
          { id: 'e_5', from: 'g_draft', to: 'g_build', label: '定稿＋規格' },
          { id: 'e_6', from: 'g_build', to: 'g_after', label: '公開數據' },
          { id: 'e_fb', from: 'g_after', to: 'g_select', label: '經驗帶進下一輪', style: 'dashed' },
        ],
        notes: [
          '設計原則：先與團隊確認流程並鎖定為空心藍圖；施工驗證完成後，再逐塊改為實心。',
          '角色色系：灰＝程式／規則、藍＝AI Agent、橘＝人工關鍵決策點。',
        ],
      },
      childPages: [
        {
          targetId: 'g_radar',
          title: '① 雷達',
          graph: {
            subtitle: '每日定時蒐集候選訊號並去除重複，送往門檻階段。',
            legend: defaultWhiteboardLegend('zh-TW'),
            groups: [
              { id: 'r_collect', title: '資料擷取', order: 0 },
              { id: 'r_clean', title: '去重與標準化', order: 1 },
            ],
            nodes: [
              { id: 'rn_1', groupId: 'r_collect', label: 'RSS / API 排程抓取', actor: 'code', status: 'done' },
              { id: 'rn_2', groupId: 'r_collect', label: '抓取摘要與中繼資料', actor: 'code', status: 'done' },
              { id: 'rn_3', groupId: 'r_clean', label: 'URL Hash 去重', actor: 'code', status: 'done' },
              { id: 'rn_4', groupId: 'r_clean', label: '初步主題分類', actor: 'ai', status: 'done' },
            ],
            edges: [{ id: 're_1', from: 'r_collect', to: 'r_clean', label: '原始訊號' }],
          },
        },
        {
          targetId: 'g_select',
          title: '④ 選案',
          graph: {
            subtitle: '由 AI 發散多個切角、規則過濾重複主題，最後交給人選定題目。',
            legend: defaultWhiteboardLegend('zh-TW'),
            groups: [
              { id: 's_ideate', title: '切角發散', order: 0 },
              { id: 's_decide', title: '人機篩選', order: 1 },
            ],
            nodes: [
              { id: 'sn_1', groupId: 's_ideate', label: '產出 10 個候選切角', actor: 'ai', status: 'planned' },
              { id: 'sn_2', groupId: 's_ideate', label: '合併重疊觀點', actor: 'ai', status: 'done' },
              { id: 'sn_3', groupId: 's_decide', label: '淘汰低點擊包裝', actor: 'code', status: 'planned' },
              { id: 'sn_4', groupId: 's_decide', label: '人最終拍板選題', actor: 'human', status: 'planned' },
            ],
            edges: [{ id: 'se_1', from: 's_ideate', to: 's_decide', label: '候選清單' }],
          },
        },
      ],
    };
  }

  return {
    title: 'AI Agent Workflow Blueprint',
    rootTitle: 'Overview',
    graph: {
      subtitle: 'End-to-end multi-stage workflow. Solid = built & verified, Hollow = agreed blueprint awaiting implementation.',
      legend: defaultWhiteboardLegend('en'),
      groups: [
        { id: 'g_radar', title: '① Radar', order: 0 },
        { id: 'g_gate', title: '② Gate', order: 1 },
        { id: 'g_pick', title: '③ Curate', order: 2 },
        { id: 'g_select', title: '④ Select', order: 3 },
        { id: 'g_draft', title: '⑤ Draft', order: 4 },
        { id: 'g_build', title: '⑥ Build', order: 5 },
        { id: 'g_after', title: '⑦ Post-Launch', order: 6 },
      ],
      nodes: [
        { id: 'n_1', groupId: 'g_radar', label: 'Track key sources', actor: 'code', status: 'done', evidence: 'scripts/radar.ts' },
        { id: 'n_2', groupId: 'g_radar', label: 'Watch organizations', actor: 'code', status: 'done' },
        { id: 'n_3', groupId: 'g_radar', label: 'Monitor trending topics', actor: 'code', status: 'done' },
        { id: 'n_4', groupId: 'g_gate', label: 'Keep opinionated items', actor: 'ai', status: 'done' },
        { id: 'n_5', groupId: 'g_gate', label: 'Score threshold check', actor: 'code', status: 'done' },
        { id: 'n_6', groupId: 'g_gate', label: 'Drop irrelevant items', actor: 'ai', status: 'done' },
        { id: 'n_7', groupId: 'g_pick', label: 'AI reads full context', actor: 'ai', status: 'done' },
        { id: 'n_8', groupId: 'g_pick', label: 'Measure momentum', actor: 'ai', status: 'done' },
        { id: 'n_9', groupId: 'g_pick', label: 'Pick top candidates', actor: 'ai', status: 'done' },
        { id: 'n_10', groupId: 'g_select', label: 'Diverge angles', actor: 'ai', status: 'planned' },
        { id: 'n_11', groupId: 'g_select', label: 'Cluster & synthesize', actor: 'ai', status: 'done' },
        { id: 'n_12', groupId: 'g_select', label: 'Packaging filter', actor: 'code', status: 'planned' },
        { id: 'n_13', groupId: 'g_select', label: 'Human picks topic', actor: 'human', status: 'planned' },
        { id: 'n_14', groupId: 'g_draft', label: 'Title & hook first', actor: 'ai', status: 'done' },
        { id: 'n_15', groupId: 'g_draft', label: 'Outline pacing', actor: 'ai', status: 'planned' },
        { id: 'n_16', groupId: 'g_draft', label: 'Write full draft', actor: 'ai', status: 'planned' },
        { id: 'n_17', groupId: 'g_draft', label: 'Human sign-off', actor: 'human', status: 'planned' },
        { id: 'n_18', groupId: 'g_build', label: 'Generate assets', actor: 'code', status: 'planned' },
        { id: 'n_19', groupId: 'g_build', label: 'Parallel team build', actor: 'ai', status: 'planned' },
        { id: 'n_20', groupId: 'g_build', label: 'Cross-review QA', actor: 'ai', status: 'planned' },
        { id: 'n_21', groupId: 'g_build', label: 'Human publishes', actor: 'human', status: 'planned' },
        { id: 'n_22', groupId: 'g_after', label: 'Reply to feedback', actor: 'human', status: 'done' },
        { id: 'n_23', groupId: 'g_after', label: 'AI diagnoses metrics', actor: 'ai', status: 'done' },
        { id: 'n_24', groupId: 'g_after', label: 'Human sets next tweak', actor: 'human', status: 'done' },
        { id: 'n_25', groupId: 'g_after', label: 'Write learnings back', actor: 'ai', status: 'done' },
      ],
      edges: [
        { id: 'e_1', from: 'g_radar', to: 'g_gate', label: 'Fresh items' },
        { id: 'e_2', from: 'g_gate', to: 'g_pick', label: 'Qualified' },
        { id: 'e_3', from: 'g_pick', to: 'g_select', label: 'Sources' },
        { id: 'e_4', from: 'g_select', to: 'g_draft', label: 'Chosen topic' },
        { id: 'e_5', from: 'g_draft', to: 'g_build', label: 'Approved spec' },
        { id: 'e_6', from: 'g_build', to: 'g_after', label: 'Live metrics' },
        { id: 'e_fb', from: 'g_after', to: 'g_select', label: 'Feed learnings into next cycle', style: 'dashed' },
      ],
      notes: [
        'Convention: lock the agreed flow as a hollow blueprint before coding; flip each node solid once verified.',
        'Actors: Grey = Code/Script, Blue = AI Agent, Orange = Human decision gate.',
      ],
    },
    childPages: [
      {
        targetId: 'g_radar',
        title: '① Radar',
        graph: {
          subtitle: 'Scheduled signal ingestion & deduplication.',
          legend: defaultWhiteboardLegend('en'),
          groups: [
            { id: 'r_collect', title: 'Ingest', order: 0 },
            { id: 'r_clean', title: 'Deduplicate', order: 1 },
          ],
          nodes: [
            { id: 'rn_1', groupId: 'r_collect', label: 'Fetch RSS / APIs', actor: 'code', status: 'done' },
            { id: 'rn_2', groupId: 'r_collect', label: 'Extract metadata', actor: 'code', status: 'done' },
            { id: 'rn_3', groupId: 'r_clean', label: 'Hash dedupe', actor: 'code', status: 'done' },
            { id: 'rn_4', groupId: 'r_clean', label: 'Topic tagging', actor: 'ai', status: 'done' },
          ],
          edges: [{ id: 're_1', from: 'r_collect', to: 'r_clean', label: 'Raw items' }],
        },
      },
      {
        targetId: 'g_select',
        title: '④ Select',
        graph: {
          subtitle: 'Diverge candidate angles, filter weak packaging, human makes the final pick.',
          legend: defaultWhiteboardLegend('en'),
          groups: [
            { id: 's_ideate', title: 'Diverge', order: 0 },
            { id: 's_decide', title: 'Filter & Decide', order: 1 },
          ],
          nodes: [
            { id: 'sn_1', groupId: 's_ideate', label: 'Draft 10 angles', actor: 'ai', status: 'planned' },
            { id: 'sn_2', groupId: 's_ideate', label: 'Merge overlaps', actor: 'ai', status: 'done' },
            { id: 'sn_3', groupId: 's_decide', label: 'Packaging filter', actor: 'code', status: 'planned' },
            { id: 'sn_4', groupId: 's_decide', label: 'Human final pick', actor: 'human', status: 'planned' },
          ],
          edges: [{ id: 'se_1', from: 's_ideate', to: 's_decide', label: 'Shortlist' }],
        },
      },
    ],
  };
}

/** Triggers a client-side file download from a text string (SVG, Markdown, JSON). */
export function downloadTextFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Renders an SVG string onto a 2x HiDPI `<canvas>` and downloads it as a PNG. */
export async function downloadSvgAsPng(filename: string, svgText: string, width: number, height: number): Promise<void> {
  const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to render SVG image'));
      el.src = url;
    });
    const scale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);
    const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!pngBlob) throw new Error('Failed to encode PNG');
    const pngUrl = URL.createObjectURL(pngBlob);
    const a = document.createElement('a');
    a.href = pngUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(pngUrl), 1000);
  } finally {
    URL.revokeObjectURL(url);
  }
}
