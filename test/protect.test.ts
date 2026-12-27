import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, relative, resolve, sep } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  driveFolderId,
  agentFolderOverlap,
  agentProtectedReads,
  appBrowserDirs,
  browserDataDirs,
  userAnthropicDir,
  clearRunTmp,
  cliFolder,
  decisionModelFolder,
  managedBrowserFolder,
  ollamaFolder,
  CODESPACE_SHARED_DIR,
  codespaceSecretDirs,
  makeCodespaceGhDir,
  protectSignInFolders,
  commandPaths,
  overlaps,
  patternPath,
  protectedReads,
  relayDatabaseFiles,
  relayFolderOverlap,
  relayFolderRefusal,
  relayBrowserDir,
  relayTmpDir,
  RELAY_ROOT,
  agentFolderOptions,
  agentHomeInTemp,
  agentHomeWarnings,
  pathThroughTemp,
  realPath,
  dirInTemp,
  voiceDirProblem,
  voiceFolder,
  windowsProtectedDirs,
  projectAskAttachmentsRoot,
  workspaceAskAttachmentsRoot,
} from '../src/server/protect';
import { withLang } from '../src/server/i18n';
import { DATA_DIR } from '../src/server/settings';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-protect-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('what agents may not read', () => {
  it("lists the browsers' folders on macOS and Linux, none on Windows", () => {
    const mac = browserDataDirs('darwin', '/Users/me');
    expect(mac).toContain('/Users/me/Library/Application Support/Google/Chrome');
    expect(mac).toContain('/Users/me/Library/Application Support/Firefox');
    expect(mac).toContain('/Users/me/Library/Safari');
    const linux = browserDataDirs('linux', '/home/me');
    expect(linux).toContain('/home/me/.config/google-chrome');
    expect(linux).toContain('/home/me/.mozilla');
    expect(linux).toContain('/home/me/snap/firefox');
    expect(linux).toContain('/home/me/.config/mozilla'); // Firefox 147 and later
    // A config folder moved with XDG_CONFIG_HOME is looked at too, once.
    const xdg = browserDataDirs('linux', '/home/me', '/data/me/config');
    expect(xdg).toContain('/data/me/config/google-chrome');
    expect(xdg).toContain('/home/me/.config/google-chrome');
    expect(browserDataDirs('linux', '/home/me', '/home/me/.config').filter((d) => d.endsWith('/google-chrome'))).toHaveLength(1);
    expect(browserDataDirs('linux', '/home/me', 'relative')).toEqual(browserDataDirs('linux', '/home/me', ''));
    expect(browserDataDirs('win32', 'C:\\Users\\me')).toEqual([]);
  });

  it('takes the folders and database files that exist, also by their real paths', () => {
    const home = join(root, 'home');
    const data = join(root, 'data');
    mkdirSync(join(home, '.mozilla'), { recursive: true });
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, 'relay.db'), '');
    writeFileSync(join(data, 'secrets.key'), '');
    mkdirSync(join(data, 'tmp'));
    mkdirSync(join(data, 'browser'));
    // A link to a folder (Windows makes a link to a file of one whose target is not there yet).
    symlinkSync(join(root, 'elsewhere'), join(home, '.zen'), 'dir');
    mkdirSync(join(root, 'elsewhere'));
    // Compared as this system writes paths: on Windows, where only a test asks for Linux's, `/` becomes `\`.
    const paths = protectedReads({ platform: 'linux', home, dataDir: data }).map((p) => resolve(p));
    expect(paths).toContain(join(home, '.mozilla'));
    expect(paths).toContain(join(data, 'relay.db'));
    // The key the secrets in the database are encrypted with, when there is no credential store.
    expect(paths).toContain(join(data, 'secrets.key'));
    // Its own temporary folder too, where a Claude Code turn's settings and MCP config wait.
    expect(paths).toContain(relayTmpDir(data));
    expect(relayTmpDir('/d')).toBe(join('/d', 'tmp'));
    // The browser tools' profiles: cookies and logins a sandboxed command could read otherwise.
    expect(paths).toContain(relayBrowserDir(data));
    expect(relayBrowserDir('/d')).toBe(join('/d', 'browser'));
    // A folder that is a link: both the link and where it leads.
    expect(paths).toContain(join(home, '.zen'));
    expect(paths).toContain(join(root, 'elsewhere'));
    // Not there: left out, so a sandbox does not refuse to start over it.
    expect(paths).not.toContain(join(home, '.config/google-chrome'));
    expect(paths).not.toContain(join(data, 'relay.db-wal'));
    expect(relayDatabaseFiles('/d', {})).toEqual(['relay.db', 'relay.db-wal', 'relay.db-shm', 'secrets.key'].map((f) => join('/d', f)));
    // A key file RELAY_SECRETS_KEY_FILE puts elsewhere is protected where it is.
    const keyFile = join(root, 'keys', 'relay.key');
    mkdirSync(join(root, 'keys'));
    writeFileSync(keyFile, '');
    expect(relayDatabaseFiles('/d', { RELAY_SECRETS_KEY_FILE: keyFile })).toContain(keyFile);
    expect(
      protectedReads({ platform: 'linux', home, dataDir: data, env: { RELAY_SECRETS_KEY_FILE: keyFile } }).map((p) => resolve(p)),
    ).toContain(keyFile);
    expect(protectedReads({ platform: 'win32', home, dataDir: data })).toEqual([]);
    // The token of the computer beside Harness Relay (RELAY_COMPUTER_TOKEN_FILE): with it anything could drive the computer.
    const token = join(root, 'secrets', 'relay_computer_token');
    mkdirSync(join(root, 'secrets'));
    writeFileSync(token, 'x');
    expect(protectedReads({ platform: 'linux', home, dataDir: data, computerTokenFile: token }).map((p) => resolve(p))).toContain(token);
    expect(protectedReads({ platform: 'linux', home, dataDir: data, computerTokenFile: undefined })).not.toContain(token);
    // Global Ask-the-Lead uploads folder is denied by default and exempted only when explicitly allowed.
    const wsUploads = workspaceAskAttachmentsRoot(data);
    mkdirSync(wsUploads, { recursive: true });
    expect(protectedReads({ platform: 'linux', home, dataDir: data }).map((p) => resolve(p))).toContain(wsUploads);
    expect(
      protectedReads({ platform: 'linux', home, dataDir: data, allowWorkspaceAskAttachments: true }).map((p) => resolve(p)),
    ).not.toContain(wsUploads);
    // Ask-the-Project uploads folder is unconditionally denied for every run (even when workspace-ask uploads or projectInputDenials are active).
    const projUploads = projectAskAttachmentsRoot(data);
    mkdirSync(projUploads, { recursive: true });
    expect(protectedReads({ platform: 'linux', home, dataDir: data }).map((p) => resolve(p))).toContain(projUploads);
    expect(protectedReads({ platform: 'linux', home, dataDir: data, allowWorkspaceAskAttachments: true }).map((p) => resolve(p))).toContain(
      projUploads,
    );
    expect(agentProtectedReads({ platform: 'linux', home, dataDir: data }).map((p) => resolve(p))).toContain(projUploads);
  });

  it("takes the desktop app's own browser folder, where its window keeps its cookie and key", () => {
    const home = join(root, 'home-app');
    const browser = join(root, 'Harness Relay', 'browser');
    mkdirSync(browser, { recursive: true });
    mkdirSync(home, { recursive: true });
    const env = { RELAY_APP_BROWSER_DIR: browser };
    expect(appBrowserDirs(env)).toEqual([browser]);
    expect(protectedReads({ platform: 'darwin', home, dataDir: join(root, 'no-data'), env })).toContain(browser);
    // Started any other way, or with a relative or missing folder, there is none.
    expect(appBrowserDirs({})).toEqual([]);
    expect(appBrowserDirs({ RELAY_APP_BROWSER_DIR: 'browser' })).toEqual([]);
    expect(
      protectedReads({ platform: 'linux', home, dataDir: join(root, 'no-data'), env: { RELAY_APP_BROWSER_DIR: join(root, 'missing') } }),
    ).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')(
    "reads $XDG_CONFIG_HOME from the environment it is given, never the server's when given one",
    () => {
      const home = join(root, 'home-xdg');
      const xdg = join(root, 'xdg-config');
      mkdirSync(home, { recursive: true });
      mkdirSync(join(xdg, 'google-chrome'), { recursive: true });
      const saved = process.env.XDG_CONFIG_HOME;
      // The server's own, as on GitHub's Linux runners: an environment that names none leaves it out.
      process.env.XDG_CONFIG_HOME = xdg;
      try {
        const at = (env?: NodeJS.ProcessEnv) => protectedReads({ platform: 'linux', home, dataDir: join(root, 'no-data'), env });
        expect(at({})).toEqual([]);
        expect(at({ XDG_CONFIG_HOME: xdg })).toEqual([join(xdg, 'google-chrome')]);
        // None given: the server's environment.
        expect(at()).toContain(join(xdg, 'google-chrome'));
      } finally {
        if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
        else process.env.XDG_CONFIG_HOME = saved;
      }
    },
  );

  it("takes a GitHub codespace's token files and gh's sign-in there, and nothing of them anywhere else", () => {
    const home = join(root, 'home-codespace');
    const shared = join(root, 'workspaces', '.codespaces');
    mkdirSync(join(shared, 'shared'), { recursive: true });
    mkdirSync(join(home, '.config', 'gh'), { recursive: true });
    const at = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform = 'linux') =>
      protectedReads({ platform, home, dataDir: join(root, 'no-data'), env, codespaceDir: shared }).map((p) => resolve(p));
    expect(at({ CODESPACES: 'true' })).toEqual([shared, join(home, '.config', 'gh')]);
    // Elsewhere gh's folder is how the agents' own gh signs in; and Codespaces runs Linux only.
    expect(at({})).toEqual([]);
    expect(at({ CODESPACES: 'false' })).toEqual([]);
    expect(at({ CODESPACES: 'true' }, 'darwin')).toEqual([]);
    // gh's folder where gh looks for it: GH_CONFIG_DIR, else XDG_CONFIG_HOME/gh, else ~/.config/gh (absolute ones only).
    const h = resolve('/h');
    expect(codespaceSecretDirs({ CODESPACES: 'true', GH_CONFIG_DIR: resolve('/g') }, h, '/s')).toEqual(['/s', resolve('/g')]);
    expect(codespaceSecretDirs({ CODESPACES: 'true', XDG_CONFIG_HOME: resolve('/x') }, h, '/s')).toEqual(['/s', join(resolve('/x'), 'gh')]);
    expect(codespaceSecretDirs({ CODESPACES: 'true', GH_CONFIG_DIR: 'gh', XDG_CONFIG_HOME: 'cfg' }, h, '/s')).toEqual([
      '/s',
      join(h, '.config', 'gh'),
    ]);
    expect(CODESPACE_SHARED_DIR).toBe('/workspaces/.codespaces');
  });

  it("makes gh's folder at startup in a codespace, so that it is kept from turns already running when gh signs in", () => {
    const home = join(root, 'home-gh-folder');
    mkdirSync(home, { recursive: true });
    const gh = join(home, '.config', 'gh');
    // Anywhere else, nothing is made.
    makeCodespaceGhDir({}, home);
    expect(existsSync(gh)).toBe(false);
    makeCodespaceGhDir({ CODESPACES: 'true' }, home);
    expect(existsSync(gh)).toBe(true);
    // Made there, it is a protected path from the first turn.
    expect(
      protectedReads({
        platform: 'linux',
        home,
        dataDir: join(root, 'no-data'),
        env: { CODESPACES: 'true' },
        codespaceDir: join(root, 'missing'),
      }).map((p) => resolve(p)),
    ).toEqual([gh]);
    // Already there (signed in before): left as it is.
    writeFileSync(join(gh, 'hosts.yml'), 'github.com: {}\n');
    makeCodespaceGhDir({ CODESPACES: 'true' }, home);
    expect(readdirSync(gh)).toEqual(['hosts.yml']);
  });
});

describe("Harness Relay's own folder as a working directory", () => {
  const install = join(root, 'relay');
  const data = join(install, 'data');
  mkdirSync(join(install, 'src/server'), { recursive: true });
  mkdirSync(join(data, 'worktrees/conv/alice'), { recursive: true });
  const roots = { install, data };

  it('is refused when it holds the code or the data, or is inside the code', () => {
    expect(relayFolderOverlap(install, roots)).toBe('data');
    expect(relayFolderOverlap(root, roots)).toBe('data');
    expect(relayFolderOverlap(data, roots)).toBe('data');
    expect(relayFolderOverlap(join(install, 'src/server'), roots)).toBe('install');
    // Data kept elsewhere: the code folder still holds the code.
    expect(relayFolderOverlap(install, { install, data: join(root, 'other-data') })).toBe('install');
    // A link to it is it.
    symlinkSync(install, join(root, 'link'));
    expect(relayFolderOverlap(join(root, 'link'), roots)).toBe('data');
  });

  it('is fine for the worktrees in its data folder and any other folder', () => {
    expect(relayFolderOverlap(join(data, 'worktrees/conv/alice'), roots)).toBeUndefined();
    mkdirSync(join(root, 'project'));
    expect(relayFolderOverlap(join(root, 'project'), roots)).toBeUndefined();
  });

  it("is refused when it holds voice input's folder that RELAY_VOICE_DIR puts elsewhere, or is inside it", () => {
    const voice = join(root, 'models/voice');
    mkdirSync(join(voice, 'engine'), { recursive: true });
    mkdirSync(join(root, 'models/other'), { recursive: true });
    const withVoice = { ...roots, voice };
    expect(relayFolderOverlap(root, withVoice)).toBe('data'); // it holds the data folder too
    expect(relayFolderOverlap(join(root, 'models'), withVoice)).toBe('voice');
    expect(relayFolderOverlap(voice, withVoice)).toBe('voice');
    expect(relayFolderOverlap(join(voice, 'engine'), withVoice)).toBe('voice');
    // Beside it is fine, and so is the same folder when voice input keeps to the data folder.
    expect(relayFolderOverlap(join(root, 'models/other'), withVoice)).toBeUndefined();
    expect(relayFolderOverlap(join(root, 'models'), roots)).toBeUndefined();
    // The data folder's own voice folder is no place to work in either, unlike its worktrees.
    expect(relayFolderOverlap(join(data, 'voice/engine'), roots)).toBe('voice');
    expect(voiceFolder(data)).toBe(join(data, 'voice'));
  });

  it("says why when the working directory holds voice input's folder", () => {
    const own = join(DATA_DIR, 'voice', 'engine');
    const why = withLang('en', () => relayFolderRefusal({ permission: 'edit', cwd: own }));
    expect(why).toContain(`holds voice input's folder ${join(DATA_DIR, 'voice')}, or is inside it.`);
    // The default folder: no variable to name.
    expect(why).not.toContain('RELAY_VOICE_DIR');
    expect(withLang('zh-TW', () => relayFolderRefusal({ permission: 'edit', cwd: own }))).toContain('語音輸入的資料夾');
    expect(relayFolderRefusal({ permission: 'read-only', cwd: own })).toBeUndefined();
  });

  it("warns of a CLIs' own folder in a temp folder or reached through one, where any run could move its accounts' folders away", () => {
    expect(agentHomeInTemp('')).toBeUndefined();
    expect(agentHomeInTemp('/srv/relay-agents')).toBeUndefined();
    const inTemp = agentHomeInTemp(join(tmpdir(), 'relay-agents'));
    const former = agentHomeInTemp(join(tmpdir(), 'relay-agents'), true);
    if (process.platform === 'win32') {
      expect([inTemp, former]).toEqual([undefined, undefined]);
      return;
    }
    expect(inTemp).toContain('in a temp folder');
    expect(former).toContain('may still hold');
    // A link in a temp folder, which any run may replace, to a folder outside: and a folder through it, alike.
    const link = join(root, 'agents-link');
    symlinkSync('/usr', link);
    expect(agentHomeInTemp('/usr')).toBeUndefined();
    expect(agentHomeInTemp(link)).toContain('in a temp folder');
    expect(agentHomeInTemp(join(link, 'relay-agents'))).toContain('in a temp folder');
    // However it is reached, through links outside: with a folder of the test's own standing for a temp folder.
    const fakeTemp = join(root, 'fake-temp');
    const outside = join(root, 'outside');
    for (const d of [join(fakeTemp, 'agents'), join(fakeTemp, 'inner'), join(outside, 'plain'), join(outside, 'b')]) {
      mkdirSync(d, { recursive: true });
    }
    const inFake = (p: string) => {
      const r = realPath(p);
      return r === fakeTemp || r.startsWith(fakeTemp + sep);
    };
    symlinkSync('/usr', join(fakeTemp, 'link'));
    symlinkSync(join(fakeTemp, 'link'), join(outside, 'through')); // a link outside, to a link in it
    symlinkSync(join(fakeTemp, 'agents'), join(outside, 'into')); // a link outside, to a folder in it
    symlinkSync(join('outside', 'through'), join(root, 'relative')); // a relative link, to the first
    symlinkSync(join(outside, 'plain'), join(outside, 'safe-link')); // a link outside, to another folder outside
    expect(pathThroughTemp(join(outside, 'plain'), inFake)).toBe(false);
    expect(pathThroughTemp(join(outside, 'safe-link'), inFake)).toBe(false);
    expect(pathThroughTemp(join(outside, 'safe-link', 'sub'), inFake)).toBe(false);
    expect(pathThroughTemp(join(outside, 'through'), inFake)).toBe(true);
    expect(pathThroughTemp(join(outside, 'through', 'relay-agents'), inFake)).toBe(true);
    expect(pathThroughTemp(join(outside, 'into'), inFake)).toBe(true);
    expect(pathThroughTemp(join(root, 'relative'), inFake)).toBe(true);
    // A relative link reached through another link at a different depth resolves from the real parent, not the alias.
    mkdirSync(join(outside, 'dir1/sub'), { recursive: true });
    mkdirSync(join(outside, 'dir2'), { recursive: true });
    symlinkSync(join('..', '..', 'dir2'), join(outside, 'dir1/sub/link1'));
    symlinkSync(join('..', '..', 'fake-temp', 'agents'), join(outside, 'dir2/link2'));
    expect(pathThroughTemp(join(outside, 'dir1/sub/link1/link2'), inFake)).toBe(true);
    // `..` in a link's target applies after following the link before it, as the kernel does (not by lexical resolve).
    // Built with raw string concatenation because `path.join()` collapses `l2/..` before writing the link.
    mkdirSync(join(outside, 'agents'), { recursive: true });
    symlinkSync(join(fakeTemp, 'inner'), join(outside, 'b/l2'));
    symlinkSync(join(outside, 'agents'), join(fakeTemp, 'c'));
    symlinkSync(`${outside}/b/l2/../c`, join(outside, 'via-dotdot'));
    symlinkSync('b/l2/../c', join(outside, 'via-rel-dotdot'));
    expect(pathThroughTemp(join(outside, 'via-dotdot'), inFake)).toBe(true);
    expect(pathThroughTemp(join(outside, 'via-rel-dotdot'), inFake)).toBe(true);
    // Even when only `<fakeTemp>/c` itself (not `<fakeTemp>/inner`) counts, `l2/..` still steps to `<fakeTemp>` then `c`.
    const onlyC = (p: string) => p === join(fakeTemp, 'c');
    expect(pathThroughTemp(join(outside, 'via-dotdot'), onlyC)).toBe(true);
    expect(pathThroughTemp(join(outside, 'via-rel-dotdot'), onlyC)).toBe(true);
    // And `..` in the input path itself stepping through a temp folder counts too (staying outside does not).
    expect(pathThroughTemp(`${fakeTemp}/inner/../../outside/plain`, inFake)).toBe(true);
    expect(pathThroughTemp(`${outside}/b/../plain`, inFake)).toBe(false);
    // Relative input paths walk from process.cwd() without collapsing `..` before links.
    expect(pathThroughTemp(relative(process.cwd(), join(outside, 'through')), inFake)).toBe(true);
    expect(pathThroughTemp(`${relative(process.cwd(), join(outside, 'b/l2'))}/../c`, onlyC)).toBe(true);
    expect(pathThroughTemp(relative(process.cwd(), join(outside, 'plain')), inFake)).toBe(false);
    // A loop of links counts, rather than run on.
    symlinkSync(join(outside, 'loop-b'), join(outside, 'loop-a'));
    symlinkSync(join(outside, 'loop-a'), join(outside, 'loop-b'));
    expect(pathThroughTemp(join(outside, 'loop-a'), inFake)).toBe(true);
    // What the server's log says, as it starts and as the folder is set: the CLIs' own folder, and each folder it was
    // in before that is still there (none once deleted).
    const gone = join(root, 'former-gone');
    const kept = join(root, 'former-kept');
    mkdirSync(kept);
    const warnings = agentHomeWarnings({ agentHome: join(root, 'agents-now'), formerAgentHomes: () => [gone, kept] });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain(`The CLIs' own folder ${join(root, 'agents-now')}`);
    expect(warnings[1]).toContain(`${kept}, a folder the CLIs' own folder was in`);
    expect(warnings[1]).toContain('may still hold');
    expect(agentHomeWarnings({ agentHome: '', formerAgentHomes: () => [] })).toEqual([]);
  });

  it('refuses a voice folder in a temp folder at startup, where sandboxes could replace the engine', () => {
    expect(voiceDirProblem(undefined)).toBeUndefined();
    expect(voiceDirProblem('/srv/relay-voice')).toBeUndefined();
    expect(dirInTemp('/srv/relay-voice')).toBe(false);
    if (process.platform === 'win32') {
      // No sandbox there to write in it.
      expect(voiceDirProblem(join(tmpdir(), 'voice'))).toBeUndefined();
      return;
    }
    expect(dirInTemp(join(tmpdir(), 'voice'))).toBe(true);
    expect(dirInTemp('/tmp/voice')).toBe(true);
    expect(voiceDirProblem(join(tmpdir(), 'voice'))).toMatch(/^RELAY_VOICE_DIR=.* is in a temp folder/);
  });

  it('is refused in edit mode only, where agents change files without asking', () => {
    const why = withLang('en', () => relayFolderRefusal({ permission: 'edit', cwd: RELAY_ROOT }));
    expect(why).toMatch(/holds Harness Relay itself/);
    expect(relayFolderRefusal({ permission: 'read-only', cwd: RELAY_ROOT })).toBeUndefined();
    expect(relayFolderRefusal({ permission: 'full', cwd: RELAY_ROOT })).toBeUndefined();
  });
});

describe('what decides how the agents run, as a working directory', () => {
  const home = join(root, 'me');
  mkdirSync(join(home, 'projects/app'), { recursive: true });
  mkdirSync(join(home, '.codex/packages/bin'), { recursive: true });
  mkdirSync(join(home, '.local/bin'), { recursive: true });
  const o = { home, env: {}, agentHome: join(home, 'relay-agents'), bins: [join(home, '.local/bin/claude')] };

  it('refuses the home folder and what holds it, but not a project inside it', () => {
    expect(agentFolderOverlap(home, o)).toBe(home);
    expect(agentFolderOverlap(root, o)).toBe(home);
    expect(agentFolderOverlap(join(home, 'projects/app'), o)).toBeUndefined();
  });

  it("refuses a CLI's own folder, the CLIs' folder Harness Relay gives them and a program's folder, holding them or inside them", () => {
    expect(agentFolderOverlap(join(home, '.codex'), o)).toBe(join(home, '.codex'));
    expect(agentFolderOverlap(join(home, '.codex/packages/bin'), o)).toBe(join(home, '.codex'));
    // ~/.local holds a program's folder (and Muse Code's data folder, moved away here).
    expect(agentFolderOverlap(join(home, '.local'), { ...o, env: { XDG_DATA_HOME: join(root, 'xdg-data') } })).toBe(
      join(home, '.local/bin'),
    );
    expect(agentFolderOverlap(join(home, '.local/bin/x'), o)).toBe(join(home, '.local/bin'));
    expect(agentFolderOverlap(join(home, 'relay-agents/grok'), o)).toBe(join(home, 'relay-agents'));
    // A CLI home moved by its variable.
    expect(agentFolderOverlap(join(root, 'elsewhere'), { ...o, env: { CODEX_HOME: join(root, 'elsewhere/codex') } })).toBe(
      join(root, 'elsewhere/codex'),
    );
    // Cursor's: its config folder, and ~/.cursor, where its hooks and MCP servers stay when that moves.
    expect(agentFolderOverlap(join(home, '.cursor/rules'), o)).toBe(join(home, '.cursor'));
    const moved = { ...o, env: { CURSOR_CONFIG_DIR: join(root, 'elsewhere/cursor') } };
    expect(agentFolderOverlap(join(root, 'elsewhere/cursor/x'), moved)).toBe(join(root, 'elsewhere/cursor'));
    expect(agentFolderOverlap(join(home, '.cursor'), moved)).toBe(join(home, '.cursor'));
    const xdg = { ...o, env: { XDG_CONFIG_HOME: join(root, 'xdg') } };
    expect(agentFolderOverlap(join(root, 'xdg/cursor/rules'), xdg)).toBe(join(root, 'xdg/cursor'));
    // Where it keeps its sign-in on Linux, also with its config folder moved.
    expect(agentFolderOverlap(join(home, '.config/cursor'), moved)).toBe(join(home, '.config/cursor'));
    // And on Windows, in %APPDATA%.
    expect(agentFolderOverlap(join(root, 'appdata/Cursor/x'), { ...o, env: { APPDATA: join(root, 'appdata') } })).toBe(
      join(root, 'appdata/Cursor'),
    );
    // Antigravity's .gemini folder (its hooks, MCP servers, plugins), the user's own and the account's.
    expect(agentFolderOverlap(join(home, '.gemini/config'), o)).toBe(join(home, '.gemini'));
    const account = { ...o, env: { HARNESS_RELAY_ANTIGRAVITY_HOME: join(root, 'accounts/antigravity-a1') } };
    expect(agentFolderOverlap(join(root, 'accounts/antigravity-a1/.gemini/antigravity-cli'), account)).toBe(
      join(root, 'accounts/antigravity-a1/.gemini'),
    );
    expect(agentFolderOverlap(join(home, '.gemini'), account)).toBe(join(home, '.gemini'));
    // Copilot's home (its settings, sign-in state, sessions, hooks), the user's own and the account's.
    expect(agentFolderOverlap(join(home, '.copilot/session-state'), o)).toBe(join(home, '.copilot'));
    const copilot = { ...o, env: { COPILOT_HOME: join(root, 'accounts/copilot-a1') } };
    expect(agentFolderOverlap(join(root, 'accounts/copilot-a1/hooks'), copilot)).toBe(join(root, 'accounts/copilot-a1'));
    expect(agentFolderOverlap(join(home, '.copilot'), copilot)).toBe(join(home, '.copilot'));
    // Muse Code's config and data folders (its settings, sign-in, hooks, MCP servers, plugins, sessions),
    // the user's own (XDG folders, also moved) and the account's.
    expect(agentFolderOverlap(join(home, '.config/muse'), o)).toBe(join(home, '.config/muse'));
    expect(agentFolderOverlap(join(home, '.local'), o)).toBe(join(home, '.local/share/muse'));
    expect(agentFolderOverlap(join(home, '.local/share/muse/sessions'), o)).toBe(join(home, '.local/share/muse'));
    expect(agentFolderOverlap(join(home, '.config/other'), o)).toBeUndefined();
    // The CLIs Harness Relay installed from Settings, each in a folder of its own in the data folder.
    expect(cliFolder(join(root, 'data'))).toBe(join(root, 'data', 'clis'));
    const clis = { ...o, clis: join(root, 'data', 'clis') };
    expect(agentFolderOverlap(join(root, 'data', 'clis', 'codex', 'lib'), clis)).toBe(join(root, 'data', 'clis'));
    expect(agentFolderOverlap(join(root, 'data'), clis)).toBe(join(root, 'data', 'clis'));
    expect(agentFolderOverlap(join(root, 'data', 'worktrees', 'x'), clis)).toBeUndefined();
    // By default, the data folder's.
    expect(agentFolderOverlap(join(cliFolder(), 'grok'), o)).toBe(cliFolder());
    expect(ollamaFolder(join(root, 'data'))).toBe(join(root, 'data', 'ollama'));
    expect(agentFolderOverlap(join(ollamaFolder(), 'runtime'), o)).toBe(ollamaFolder());
    expect(decisionModelFolder(join(root, 'data'))).toBe(join(root, 'data', 'decision-model'));
    expect(managedBrowserFolder(join(root, 'data'))).toBe(join(root, 'data', 'browser-runtime'));
    expect(agentFolderOverlap(join(managedBrowserFolder(), 'chrome'), o)).toBe(managedBrowserFolder());
    // Custom dataDir protects managed runtime folders inside it (used by relaySandboxRefusal).
    const customData = join(root, 'custom-data');
    expect(agentFolderOverlap(join(customData, 'browser-runtime', 'chrome'), { ...o, dataDir: customData })).toBe(
      join(customData, 'browser-runtime'),
    );
    const xdgMuse = { ...o, env: { XDG_CONFIG_HOME: join(root, 'xdg'), XDG_DATA_HOME: join(root, 'xdg-data') } };
    expect(agentFolderOverlap(join(root, 'xdg/muse/skills'), xdgMuse)).toBe(join(root, 'xdg/muse'));
    expect(agentFolderOverlap(join(root, 'xdg-data/muse'), xdgMuse)).toBe(join(root, 'xdg-data/muse'));
    const museAccount = { ...o, env: { HARNESS_RELAY_MUSE_HOME: join(root, 'accounts/muse-a1') } };
    expect(agentFolderOverlap(join(root, 'accounts/muse-a1/config/muse'), museAccount)).toBe(join(root, 'accounts/muse-a1/config/muse'));
    expect(agentFolderOverlap(join(root, 'accounts/muse-a1/data/muse/sessions'), museAccount)).toBe(
      join(root, 'accounts/muse-a1/data/muse'),
    );
    // The account's own folders are refused besides the user's.
    expect(agentFolderOverlap(join(home, '.config/muse'), museAccount)).toBe(join(home, '.config/muse'));
  });

  it("refuses the folder of the other accounts' homes, and a project in one of them", () => {
    const accountsDir = join(root, 'data/accounts');
    const withAccounts = { ...o, accountsDir };
    expect(agentFolderOverlap(join(accountsDir, 'claude-ab12cd34'), withAccounts)).toBe(accountsDir);
    expect(agentFolderOverlap(join(accountsDir, 'codex-ab12cd34/project'), withAccounts)).toBe(accountsDir);
    expect(agentFolderOverlap(join(home, 'projects/app'), withAccounts)).toBeUndefined();
    // With the CLIs' own folder set, the other accounts are in it.
    expect(agentFolderOverlap(join(home, 'relay-agents/claude-ab12cd34'), { ...o, accountsDir: o.agentHome })).toBe(
      join(home, 'relay-agents'),
    );
    // A folder the CLIs' own folder was in before, which may still hold the accounts' folders it had there: refused
    // in a working directory that holds it (which could move them out of the rules' reach), while it is there; a
    // project inside it is fine, as is one beside it — unless it is one of the recorded account folders (`signInHomes`).
    const work = join(home, 'work');
    const earlier = join(work, 'old-agents');
    const oldAccount = join(earlier, 'claude-ab12cd34');
    mkdirSync(oldAccount, { recursive: true });
    const moved = { ...o, formerAgentHomes: [earlier], signInHomes: [oldAccount] };
    expect(agentFolderOverlap(work, moved)).toBe(earlier);
    expect(agentFolderOverlap(earlier, moved)).toBe(earlier);
    expect(agentFolderOverlap(oldAccount, moved)).toBe(oldAccount);
    expect(agentFolderOverlap(join(oldAccount, 'hooks'), moved)).toBe(oldAccount);
    expect(agentFolderOverlap(join(earlier, 'proj'), moved)).toBeUndefined();
    expect(agentFolderOverlap(join(work, 'proj'), moved)).toBeUndefined();
    expect(agentFolderOverlap(work, o)).toBeUndefined();
    // Former folder spelled through a link outside `work` still refuses `work` (compared by real path).
    if (process.platform !== 'win32') {
      const alias = join(root, 'old-agents-alias');
      symlinkSync(earlier, alias);
      expect(agentFolderOverlap(work, { ...o, formerAgentHomes: [alias] })).toBe(alias);
    }
    // Edit-mode refusal for a former folder (or an account folder left in it) explains why and that deleting it lifts the refusal.
    const whyFormerEn = withLang('en', () => relayFolderRefusal({ permission: 'edit', cwd: work }, moved));
    expect(whyFormerEn).toContain('was in before');
    expect(whyFormerEn).toContain(`Delete ${earlier}`);
    const whyFormerZh = withLang('zh-TW', () => relayFolderRefusal({ permission: 'edit', cwd: work }, moved));
    expect(whyFormerZh).toContain('以前待過');
    expect(whyFormerZh).toContain(`刪除「${earlier}」`);
    const whyAccountEn = withLang('en', () => relayFolderRefusal({ permission: 'edit', cwd: oldAccount }, moved));
    expect(whyAccountEn).toContain('was in before');
    expect(whyAccountEn).toContain(`Delete ${oldAccount}`);
    // A current account folder moved elsewhere and linked from the current agentHome or accountsDir refuses with
    // the regular (not former) message; one in a former subfolder of the current agentHome still counts as former.
    if (process.platform !== 'win32') {
      const movedOut = join(root, 'moved-current-account');
      mkdirSync(movedOut, { recursive: true });
      mkdirSync(o.agentHome!, { recursive: true });
      const currentLink = join(o.agentHome!, 'claude-11223344');
      symlinkSync(movedOut, currentLink);
      // Via agentHome alone (accountsDir omitted): regular message.
      const whyAgentHome = withLang('en', () =>
        relayFolderRefusal({ permission: 'edit', cwd: movedOut }, { ...o, signInHomes: [currentLink] }),
      );
      expect(whyAgentHome).toMatch(/where files decide how the members run/);
      expect(whyAgentHome).not.toContain('Delete ');
      // Via accountsDir alone (agentHome omitted): regular message.
      const whyAccountsDir = withLang('en', () =>
        relayFolderRefusal({ permission: 'edit', cwd: movedOut }, { home, env: {}, accountsDir: o.agentHome, signInHomes: [currentLink] }),
      );
      expect(whyAccountsDir).toMatch(/where files decide how the members run/);
      expect(whyAccountsDir).not.toContain('Delete ');
      // Direct match on agentFolders() itself (e.g. a CLI home) also uses the regular (non-former) message.
      const whyCliFolder = withLang('en', () => relayFolderRefusal({ permission: 'edit', cwd: join(home, '.codex') }, o));
      expect(whyCliFolder).toMatch(/where files decide how the members run/);
      expect(whyCliFolder).not.toContain('Delete ');
      // A former folder nested under the current agentHome whose account symlink points outside is still former.
      const nestedFormer = join(o.agentHome!, 'nested-former');
      mkdirSync(nestedFormer, { recursive: true });
      const nestedLink = join(nestedFormer, 'claude-55667788');
      symlinkSync(movedOut, nestedLink);
      const whyNested = withLang('en', () =>
        relayFolderRefusal({ permission: 'edit', cwd: movedOut }, { ...o, signInHomes: [nestedLink] }),
      );
      expect(whyNested).toContain('was in before');
      expect(whyNested).toContain(`Delete ${nestedLink}`);
    }
    rmSync(earlier, { recursive: true });
    expect(agentFolderOverlap(work, { ...o, formerAgentHomes: [earlier] })).toBeUndefined();
    // As the settings give them.
    const options = agentFolderOptions({
      agentHome: o.agentHome!,
      accountsDir: o.agentHome!,
      formerAgentHomes: () => [earlier],
      signInHomes: () => [oldAccount],
      bin: () => '',
      env: () => ({}),
    });
    expect(options.formerAgentHomes).toEqual([earlier]);
    expect(options.signInHomes).toEqual([oldAccount]);
  });

  it.skipIf(process.platform === 'win32')(
    "refuses a working directory that holds a link on the way to the CLIs' own folder, a former one, or a CLI's folder",
    () => {
      const w = join(home, 'link-work');
      const sibling = join(w, 'sibling');
      const elsewhere = join(root, 'elsewhere-targets');
      for (const d of [sibling, join(elsewhere, 'agents'), join(elsewhere, 'old-agents'), join(elsewhere, 'codex')]) {
        mkdirSync(d, { recursive: true });
      }
      symlinkSync(elsewhere, join(w, 'lnk'));
      // Direct link in `w` on the way to `agentHome`.
      const linkedHome = join(w, 'lnk', 'agents');
      expect(agentFolderOverlap(w, { ...o, agentHome: linkedHome })).toBe(linkedHome);
      expect(agentFolderOverlap(sibling, { ...o, agentHome: linkedHome })).toBeUndefined();
      // On case-insensitive macOS, spelling `w` with different letter case in the symlinked path still refuses `w`.
      if (process.platform === 'darwin') {
        const flipped = join(home, 'LINK-WORK', 'lnk', 'agents');
        expect(agentFolderOverlap(w, { ...o, agentHome: flipped })).toBe(flipped);
      }
      // Indirect link: outside `w`, pointing to `w/lnk`.
      symlinkSync(join(w, 'lnk'), join(root, 'indirect-to-w'));
      const indirectHome = join(root, 'indirect-to-w', 'agents');
      expect(agentFolderOverlap(w, { ...o, agentHome: indirectHome })).toBe(indirectHome);
      expect(agentFolderOverlap(sibling, { ...o, agentHome: indirectHome })).toBeUndefined();
      // Reached through `..` after a link into `w/inner` (raw string so `path.join()` does not collapse `to-inner/..`),
      // with NO symlink inside `w` (`w/plain-target` is a plain folder; a run in `w` could still replace `w/inner` with a link).
      const inner = join(w, 'inner');
      mkdirSync(inner, { recursive: true });
      mkdirSync(join(w, 'plain-target'), { recursive: true });
      symlinkSync(inner, join(root, 'to-inner'));
      symlinkSync(`${root}/to-inner/../plain-target`, join(root, 'dotdot-into-w'));
      expect(agentFolderOverlap(w, { ...o, agentHome: join(root, 'dotdot-into-w') })).toBe(join(root, 'dotdot-into-w'));
      expect(agentFolderOverlap(inner, { ...o, agentHome: join(root, 'dotdot-into-w') })).toBeUndefined();
      // Even when `..` steps back out of `w` (`w/inner/../../elsewhere/agents`) with NO symlink in `w` at all,
      // replacing `w/inner` with a symlink in `w` redirects `..`, so `w` must still be refused.
      symlinkSync(`${root}/to-inner/../../elsewhere-targets/agents`, join(root, 'dotdot-out-of-w'));
      expect(agentFolderOverlap(w, { ...o, agentHome: join(root, 'dotdot-out-of-w') })).toBe(join(root, 'dotdot-out-of-w'));
      expect(agentFolderOverlap(inner, { ...o, agentHome: join(root, 'dotdot-out-of-w') })).toBeUndefined();
      // Dangling symlink outside `w` pointing to a not-yet-created path inside `w`: `w` (and a cwd inside it) refused.
      const danglingCodex = join(elsewhere, 'dangling-codex');
      const danglingAgents = join(elsewhere, 'dangling-agents');
      symlinkSync(join(w, 'not-made-codex'), danglingCodex);
      symlinkSync(join(w, 'not-made-agents'), danglingAgents);
      expect(agentFolderOverlap(w, { ...o, env: { CODEX_HOME: danglingCodex } })).toBe(danglingCodex);
      expect(agentFolderOverlap(w, { ...o, agentHome: join(danglingAgents, 'sub') })).toBe(join(danglingAgents, 'sub'));
      expect(agentFolderOverlap(join(w, 'not-made-agents', 'sub', 'proj'), { ...o, agentHome: join(danglingAgents, 'sub') })).toBe(
        join(danglingAgents, 'sub'),
      );
      expect(agentFolderOverlap(sibling, { ...o, env: { CODEX_HOME: danglingCodex } })).toBeUndefined();
      // Former folder reached through `w/lnk`: refused while it exists, allowed once deleted.
      const linkedFormer = join(w, 'lnk', 'old-agents');
      expect(agentFolderOverlap(w, { ...o, formerAgentHomes: [linkedFormer] })).toBe(linkedFormer);
      expect(agentFolderOverlap(sibling, { ...o, formerAgentHomes: [linkedFormer] })).toBeUndefined();
      rmSync(join(elsewhere, 'old-agents'), { recursive: true });
      expect(agentFolderOverlap(w, { ...o, formerAgentHomes: [linkedFormer] })).toBeUndefined();
      // A CLI's folder (`CODEX_HOME`) reached through `w/lnk`.
      expect(agentFolderOverlap(w, { ...o, env: { CODEX_HOME: join(w, 'lnk', 'codex') } })).toBe(join(w, 'lnk', 'codex'));
      // An unrelated loop outside `w` does not falsely refuse `w`.
      symlinkSync(join(root, 'unrelated-b'), join(root, 'unrelated-a'));
      symlinkSync(join(root, 'unrelated-a'), join(root, 'unrelated-b'));
      expect(agentFolderOverlap(w, { ...o, agentHome: join(root, 'unrelated-a') })).toBeUndefined();
    },
  );

  it.skipIf(process.platform === 'win32')('resolves realPath() in O(log m) realpath calls on long unresolvable link paths', () => {
    const base = join(root, 'real-bench');
    const baseLink = join(root, 'real-bench-link');
    mkdirSync(base, { recursive: true });
    symlinkSync(base, baseLink);
    symlinkSync(join(base, 'loop-b'), join(base, 'loop-a'));
    symlinkSync(join(base, 'loop-a'), join(base, 'loop-b'));
    // A long path (~800 chars, ~200 segments) beneath an unresolvable link loop, reached through a symlinked prefix:
    // must stay fast AND resolve the longest existing prefix (`baseLink` → `base`) while keeping the unresolvable tail.
    const tail = Array.from({ length: 200 }, (_, i) => `d${i}`);
    const deep = join(baseLink, 'loop-a', ...tail);
    const t0 = performance.now();
    const out = realPath(deep);
    const elapsed = performance.now() - t0;
    expect(out).toBe(join(base, 'loop-a', ...tail));
    expect(elapsed).toBeLessThan(1000);
  });

  it('sees a folder still to be made through the links and letter case on its way', () => {
    // A link to a CLI's folder, and the folder to be made in it: refused before it exists.
    symlinkSync(join(home, '.codex'), join(home, 'projects/codex-link'));
    expect(agentFolderOverlap(join(home, 'projects/codex-link/new/app'), o)).toBe(join(home, '.codex'));
    expect(
      relayFolderOverlap(join(root, 'relay-link/new'), { install: join(root, 'relay'), data: join(root, 'relay/data') }),
    ).toBeUndefined();
    mkdirSync(join(root, 'relay/data'), { recursive: true });
    symlinkSync(join(root, 'relay'), join(root, 'relay-link'));
    expect(relayFolderOverlap(join(root, 'relay-link/new'), { install: join(root, 'relay'), data: join(root, 'relay/data') })).toBe(
      'install',
    );
    expect(overlaps(join(root, 'relay-link/data/new'), join(root, 'relay/data'))).toBe(true);
  });

  it('is refused in edit mode with its own reason', () => {
    expect(withLang('en', () => relayFolderRefusal({ permission: 'edit', cwd: root }, o))).toMatch(
      /where files decide how the members run/,
    );
    expect(relayFolderRefusal({ permission: 'read-only', cwd: root }, o)).toBeUndefined();
  });
});

describe('finding a CLI and naming protected paths', () => {
  it('finds a command on the PATH, by where it was found and its real path', () => {
    const bin = join(root, 'bin');
    const real = join(root, 'versions');
    mkdirSync(bin, { recursive: true });
    mkdirSync(real, { recursive: true });
    writeFileSync(join(real, 'tool-1.0'), '');
    symlinkSync(join(real, 'tool-1.0'), join(bin, 'tool'));
    expect(commandPaths('tool', { PATH: ['/nowhere', bin].join(delimiter) })).toEqual([join(bin, 'tool'), join(real, 'tool-1.0')]);
    expect(commandPaths(join(bin, 'tool'))).toEqual([join(bin, 'tool'), join(real, 'tool-1.0')]);
    expect(commandPaths('missing-tool', { PATH: bin })).toEqual([]);
    // On Windows, by its extensions; a folder of that name is not the command.
    writeFileSync(join(bin, 'win-tool.EXE'), '');
    mkdirSync(join(bin, 'dir-tool'));
    expect(commandPaths('win-tool', { PATH: bin, PATHEXT: '.COM;.EXE' }, 'win32')).toEqual([join(bin, 'win-tool.EXE')]);
    expect(commandPaths('win-tool', { PATH: bin }, 'linux')).toEqual([]);
    expect(commandPaths('dir-tool', { PATH: bin }, 'linux')).toEqual([]);
  });

  it('flags a path the sandboxes would read as a pattern, and tells overlapping paths', () => {
    expect(patternPath(['/a/b', '/home/me [1]/data/relay.db'])).toBe('/home/me [1]/data/relay.db');
    expect(patternPath(['/a/b*'])).toBe('/a/b*');
    expect(patternPath(['/a/b', '/c'])).toBeUndefined();
    expect(overlaps('/a/b', '/a/b/c')).toBe(true);
    expect(overlaps('/a/b/c', '/a')).toBe(true);
    expect(overlaps('/a/bc', '/a/b')).toBe(false);
  });
});

describe("the turns' own temporary folders", () => {
  it('removes those of turns the server was stopped during, and nothing else, nor what a link in one leads to', () => {
    const tmp = join(root, 'run-tmp');
    const sessions = join(root, 'cursor-account', 'acp-sessions');
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, 'chat.json'), '{}');
    // A Claude Code turn's settings (with an endpoint's key), a Cursor turn's config folder with its link.
    mkdirSync(join(tmp, 'claude-a1B2c3'), { recursive: true });
    writeFileSync(join(tmp, 'claude-a1B2c3', 'settings.json'), '{"env":{"ANTHROPIC_AUTH_TOKEN":"lab-key"}}');
    mkdirSync(join(tmp, 'cursor-x9Y8z7'));
    writeFileSync(join(tmp, 'cursor-x9Y8z7', 'cli-config.json'), '{}');
    symlinkSync(sessions, join(tmp, 'cursor-x9Y8z7', 'acp-sessions'), process.platform === 'win32' ? 'junction' : 'dir');
    writeFileSync(join(tmp, 'hook-abc123.token'), 'old hook token');
    writeFileSync(join(tmp, 'hook-abc123.mjs'), '');
    // What others keep there: shares' clones (cleared by shares), Grok's kept programs.
    mkdirSync(join(tmp, 'share-k1'));
    mkdirSync(join(tmp, 'grok-programs'));
    clearRunTmp(tmp);
    expect(readdirSync(tmp).sort()).toEqual(['grok-programs', 'share-k1']);
    expect(existsSync(join(sessions, 'chat.json'))).toBe(true);
    // None yet: nothing to do.
    expect(() => clearRunTmp(join(root, 'no-tmp-yet'))).not.toThrow();
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('goes on past one it cannot remove, and names it', () => {
    const tmp = join(root, 'run-tmp-locked');
    // Its own folder may not be written in: what is in it cannot be removed.
    mkdirSync(join(tmp, 'claude-l0cked', 'inner'), { recursive: true });
    writeFileSync(join(tmp, 'claude-l0cked', 'inner', 'settings.json'), '{}');
    chmodSync(join(tmp, 'claude-l0cked', 'inner'), 0o500);
    mkdirSync(join(tmp, 'cursor-0pen00'));
    try {
      expect(() => clearRunTmp(tmp)).toThrow(/claude-l0cked/);
      expect(readdirSync(tmp)).toEqual(['claude-l0cked']);
    } finally {
      chmodSync(join(tmp, 'claude-l0cked', 'inner'), 0o700);
    }
  });
});

describe("the relay sandbox's run folders, kept from the other CLIs", () => {
  it('adds them to what agents below full access may not read, once they exist, but not on Windows', () => {
    const data = join(root, 'agent-reads');
    mkdirSync(data, { recursive: true });
    const home = join(root, 'agent-reads-home');
    mkdirSync(home, { recursive: true });
    const at = (platform: NodeJS.Platform) => agentProtectedReads({ platform, home, dataDir: data }).map((p) => resolve(p));
    // Not made yet: nothing to keep.
    expect(at('linux')).not.toContain(join(data, 'relay-sandbox'));
    mkdirSync(join(data, 'relay-sandbox'));
    mkdirSync(join(data, 'srt'));
    expect(at('linux')).toEqual(expect.arrayContaining([join(data, 'relay-sandbox'), join(data, 'srt')]));
    expect(at('darwin')).toEqual(expect.arrayContaining([join(data, 'relay-sandbox'), join(data, 'srt')]));
    // protectedReads(), which the relay sandbox takes for its own runs too, never has them.
    expect(protectedReads({ platform: 'linux', home, dataDir: data }).map((p) => resolve(p))).not.toContain(join(data, 'srt'));
    expect(at('win32')).not.toContain(join(data, 'srt'));
  });
});

describe("Windows' own folders, for a server the desktop app runs in WSL2", () => {
  // As WSL reads them: the Windows user's folder on its C: drive, and the app's install in AppData.
  const winHome = join(root, 'mnt/c/Users/ann');
  const appData = join(winHome, 'AppData');
  const install = join(appData, 'Local/Programs/Harness Relay');
  mkdirSync(join(appData, 'Roaming/Mozilla/Firefox/Profiles'), { recursive: true });
  mkdirSync(install, { recursive: true });
  mkdirSync(join(winHome, 'projects/app'), { recursive: true });
  const env = { RELAY_WINDOWS_PROTECTED: JSON.stringify([appData, install, join(root, 'mnt/c/gone')]) };

  it('reads the list the app gives, and nothing that is not an absolute path that stays where it is', () => {
    // WSL's paths, as the app gives them (POSIX on every system the tests run on).
    const list = ['/mnt/c/Users/ann/AppData', '/mnt/c/Users/ann/AppData/Local/Programs/Harness Relay'];
    expect(windowsProtectedDirs({ RELAY_WINDOWS_PROTECTED: JSON.stringify(list) })).toEqual(list);
    expect(windowsProtectedDirs({})).toEqual([]);
    expect(windowsProtectedDirs({ RELAY_WINDOWS_PROTECTED: 'not json' })).toEqual([]);
    expect(windowsProtectedDirs({ RELAY_WINDOWS_PROTECTED: '{"a":1}' })).toEqual([]);
    expect(
      windowsProtectedDirs({ RELAY_WINDOWS_PROTECTED: JSON.stringify(['relative', 3, '/mnt/c/a/../../etc', '/mnt/c/Users/ann/AppData']) }),
    ).toEqual(['/mnt/c/Users/ann/AppData']);
  });

  // On real folders, given as this system names them: WSL's are Linux's.
  it.skipIf(process.platform === 'win32')('keeps them from every sandbox on Linux (those that exist), and nowhere else', () => {
    const reads = protectedReads({ platform: 'linux', home: join(root, 'linux-home'), dataDir: join(root, 'no-data'), env }).map((p) =>
      resolve(p),
    );
    expect(reads).toContain(appData);
    expect(reads).toContain(install);
    expect(reads).not.toContain(join(root, 'mnt/c/gone'));
    expect(protectedReads({ platform: 'darwin', home: join(root, 'linux-home'), dataDir: join(root, 'no-data'), env })).not.toContain(
      appData,
    );
  });

  it.skipIf(process.platform === 'win32')(
    'refuses edit mode in the Windows home, in what holds it and in AppData, but not in a project there',
    () => {
      const o = { home: join(root, 'linux-home'), env, agentHome: join(root, 'linux-home/relay-agents') };
      expect(agentFolderOverlap(winHome, o)).toBe(appData);
      expect(agentFolderOverlap(join(root, 'mnt/c'), o)).toBe(appData);
      expect(agentFolderOverlap(join(appData, 'Roaming'), o)).toBe(appData);
      expect(agentFolderOverlap(install, o)).toBe(appData);
      expect(agentFolderOverlap(join(winHome, 'projects/app'), o)).toBeUndefined();
      // Outside WSL (no list), as before.
      expect(agentFolderOverlap(winHome, { ...o, env: {} })).toBeUndefined();
    },
  );

  it.skipIf(process.platform === 'win32')(
    'refuses them under another spelling too: Windows finds a folder in any letter case and by its short name',
    () => {
      // A Windows drive's folders as WSL tells them apart: by their file ID, the same for every spelling
      // (here, letter case and the short name ANNSMI~1 for ann).
      const drive = join(root, 'mnt/c');
      const folderId = (p: string) => (p.startsWith(drive) ? p.toLowerCase().replace('/annsmi~1', '/ann') : undefined);
      const o = { home: join(root, 'linux-home'), env, agentHome: join(root, 'linux-home/relay-agents'), folderId };
      expect(agentFolderOverlap(join(drive, 'users/ann'), o)).toBe(appData);
      expect(agentFolderOverlap(join(drive, 'USERS/ANNSMI~1'), o)).toBe(appData);
      expect(agentFolderOverlap(join(drive, 'Users/ANNSMI~1/appdata/Local/Temp/work'), o)).toBe(appData);
      expect(agentFolderOverlap(join(drive, 'users/ann/Projects/app'), o)).toBeUndefined();
      // Off the drives, a spelling is the folder's own.
      expect(agentFolderOverlap(join(root, 'elsewhere/Users/ann'), o)).toBeUndefined();
    },
  );

  it.skipIf(process.platform === 'win32')(
    'refuses a protected folder not made yet under another spelling too, asking for each folder once',
    () => {
      const drive = join(root, 'mnt/c');
      const documents = join(winHome, 'Documents');
      mkdirSync(join(documents, 'projects/app'), { recursive: true });
      // PowerShell 7 never used: its folder is not there.
      const powershell = join(documents, 'PowerShell');
      // Windows' lookup: each name found in any letter case, a folder's real path its identity, none for what is not there.
      const windows = (p: string) => {
        if (!p.startsWith(drive)) return undefined;
        let at = drive;
        for (const name of relative(drive, p).split(sep).filter(Boolean)) {
          const found = readdirSync(at).find((n) => n.toLowerCase() === name.toLowerCase());
          if (!found) return undefined;
          at = join(at, found);
        }
        return at;
      };
      const asked: string[] = [];
      const o = {
        home: join(root, 'linux-home'),
        env: { RELAY_WINDOWS_PROTECTED: JSON.stringify([appData, powershell]) },
        agentHome: join(root, 'linux-home/relay-agents'),
        folderId: (p: string) => {
          asked.push(p);
          return windows(p);
        },
      };
      expect(agentFolderOverlap(join(drive, 'users/ann/documents/powershell'), o)).toBe(powershell);
      expect(agentFolderOverlap(join(drive, 'USERS/Ann/Documents/POWERSHELL/Modules'), o)).toBe(powershell);
      expect(agentFolderOverlap(join(drive, 'users/ann/documents'), o)).toBe(powershell);
      asked.length = 0;
      expect(agentFolderOverlap(join(drive, 'users/ann/documents/projects/app'), o)).toBeUndefined();
      // Over 9P each look takes about a millisecond: each folder once in a check.
      expect(new Set(asked).size).toBe(asked.length);
    },
  );

  it.skipIf(process.platform === 'win32')('tells a folder on a Windows drive by its device and file ID, and none elsewhere', () => {
    const drive = join(root, 'mnt/c');
    const id = driveFolderId(appData, [drive]);
    expect(id).toMatch(/^\d+:\d+$/);
    expect(driveFolderId(join(appData, '.'), [drive])).toBe(id);
    expect(driveFolderId(winHome, [drive])).not.toBe(id);
    expect(driveFolderId(join(drive, 'gone'), [drive])).toBeUndefined();
    expect(driveFolderId(appData, [])).toBeUndefined();
    expect(driveFolderId(join(root, 'linux-home'), [drive])).toBeUndefined();
  });
});

describe("the user's Anthropic config folder (Claude Code's profiles)", () => {
  it('is the one ANTHROPIC_CONFIG_DIR names, else $XDG_CONFIG_HOME/anthropic, else ~/.config/anthropic; a relative one not counted', () => {
    const home = resolve('/home/me');
    expect(userAnthropicDir({ ANTHROPIC_CONFIG_DIR: resolve('/cfg/anth'), XDG_CONFIG_HOME: resolve('/xdg') }, home)).toBe(
      resolve('/cfg/anth'),
    );
    expect(userAnthropicDir({ XDG_CONFIG_HOME: resolve('/xdg') }, home)).toBe(join(resolve('/xdg'), 'anthropic'));
    expect(userAnthropicDir({ XDG_CONFIG_HOME: ' ' }, home)).toBe(join(home, '.config', 'anthropic'));
    expect(userAnthropicDir({ ANTHROPIC_CONFIG_DIR: 'rel/anth', XDG_CONFIG_HOME: 'rel' }, home)).toBe(join(home, '.config', 'anthropic'));
  });

  // A link needs a privilege on Windows; protectedReads() keeps nothing there anyway (above).
  it.skipIf(process.platform === 'win32')('is kept from every agent below full access when it is there, but on Windows', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-anthropic-')));
    try {
      const home = join(root, 'home');
      const data = join(root, 'no-data');
      const user = join(home, '.config', 'anthropic');
      const reads = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv = {}) =>
        protectedReads({ platform, home, dataDir: data, env, computerTokenFile: undefined }).map((p) => resolve(p));
      // Not there yet: nothing to keep.
      expect(reads('darwin')).not.toContain(user);
      mkdirSync(join(user, 'configs'), { recursive: true });
      expect(reads('darwin')).toContain(user);
      expect(reads('linux')).toContain(user);
      // Where the environment puts it, and through a link by both its names.
      const named = join(root, 'named');
      mkdirSync(named);
      const link = join(root, 'link');
      symlinkSync(named, link);
      expect(reads('linux', { ANTHROPIC_CONFIG_DIR: link })).toEqual(expect.arrayContaining([link, named]));
      expect(reads('linux', { ANTHROPIC_CONFIG_DIR: link })).not.toContain(user);
      expect(
        agentProtectedReads({ platform: 'linux', home, dataDir: data, env: {}, computerTokenFile: undefined }).map((p) => resolve(p)),
      ).toContain(user);
      expect(reads('win32')).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('the account folders Harness Relay keeps (signInFolders)', () => {
  it.skipIf(process.platform === 'win32')(
    'are kept from every agent when they exist, by both names, those the server names when none are given',
    async () => {
      const { signInFolders } = await import('../src/server/protect');
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-accounts-')));
      try {
        const home = join(root, 'home');
        const data = join(root, 'no-data');
        const [made, missing] = [join(root, 'agents', 'claude-1a2b3c4d'), join(root, 'agents', 'codex-5e6f7a8b')];
        mkdirSync(made, { recursive: true });
        // Reached through a link to the folder it is in (a CLIs' own folder that is a link): by both names. (Which
        // paths are account folders Harness Relay made is `SettingsStore.signInHomes()`'s to say: test/store.test.ts.)
        symlinkSync(join(root, 'agents'), join(root, 'linked'));
        const through = join(root, 'linked', 'claude-1a2b3c4d');
        const reads = (o: { signInHomes?: string[] } = {}) =>
          protectedReads({ platform: 'linux', home, dataDir: data, env: {}, computerTokenFile: undefined, ...o }).map((p) => resolve(p));
        expect(reads({ signInHomes: [through, missing] })).toEqual(expect.arrayContaining([through, made]));
        expect(reads({ signInHomes: [through, missing] })).not.toContain(missing);
        // None given: the server's, none in tests.
        expect(reads()).not.toContain(made);
        signInFolders.homes = () => [made];
        try {
          expect(reads()).toContain(made);
          expect(
            agentProtectedReads({ platform: 'linux', home, dataDir: data, env: {}, computerTokenFile: undefined }).map((p) => resolve(p)),
          ).toContain(made);
          expect(protectedReads({ platform: 'win32', home, dataDir: data })).toEqual([]);
        } finally {
          signInFolders.homes = undefined;
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    "are those the server names as it starts, made then, each CLI's by its home variable",
    async () => {
      const { signInFolders } = await import('../src/server/protect');
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-accounts-start-')));
      try {
        const made = join(root, 'claude-1a2b3c4d');
        let makes = 0;
        protectSignInFolders({
          signInHomes: () => [made],
          makeSignInHomes: () => {
            makes++;
            mkdirSync(made, { recursive: true });
          },
        });
        expect(makes).toBe(1);
        expect(signInFolders.homeVar?.('claude')).toBe('CLAUDE_CONFIG_DIR');
        expect(signInFolders.homeVar?.('codex')).toBe('CODEX_HOME');
        const reads = protectedReads({
          platform: 'linux',
          home: join(root, 'home'),
          dataDir: join(root, 'data'),
          env: {},
          computerTokenFile: undefined,
        });
        expect(reads).toContain(made);
      } finally {
        signInFolders.homes = undefined;
        signInFolders.homeVar = undefined;
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it('allows edit mode in ~/harnessrelay/chats while still refusing the home folder itself', () => {
    const fakeHome = realpathSync(mkdtempSync(join(tmpdir(), 'relay-chats-protect-')));
    try {
      const chats = join(fakeHome, 'harnessrelay', 'chats');
      mkdirSync(chats, { recursive: true });
      const opts = { home: fakeHome, env: {} };
      expect(relayFolderRefusal({ permission: 'edit', cwd: fakeHome }, opts)).toBeDefined();
      expect(relayFolderRefusal({ permission: 'edit', cwd: chats }, opts)).toBeUndefined();
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  // On real folders, given as this system names them: WSL's RELAY_WINDOWS_PROTECTED entries are POSIX paths.
  it.skipIf(process.platform === 'win32')(
    'allows edit mode in ~/harnessrelay/chats under WSL2 Windows protected dirs while still refusing the Windows home and AppData',
    () => {
      const fakeHome = realpathSync(mkdtempSync(join(tmpdir(), 'relay-chats-wsl-protect-')));
      try {
        const wslHome = join(fakeHome, 'win-user');
        const wslChats = join(wslHome, 'harnessrelay', 'chats');
        const wslProtected = [
          join(wslHome, 'AppData'),
          join(wslHome, 'AppData', 'Roaming', 'Harness Relay'),
          join(wslHome, 'Documents', 'PowerShell'),
        ];
        mkdirSync(wslChats, { recursive: true });
        for (const p of wslProtected) mkdirSync(p, { recursive: true });
        const wslOpts = {
          home: join(fakeHome, 'relay-linux-home'),
          env: { RELAY_WINDOWS_PROTECTED: JSON.stringify(wslProtected) },
        };
        expect(relayFolderRefusal({ permission: 'edit', cwd: wslHome }, wslOpts)).toBeDefined();
        expect(
          relayFolderRefusal({ permission: 'edit', cwd: join(wslHome, 'AppData', 'Roaming', 'Harness Relay') }, wslOpts),
        ).toBeDefined();
        expect(relayFolderRefusal({ permission: 'edit', cwd: wslChats }, wslOpts)).toBeUndefined();
      } finally {
        rmSync(fakeHome, { recursive: true, force: true });
      }
    },
  );
});
