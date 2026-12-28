// Types of share.js for the tests (test/site-share.test.ts); not published.
/** A gist (and optional project subpage + anchor) a viewer address names. */
export interface Gist {
  owner?: string;
  id: string;
  file?: string;
  anchor?: string;
}
export type ViewerLang = 'en' | 'zh-TW';
export interface ViewerWords {
  title: string;
  /** The website's top bar: its home page's name, and Download free with where it leads. */
  brand: string;
  download: string;
  downloadHref: string;
  loading: string;
  /** The text before the owner's name, the name, and the text after it. */
  sharedBy(owner: string): [string, string, string];
  viewGist: string;
  gone: string;
  notShared: string;
  failed: string;
  retry: string;
  details: string;
  noConnection: string;
  offline: string;
  home: string;
  homeHref: string;
  jumpTarget: string;
}
export const RAW_HOST: string;
export const API_HOST: string;
export const SHARE_FILE: string;
export const TASK_FILE: RegExp;
export const PAGE_ANCHOR: RegExp;
export const PAGE_SCHEME: string;
export const GENERATOR: string;
export function gistOf(hash: unknown): Gist | undefined;
export function rawUrl(gist: Pick<Required<Gist>, 'owner' | 'id'> & { file?: string }): string;
export function apiUrl(id: string): string;
export function pageFromApi(info: unknown, id: string, file?: string): { owner: string; raw: string } | undefined;
export function gistPage(gist: Gist): string;
export function langOf(tag: unknown): ViewerLang;
export function isSharedPage(generator: unknown): boolean;
export const WORDS: Record<ViewerLang, ViewerWords>;
export function viewerPageHref(gist: Gist, file: string, anchor?: string, baseUrl?: string): string;
export function linkPlan(
  href: unknown,
  gist?: Gist,
  baseUrl?: string,
): { href: string; target?: '_blank' | '_top'; rel?: string; blocked?: undefined } | { blocked: true } | undefined;
export function sanitizeLinks(
  page: {
    querySelectorAll(selector: string): Iterable<{
      remove(): void;
      getAttribute(name: string): string | null;
      getAttributeNS?(ns: string, name: string): string | null;
      setAttribute(name: string, value: string): void;
      removeAttribute(name: string): void;
      removeAttributeNS?(ns: string, name: string): void;
    }>;
  },
  gist?: Gist,
  baseUrl?: string,
): void;
export const RETIRED: readonly string[];
export function dropRetired(page: { querySelectorAll(selector: string): Iterable<{ remove(): void }> }): void;
export type Fetch = (url: string, init?: object) => Promise<{ status: number; text(): Promise<string>; json(): Promise<unknown> }>;
export function readPage(
  gist: Gist,
  get?: Fetch,
): Promise<
  { gist: Gist; html: string; failure?: undefined } | { failure: { kind: 'notFound' } | { kind: 'failed'; detail: string }; gist?: Gist }
>;
export function failureOf(status: number): { kind: 'notFound' } | { kind: 'failed'; detail: string } | undefined;
