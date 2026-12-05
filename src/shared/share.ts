// Where a shared page is read (Harness Relay's viewer on its website, which a share's link leads to), and
// its links to the files that go along with it, into a secret gist of their own. The page is made in the browser before that gist
// exists, so each such link holds a placeholder (`relay-share-file:<n>`, the n-th file), and the server
// puts the file's address on GitHub in its place once the gist has one.

/**
 * Harness Relay's own page that shows a shared conversation, on its website (`site/share/`). It reads
 * the gist's page from GitHub's raw files, not through GitHub's API, which lets a browser that is not
 * signed in ask only 60 times an hour (gistpreview.github.io, which shares were read on before, does):
 * the API only when the raw files cannot say where the gist is.
 */
export const SHARE_VIEWER_URL = 'https://harnessrelay.app/share/';

/**
 * The address of a gist's shared page on the viewer: its owner and id after the `#` (which the browser
 * never sends to a server), as `gistOf()` in `site/assets/share.js` reads them. Without the owner, the
 * id alone: the viewer then asks GitHub's API where the gist is.
 */
export function shareViewerUrl(owner: string | undefined, id: string): string {
  return `${SHARE_VIEWER_URL}#${owner ? `${encodeURIComponent(owner)}/` : ''}${encodeURIComponent(id)}`;
}

/**
 * Where a share's link points: Harness Relay's share links (`share-link/worker.ts`, a Cloudflare Worker
 * at this address). A link preview (a chat app's, a social network's) never gets what follows a `#`,
 * so the viewer's own address cannot tell it which conversation it is: this one names the gist in its
 * path, and the Worker answers a preview with the conversation's title, description and card, read
 * from the gist's page, and sends a reader on to the viewer.
 */
export const SHARE_LINK_URL = 'https://share.harnessrelay.app/';

/** A GitHub account's name, as gist addresses have it (`OWNER` in site/assets/share.js). */
export const GIST_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** A gist's id, as Harness Relay's shares have them (`GIST_ID` in site/assets/share.js). */
export const GIST_ID = /^[0-9a-f]{20,}$/;

/** A gist a share names: its id, and its owner on GitHub when the link names one. */
export interface SharedGist {
  owner?: string;
  id: string;
}

/** A share's link: its gist's owner and id in the path (`/<owner>/<id>`), or the id alone when the owner is not known. */
export function shareLinkUrl(owner: string | undefined, id: string): string {
  return `${SHARE_LINK_URL}${owner ? `${encodeURIComponent(owner)}/` : ''}${encodeURIComponent(id)}`;
}

/**
 * The gist `<owner>/<id>` or `<id>` names (a share link's path without its first `/`, or the viewer's
 * fragment without its `#`), a `/` after it as well, as the viewer reads it (`gistOf()` in
 * site/assets/share.js): undefined for anything else, a part that is not one or more of them.
 */
export function gistOfPath(path: string): SharedGist | undefined {
  const parts = path.replace(/\/$/, '').split('/');
  if (parts.length > 2) return undefined;
  let decoded: string[];
  try {
    decoded = parts.map((p) => decodeURIComponent(p));
  } catch {
    return undefined;
  }
  const [owner, id] = decoded.length === 2 ? [decoded[0]!, decoded[1]!] : [undefined, decoded[0]!];
  if (!GIST_ID.test(id) || (owner !== undefined && !GIST_OWNER.test(owner))) return undefined;
  return owner === undefined ? { id } : { owner, id };
}

/** The gist a share's link names: on the share links (`/<owner>/<id>`) or the viewer (`#<owner>/<id>`); else undefined. */
export function gistOfLink(url: string): SharedGist | undefined {
  if (url.startsWith(SHARE_LINK_URL)) return gistOfPath(url.slice(SHARE_LINK_URL.length).split(/[?#]/)[0]!);
  if (url.startsWith(`${SHARE_VIEWER_URL}#`)) return gistOfPath(url.slice(SHARE_VIEWER_URL.length + 1));
  return undefined;
}

/**
 * A share's link as it is given out now: a link kept from before share links, the viewer's address
 * (`…/share/#<owner>/<id>` or `#<id>`) on the website or where it was before it had its own domain (a
 * project page on github.io), becomes the share link of the same gist; any other (a share link already,
 * gistpreview.github.io's, none) stays as it is.
 */
export function shareLinkOf(url: string): string {
  let viewer: URL;
  try {
    viewer = new URL(url);
  } catch {
    return url;
  }
  const site = viewer.hostname === new URL(SHARE_VIEWER_URL).hostname || viewer.hostname.endsWith('.github.io');
  if (viewer.protocol !== 'https:' || !site || !viewer.pathname.endsWith('/share/') || !viewer.hash) return url;
  const gist = gistOfPath(viewer.hash.slice(1));
  return gist ? shareLinkUrl(gist.owner, gist.id) : url;
}

/**
 * A placeholder link: only as the href of a real <a> tag. Text of the chat cannot open a tag (`<` is
 * escaped in text), and an attribute's value cannot hold a bare `"`, so text that merely reads
 * `href="relay-share-file:0"` never matches.
 */
const PLACEHOLDER = /(<a\b[^<>]*?\s)href="relay-share-file:(\d+)"/g;

/** The placeholder href of a link to the `n`-th file. */
export function shareFileHref(n: number): string {
  return `relay-share-file:${n}`;
}

/** The files the page links to, by number, each once, in the order they are first linked. */
export function fileLinksIn(html: string): number[] {
  const seen = new Set<number>();
  for (const m of html.matchAll(PLACEHOLDER)) seen.add(Number(m[2]));
  return [...seen];
}

/** How many links to files the page has (a file linked twice counts twice). */
export function fileLinkCount(html: string): number {
  return Array.from(html.matchAll(PLACEHOLDER)).length;
}

const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The page with each placeholder link's href replaced by `href(n)` (escaped), or left as it is when that is undefined. */
export function replaceFileLinks(html: string, href: (n: number) => string | undefined): string {
  return html.replace(PLACEHOLDER, (whole, tag: string, n: string) => {
    const to = href(Number(n));
    return to === undefined ? whole : `${tag}href="${attr(to)}"`;
  });
}

/**
 * A size over a share's limit, in MB to one decimal, rounded up (as the limits count it: 1 MB =
 * 1,000,000 bytes), so that one just over 10 MB reads 10.1, never 10.0.
 */
export function megabytesOver(bytes: number): string {
  return (Math.ceil(bytes / 100_000) / 10).toFixed(1);
}

/** A size as the share limits count it (1 MB = 1,000,000 bytes): bytes, KB under 1 MB, else MB to one decimal. */
export function shareSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.min(999, Math.ceil(bytes / 1000))} KB`;
  return `${Number((bytes / 1_000_000).toFixed(1))} MB`;
}

/** Names of files that tend to hold secrets: keys and certificates, and names that say so. */
const SECRET_NAMES = [
  /\.(pem|key|p12|pfx|jks|keystore|gpg|asc|ovpn|kdbx)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /secret|credential|passw(or)?d|token|api[-_]?key|private[-_]?key/i,
];

/**
 * A file whose name says it may hold secrets: a dotfile (.env, .npmrc, .netrc…), a key or certificate
 * (*.pem, *.key, id_rsa…), or a name with secret, credential, password, token or API key in it.
 */
export function looksSecret(name: string): boolean {
  return name.startsWith('.') || SECRET_NAMES.some((re) => re.test(name));
}
