/**
 * Pure formatting helpers for `ProjectBriefDialog`'s non-Markdown-friendly editor toolbar.
 * Lets users apply headings, bold emphasis, bullet lists, and numbered lists without knowing
 * Markdown syntax, returning the updated text and next caret/selection range.
 */

export type BriefFormatKind = 'heading' | 'bold' | 'bullet' | 'numbered';

export type BriefSaveAction = 'none' | 'plan' | 'adjust';

/**
 * Decides what follow-up action runs after saving a clarified goal and brief in `ProjectBriefDialog`
 * (mirrors `brief_save_action` in `bend/projects.bend`):
 * - When the user unticks the follow-up checkbox or has not answered the lead member's questions yet:
 *   `'none'` (never triggers initial planning or adjustment review).
 * - When the project has no execution tasks yet: `'plan'` (plan initial tasks for user review).
 * - When the project already has execution tasks: `'adjust'` (review & suggest adjustments for existing tasks).
 */
export function briefSaveAction(hasExecutionTasks: boolean, runFollowUp: boolean, userAnsweredLead = true): BriefSaveAction {
  if (!runFollowUp || !userAnsweredLead) return 'none';
  return hasExecutionTasks ? 'adjust' : 'plan';
}

export interface BriefFormatResult {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

/** Applies a document formatting action to `text` at `[start, end]`, using `placeholder` when nothing is selected. */
export function applyBriefFormat(text: string, start: number, end: number, kind: BriefFormatKind, placeholder: string): BriefFormatResult {
  const from = Math.max(0, Math.min(start, text.length));
  const to = Math.max(from, Math.min(end, text.length));

  if (kind === 'bold') {
    const selected = text.slice(from, to);
    if (selected) {
      // Toggle off when the selection itself or its immediate surroundings are already `**...**`.
      if (selected.startsWith('**') && selected.endsWith('**') && selected.length >= 4) {
        const inner = selected.slice(2, -2);
        return {
          text: text.slice(0, from) + inner + text.slice(to),
          selectionStart: from,
          selectionEnd: from + inner.length,
        };
      }
      if (text.slice(Math.max(0, from - 2), from) === '**' && text.slice(to, to + 2) === '**') {
        return {
          text: text.slice(0, from - 2) + selected + text.slice(to + 2),
          selectionStart: from - 2,
          selectionEnd: from - 2 + selected.length,
        };
      }
      const wrapped = `**${selected}**`;
      return {
        text: text.slice(0, from) + wrapped + text.slice(to),
        selectionStart: from + 2,
        selectionEnd: from + 2 + selected.length,
      };
    }
    const inserted = `**${placeholder}**`;
    return {
      text: text.slice(0, from) + inserted + text.slice(to),
      selectionStart: from + 2,
      selectionEnd: from + 2 + placeholder.length,
    };
  }

  // Line-based actions (`heading`, `bullet`, `numbered`) operate on the full lines covered by `[from, to]`.
  const lineStart = from === 0 ? 0 : text.lastIndexOf('\n', from - 1) + 1;
  const nextNl = text.indexOf('\n', to);
  const lineEnd = nextNl === -1 ? text.length : nextNl;
  const block = text.slice(lineStart, lineEnd);
  const lines = block.split('\n');

  if (kind === 'heading') {
    if (lines.length === 1 && !block.trim()) {
      const inserted = `## ${placeholder}`;
      return {
        text: text.slice(0, lineStart) + inserted + text.slice(lineEnd),
        selectionStart: lineStart + 3,
        selectionEnd: lineStart + inserted.length,
      };
    }
    const nonEmpty = lines.filter((l) => l.trim().length > 0);
    const allHeadings = nonEmpty.length > 0 && nonEmpty.every((l) => /^#{1,6}\s+/.test(l));
    const nextBlock = lines
      .map((l) => {
        if (allHeadings) return l.replace(/^#{1,6}\s+/, '');
        if (!l.trim()) return l;
        return `## ${l.replace(/^#{1,6}\s+/, '')}`;
      })
      .join('\n');
    return {
      text: text.slice(0, lineStart) + nextBlock + text.slice(lineEnd),
      selectionStart: lineStart,
      selectionEnd: lineStart + nextBlock.length,
    };
  }

  if (kind === 'bullet') {
    if (lines.length === 1 && !block.trim()) {
      const inserted = `- ${placeholder}`;
      return {
        text: text.slice(0, lineStart) + inserted + text.slice(lineEnd),
        selectionStart: lineStart + 2,
        selectionEnd: lineStart + inserted.length,
      };
    }
    const nonEmpty = lines.filter((l) => l.trim().length > 0);
    const allBullets = nonEmpty.length > 0 && nonEmpty.every((l) => /^\s*[-*]\s+/.test(l));
    const nextBlock = lines
      .map((l) => {
        if (!l.trim()) return l;
        if (allBullets) return l.replace(/^(\s*)[-*]\s+/, '$1');
        return `- ${l.replace(/^\s*(?:[-*]|\d+\.)\s+/, '')}`;
      })
      .join('\n');
    return {
      text: text.slice(0, lineStart) + nextBlock + text.slice(lineEnd),
      selectionStart: lineStart,
      selectionEnd: lineStart + nextBlock.length,
    };
  }

  // `numbered`
  if (lines.length === 1 && !block.trim()) {
    const inserted = `1. ${placeholder}`;
    return {
      text: text.slice(0, lineStart) + inserted + text.slice(lineEnd),
      selectionStart: lineStart + 3,
      selectionEnd: lineStart + inserted.length,
    };
  }
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  const allNumbered = nonEmpty.length > 0 && nonEmpty.every((l) => /^\s*\d+\.\s+/.test(l));
  let n = 1;
  const nextBlock = lines
    .map((l) => {
      if (!l.trim()) return l;
      if (allNumbered) return l.replace(/^(\s*)\d+\.\s+/, '$1');
      return `${n++}. ${l.replace(/^\s*(?:[-*]|\d+\.)\s+/, '')}`;
    })
    .join('\n');
  return {
    text: text.slice(0, lineStart) + nextBlock + text.slice(lineEnd),
    selectionStart: lineStart,
    selectionEnd: lineStart + nextBlock.length,
  };
}
