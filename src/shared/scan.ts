/*
 * Searches that read a text once, for the readers of what an agent or a tool wrote. A regular expression that looks
 * for the end of something (`\[[^\]]*\]`, `\$\{[^}]*@`) from every place it may start reads the text again from each
 * of them: a reply of ten thousand `[` is a hundred million steps, and the server answers no one meanwhile. Asked in
 * order, these remember where the last search ended, so that all of them together read the text once. Every reader of
 * such text keeps to linear time (`test/linear-text.test.ts`).
 */

/**
 * Where `ch` next occurs in `text` from a position on, for positions asked in order (each no smaller than the last):
 * each search starts past the last one's answer.
 */
export function nextOf(text: string, ch: string): (from: number) => number {
  let found = -2;
  return (from) => {
    if (found === -2 || (found >= 0 && found < from)) found = text.indexOf(ch, from);
    return found;
  };
}

/** Where `re` next matches in `text` from a position on, for positions asked in order, as `nextOf()`. */
export function nextMatch(text: string, re: RegExp): (from: number) => number {
  const global = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  let found = -2;
  return (from) => {
    if (found === -2 || (found >= 0 && found < from)) {
      global.lastIndex = from;
      found = global.exec(text)?.index ?? -1;
    }
    return found;
  };
}

/**
 * Whether some `open` in `text` is followed by a match of `target` before the next `stop` (or with no `stop` after
 * it): what `/<open>[^<stop>]*<target>/` tells, in linear time.
 */
export function reachesBefore(text: string, open: string, target: RegExp, stop: string): boolean {
  const nextStop = nextOf(text, stop);
  const nextTarget = nextMatch(text, target);
  for (let at = text.indexOf(open); at >= 0; at = text.indexOf(open, at + 1)) {
    const from = at + open.length;
    const hit = nextTarget(from);
    if (hit < 0) return false;
    const end = nextStop(from);
    if (end < 0 || hit < end) return true;
  }
  return false;
}
