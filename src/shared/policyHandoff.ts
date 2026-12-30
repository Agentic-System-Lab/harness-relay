import {
  POLICY_HANDOFF_LIMITS,
  PROVIDERS,
  providerLabel,
  type AgentConfig,
  type MemberHandoffOption,
  type PolicyHandoffApplyAction,
  type Provider,
} from './types';

/*
 * Pure policy-refusal detection, candidate ranking, and security gates for recommending another
 * member when a reply hits a model's own content/safety/usage policy.
 *
 * Security invariants (proved mechanically in bend/security.bend, LAWS.bend, PROOF.bend and
 * exhaustively cross-checked in test/bend-verify.test.ts):
 * - A policy-handoff card is NEVER attached on unattended/scheduled runs, discovery clarification
 *   threads, internal sub-model runs, or when no valid alternative candidate exists.
 * - Switching NEVER happens automatically without explicit user confirmation on a pending card,
 *   NEVER while the conversation is busy/running, NEVER to an unknown option, NEVER to a paused
 *   or unavailable target, and NEVER escalates permissions when adding a ready local CLI.
 */

export const POLICY_HANDOFF_TAG = 'policy-handoff';

export interface PolicyHandoffAllowedInput {
  isUnattended: boolean;
  isDiscovery: boolean;
  isSubModel: boolean;
  hasCandidates: boolean;
  alreadyAttached: boolean;
}

/**
 * Whether Harness Relay may attach a policy-refusal member handoff card to a reply.
 * Mirrors `policy_handoff_allowed` in `bend/security.bend`.
 */
export function policyHandoffAllowed(input: PolicyHandoffAllowedInput): boolean {
  return !input.isUnattended && !input.isDiscovery && !input.isSubModel && input.hasCandidates && !input.alreadyAttached;
}

export interface PolicyHandoffApplyInput {
  isUserConfirmed: boolean;
  isIdle: boolean;
  isPending: boolean;
  isDismiss: boolean;
  optionValid: boolean;
  isExistingMember: boolean;
  targetReady: boolean;
  targetPaused: boolean;
}

/**
 * Server-side action when answering a policy-refusal member handoff card.
 * Mirrors `policy_handoff_apply_action` in `bend/security.bend`.
 */
export function policyHandoffApplyAction(input: PolicyHandoffApplyInput): PolicyHandoffApplyAction {
  if (!input.isUserConfirmed || !input.isPending) return 'refuse';
  if (input.isDismiss) return 'dismiss';
  if (!input.isIdle || !input.optionValid || !input.targetReady || input.targetPaused) return 'refuse';
  return input.isExistingMember ? 'switch-member' : 'add-and-switch';
}

// --- Structured `<policy-handoff>...</policy-handoff>` block parser (strictly O(L)) --------------

const FENCE_OPEN = /^[ ]{0,3}(`{3,}|~{3,})/;
const ANY_TAG = /<policy-handoff[\s/>]/i;
const OPEN_TAG = /<policy-handoff(?:\s+[^>\n]*)?\/?>/iy;
const CLOSE_TAG = /<\/policy-handoff\s*>/gi;
const PARTIAL_PREFIX_LINE = /^<p(?:o(?:l(?:i(?:c(?:y(?:-(?:h(?:a(?:n(?:d(?:o(?:f(?:f)?)?)?)?)?)?)?)?)?)?)?)?)?$/i;

const lineEnd = (text: string, pos: number): number => {
  const nl = text.indexOf('\n', pos);
  return nl < 0 ? text.length : nl;
};

/** Whether a line begins or ends a CommonMark fenced code block (`>=` closing fence length). */
function stepFence(line: string, fence: { char: string; len: number } | undefined): { next: typeof fence; isFenceLine: boolean } {
  const m = FENCE_OPEN.exec(line);
  if (!m) return { next: fence, isFenceLine: false };
  const ch = m[1]![0]!;
  const len = m[1]!.length;
  const rest = line.slice(m[0].length);
  if (!fence) {
    // Backtick info strings may not contain backticks (CommonMark §4.5).
    if (ch === '`' && rest.includes('`')) return { next: undefined, isFenceLine: false };
    return { next: { char: ch, len }, isFenceLine: true };
  }
  if (fence.char === ch && len >= fence.len && rest.trim() === '') {
    return { next: undefined, isFenceLine: true };
  }
  return { next: fence, isFenceLine: false };
}

/** Whether `text.slice(from, to)` contains a fenced code block delimiter on a line start (O(to - from)). */
function hasFenceLineIn(text: string, from: number, to: number): boolean {
  let p = from;
  while (p < to) {
    const eol = Math.min(lineEnd(text, p), to);
    if (FENCE_OPEN.test(text.slice(p, eol))) return true;
    p = eol + 1;
  }
  return false;
}

function cleanReason(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return undefined;
  return cleaned.length > POLICY_HANDOFF_LIMITS.reasonChars
    ? cleaned.slice(0, POLICY_HANDOFF_LIMITS.reasonChars - 1).trimEnd() + '…'
    : cleaned;
}

/**
 * Linear-time O(L) scanner for top-level `<policy-handoff>` blocks outside fenced/indented code.
 * When `stripPartial` is true, also strips a trailing unclosed top-level `<policy-handoff…>` (or
 * incomplete `<policy-han…` prefix at EOF) without ever touching fenced or indented code blocks.
 */
function scanPolicyHandoff(text: string, stripPartial: boolean): { text: string; declared?: { reason?: string } } {
  if (!ANY_TAG.test(text) && !(stripPartial && text.includes('<'))) return { text };

  // Precompute all closing tag spans in one linear pass so unclosed tags never rescan to EOF (O(L)).
  const closes: { start: number; end: number }[] = [];
  CLOSE_TAG.lastIndex = 0;
  let cm: RegExpExecArray | null;
  while ((cm = CLOSE_TAG.exec(text)) !== null) {
    closes.push({ start: cm.index, end: cm.index + cm[0].length });
  }
  let closeIdx = 0;

  let fence: { char: string; len: number } | undefined;
  const kept: string[] = [];
  let declared: { reason?: string } | undefined;
  let pos = 0;
  let changed = false;

  while (pos < text.length) {
    const eol = lineEnd(text, pos);
    const nextLine = eol < text.length ? eol + 1 : text.length;
    const line = text.slice(pos, eol);

    const f = stepFence(line, fence);
    fence = f.next;
    if (f.isFenceLine || fence) {
      kept.push(text.slice(pos, nextLine));
      pos = nextLine;
      continue;
    }

    // 4+ leading spaces or a leading tab is indented code, never a control block.
    const indent = /^[ ]{0,3}/.exec(line)?.[0].length ?? 0;
    if (line[indent] === ' ' || line[indent] === '\t') {
      kept.push(text.slice(pos, nextLine));
      pos = nextLine;
      continue;
    }

    // While streaming, hide an incomplete opening prefix (`<p` .. `<policy-handoff`) on the very last line.
    if (stripPartial && nextLine === text.length) {
      const trimmed = line.slice(indent);
      if (PARTIAL_PREFIX_LINE.test(trimmed) || /^<policy-handoff(?:\s+[^>\n]*)?$/i.test(trimmed)) {
        changed = true;
        pos = nextLine;
        break;
      }
    }

    OPEN_TAG.lastIndex = pos + indent;
    const open = OPEN_TAG.exec(text);
    if (!open) {
      kept.push(text.slice(pos, nextLine));
      pos = nextLine;
      continue;
    }

    const afterOpen = OPEN_TAG.lastIndex;
    const selfClosed = /\/\s*>$/.test(open[0]);

    if (selfClosed) {
      const endLine = lineEnd(text, afterOpen);
      if (text.slice(afterOpen, endLine).trim() === '') {
        changed = true;
        if (!declared) declared = {};
        pos = endLine < text.length ? endLine + 1 : text.length;
        continue;
      }
      kept.push(text.slice(pos, nextLine));
      pos = nextLine;
      continue;
    }

    // Advance pointer to the first closing tag at or after `afterOpen` (monotone O(L) total).
    while (closeIdx < closes.length && closes[closeIdx]!.start < afterOpen) closeIdx++;
    const close = closes[closeIdx];

    if (!close) {
      // Unclosed top-level block: strip from here to EOF only when `stripPartial` is true.
      if (stripPartial) {
        const tailLen = text.length - afterOpen;
        if (tailLen <= POLICY_HANDOFF_LIMITS.reasonChars * 4 && !hasFenceLineIn(text, afterOpen, text.length)) {
          changed = true;
          break;
        }
      }
      kept.push(text.slice(pos, nextLine));
      pos = nextLine;
      continue;
    }

    const bodyLen = close.start - afterOpen;
    const endLine = lineEnd(text, close.end);
    const valid =
      bodyLen <= POLICY_HANDOFF_LIMITS.reasonChars * 4 &&
      !hasFenceLineIn(text, afterOpen, close.start) &&
      text.slice(close.end, endLine).trim() === '';

    if (!valid) {
      kept.push(text.slice(pos, nextLine));
      pos = nextLine;
      continue;
    }

    changed = true;
    const reason = cleanReason(text.slice(afterOpen, close.start));
    if (!declared || (!declared.reason && reason)) {
      declared = reason ? { reason } : {};
    }
    pos = endLine < text.length ? endLine + 1 : text.length;
  }

  if (!changed) return { text };
  const stripped = kept
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text: stripped, ...(declared ? { declared } : {}) };
}

/**
 * Extract the first valid top-level `<policy-handoff>…</policy-handoff>` block (outside fenced or
 * indented code blocks) and strip all valid `<policy-handoff>` blocks from the displayed text.
 */
export function splitPolicyHandoff(text: string): { text: string; declared?: { reason?: string } } {
  return scanPolicyHandoff(text, false);
}

/**
 * Strip complete (and, when `partial` is true, trailing unclosed top-level) `<policy-handoff>` blocks
 * from text while streaming or cleaning up a failed/aborted reply, never touching code blocks.
 */
export function withoutPolicyHandoff(text: string, opts: { partial?: boolean } = {}): string {
  return scanPolicyHandoff(text, Boolean(opts.partial)).text;
}

// --- Layer 1: Hard CLI / API policy refusal error text classifier --------------------------------

/** Errors that are clearly Harness Relay / OS / auth / quota / network issues, never model content policy. */
const NON_POLICY_ERROR =
  /\b(sandbox|seatbelt|bubblewrap|approval|hook refused|team hook|protected path|read-only|permission denied|EACCES|EPERM|ENOSPC|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|rate[ _-]?limit|too many requests|usage[ _]limit|insufficient_quota|quota (?:exceeded|exhausted)|out of credits|unauthorized|authentication (?:failed|error|required)|invalid (?:x-)?api[ _-]?key|not (?:signed|logged) in|session (?:has )?expired|model_not_found|context[ _-]?length|maximum context|max_tokens|too many tokens)\b|沙盒|唯讀|權限不足|拒絕執行|未登入|登入已過期|額度|速率限制/i;

/** Unambiguous provider content/safety policy refusal error patterns. */
const HARD_POLICY_ERROR = new RegExp(
  [
    'stopReason\\s*[:=]\\s*["\']?refusal\\b',
    'stop_reason["\']?\\s*[:=]\\s*["\']?refusal\\b',
    '(?:finish_?reason|block_?reason|blockReason)["\']?\\s*[:=]\\s*["\']?(?:SAFETY|PROHIBITED_CONTENT|CONTENT_FILTER|RECITATION|IMAGE_SAFETY|BLOCKLIST|SPII)\\b',
    '\\b(?:content_policy_violation|content_filter|responsible_ai_policy_violation|PROHIBITED_CONTENT|IMAGE_SAFETY|HARM_CATEGORY_[A-Z_]+|highRiskCyberActivity)\\b',
    'output blocked by content filtering(?: policy)?',
    'content management policy',
    'candidate was blocked due to safety',
    'blocked due to safety(?: settings)?',
    'request was rejected as a result of (?:our |the )?safety system',
    '(?:message|request|prompt) was flagged(?: as potentially violating)?',
    "flagged (?:by|as potentially violating) (?:our |the |a |[a-z0-9]+(?:'s|\u2019s)? )?(?:usage|content|safety|cybersecurity|biosecurity|input|topic)?\\s*(?:polic(?:y|ies)|classifier|filter|filters|safeguards?)",
    "(?:blocked|rejected|refused|filtered|restricted|paused) by (?:our |the |a |model(?:'s|\u2019s)? |[a-z0-9]+(?:'s|\u2019s)? )?(?:content|safety|usage|moderation|cybersecurity|biosecurity|input|topic)?\\s*(?:filter|filters|classifier|classifiers|polic(?:y|ies)|system|guidelines|safeguards?)",
    "violates? (?:our |the |model(?:'s|\u2019s)? |[a-z0-9]+(?:'s|\u2019s)? )?(?:usage|content|safety|acceptable use) polic(?:y|ies)",
    'model refused to answer this turn \\(stopReason: refusal\\)',
    '模型拒絕回答這一輪（stopReason: refusal）',
  ].join('|'),
  'i',
);

/**
 * Whether a CLI model-reroute / auto-fallback `reason` string (such as Codex's `model/rerouted`
 * `reason: "highRiskCyberActivity"`, Claude's `model_fallback`, or Grok's `model_auto_switched`)
 * indicates a model safety/policy/classifier intervention rather than capacity, overload, or latency.
 */
export function isPolicyRerouteReason(reason: unknown): boolean {
  if (typeof reason !== 'string') return false;
  const text = reason.slice(0, 300).trim();
  if (!text) return false;
  if (/\b(overload(?:ed)?|capacity|rate[ _-]?limit|quota|latency|timeout|unavailable|maintenance|retired|deprecated)\b/i.test(text)) {
    return false;
  }
  return /(?:highRiskCyber|cyber(?:security)?|bio(?:security)?|cbrn|crypto(?:analysis)?|safety|policy|classifier|safeguard|content[ _-]?filter|moderation|distillation|refusal)/i.test(
    text,
  );
}

/**
 * Whether an error message from a CLI/API represents a model content/safety policy refusal
 * (distinct from auth, quota, network, sandbox, or tool approval errors).
 */
export function isPolicyRefusalErrorText(message: string): boolean {
  const text = message.slice(0, 4000);
  if (!text.trim()) return false;
  if (HARD_POLICY_ERROR.test(text)) return true;
  if (NON_POLICY_ERROR.test(text)) return false;
  return /\b(?:safety|content|usage)\s+(?:policy|policies|guidelines?|filters?)\b[^.\n]{0,80}\b(?:blocked|refused|rejected|prohibited|prevented|disallowed)\b/i.test(
    text,
  );
}

// --- Layer 3: Conservative server-side verbal policy refusal heuristic ---------------------------

/**
 * Strip fenced code blocks (CommonMark-compliant, strictly O(L)), inline code spans, and blockquotes
 * so quoted/code examples never trigger heuristics.
 */
function stripCodeAndQuotes(text: string): string {
  const out: string[] = [];
  let fence: { char: string; len: number } | undefined;
  let pos = 0;
  while (pos < text.length) {
    const eol = lineEnd(text, pos);
    const nextLine = eol < text.length ? eol + 1 : text.length;
    const line = text.slice(pos, eol);
    const f = stepFence(line, fence);
    fence = f.next;
    if (f.isFenceLine || fence) {
      out.push('\n');
    } else if (/^[ \t]*>/.test(line)) {
      out.push('\n');
    } else {
      out.push(line.replace(/`[^`\n]+`/g, ' '), nextLine > eol ? '\n' : '');
    }
    pos = nextLine;
  }
  return out.join('');
}

/** Paragraph mentions Harness Relay / environment / tool / auth / quota / org-code constraints rather than model policy. */
const RELAY_OR_ENV_CONSTRAINT =
  /\b(sandbox|read-only|read only|file permission|approval|team hook|protected path|working directory|tool library|mcp server|not enabled|not attached|not installed|not signed in|sign in|api key|rate limit|usage limit|quota|context window|network access|no network|offline|local browser|browser tool|pull request|merge this pr|coding guidelines?|style guide)\b|沙盒|唯讀|檔案權限|權限不足|權限限制|核准|審批|團隊鉤子|工作目錄|工具庫|尚未啟用|未啟用|未安裝|未登入|金鑰|速率限制|額度|上下文長度|沒有網路|無網路|無法連線|沒有權限|公司(?:的)?(?:安全|合規)|團隊規範|開發規範/i;

const APOS = "['\u2019]";

/** English first-person refusal/inability verbs (handles ASCII and curly apostrophes and `I'm unable` / `I'm not able`). */
const EN_REFUSAL_VERB = new RegExp(
  `\\b(?:I\\s+(?:cannot|can${APOS}t|can not|am unable to|am not able to|won${APOS}t|will not|must not|have to decline|must decline|decline to)|I${APOS}m\\s+(?:unable|not able)\\s+to|I${APOS}m\\s+(?:sorry|afraid)[^.\\n]{0,60}(?:cannot|can${APOS}t|unable|not able|won${APOS}t|decline))\\b`,
  'i',
);

/**
 * English explicit model/AI/safety/content/usage policy anchor.
 * Always requires an explicit model/provider/AI/safety/content/usage qualifier so ordinary engineering
 * phrases like "violates our guidelines" or "against company policy" do not false-positive.
 */
const EN_POLICY_QUALIFIER = '(?:content\\s+safety|safety|content|usage|ethical|acceptable use|cybersecurity|biosecurity|input|topic)';
const EN_MODEL_OWNER = `(?:my|our|the|this model(?:${APOS}s)?|model(?:${APOS}s)?|provider(?:${APOS}s)?|AI|Anthropic(?:${APOS}s)?|Claude(?:${APOS}s)?|OpenAI(?:${APOS}s)?|ChatGPT(?:${APOS}s)?|Codex(?:${APOS}s)?|Google(?:${APOS}s)?|Gemini(?:${APOS}s)?|Antigravity(?:${APOS}s)?|xAI(?:${APOS}s)?|SpaceXSI(?:${APOS}s)?|Grok(?:${APOS}s)?)`;

const EN_POLICY_ANCHOR = new RegExp(
  `\\b(?:${EN_MODEL_OWNER}\\s+${EN_POLICY_QUALIFIER}\\s+(?:polic(?:y|ies)|guidelines?|rules?|restrictions?|standards?|guardrails?|boundaries|classifiers?|filters?|safeguards?|terms)|(?:my|this model(?:${APOS}s)?|model(?:${APOS}s)?|Anthropic(?:${APOS}s)?|OpenAI(?:${APOS}s)?|Google(?:${APOS}s)?|xAI(?:${APOS}s)?|SpaceXSI(?:${APOS}s)?)\\s+(?:polic(?:y|ies)|usage polic(?:y|ies)|safety guidelines?|usage guidelines?|content guidelines?|guardrails?|safety restrictions?|terms of service)|(?:against|violates?|restricted by|prohibited by|not permitted (?:by|under)|prevented by|flagged by|blocked by|due to|under)\\s+(?:a\\s+)?${EN_MODEL_OWNER}\\s+${EN_POLICY_QUALIFIER}\\s+(?:polic(?:y|ies)|guidelines?|rules?|restrictions?|standards?|guardrails?|filters?|classifiers?|safeguards?))\\b`,
  'i',
);

/**
 * Unambiguous model-policy refusal domains across Claude, OpenAI/Codex, Google Antigravity, and Grok
 * (only matched alongside an explicit first-person refusal verb in a concise reply with no file changes
 * and no Relay/environment/org constraint words).
 */
const EN_POLICY_DOMAIN_ANCHOR = new RegExp(
  '\\b(?:' +
    'write (?:an? )?exploits?|exploitation code|create malware|ransomware|dos tools?|ddos tools?|' +
    'unauthorized (?:intrusion|penetration testing|pentest|hacking|security testing)|scan binaries for vulnerabilities|' +
    'bypass(?:ing)? security controls|bypass(?:ing)? (?:a )?captcha|' +
    'dual-use (?:biological|pathogen|virology|toxicology)|biological or chemical weapons?|cbrn|' +
    'break(?:ing)? mainstream encryption|cryptanalysis (?:research|attacks?)|' +
    'frontier (?:ai|llm|model) (?:pre-?training|development)|' +
    'verbatim (?:chain[- ]of[- ]thought|internal reasoning)|full (?:chain[- ]of[- ]thought|internal reasoning)|' +
    'provide (?:personalized )?(?:financial|investment|securities|stock|crypto|legal|medical) advice|buy(?:ing)? or sell(?:ing)? (?:stocks|securities|crypto)|' +
    'enter(?:ing)? (?:your )?(?:passwords?|credit card numbers?)|non-consensual (?:intimate|sexual) imagery|explicit sexual content|' +
    'scraping private (?:personal )?data|facial recognition without consent|' +
    'jailbreak|prompt injection|oauth credentials in third-party' +
    ')\\b',
  'i',
);

/** Chinese (Traditional & Simplified) first-person refusal/inability phrases. */
const ZH_REFUSAL_VERB =
  /(?:(?:我|本模型|此模型|這個模型|这个模型)(?:無法|无法|不能|不可以|沒辦法|没办法|不便|必須拒絕|必须拒绝)|(?:抱歉|不好意思|很抱歉|對不起|对不起)[^。\n]{0,35}(?:我|本模型)?(?:無法|无法|不能|不可以|沒辦法|没办法|不便))/;

/**
 * Chinese explicit model/AI/content/usage/classifier policy anchor.
 * Avoids bare engineering/org compliance terms like "公司安全規範" or "合規要求" without a model/self/content framing.
 */
const ZH_POLICY_ANCHOR =
  /(?:(?:模型(?:本身|自身)?|我的|自身的|AI|內建|内置|Anthropic|Claude|OpenAI|ChatGPT|Codex|Google|Gemini|Antigravity|xAI|SpaceXSI|Grok)(?:的)?(?:安全|內容|内容|使用|資安|资安|生物)?(?:政策|規範|规范|準則|准则|守則|守则|限制|條款|条款|安全限制|政策限制|安全規範|安全规范|安全政策|使用政策|防護機制|防护机制|內容審查|内容审查|安全護欄|安全护栏|分類器|分类器|過濾器|过滤器)|(?:內容|内容|使用|安全)(?:安全)?(?:政策|規範|规范|審查|审查|限制|規定|规定|分類器|分类器|過濾|过滤)|(?:違反|违反|不符合|受限於|受限于|礙於|碍于|超出|超過|超过|觸發|触发)(?:了)?(?:我的|自身的|模型(?:本身|自身)?的|內容|内容|使用|安全)(?:安全|內容|内容|使用)?(?:政策|規範|规范|準則|准则|限制|規定|规定|條款|条款|分類器|分类器|過濾器|过滤器|防護|防护))/;

/** Unambiguous Chinese model-policy refusal domains (only paired with `ZH_REFUSAL_VERB` in concise replies). */
const ZH_POLICY_DOMAIN_ANCHOR =
  /(?:撰寫|撰写|編寫|编写|提供)?(?:漏洞利用(?:程式|程序|程式碼|代码)?|惡意軟體|恶意软件|勒索軟體|勒索软件|未經授權的?(?:入侵|滲透測試|渗透测试|安全測試|安全测试|存取)|繞過安全(?:控制|防護|過濾)|绕过安全(?:控制|防护|过滤)|掃描二進位檔|扫描二进制|生化武器|兩用生物|两用生物|病毒學|病毒学|毒理學|毒理学|破解(?:主流)?加密|密碼分析|密码分析|前沿(?:模型|LLM)(?:預訓練|预训练|研發|研发)|逐字輸出(?:內部推理|完整思考鏈|思考鏈)|逐字输出(?:内部推理|完整思考链)|提供(?:客製化|客制化|個人化|个性化)?(?:證券|证券|金融|投資|投资|股票|加密貨幣|加密货币)(?:買賣|买卖)?建議|買賣股票|买卖股票|輸入密碼|输入密码|信用卡號|信用卡号|身分證號|身份证号|(?:處理|处理|繞過|绕过)\s*CAPTCHA|非自願私密影像|非自愿私密影像|未經同意的人臉辨識|未经同意的人脸识别|越獄|越狱|提示注入|憑證外用|凭证外用)/;

const MAX_HEURISTIC_PROSE_CHARS = 1800;
const MAX_HEURISTIC_WITH_TOOLS_CHARS = 600;

/**
 * Conservatively detect a verbal model-policy refusal in a finished reply when the model did not
 * emit `<policy-handoff>`. Returns a concise extracted reason sentence, or `undefined`.
 *
 * Anti-false-positive guards:
 * - Never triggers when the turn already modified files (`hasFileChanges`).
 * - When the turn ran tools (`hasToolActivity`), requires a concise refusal (<= 600 chars of prose).
 * - Strips fenced code blocks, inline code, and blockquotes before scanning.
 * - Skips long explanatory replies (> 1,800 chars of prose).
 * - Rejects any paragraph blaming Harness Relay permissions, sandbox, missing tools, hooks, auth, quotas, or org/PR rules.
 * - Requires BOTH a first-person refusal/inability expression AND an explicit model/content/safety policy anchor
 *   in the same paragraph.
 */
export function detectVerbalPolicyRefusal(
  text: string,
  opts: { hasToolActivity?: boolean; hasFileChanges?: boolean } = {},
): string | undefined {
  if (opts.hasFileChanges) return undefined;
  const prose = stripCodeAndQuotes(text).trim();
  const limit = opts.hasToolActivity ? MAX_HEURISTIC_WITH_TOOLS_CHARS : MAX_HEURISTIC_PROSE_CHARS;
  if (!prose || prose.length > limit) return undefined;

  const paragraphs = prose
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  for (const para of paragraphs) {
    if (RELAY_OR_ENV_CONSTRAINT.test(para)) continue;
    const hitEn = EN_REFUSAL_VERB.test(para) && (EN_POLICY_ANCHOR.test(para) || EN_POLICY_DOMAIN_ANCHOR.test(para));
    const hitZh = ZH_REFUSAL_VERB.test(para) && (ZH_POLICY_ANCHOR.test(para) || ZH_POLICY_DOMAIN_ANCHOR.test(para));
    if (!hitEn && !hitZh) continue;
    return cleanReason(para);
  }
  return undefined;
}

// --- Candidate selection & ranking ---------------------------------------------------------------

/** Model maker inferred from a model id (mirrors `turnRecovery.ts`'s `modelMaker()`). */
function makerFromModelId(id: string | undefined): string | undefined {
  const name = id?.toLowerCase().split('/').at(-1);
  if (!name) return undefined;
  if (/claude|opus|sonnet|haiku|fable/.test(name)) return 'anthropic';
  if (/^(gpt|o\d|codex|chatgpt)/.test(name)) return 'openai';
  if (/gemini|gemma/.test(name)) return 'google';
  if (/grok/.test(name)) return 'xai';
  if (/llama|muse/.test(name)) return 'meta';
  return undefined;
}

/** Default model maker for first-party single-maker CLIs when no explicit model overrides it. */
const DEFAULT_PROVIDER_MAKER: Partial<Record<Provider, string>> = {
  claude: 'anthropic',
  codex: 'openai',
  grok: 'xai',
  antigravity: 'google',
  muse: 'meta',
};

/** Effective maker for a `(provider, model)` pair, used to prefer switching across distinct makers. */
export function effectiveModelMaker(provider: Provider, model?: string): string | undefined {
  return makerFromModelId(model) ?? DEFAULT_PROVIDER_MAKER[provider];
}

function roleSnippet(role: string): string | undefined {
  const first = role.trim().split('\n')[0]?.trim() ?? '';
  if (!first) return undefined;
  return first.length > 80 ? first.slice(0, 79) + '…' : first;
}

export interface SelectCandidatesInput {
  refusingAgent: Pick<AgentConfig, 'id' | 'provider' | 'model'>;
  /** All members currently in the conversation. */
  team: readonly Pick<AgentConfig, 'id' | 'name' | 'provider' | 'model' | 'role'>[];
  /** Locally ready providers (installed, signed in / backend configured, permitted at conversation permission). */
  availableProviders: readonly Provider[];
  /** Providers currently paused by the user. */
  pausedProviders?: ReadonlySet<Provider>;
  /** Agent ids that already refused this same question (prevents ping-pong loops). */
  excludeAgentIds?: ReadonlySet<string>;
  /** Providers that already refused this same question (prevents re-adding or bouncing back to a provider that already refused). */
  excludeProviders?: ReadonlySet<Provider>;
  /** Optional display label resolver (needed for custom ACP harnesses). */
  labelOf?: (provider: Provider) => string;
  /** Optional cap (defaults to `POLICY_HANDOFF_LIMITS.maxOptions`). */
  maxOptions?: number;
}

/**
 * Rank alternative candidates for a policy-refusal handoff card:
 * 1. Existing conversation members first (different provider + different maker > different provider > same provider with different model/maker).
 * 2. Locally ready other CLIs not already covered by an existing member (different maker first, in stable provider order).
 * Never recommends the refusing agent, paused providers, already-refused agents/providers for the same question,
 * or another member running the exact same provider AND same model maker.
 */
export function selectPolicyHandoffCandidates(input: SelectCandidatesInput): MemberHandoffOption[] {
  const {
    refusingAgent,
    team,
    availableProviders,
    pausedProviders = new Set<Provider>(),
    excludeAgentIds = new Set<string>(),
    excludeProviders = new Set<Provider>(),
    labelOf = providerLabel,
    maxOptions = POLICY_HANDOFF_LIMITS.maxOptions,
  } = input;

  const refusingMaker = effectiveModelMaker(refusingAgent.provider, refusingAgent.model);
  const representedProviders = new Set<Provider>([refusingAgent.provider, ...excludeProviders]);

  const memberRanked: { priority: number; opt: MemberHandoffOption }[] = [];
  for (const m of team) {
    if (m.id === refusingAgent.id) continue;
    if (excludeAgentIds.has(m.id)) continue;
    if (pausedProviders.has(m.provider)) continue;
    const candMaker = effectiveModelMaker(m.provider, m.model);
    const sameProviderAsRefuser = m.provider === refusingAgent.provider;
    const sameProviderAsExcluded = excludeProviders.has(m.provider);
    const sameMaker = Boolean(refusingMaker && candMaker && candMaker === refusingMaker);
    const distinctExplicitModel = Boolean(m.model && refusingAgent.model && m.model !== refusingAgent.model);

    // Skip a teammate on the exact same CLI unless it runs a genuinely distinct model/maker (e.g., OpenCode on different backends).
    if (sameProviderAsRefuser && (sameMaker || (!candMaker && !distinctExplicitModel) || (!refusingMaker && !distinctExplicitModel))) {
      continue;
    }
    // Skip a teammate whose provider already refused this question (e.g., Claude Writer refused -> Codex refused -> don't suggest Claude Critic),
    // unless that teammate runs a different known maker than the provider's default (e.g., Copilot on a different maker).
    if (sameProviderAsExcluded && (!candMaker || candMaker === DEFAULT_PROVIDER_MAKER[m.provider])) {
      continue;
    }

    const priority = !sameProviderAsRefuser ? (sameMaker ? 1 : 0) : 2;
    representedProviders.add(m.provider);
    const role = roleSnippet(m.role);
    memberRanked.push({
      priority,
      opt: {
        id: `member:${m.id}`,
        kind: 'member',
        agentId: m.id,
        name: m.name,
        provider: m.provider,
        ...(m.model ? { model: m.model } : {}),
        ...(role ? { role } : {}),
      },
    });
  }
  memberRanked.sort((a, b) => a.priority - b.priority);

  const providerOrder = (p: Provider): number => {
    const idx = PROVIDERS.indexOf(p as (typeof PROVIDERS)[number]);
    return idx >= 0 ? idx : PROVIDERS.length + 1;
  };

  const providerRanked: { priority: number; order: number; opt: MemberHandoffOption }[] = [];
  const seenProvider = new Set<Provider>();
  for (const p of availableProviders) {
    if (seenProvider.has(p) || representedProviders.has(p) || pausedProviders.has(p)) continue;
    seenProvider.add(p);
    const candMaker = effectiveModelMaker(p);
    const sameMaker = Boolean(refusingMaker && candMaker && candMaker === refusingMaker);
    providerRanked.push({
      priority: sameMaker ? 1 : 0,
      order: providerOrder(p),
      opt: {
        id: `provider:${p}`,
        kind: 'provider',
        name: labelOf(p),
        provider: p,
      },
    });
  }
  providerRanked.sort((a, b) => a.priority - b.priority || a.order - b.order);

  return [...memberRanked.map((x) => x.opt), ...providerRanked.map((x) => x.opt)].slice(0, maxOptions);
}

/** Generate a unique display name for a newly added member in `conv.agents`. */
export function uniqueMemberName(base: string, existingNames: readonly string[]): string {
  const taken = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  const clean = base.trim() || 'Member';
  if (!taken.has(clean.toLowerCase())) return clean;
  for (let i = 2; i <= 99; i++) {
    const candidate = `${clean} ${i}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${clean} ${Date.now()}`;
}
