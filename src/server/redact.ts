/*
 * Secrets in a text, blanked before it goes where it should not: to a model that only needs the gist
 * (suggestions to explore read the user's prompts through `redactSecrets()`, `outsideHistory.ts`), or to a
 * project's other threads (what an agent writes there goes through `redactKeyFormats()` and
 * `redactValues()`, `taskGroups.ts`, with the values `projectSecrets.ts` knows are secret).
 */

export const REDACTED = '[redacted]';

/** A text with what was blanked in it, and how many things were. */
export interface Redacted {
  text: string;
  hidden: number;
}

const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g;
/** Keys and tokens in their makers' own formats: a prefix of theirs and a long run after it. */
const KEY_FORMATS =
  /\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{30,}|xai-[A-Za-z0-9]{20,}|(?:hrb|hrc|whsec)_[A-Za-z0-9_-]{20,})/g;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi;
const URL_PASSWORD = /(\/\/[^/\s:@]+:)[^@\s/]+@/g;
const LABELLED = /\b(api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd)(\s*[:=]\s*)(["']?)[^\s"']{6,}\3/gi;

function replacing(r: Redacted, pattern: RegExp, replace: (match: string, ...groups: string[]) => string): Redacted {
  let hidden = r.hidden;
  const text = r.text.replace(pattern, (match: string, ...groups: string[]) => {
    hidden++;
    return replace(match, ...groups);
  });
  return { text, hidden };
}

/**
 * What is almost never anything but a real secret, by its look: private keys, the common services' keys
 * and tokens in their own formats, and a bearer or basic token. A password someone made up for a test
 * (`password: test123`, `postgres://postgres:postgres@localhost`) is not one of them.
 */
export function redactKeyFormats(text: string): Redacted {
  let r: Redacted = { text, hidden: 0 };
  r = replacing(r, PRIVATE_KEY, () => REDACTED);
  r = replacing(r, KEY_FORMATS, () => REDACTED);
  return replacing(r, BEARER, (_m, scheme) => `${scheme} ${REDACTED}`);
}

/**
 * Secrets in text the user typed, blanked before a model reads it for the gist: the key formats above,
 * and also a URL's password and a value given as a key, token, secret or password, which may be made
 * up but cost nothing to lose there.
 */
export function redactSecrets(text: string): string {
  let r = redactKeyFormats(text);
  r = replacing(r, URL_PASSWORD, (_m, before) => `${before}${REDACTED}@`);
  return replacing(r, LABELLED, (_m, label, sep, quote) => `${label}${sep}${quote}${REDACTED}${quote}`).text;
}

/** Each of `values` blanked wherever it is in the text, the longest first (one may hold another). */
export function redactValues(text: string, values: readonly string[]): Redacted {
  let hidden = 0;
  const sorted = [...new Set(values)].filter((v) => v.length > 0).sort((a, b) => b.length - a.length);
  for (const value of sorted) {
    const parts = text.split(value);
    if (parts.length < 2) continue;
    hidden += parts.length - 1;
    text = parts.join(REDACTED);
  }
  return { text, hidden };
}

/**
 * Whether a value is worth treating as a secret wherever it shows: at least 8 characters, of at least two
 * kinds (lower case, upper case, digits, others) or at least 16 long, so that `postgres`, `changeme`,
 * `true` or a port never blank the same words in a text.
 */
export function strongSecret(value: string): boolean {
  const v = value.trim();
  if (v.length < 8) return false;
  if (v.length >= 16) return true;
  const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((k) => k.test(v)).length;
  return kinds >= 2;
}

/** A variable's name that says its value is a secret. */
const SECRET_NAME = /KEY|TOKEN|SECRET|PASS(?:WORD|WD)?|PWD|CREDENTIAL|AUTH|PRIVATE|SALT|SIGNATURE|DSN|COOKIE/i;

/** Exact POSIX shell working-directory variables that match `PWD` by substring but are never secrets. */
const NON_SECRET_NAME = /^(?:OLD)?PWD$/i;

/** The password a URL holds (`scheme://user:password@host`), if any. */
function urlPassword(value: string): string | undefined {
  return /\/\/[^/\s:@]+:([^@\s/]+)@/.exec(value)?.[1];
}

/** The secrets of a variable: its value when its name says it is one, and a password its URL holds. */
function secretsOf(name: string, value: string): string[] {
  const out: string[] = [];
  if (!NON_SECRET_NAME.test(name) && SECRET_NAME.test(name) && strongSecret(value)) out.push(value.trim());
  const password = urlPassword(value);
  if (password && strongSecret(password)) out.push(password);
  return out;
}

/** The secrets in a `.env` file's text: `NAME=value` lines (`export` before, quotes and comments allowed). */
export function secretsInEnvFile(content: string): string[] {
  const out: string[] = [];
  for (const line of content.split(/\r?\n/)) {
    // The spaces after `=` taken at once: given back one by one, a line with a line break `.` does not pass took the
    // square of its length.
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=(?=(\s*))\2(.*)$/.exec(line);
    if (!m) continue;
    let value = m[3]!.trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'" || quote === '`') && value.indexOf(quote, 1) > 0) value = value.slice(1, value.indexOf(quote, 1));
    else value = value.replace(/(?<!\s)\s+#.*$/, '');
    out.push(...secretsOf(m[1]!, value));
  }
  return out;
}

/** The secrets in an environment: the values of the variables whose names say they are, and URLs' passwords. */
export function secretsInEnv(env: Readonly<Record<string, string | undefined>>): string[] {
  return Object.entries(env).flatMap(([name, value]) => (value ? secretsOf(name, value) : []));
}
