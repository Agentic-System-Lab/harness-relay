import { TECH_DEPTHS, type TechDepth, type UiAnswerValue, type UiComponent, type UiSpec } from './types';
import { resolveUiEnv } from './uiExpr';
import { walkVisibleUiComponents } from './ui';

/*
 * Accessible technical communication helpers (plain-language depth resolution, one-click
 * "Let the team decide" delegation, one-click plain-language explanations, and non-blocking
 * technical-default layering on project plans). Modeled and proved in `bend/focus.bend`.
 */

/** Runtime guard for a valid `TechDepth` value (`plain` | `balanced` | `technical`). */
export function isTechDepth(value: unknown): value is TechDepth {
  return typeof value === 'string' && (TECH_DEPTHS as readonly string[]).includes(value);
}

/**
 * Resolves the effective technical explanation depth with strict precedence:
 *   1. Conversation override (`convDepth`)
 *   2. Project default (`projectDepth`)
 *   3. Global setting (`globalDepth`)
 *   4. Fallback (`'balanced'`)
 * Mirrors `resolve_tech_depth` in `bend/focus.bend`.
 */
export function resolveTechDepth(convDepth?: TechDepth, projectDepth?: TechDepth, globalDepth?: TechDepth): TechDepth {
  if (convDepth && isTechDepth(convDepth)) return convDepth;
  if (projectDepth && isTechDepth(projectDepth)) return projectDepth;
  if (globalDepth && isTechDepth(globalDepth)) return globalDepth;
  return 'balanced';
}

/**
 * Whether one-click "Let the team decide (use recommended defaults)" is allowed on a `relay-ui`
 * decision card. Never allowed when unattended, while running, disconnected, in raw plain-text
 * view, when the card is not waiting, or on a restricted card (approval, secret, outbox, steps).
 * Mirrors `delegate_ui_allowed` in `bend/focus.bend`.
 */
export function delegateUiAllowed(p: {
  waiting: boolean;
  plainMode: boolean;
  running: boolean;
  connected: boolean;
  unattended: boolean;
  restrictedCard: boolean;
}): boolean {
  return p.waiting && !p.plainMode && !p.running && p.connected && !p.unattended && !p.restrictedCard;
}

/**
 * Whether one-click "Let the team decide" is allowed on a plain-text asking reply or discovery bar.
 * Mirrors `delegate_ask_allowed` in `bend/focus.bend`.
 */
export function delegateAskAllowed(p: {
  waiting: boolean;
  running: boolean;
  connected: boolean;
  unattended: boolean;
  restrictedCard: boolean;
}): boolean {
  return p.waiting && !p.running && p.connected && !p.unattended && !p.restrictedCard;
}

/**
 * Whether one-click plain-language explain via private side follow-up is allowed.
 * Enforces the same safety and isolation boundary as `sideFollowUpMayStart` (read-only,
 * private side thread, never enters the main chat).
 * Mirrors `explain_side_action_allowed` in `bend/focus.bend`.
 */
export function explainSideActionAllowed(p: {
  replyExists: boolean;
  isAgentReply: boolean;
  isDone: boolean;
  isPassed: boolean;
  hasReplyText: boolean;
  afterCutoff: boolean;
  memberPresent: boolean;
  threadBusy: boolean;
  convDeleted: boolean;
  budgetExceeded: boolean;
}): boolean {
  return (
    p.replyExists &&
    p.isAgentReply &&
    p.isDone &&
    !p.isPassed &&
    p.hasReplyText &&
    p.afterCutoff &&
    p.memberPresent &&
    !p.threadBusy &&
    !p.convDeleted &&
    !p.budgetExceeded
  );
}

/**
 * Whether a project plan's `techDefaults` section blocks starting the plan.
 * Always false: team-chosen technical defaults are informational and skippable,
 * independent of `openQuestions`. Mirrors `plan_tech_defaults_blocking` in `bend/focus.bend`.
 */
export function planTechDefaultsBlocking(_hasTechDefaults: boolean, _hasOpenQuestions: boolean): boolean {
  return false;
}

/**
 * Whether a project plan's `techDefaults` disclosure starts collapsed by default:
 * collapsed in `plain` depth so non-technical users focus on outcomes first,
 * expanded in `technical` depth, and collapsed in `balanced` depth when there are items
 * so the plan stays calm and scannable.
 */
export function techDefaultsCollapsedByDefault(depth: TechDepth): boolean {
  return depth !== 'technical';
}

function clampNumber(n: number, min?: number, max?: number): number {
  let out = n;
  if (min !== undefined && out < min) out = min;
  if (max !== undefined && out > max) out = max;
  return out;
}

function defaultInputValue(c: Extract<UiComponent, { type: 'input' }>, fallbackText: string): string {
  const rawDefault = c.default !== undefined ? String(c.default) : '';
  if (c.kind === 'number') {
    const parsed = rawDefault.trim() !== '' ? Number(rawDefault) : Number.NaN;
    const base = Number.isFinite(parsed) ? parsed : 0;
    return String(clampNumber(base, c.min, c.max));
  }
  if (rawDefault !== '') return rawDefault;
  if (c.kind === 'date') return new Date().toISOString().slice(0, 10);
  if (c.kind === 'time') return '09:00';
  return fallbackText;
}

function defaultValueForComponent(c: UiComponent, fallbackText: string): UiAnswerValue | undefined {
  switch (c.type) {
    case 'choice': {
      const validSet = new Set(c.options.map((o) => o.value));
      if (c.multiple) {
        if (Array.isArray(c.default) && c.default.length > 0) {
          const validDefaults = c.default.filter((v) => validSet.has(v));
          if (validDefaults.length > 0) return validDefaults;
        }
        const recs = c.options.filter((o) => o.recommended).map((o) => o.value);
        if (recs.length > 0) return recs;
        return c.required && c.options[0] ? [c.options[0].value] : [];
      }
      if (typeof c.default === 'string' && c.default !== '' && (validSet.has(c.default) || c.allowOther)) return c.default;
      const rec = c.options.find((o) => o.recommended);
      if (rec) return rec.value;
      return c.options[0]?.value ?? (c.allowOther ? fallbackText : '');
    }
    case 'comparison': {
      if (!c.selectable || !c.id) return undefined;
      const validSet = new Set(c.options.map((o) => o.value));
      if (c.default !== undefined && c.default !== '' && validSet.has(c.default)) return c.default;
      const rec = c.options.find((o) => o.recommended);
      return rec?.value ?? c.options[0]?.value ?? '';
    }
    case 'select': {
      const validSet = new Set(c.options.map((o) => o.value));
      if (c.default !== undefined && validSet.has(c.default)) return c.default;
      return c.options[0]?.value ?? '';
    }
    case 'toggle':
      return Boolean(c.default);
    case 'slider':
      return clampNumber(c.default ?? c.min, c.min, c.max);
    case 'rank':
      return c.items.map((it) => it.value);
    case 'input': {
      if (c.default !== undefined && c.default !== '') return defaultInputValue(c, fallbackText);
      if (!c.required) return undefined;
      return defaultInputValue(c, fallbackText);
    }
    case 'actions': {
      const submits = c.buttons.filter((b) => b.behavior === 'submit');
      if (submits.length === 0) return undefined;
      const chosen = submits.find((b) => b.style === 'primary') ?? submits[0]!;
      return chosen.value ?? chosen.label;
    }
    default:
      return undefined;
  }
}

/**
 * Computes a complete, validation-safe answer map for a `relay-ui` decision card by choosing
 * every visible component's recommended or default option (preserving any explicit `state` defaults,
 * supporting `actions` submit cards, clamping numeric bounds, and populating an optional input when
 * no other interactive field yields a value).
 */
export function delegateUiValues(spec: UiSpec, fallbackText: string): Record<string, UiAnswerValue> {
  const values: Record<string, UiAnswerValue> = {};
  if (spec.state) {
    for (const [k, v] of Object.entries(spec.state)) values[k] = v;
  }
  // Iterate to a fixed point (capped at 5 passes) so multi-level `visibleWhen` chains also receive defaults.
  for (let pass = 0; pass < 5; pass++) {
    let changed = false;
    const env = resolveUiEnv(values, spec.computed);
    walkVisibleUiComponents(spec.components, env, (c) => {
      const id = c.type === 'actions' ? (c.id ?? '__action') : 'id' in c && typeof c.id === 'string' ? c.id : undefined;
      if (!id) return;
      if (values[id] !== undefined && values[id] !== '' && !(Array.isArray(values[id]) && values[id].length === 0)) return;
      const val = defaultValueForComponent(c, fallbackText);
      if (val !== undefined && val !== '' && !(Array.isArray(val) && val.length === 0)) {
        values[id] = val;
        changed = true;
      }
    });
    if (!changed) break;
  }
  // If a card's only interactive component(s) were optional inputs or optional multi-choices (so
  // `values` is still empty), fill the first visible one so `validateUiAnswer()` never rejects as empty.
  if (Object.keys(values).length === 0) {
    const env = resolveUiEnv(values, spec.computed);
    let filled = false;
    walkVisibleUiComponents(spec.components, env, (c) => {
      if (filled) return;
      if (c.type === 'input') {
        values[c.id] = defaultInputValue(c, fallbackText);
        filled = true;
      } else if (c.type === 'choice' && c.multiple) {
        values[c.id] = c.options[0] ? [c.options[0].value] : [];
        filled = true;
      }
    });
  }
  return values;
}

/** Pre-composed prompt for one-click plain-language explanation inside a private side follow-up. */
export function buildPlainExplainPrompt(lang: 'en' | 'zh-TW', kind: 'selection' | 'reply' | 'decision'): string {
  if (lang === 'zh-TW') {
    if (kind === 'selection') {
      return '請用完全不懂這項技術的人也能秒懂的白話解釋我選取的這段內容：1. 一句白話翻譯（可附一個生活類比）；2. 它對我現在要做的事有什麼實際影響；3. 我需要特別做決定或擔心什麼嗎？';
    }
    if (kind === 'decision') {
      return '我不熟這些技術細節，請用非技術白話幫我拆解你剛才問的問題：1. 你在幫我決定什麼事；2. 每個選項對我實際使用、花費或後續修改有什麼差別；3. 如果我沒有特別偏好，你最建議選哪一個、為什麼？';
    }
    return '請用完全不懂這項技術的白話幫我重講這則回覆的重點：1. 最後結果是什麼、對我有什麼直接影響；2. 裡面出現的關鍵技術名詞各代表什麼意思；3. 接下來有沒有需要我確認或決定的事？';
  }
  if (kind === 'selection') {
    return 'Explain this highlighted excerpt in plain everyday language for someone unfamiliar with the technology: 1. One-sentence plain meaning (with an everyday analogy if helpful); 2. How it practically affects what we are building; 3. Whether I need to decide or worry about anything here.';
  }
  if (kind === 'decision') {
    return 'I am not familiar with these technical details. Please break down your questions in plain non-technical language: 1. What real-world choice you are asking me to make; 2. How each option affects my everyday experience, cost, or flexibility; 3. Which option you recommend if I have no strong preference, and why.';
  }
  return 'Please explain this reply in plain everyday language for someone unfamiliar with the technology: 1. What the outcome is and how it affects me; 2. Plain meanings for any key technical terms used; 3. Whether there is anything I need to confirm or decide next.';
}

/** Pre-composed message sent when the user clicks "Let the team decide (use recommended defaults)". */
export function buildDelegateReplyMessage(lang: 'en' | 'zh-TW', kind: 'discovery' | 'ask' | 'ui', detail?: string): string {
  if (lang === 'zh-TW') {
    if (kind === 'discovery') {
      return '技術架構與實作細節我不熟，這部分請直接採用你認為最簡單、穩妥且容易維護的建議預設方案即可；如果有會影響我實際使用體驗、範圍或花費的項目，再用白話告訴我，沒有的話就可以整理結論讓我定案並規劃任務。';
    }
    if (kind === 'ui') {
      return detail
        ? `技術細節我交給團隊決定，請直接採用建議做法（${detail}），並用白話說明這樣選擇對我的使用體驗代表什麼。`
        : '技術細節我交給團隊決定，請直接採用你們建議的做法繼續進行，並用白話說明這樣選擇代表什麼。';
    }
    return '這些技術細節我不熟，請交給團隊直接採用最簡單、穩妥的建議做法繼續進行，並在結果中用一句白話告訴我這樣做對我有什麼影響即可。';
  }
  if (kind === 'discovery') {
    return 'I am not familiar with the technical architecture or implementation details — please pick the simplest, safest, easiest-to-maintain defaults you recommend. Only ask me in plain language about things that affect my actual user experience, scope, or cost; otherwise summarize what we agreed on so I can finalize and plan tasks.';
  }
  if (kind === 'ui') {
    return detail
      ? `I'll leave the technical details to the team — please go with the recommended defaults (${detail}) and explain in plain language what this means for my experience.`
      : "I'll leave the technical details to the team — please go with your recommended defaults and explain in plain language what this means for my experience.";
  }
  return "I'm not familiar with these technical details — please go ahead with the simplest, safest recommended defaults and briefly explain in plain language what that means for me.";
}

/** Pre-composed read-only Ask-the-Project question for explaining an open question on a proposed project plan. */
export function buildPlanQuestionExplainPrompt(lang: 'en' | 'zh-TW', question: string): string {
  const q = question.trim();
  if (lang === 'zh-TW') {
    return `規劃草案裡有一個待釐清問題：「${q}」。我不熟相關技術細節，請用白話幫我解釋：1. 這個問題實際上在決定什麼；2. 不同選擇對我之後使用、成本或維護有什麼差別；3. 如果交給團隊決定，你最建議採用哪個做法？`;
  }
  return `The draft plan lists this open question: "${q}". I'm not familiar with the technical details — please explain in plain language: 1. What this question is actually deciding; 2. How the options differ for my everyday use, cost, or maintenance; 3. Which option you recommend if I leave it to the team.`;
}
