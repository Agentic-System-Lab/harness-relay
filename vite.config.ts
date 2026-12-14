import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { defineConfig, type Plugin, type Rolldown } from 'vite';
import react from '@vitejs/plugin-react';
import { oauthGuides } from './scripts/oauth-guides.ts';
import { apiPort, devWebPort, previewFramePolicy } from './src/server/ports.ts';

/** The most a chunk loaded at startup may weigh (minified, in kB): the page waits for all of them. */
const STARTUP_CHUNK_LIMIT_KB = 500;

/**
 * Warn when a chunk the page loads at startup (an entry or anything it imports statically) grows past
 * the limit. Vite's own warning covers every chunk, and Mermaid's lazy ones (its elk layout engine,
 * its grammar parser) are larger than that and cannot be split; they load only when a diagram needs them.
 */
function startupChunkLimit(limitKb: number): Plugin {
  return {
    name: 'relay:startup-chunk-limit',
    apply: 'build',
    generateBundle(_options, bundle) {
      const chunk = (name: string) => bundle[name] as Rolldown.OutputChunk;
      const startup = new Set<string>();
      const visit = (name: string) => {
        if (startup.has(name)) return;
        startup.add(name);
        chunk(name).imports.forEach(visit);
      };
      for (const file of Object.values(bundle)) if (file.type === 'chunk' && file.isEntry) visit(file.fileName);
      for (const name of startup) {
        const kb = Buffer.byteLength(chunk(name).code) / 1000;
        if (kb > limitKb) this.warn(`${name} is loaded at startup and weighs ${kb.toFixed(0)} kB (limit ${limitKb} kB)`);
      }
    },
  };
}

/**
 * KaTeX's stylesheet with its fonts as WOFF2 only: every browser the app runs in reads WOFF2, so the
 * WOFF and TrueType copies KaTeX also names would only be built into the app (and the desktop app's
 * installer) to be never loaded.
 */
function katexWoff2Only(): Plugin {
  return {
    name: 'relay:katex-woff2-only',
    enforce: 'pre',
    transform(code, id) {
      if (!/[\\/]katex[\\/]dist[\\/]katex\.min\.css$/.test(id.split('?')[0]!)) return;
      const faces = code.match(/@font-face\{/g)?.length ?? 0;
      const other = /,url\(fonts\/KaTeX_[\w-]+\.woff\) format\("woff"\),url\(fonts\/KaTeX_[\w-]+\.ttf\) format\("truetype"\)/g;
      const out = code.replace(other, '');
      if (!faces || (out.match(/\.(woff|ttf)\)/g)?.length ?? 0) > 0)
        throw new Error(`katexWoff2Only: KaTeX's stylesheet no longer names its fonts as expected (${faces} @font-face)`);
      return { code: out, map: null };
    },
  };
}

/**
 * Fetch the words of the language the page will show together with the page's own files: the page
 * loads them before it is drawn (`loadMessages` in src/web/i18n.tsx), one round trip after its files
 * otherwise. The language saved in this browser (`STORAGE_KEY` there, saved from the first visit on);
 * none on a first visit, which waits for that round trip.
 */
function languagePreload(): Plugin {
  let base = '/';
  return {
    name: 'relay:language-preload',
    apply: 'build',
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const files: Record<string, string> = {};
        for (const file of Object.values(ctx.bundle ?? {})) {
          const lang = file.type === 'chunk' ? /[\\/]locales[\\/](zh-TW|en)\.ts$/.exec(file.facadeModuleId ?? '')?.[1] : undefined;
          if (lang) files[lang] = `${base}${file.fileName}`;
        }
        if (Object.keys(files).length !== 2)
          throw new Error(`languagePreload: expected the two languages' chunks, found ${JSON.stringify(files)}`);
        const script = [
          '(function () {',
          '  try {',
          `    var files = ${JSON.stringify(files)}, lang = localStorage.getItem('relay:lang');`,
          '    if (!lang || !Object.prototype.hasOwnProperty.call(files, lang)) return;',
          "    var link = document.createElement('link');",
          "    link.rel = 'modulepreload';",
          "    link.crossOrigin = '';",
          '    link.href = files[lang];',
          '    document.head.appendChild(link);',
          '  } catch (e) {}',
          '})();',
        ].join('\n');
        // Right after the charset, before any stylesheet: an inline script after one waits for it to load
        // before it runs, and so would the language's request.
        const charset = /<meta charset="UTF-8" \/>\r?\n/;
        if (!charset.test(html)) throw new Error('languagePreload: no <meta charset="UTF-8" /> line in index.html to put the script after');
        return html.replace(charset, (line) => `${line}    <script>\n${script}\n    </script>\n`);
      },
    },
  };
}

/**
 * Build-time-only override used by `separate-pro` packaging to swap the canonical `src/web/extensions.ts`
 * module for `@relay/extensions/web` (SPLIT §5.3). Matches only the exact resolved file path so unrelated
 * imports elsewhere in the graph are never affected, and community builds leave it completely inactive.
 */
function proWebExtensionsAlias(): Plugin | null {
  const override = process.env.RELAY_WEB_EXTENSIONS_ENTRY?.trim();
  if (!override) return null;
  const target = resolve(override);
  const canonicalCoreExt = resolve(import.meta.dirname, 'src', 'web', 'extensions.ts');
  return {
    name: 'relay:pro-web-extensions',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || source.startsWith('\0')) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (resolved && resolve(resolved.id.split('?')[0]!) === canonicalCoreExt) {
        return target;
      }
      return null;
    },
  };
}

export default defineConfig({
  root: 'src/web',
  define: {
    __RELAY_PRO_PROFILE__: JSON.stringify(process.env.RELAY_PRO_WEB_PROFILE?.trim() || 'linux-netns'),
  },
  plugins: [
    proWebExtensionsAlias(),
    react(),
    oauthGuides(),
    katexWoff2Only(),
    startupChunkLimit(STARTUP_CHUNK_LIMIT_KB),
    languagePreload(),
  ].filter((p): p is Plugin => Boolean(p)),
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: [
      // Ensure external build-time commercial extension entries (`RELAY_WEB_EXTENSIONS_ENTRY`) always share
      // core's single React instance instead of resolving a duplicate copy from a sibling repo's node_modules.
      { find: /^react$/, replacement: createRequire(import.meta.url).resolve('react') },
      { find: /^react\/jsx-runtime$/, replacement: createRequire(import.meta.url).resolve('react/jsx-runtime') },
      { find: /^react\/jsx-dev-runtime$/, replacement: createRequire(import.meta.url).resolve('react/jsx-dev-runtime') },
      { find: /^react-dom$/, replacement: createRequire(import.meta.url).resolve('react-dom') },
      { find: /^react-dom\/client$/, replacement: createRequire(import.meta.url).resolve('react-dom/client') },
      // The Markdown parser's entity decoder as Node has it (a table), never its browser copy, which decodes through
      // `document`: a worker has none (the Markdown check, src/web/markdownCheck.worker.ts), and the page and the
      // check then read a text with the same code, its time included (the browser copy's goes through the DOM).
      {
        find: /^decode-named-character-reference$/,
        replacement: createRequire(import.meta.url).resolve('decode-named-character-reference'),
      },
    ],
  },
  server: {
    // The port scripts/dev.ts found free (5173, else the next free one), and only that one: the server's
    // sign-in link and the relay sandbox name it, so Vite never moves to another by itself.
    port: devWebPort(),
    strictPort: true,
    headers: { 'Content-Security-Policy': previewFramePolicy(apiPort(), process.env.RELAY_PREVIEW_DOMAIN) },
    // Trailing slash matters: a bare '/api' prefix would also swallow the client module '/api.ts'.
    proxy: { '/api/': { target: `http://localhost:${apiPort()}`, changeOrigin: false } },
  },
  build: {
    outDir: '../../dist/web',
    emptyOutDir: true,
    // Startup chunks are checked by startupChunkLimit; this only has to fit Mermaid's lazy chunks.
    chunkSizeWarningLimit: 2000,
    rolldownOptions: {
      checks: {
        // Rolldown's PLUGIN_TIMINGS report fires on a build over 3 s whose link stage is under a hundredth of
        // the rest: here, a build slowed by its machine (24 s on a busy one, its link stage still short), not by
        // plugins. The JavaScript callbacks take a fraction of a second of the usual 1–2.5 s build, and what
        // the report names (pdf.js's CMaps and fonts, one `?url` asset each) cannot be timed anyway.
        bundlerTimings: false,
      },
      output: {
        codeSplitting: {
          // Libraries the page loads at startup, each in its own chunk: they change less often than
          // the app, so a browser keeps them across app updates. `$initial` leaves lazy code (Mermaid
          // and its dependencies) out of these chunks.
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, tags: ['$initial'], priority: 3 },
            { name: 'highlight', test: /node_modules[\\/](lowlight|highlight\.js)[\\/]/, tags: ['$initial'], priority: 2 },
            { name: 'vendor', test: /node_modules[\\/]/, tags: ['$initial'], priority: 1 },
          ],
        },
      },
    },
  },
});
