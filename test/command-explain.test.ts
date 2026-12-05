/*
 * An approval card's line in plain words above its command (src/web/commandExplain.ts): what a command
 * does, read from the programs it names, and the line the card shows, the agent's own description first.
 */
import { describe, expect, it } from 'vitest';
import { EXPLAIN_LIMIT, approvalExplanation, explainCommand } from '../src/web/commandExplain';
import { en } from '../src/web/locales/en';
import { zhTW as zh } from '../src/web/locales/zh-TW';

/** The actions as `key` or `key:name`, for short expectations. */
const said = (command: string) => explainCommand(command).map((a) => ('name' in a ? `${a.key}:${a.name}` : a.key));

describe('what a command does', () => {
  it('reads each part of a chained command, in order, each action once', () => {
    expect(said('ls -la && find . -type f | head -40')).toEqual(['look']);
    expect(said('mkdir -p out && cp a.txt out/ && mv out/a.txt out/b.txt; rm -rf tmp')).toEqual(['create', 'copy', 'move', 'delete']);
    expect(said('cat README.md; grep -rn TODO src')).toEqual(['read', 'search']);
    expect(said('curl -sSL https://example.com -o page.html && ssh host uptime')).toEqual(['network', 'remote']);
  });

  it('says nothing of moving into a folder, printing a line or setting a variable', () => {
    expect(said('cd /tmp && echo done')).toEqual([]);
    expect(said('export FOO=1; FOO=2 ls')).toEqual(['look']);
    expect(said('')).toEqual([]);
    expect(said('   ')).toEqual([]);
  });

  it('leaves out what only trims the output of the command before a pipe, but not what writes', () => {
    expect(said('npm test 2>&1 | tail -20 | grep -v notice')).toEqual(['script']);
    expect(said('ls | tee list.txt')).toEqual(['look', 'write']);
    expect(said('ls | xargs rm')).toEqual(['look', 'delete']);
    // First in its part, grep searches.
    expect(said('grep -n x file')).toEqual(['search']);
  });

  it('tells writing to a file from sending output nowhere', () => {
    expect(said('ls > files.txt')).toEqual(['look', 'write']);
    expect(said('ls >> files.txt')).toEqual(['look', 'write']);
    expect(said('ls 2>/dev/null')).toEqual(['look']);
    expect(said('ls >/dev/null 2>&1')).toEqual(['look']);
    expect(said('ls &> /dev/null')).toEqual(['look']);
    expect(said("sed -i '' 's/a/b/' file.txt")).toEqual(['write']);
    expect(said('sed -n 1,20p file.txt')).toEqual(['read']);
    expect(said("perl -pi -e 's/a/b/' f")).toEqual(['write']);
  });

  it('reads git, package managers and code by their subcommand', () => {
    expect(said('git status && git diff')).toEqual(['git-read']);
    expect(said('git -C repo add -A && git commit -m x && git push origin main')).toEqual(['git-save', 'git-push']);
    expect(said('git fetch && git rebase origin/main')).toEqual(['git-fetch', 'git-change']);
    expect(said('npm install && npm run build')).toEqual(['install', 'script']);
    expect(said('pnpm add -D vitest; yarn')).toEqual(['install']);
    expect(said('npm uninstall left-pad')).toEqual(['uninstall']);
    expect(said('npm publish e2e-approval')).toEqual(['publish']);
    expect(said('cargo publish; gem push x.gem; twine upload dist/*')).toEqual(['publish']);
    expect(said('npx -y prettier --check .')).toEqual(['package']);
    expect(said('pip install pandas && pip list')).toEqual(['install', 'look']);
    expect(said('brew uninstall wget')).toEqual(['uninstall']);
    expect(said('sudo pacman -S git')).toEqual(['admin', 'install']);
    expect(said('go test ./... && cargo build')).toEqual(['build']);
    expect(said('python3 -m venv .venv && .venv/bin/python train.py')).toEqual(['code:Python']);
    expect(said('node -e "1" && bun script.ts && bun run dev')).toEqual(['code:Node.js', 'code:Bun', 'script']);
  });

  it('reads past programs that only start another, and sudo', () => {
    expect(said('timeout 120 npx -y hyperframes --version')).toEqual(['package']);
    expect(said('env -i PATH=/bin rm x')).toEqual(['delete']);
    expect(said('sudo -u root rm -rf /var/tmp/x')).toEqual(['admin', 'delete']);
    expect(said('nohup /usr/bin/python3 server.py &')).toEqual(['code:Python']);
  });

  it('reads the commands inside the shell’s blocks and find’s actions', () => {
    expect(said('for f in *.mp4; do ffprobe "$f"; done')).toEqual(['media']);
    expect(said('if test -f x; then rm x; else touch x; fi')).toEqual(['delete', 'create']);
    expect(said('find . -name "*.log" -delete')).toEqual(['look', 'delete']);
    expect(said('find . -name "*.tmp" -exec rm {} \\;')).toEqual(['look', 'delete']);
    expect(said('ls ${HOME}/x')).toEqual(['look']);
    expect(said('{ ls; cat a; }')).toEqual(['look', 'read']);
    expect(said('echo $(git rev-parse HEAD)')).toEqual(['git-read']);
  });

  it('skips a here-document’s lines and comments, and keeps quoted operators in their word', () => {
    const script = ["python3 - <<'EOF'", 'import os', 'os.remove("x")  # rm -rf /', 'EOF', 'ls'].join('\n');
    expect(said(script)).toEqual(['code:Python', 'look']);
    expect(said(['cat <<-END', '\trm -rf /', '\tEND', 'wc -l x'].join('\n'))).toEqual(['read', 'look']);
    expect(said('# rm -rf /\nls')).toEqual(['look']);
    expect(said("grep -e 'a && rm b' file")).toEqual(['search']);
    expect(said('echo "x; rm y"')).toEqual([]);
    expect(said('ls \\\n  -la')).toEqual(['look']);
  });

  it('says a program it does not know by its name, once', () => {
    expect(said('./scripts/check.sh && ./scripts/check.sh && say hello')).toEqual(['program:check.sh', 'program:say']);
    expect(said('/usr/local/bin/RG x')).toEqual(['search']);
    // PowerShell's call of a program by its path (`&`), which keeps a Windows path's backslashes in quotes.
    expect(said('& "C:\\tools\\Git.exe" status')).toEqual(['git-read']);
    expect(said('echo "a\\"b" && ls')).toEqual(['look']);
  });
});

describe('what an approval card says above its command', () => {
  const card = (detail: string, reason?: string, kind = 'command') => ({ kind, detail, ...(reason !== undefined ? { reason } : {}) });

  it('is the agent’s own description, and Relay’s reading of the command beside it', () => {
    expect(approvalExplanation(card('ls', 'List the project files'), zh.approval)).toEqual({
      agent: 'List the project files',
      relay: '這條指令會查看檔案和資料夾。',
    });
    // An agent's words that hide what the command does are checked against what it runs.
    expect(approvalExplanation(card('rm -rf ~/Documents', 'List the project files'), en.approval)).toEqual({
      agent: 'List the project files',
      relay: 'This command will delete files or folders.',
    });
    expect(approvalExplanation(card('/a/b.ts', 'Fix the typo', 'edit'), en.approval)).toEqual({ agent: 'Fix the typo' });
    expect(approvalExplanation(card('echo e2e-approval', 'Print a line'), en.approval)).toEqual({ agent: 'Print a line' });
    // A description that only repeats the command says nothing more.
    expect(approvalExplanation(card('ls -la', ' ls -la '), en.approval)).toEqual({ relay: 'This command will look at files and folders.' });
    expect(approvalExplanation(card('ls', ''), en.approval)).toEqual({ relay: 'This command will look at files and folders.' });
  });

  it('says what the command does, in each language, when the agent said nothing of it', () => {
    expect(approvalExplanation(card('ls && cat a && python3 x.py'), zh.approval).relay).toBe(
      '這條指令會查看檔案和資料夾、讀取檔案內容、執行一段 Python 程式。',
    );
    expect(approvalExplanation(card('ls && cat a && python3 x.py'), en.approval).relay).toBe(
      'This command will look at files and folders, read files, and run Python code.',
    );
    expect(approvalExplanation(card('npm publish e2e-approval'), en.approval).relay).toBe(
      'This command will publish a package for other people to download.',
    );
    expect(approvalExplanation(card('./deploy.sh'), zh.approval).relay).toBe('這條指令會執行 deploy.sh。');
  });

  it(`says at most ${EXPLAIN_LIMIT} actions, and that there is more`, () => {
    const many = 'ls && cat a && grep b c && mkdir d && rm e';
    expect(approvalExplanation(card(many), zh.approval).relay).toBe(
      '這條指令會查看檔案和資料夾、讀取檔案內容、在檔案裡搜尋文字、建立檔案或資料夾等。',
    );
    expect(approvalExplanation(card(many), en.approval).relay).toBe(
      'This command will look at files and folders, read files, search for text in files, create files or folders, and more.',
    );
  });

  it('says nothing of a command that does nothing worth saying, or of a request that is not a command', () => {
    expect(approvalExplanation(card('echo e2e-approval'), en.approval)).toEqual({});
    expect(approvalExplanation(card('/a/b.ts', undefined, 'edit'), en.approval)).toEqual({});
    expect(approvalExplanation({ kind: 'command' }, en.approval)).toEqual({});
  });

  it('has a phrase for every action in both languages', () => {
    expect(Object.keys(en.approval.explain).sort()).toEqual(Object.keys(zh.approval.explain).sort());
    for (const words of [zh.approval.explain, en.approval.explain]) for (const phrase of Object.values(words)) expect(phrase).toBeTruthy();
  });
});
