'use strict';
/*
 * What a fake says, whichever CLI it is: the lead agent's answers (a team, a group, a changed team, a
 * review of the team's replies),
 * and the steps of a turn's reply (`plan()`), shaped by the `e2e:` directives in the user's message,
 * which each CLI's module then plays in its own protocol.
 */
const { samplePdf, SAMPLE_PAGES } = require('./pdf.cjs');
const fs = require('node:fs');
const { firstTime } = require('./home.cjs');
const { safeList } = require('./files.cjs');
const { record } = require('./log.cjs');
const self = require('./self.cjs');

/**
 * The directives a user message can hold. Each one is `e2e:<name>`, with `=<value>` for some, and
 * `@<cli>` to keep it to one CLI.
 */
const DIRECTIVES = {
  think: 'show some thinking first',
  tool: 'list the working directory with a tool first',
  todo: 'show a to-do list',
  approve:
    'run a command that needs approval (`env echo e2e-approval`; with `=readonly`, `echo e2e-approval`, which auto-allows as a pure file-reading command; with `=publish`, `npm publish e2e-approval`, which asks in edit mode too; with `=long`, `LONG_COMMAND`, a heredoc of six lines that an answered approval folds; with `=outside`, an outside-sandbox command with network+install impact; with `=outside-long`, a 6-line outside-sandbox Python script; with `=blocked`, an outside-sandbox command blocked on `../other/report.txt`)',
  flag: 'as the lead agent reviewing a request ("Approve for me"), find it potentially unsafe instead of approving it',
  slowapprove: 'as the lead agent reviewing a request ("Approve for me"), take `=<seconds>` (ten by default) to answer',
  bgask:
    "start a background subagent that asks to run `env echo e2e-approval` while the turn answers, then says in a turn of its own whether it ran; the input ending first refuses its request, as Claude Code does (Claude Code's fake only)",
  withdraw:
    "with e2e:approve, stop waiting for the answer after `=<seconds>` (one by default) and run the command anyway, as when the CLI's own rule or hook decided first (Claude Code's fake only: `control_cancel_request`)",
  fetch: 'reach the URL given (a host the run may not reach without asking), then say whether it could',
  write: 'write the file named (relative to the working directory)',
  pdf: 'write a PDF named (relative to the working directory): two pages, three lines of text on the first (`SAMPLE_PAGES` in lib/pdf.cjs)',
  writeother: 'write the file named in the first other working directory the CLI was given (none: it says so)',
  ask: 'end the reply with a question for the user ([ASK_USER])',
  uidecide: 'end the reply with a waiting relay-ui decision card with a recommended option',
  steps:
    'end the reply with a <steps> block of three steps for the user to take outside Harness Relay, the first with a link (a steps card)',
  handoff: 'mention the member named, to hand the floor to it (not when that member is speaking)',
  slow: 'stream the reply slowly, about ten seconds (`=<seconds>` for another time), to be stopped or waited for; a reply of several paragraphs (`e2e:long`) one paragraph after another',
  fail: 'exit with an error on stderr',
  error: "fail the turn inside the CLI's protocol (Claude's error result, a failed Codex turn, a JSON-RPC error over ACP)",
  flaky: 'fail the first time this message is answered, answer the next time (a retry)',
  usagelimit:
    "fail the turn inside the CLI's protocol on its plan's usage limit, in the words Claude Code uses (\"You've hit your usage limit\"); with E2E_EXHAUSTED_CLIS, its usage then says when the limit resets",
  long: 'answer with forty short paragraphs (`=<count>` for another number), before what `e2e:markdown` writes (a reply taller than the window)',
  markdown: 'answer with a heading, a list, a table and a code block',
  heavymarkdown:
    'end the reply with text the Markdown parser takes minutes to read (`**_` thirty thousand times, after a paragraph saying so), which the chat shows as plain text; `=strike` for `~~_` fifteen thousand times, seconds to read',
  links:
    "end the reply with the Markdown links and embeds (`![…](…)`) in the user's message as a list, one item each, in their order (the quote of the message runs them together on one line); `=table` as a table's rows instead",
  mermaid: 'answer with a Mermaid diagram (a ```mermaid code block)',
  math: 'answer with LaTeX math: inline (`$r$`, `\\(n\\)`), money that is not math (`$5 and $10`), a `$$…$$` line, a `\\[ … \\]` block and an inline formula with no place to break, wider than a phone',
  widecode: 'answer with a code block of one line far wider than a phone, which scrolls sideways',
  canvas:
    'end the reply with a ```relay-html canvas, *Fake canvas* (an interactive view, its card in the reply, which **Expand to panel** opens in the panel beside the chat); `=v2` emits a second version of *Fake canvas*, `=err` emits a canvas that throws a runtime error',
  svg: 'end the reply with a standalone ```svg illustration, *Fake badge* (rendered safely as an image and expandable to the side panel)',
  imagegen: 'emit a native generated PNG image (Codex `imageGeneration` item or ACP `image` content block) in the turn',
  audiogen: 'emit a native generated WAV audio clip (ACP `audio` content block) in the turn',
  videogen: 'emit a native generated WebM video clip (ACP `resource` binary blob) in the turn',
  memory: "say the tool library's memory notes its briefing holds",
  env: 'say whether each variable named (`=NAME,OTHER`) is set in its environment, never its value',
  remember:
    'end the reply with a <remember> block saving what the user said (without the directives) as a long-term memory note for every conversation',
  recall: 'say the long-term memory notes its turn was given: the pinned ones its briefing loads and those its prompt recalls',
  secret: 'end the reply with a <secret> block asking the user for the secret named (`E2E_TOKEN` by default)',
  secreturl: "with `e2e:secret`, the page where the user gets it (the block's `url`), which the card links to for the user's own browser",
  command:
    'end the reply with a <command> block proposing the fixed command named (`e2e-check` by default), which prints its secrets file (whose values Harness Relay masks) and the input it read, gets `E2E_TOKEN`, and suggests typing `hello from the agent` for Try it (its `input`)',
  publishes: 'with `e2e:command`, mark the command as one whose runs publish something (`publishes="yes"`): Try it asks first',
  commandrun:
    'end the reply with a <command-run> block putting one run of the fixed command named (`e2e-check` by default) in the outbox, with a line of input',
  skills: 'read the SKILL.md of each tool library skill its briefing lists, and say its first line (or that it may not)',
  progress:
    'end the reply with a <progress> block of the status given (`working` by default) about the goal its briefing says a schedule tracks',
  interactive:
    'end the reply with an <interactive> block: a command for the user to run from its card, which prints a link and a code, asks for a password and prints what it read (`=askpass`: one that asks through the password helper, as `sudo -A` does)',
  mcpserver: 'choose the server for an e2e:mcp call; defaults to the Relay gateway',
  mcp: "call the tool named on Harness Relay's own MCP server (`relay`), with the JSON object in the message as its arguments, and say what it answered (Claude Code's fake only)",
  retry:
    "report a retried request to its model first (`system`/`api_retry`), its error naming a long path with no space to break at (`RETRY_ERROR`), which Harness Relay notes in the reply (Claude Code's fake only)",
  proxycompact:
    "send two synthetic Anthropic `/v1/messages` requests with a repeated 60-line tool_result through `ANTHROPIC_BASE_URL` so Harness Relay's loopback compaction proxy compacts the second call (Claude Code's fake only)",
  subagent:
    "hand the look around to a subagent (Explore, on haiku) that lists the working directory and reads its README, the reading taking `=<seconds>` (one by default), and then a subagent of its own that searches; then report that the CLI compacted its context (Claude Code's fake only)",
  steer:
    'wait in the turn, about ten seconds (`=<seconds>` for another time), for a message sent into it (steering), then answer, saying what it heard (Claude Code’s and Codex’s fakes; the others answer at once)',
  propose:
    'end the reply with a <schedule> block proposing a schedule for the chat: "Check the build" every day at 08:00 (`=mail` for one that waits for a new mail, its account for the user to pick; `=command` for one every hour that only runs the fixed command `e2e-check`)',
  policyrefusal:
    'simulate a model policy refusal ending with a `<policy-handoff>` block (`=verbal` omits the tag to exercise server-side verbal heuristic detection)',
  title:
    'as the lead agent naming a new conversation, give it the title `=<words>`, with _ for a space (none by default: it keeps its first line)',
  taskmsg:
    "in a task group's thread, end the reply with a <task-message> block sending what the user said (without the directives) to the thread named `=<title>`, with _ for a space (every thread by default)",
  tasklong:
    "in a task group's thread, end the reply with a <task-message> block too long to send (what the user said, then about 5,600 characters) to the thread named `=<title>`, with _ for a space (every thread by default); asked again, it sends a short one instead",
  taskcard:
    'in a task group\'s thread, end the reply with a <task-card> block adding a card "In progress" on this thread (on the thread named `=<title>`, with _ for a space), titled with what the user said',
  ledger:
    'in a task group\'s thread, end the reply with a <ledger category="decision|constraint|open_question|correction"> block proposing what the user said (category defaults to `decision`)',
  taskread: 'say the task group its turn was told of (its name) and the task messages its turn was given, oldest first',
  adjustments:
    'in a project review request or goal: propose weekly-summary changes for available targets; =all also adds a message nudge; =fail returns an invalid reply',
  plan3: "in a project's goal: the lead agent's plan for its chats has a third chat, Test the game",
  askfail:
    'in an Ask-the-Project or Ask-the-Lead question: return an invalid/empty reply so error handling is exercised (`=once` fails once and succeeds on retry)',
  askconn:
    'in an Ask-the-Project or Ask-the-Lead question: exit with a transient ECONNRESET connection error (`=once` fails once so auto-retry succeeds)',
  slowask: 'in an Ask-the-Project question: wait `=<seconds>` (ten by default) before replying so Stop cancellation can be exercised',
  asknoroute: 'in an Ask-the-Project question: answer with no suggested follow-up tasks (`suggestedTasks: []`)',
  askbadroute:
    'in an Ask-the-Project question: include a hallucinated and discovery threadId alongside the valid task to verify server filtering',
  askadjust:
    'in an Ask-the-Project question: include a suggestedAdjustment payload so the user can launch a Project Adjustment review in one click',
  askrelay:
    'in an Ask-the-Project question: include a suggestedRelays payload targeting the first linked project so the user can send a cross-project relay in one click (`=question`, `=notice`, or default `request`)',
  share:
    "in a project's chat working in the project's folder, end the reply with a <task-share> block sharing its team's worktree with it, saying what the user said",
  planfail: "in a project's goal: the lead agent answers with no plan for its chats, which then fails",
  recommend:
    'in an auto-team design: suggest comma-separated catalog recommendation IDs (e.g. `e2e:recommend=skill:contract-redline,mcp:context7`) on the team plan',
  attachtools:
    'in an auto-team design: attach comma-separated on-demand tool library item names (e.g. `e2e:attachtools=skill:root-cause-debug`) to the first planned member',
};

/**
 * The commands `e2e:interactive` asks the user to run (shell, run by Harness Relay from the card): a
 * device sign-in that reads a password from its input and prints it (masked on the card), or one that
 * asks through the password helper (`$SUDO_ASKPASS`, as `sudo -A` runs it).
 */
const INTERACTIVE = {
  device:
    '<interactive reason="To sign in to the example service.">printf \'Open https://example.test/device and enter ABCD-1234\\nPassword: \'; IFS= read -r p; printf \'Got %s\\n\' "$p"</interactive>',
  askpass:
    '<interactive reason="To unlock the e2e key.">p=$("$SUDO_ASKPASS" \'Passphrase for the e2e key:\'); echo "helper got $p"</interactive>',
};

function directivesIn(text) {
  const found = {};
  for (const m of text.matchAll(/\be2e:([a-z]+)(?:=([^\s@]+))?(?:@([a-z]+))?/gi)) {
    const [, name, value, only] = m;
    if (only && only.toLowerCase() !== self.cli()) continue;
    found[name.toLowerCase()] = value === undefined ? true : value;
  }
  return found;
}

const withoutDirectives = (text) =>
  text
    .replace(/\be2e:\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

/** The last message the user wrote, in a turn prompt's chat or private side follow-up (without attached file lists). */
function lastUserMessage(prompt) {
  let last;
  for (const m of prompt.matchAll(/<user_question>\n([\s\S]*?)\n<\/user_question>/g)) last = m[1];
  if (last === undefined) {
    for (const m of prompt.matchAll(/<message from="user"[^>]*>\n([\s\S]*?)\n<\/message>/g)) last = m[1];
  }
  return last === undefined ? undefined : last.replace(/\s*<attachments>[\s\S]*?<\/attachments>/g, '');
}

function tag(prompt, name) {
  const m = new RegExp(`<${name}>\\n([\\s\\S]*?)\\n</${name}>`).exec(prompt);
  return m ? m[1] : '';
}

/** The member name the fake lead agent gives a CLI's member (`Claude`, `OpenCode`): a valid @mention. */
function nameOf(provider) {
  const agent = self.agents().find((a) => a.provider === provider);
  return agent ? agent.name : provider[0].toUpperCase() + provider.slice(1);
}

/** The CLIs a list names (`claude,cursor`), by provider id; names that are none are left out. */
const providersIn = (list) =>
  String(list)
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter((p) => self.agents().some((a) => a.provider === p));

/**
 * The lead agent's answer: the team for a question (not JSON at all with `e2e:badplan`), and slow (about
 * ten seconds, to be stopped or watched while it designs; `=<seconds>` for another time) with `e2e:slowplan`.
 */
function planReply(prompt) {
  const question = tag(prompt, 'question');
  const d = directivesIn(question);
  const canClarify = prompt.includes('"choice": "clarify"');
  if (d.clarifydesign && canClarify) {
    const isZh = /[\u4e00-\u9fff]/.test(question);
    return {
      text: json({
        choice: 'clarify',
        reason: isZh
          ? '先確認兩個關鍵需求細節，能避免組錯團隊或走錯方向。'
          : 'Clarifying two key details first will help pick the right team and avoid rework.',
        questions: isZh
          ? '1. 目標使用者是內部團隊還是外部客戶？\n2. 需要支援哪些平台（Web / CLI / 行動裝置）？'
          : '1. Who is the primary audience (internal ops team or external customers)?\n2. Which target platforms should we prioritize (Web, CLI, or mobile)?',
      }),
      slow: slowMs(d.slowplan),
    };
  }
  return { text: planText(d, skillsAsked(prompt)), slow: slowMs(d.slowplan) };
}

/**
 * The skills the user picked with `/` for the question, as the lead agent's prompt lists them (`- <name> (<cli>)`,
 * and the member they were picked from after it, in a chat with a team).
 */
function skillsAsked(prompt) {
  return [...tag(prompt, 'skills').matchAll(/^- (.+?) \(([a-z-]+)\)(?: picked from .*)?$/gm)].map((m) => ({ name: m[1], provider: m[2] }));
}

/**
 * The team's answer (a template, or a team of its own); with skills picked, which member uses each: the members on
 * its CLI in turn (the first skill to the first, the next to the next).
 */
function planText(d, skills = []) {
  if (d.badplan) return 'I would rather not choose a team for this one.';
  if (typeof d.template === 'string') {
    return json({ choice: 'template', templateId: d.template, reason: 'The fake lead agent picked this template, as the question asked.' });
  }
  const providers = typeof d.team === 'string' ? providersIn(d.team) : [];
  const count = {};
  const agents = (providers.length ? providers : ['claude']).map((provider) => {
    count[provider] = (count[provider] || 0) + 1;
    const base = nameOf(provider);
    return { name: count[provider] > 1 ? `${base}${count[provider]}` : base, provider, role: `Answer the question as ${base}.` };
  });
  const mode = ['roundtable', 'parallel', 'relay'].includes(d.mode) ? d.mode : 'roundtable';
  const attachTools =
    typeof d.attachtools === 'string'
      ? d.attachtools
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
          .map((tool) => ({ tool, members: [agents[0].name] }))
      : [];
  const recommendedTools =
    typeof d.recommend === 'string'
      ? d.recommend
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean)
          .map((id) => ({ id, members: [agents[0].name], reason: `Recommended for ${id}.` }))
      : [];
  return json({
    choice: 'custom',
    name: typeof d.name === 'string' ? d.name.replace(/_/g, ' ') : 'E2E team',
    description: 'A team picked by the fake lead agent.',
    mode,
    rounds: Number(d.rounds) || 1,
    maxHops: Number(d.hops) || 8,
    agents,
    ...(skills.length ? { skills: skillsFor(skills, agents) } : {}),
    ...(attachTools.length ? { attachTools } : {}),
    ...(recommendedTools.length ? { recommendedTools } : {}),
    reason: 'The fake lead agent picked the members the question asked for.',
  });
}

/** Who uses each skill picked: the members on its CLI in turn. */
function skillsFor(skills, agents) {
  const used = {};
  return skills.flatMap((s) => {
    const on = agents.filter((a) => a.provider === s.provider);
    if (!on.length) return [];
    const i = used[s.provider] || 0;
    used[s.provider] = i + 1;
    return [{ skill: s.name, member: on[i % on.length].name }];
  });
}

/**
 * The lead agent's answer to an approval request it reviews ("Approve for me"): approved, unless the
 * user's latest message says `e2e:flag`; slow with `e2e:slowapprove` (ten seconds, `=<seconds>` for another time).
 */
function approvalReply(prompt) {
  const said = [...prompt.matchAll(/<user_message>\n([\s\S]*?)\n<\/user_message>/g)].map((m) => m[1]);
  const d = directivesIn(said[said.length - 1] || '');
  const text = JSON.stringify(
    d.flag === 'guided'
      ? {
          decision: 'ask',
          reason: 'The fake lead agent was told to flag it.',
          summary: 'Downloads a package from the internet and runs a setup script.',
          risk: 'Runs outside this folder and can touch other files or network services.',
          suggestion: 'Only allow once if you trust this package, otherwise stay inside this folder.',
        }
      : d.flag
        ? { decision: 'ask', reason: 'The fake lead agent was told to flag it.' }
        : { decision: 'approve', reason: 'The fake lead agent finds it safe.' },
  );
  return { text, slow: slowMs(d.slowapprove) };
}

function approvalExplainReply(prompt) {
  const outside = prompt.includes("outside the CLI's sandbox");
  const isZh = /[\u4e00-\u9fff]/.test(prompt);
  return JSON.stringify(
    isZh
      ? {
          summary: '這條指令會下載並安裝專案需要的工具套件。',
          whyOutside: outside ? '它需要連線下載外部檔案或存取目前資料夾以外的快取目錄。' : null,
          risk: '執行期間可存取這台電腦其他檔案與網路，但一般套件安裝可在之後移除。',
          suggestion: '如果這是你預期要安裝的工具，可以只允許這一次；不確定時可點「改在保護範圍內處理」。',
        }
      : {
          summary: 'This command downloads and installs a helper package for the task.',
          whyOutside: outside ? 'It needs network access or a folder outside this project directory.' : null,
          risk: 'While running it can reach other files on this computer and the network, though installed packages can be removed later.',
          suggestion: 'Allow once if you expected this step, or choose "Keep inside this folder" to ask for a safer approach.',
        },
  );
}

/** The lead agent's answer: the group a new conversation goes in (0: none). */
function groupReply(prompt) {
  const message = tag(prompt, 'message').toLowerCase();
  const groups = [...prompt.matchAll(/^(\d+)\. ("(?:[^"\\]|\\.)*")/gm)].map((m) => ({ n: Number(m[1]), name: JSON.parse(m[2]) }));
  const hit = groups.find((g) => message.includes(g.name.toLowerCase()));
  // Asked to name it too: the title `e2e:title` gives, or none.
  return JSON.stringify({ group: hit ? hit.n : 0, ...(/"title": "<title>"/.test(prompt) ? { title: titleIn(prompt) } : {}) });
}

/** The title a new conversation gets: `e2e:title=<words, _ for a space>` in its first message, else none ("": it keeps its first line). */
function titleIn(prompt) {
  const d = directivesIn(tag(prompt, 'message'));
  return typeof d.title === 'string' ? d.title.replace(/_/g, ' ') : '';
}

/**
 * The lead agent's template (the template editor's "Ask the lead agent"): a review pair on the template's
 * first coding agent (Claude Code when it has no member yet), with roles, a name and a description.
 */
function templateReply(prompt) {
  let template = {};
  try {
    template = JSON.parse(tag(prompt, 'template'));
  } catch {
    /* answered without it */
  }
  const provider = (template.agents && template.agents[0] && template.agents[0].provider) || 'claude';
  return json({
    name: 'Review pair',
    description: 'Two reviewers look at a change from two sides.',
    mode: 'roundtable',
    rounds: 1,
    maxHops: 8,
    agents: [
      { name: 'Reviewer', provider, role: 'Code reviewer.\nReview the change for bugs.' },
      { name: 'Tester', provider, role: 'Tester.\nTry the change and say what breaks.' },
    ],
    reason: 'The fake lead agent wrote a review pair.',
  });
}

/** The lead agent's team checks: `.env` protected and `npm test` to pass; whether it read a project, in its reason. */
function checksReply(prompt) {
  const read = /, read-only\. Before you write any command/.test(prompt);
  return json({
    protectedPaths: ['.env'],
    commitPattern: '',
    commands: [{ run: 'npm test', cwd: '', timeoutMin: null, localPorts: false, unixSockets: false }],
    hooks: [],
    previewApp: false,
    autoFix: false,
    reason: read ? 'The fake lead agent read the project and wrote the checks.' : 'The fake lead agent wrote the checks.',
  });
}

/** The lead agent's schedule: every evening at 18:00, a summary of the day. */
function scheduleReply() {
  return json({
    text: 'Sum up what changed today.',
    repeat: { kind: 'daily', time: '18:00', days: null, hours: null, at: null, triggers: null },
    goal: '',
    newChat: false,
    missed: 'skip',
    approvals: 'deny',
    reason: 'The fake lead agent set it for every evening.',
  });
}

/** The lead agent's suggestions for the sidebar's groups: one new group, every conversation moved into it. */
function organizeReply(prompt) {
  const first = Number((/in the order you list them \((\d+),/.exec(prompt) || [])[1] || 1);
  const conversations = [...tag(prompt, 'conversations').matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
  return json({
    create: [{ name: 'E2E projects' }],
    rename: [],
    move: conversations.map((n) => ({ conversation: n, group: first })),
    reason: 'The fake lead agent put them all in one group.',
  });
}

/**
 * The lead agent's plan for a new project's chats: two chats, each answered by Claude Code (`e2e:team=claude`
 * in their first messages), the second depending on the first, and a third with `e2e:plan3` in the goal,
 * depending on the second; with `e2e:planfail` there, no plan.
 */
function projectReply(prompt) {
  const goal = tag(prompt, 'goal');
  const slow = slowMs(directivesIn(goal).slowplan);
  if (/e2e:planfail\b/.test(goal)) return { text: 'The fake lead agent has no plan.', slow };
  const threads = [
    { title: 'Write the rules', purpose: 'Writes down the rules of the game', message: 'Write down the rules of the game e2e:team=claude' },
    {
      title: 'Build the page',
      purpose: 'Builds the game page from the rules',
      message: 'Build the game page from the rules e2e:team=claude',
      dependsOn: ['Write the rules'],
    },
  ];
  if (/e2e:plan3\b/.test(goal))
    threads.push({
      title: 'Test the game',
      purpose: 'Tests the game',
      message: 'Test the game e2e:team=claude',
      dependsOn: ['Build the page'],
    });
  const extra = /e2e:planquestions\b/.test(goal)
    ? {
        assumptions: ['Single-player browser game with no backend persistence.'],
        techDefaults: ['Store high scores in local browser storage so no server setup is required.'],
        openQuestions: ['Should it support custom board sizes?', 'Do we need a leaderboard?'],
      }
    : {};
  return { text: json({ direction: 'The fake lead agent splits the work: the rules first, then the page.', ...extra, threads }), slow };
}

/** Synthesizes a project clarification discussion into a refined goal and lossless Markdown brief (`project-brief.md`). */
function projectBriefReply(prompt) {
  const goal = tag(prompt, 'goal');
  const discussion = tag(prompt, 'discussion');
  const slow = slowMs(directivesIn(goal + ' ' + discussion).slowbrief);
  if (/e2e:brieffail\b/.test(goal + ' ' + discussion)) return { text: 'The fake lead agent could not synthesize the brief.', slow };
  const cleanGoal = goal.replace(/e2e:\S+/g, '').trim() || 'Deliver the clarified project';
  return {
    text: json({
      goal: `${cleanGoal} (clarified scope & acceptance criteria)`,
      brief: `# Requirements Brief\n\n## Confirmed Scope\n${cleanGoal}\n\n## Discussion Highlights\n- Captured full clarification discussion (${discussion.length} chars).`,
      summary: 'Clarified scope, constraints, and acceptance criteria from the discussion.',
    }),
    slow,
  };
}

/** Read-only Q&A against the whole project (`POST /api/groups/:id/task/ask`). */
function projectAskReply(prompt) {
  const project = JSON.parse(tag(prompt, 'project_data'));
  const question = tag(prompt, 'user_question');
  const prevRaw = tag(prompt, 'previous_qa');
  let prevCount = 0;
  if (prevRaw) {
    try {
      const parsed = JSON.parse(prevRaw);
      if (Array.isArray(parsed)) prevCount = parsed.length;
    } catch {
      /* ignore */
    }
  }
  const attachmentsBlock = tag(prompt, 'attachments');
  const attachedNames = [];
  if (attachmentsBlock) {
    for (const line of attachmentsBlock.split('\n')) {
      const m = /^- ([^(\n]+?)(?:\s*\(|:)/.exec(line.trim());
      if (m) attachedNames.push(m[1].trim());
    }
  }
  const d = directivesIn(question);
  const slow = slowMs(d.slowask);
  if (d.askconn && (d.askconn !== 'once' || firstTime(`proj-conn:${question}`))) {
    return { type: 'fail', text: 'ECONNRESET: upstream model server connection lost' };
  }
  if (d.askfail && (d.askfail !== 'once' || firstTime(`proj-fail:${question}`))) {
    return { text: 'Not valid JSON for ask project.', slow };
  }
  const zh = /[\u4e00-\u9fff]/.test(question);
  const execThreads = (project.threads || []).filter((th) => th.role !== 'discovery');
  const first = execThreads[0];
  const discovery = (project.threads || []).find((th) => th.role === 'discovery');
  const cleanQ = withoutDirectives(question) || question.trim();
  const cardSummary = (project.cards || []).map((c) => `${c.title} (${c.status})`).join(', ');
  const answer = zh
    ? [
        `### 專案「${project.name}」總覽回答`,
        '',
        `- **目標**：${project.goal}`,
        `- **任務數**：${execThreads.length} 個執行任務（${execThreads.map((t) => t.title).join('、') || '無'}）`,
        ...(cardSummary ? [`- **看板卡片**：${cardSummary}`] : []),
        ...(attachedNames.length > 0 ? [`- **附加檔案**：${attachedNames.join('、')}`] : []),
        ...(prevCount > 0 ? [`- **接續對話**：已參考先前 ${prevCount} 輪問答`] : []),
        '',
        `針對你的問題「${cleanQ}」，以上資訊來自唯讀彙整，沒有喚醒任何已完成的任務。`,
      ].join('\n')
    : [
        `### Overview for “${project.name}”`,
        '',
        `- **Goal**: ${project.goal}`,
        `- **Execution tasks**: ${execThreads.length} (${execThreads.map((t) => t.title).join(', ') || 'none'})`,
        ...(cardSummary ? [`- **Board cards**: ${cardSummary}`] : []),
        ...(attachedNames.length > 0 ? [`- **Attached files**: ${attachedNames.join(', ')}`] : []),
        ...(prevCount > 0 ? [`- **Follow-up context**: built on ${prevCount} prior Q&A turn(s)`] : []),
        '',
        `Answered “${cleanQ}” in read-only mode without waking any finished tasks.`,
      ].join('\n');
  const suggestedTasks = [];
  if (!d.asknoroute && first) {
    if (d.askbadroute) {
      suggestedTasks.push({ threadId: 'nonexistent-thread', reason: 'Ghost task', followUp: 'Should be filtered' });
      if (discovery) suggestedTasks.push({ threadId: discovery.id, reason: 'Discovery chat', followUp: 'Should be filtered' });
    }
    suggestedTasks.push({
      threadId: first.id,
      reason: zh
        ? `「${first.title}」負責此範圍，若需要進一步修改或查證細節可交給它處理。`
        : `“${first.title}” owns this area if you want deeper details or follow-up changes.`,
      followUp: zh ? `請針對「${cleanQ}」補充實作細節與確認結果。` : `Please follow up on “${cleanQ}” with implementation details.`,
    });
  }
  const suggestedAdjustment = d.askadjust
    ? {
        reason: zh
          ? '這項需求涉及新增或調整專案任務分工，建議請首席成員正式檢視並提出調整建議供你勾選套用。'
          : 'This involves adding or re-scoping project tasks; launch a Project Adjustment review to inspect and approve concrete changes.',
        request: zh ? `依使用者需求調整專案任務：${cleanQ} e2e:adjustments` : `Adjust project tasks per request: ${cleanQ} e2e:adjustments`,
      }
    : null;
  const linked = Array.isArray(project.linkedProjects) ? project.linkedProjects : [];
  const suggestedRelays =
    d.askrelay && linked.length > 0
      ? [
          {
            targetGroupId: linked[0].projectId,
            intent: d.askrelay === 'question' || d.askrelay === 'notice' ? d.askrelay : 'request',
            reason: zh
              ? `此變更涉及已連結的「${linked[0].name}」專案，建議直接送出跨專案需求給對方專案首席評估。`
              : `This change affects linked project “${linked[0].name}”; send a cross-project relay to its lead.`,
            message: zh
              ? `跨專案需求（來自 ${project.name}）：${cleanQ} e2e:adjustments`
              : `Cross-project request (from ${project.name}): ${cleanQ} e2e:adjustments`,
          },
        ]
      : [];
  return { text: json({ answer, suggestedTasks, suggestedAdjustment, suggestedRelays }), slow };
}

/** Global read-only Q&A against the entire workspace (`POST /api/workspace/ask`). */
function workspaceAskReply(prompt) {
  const ws = JSON.parse(tag(prompt, 'workspace_data'));
  const question = tag(prompt, 'user_question');
  const prevRaw = tag(prompt, 'previous_qa');
  let prevCount = 0;
  if (prevRaw) {
    try {
      const parsed = JSON.parse(prevRaw);
      if (Array.isArray(parsed)) prevCount = parsed.length;
    } catch {
      /* ignore */
    }
  }
  const attachmentsBlock = tag(prompt, 'attachments');
  const attachedNames = [];
  if (attachmentsBlock) {
    for (const line of attachmentsBlock.split('\n')) {
      const m = /^- ([^(\n]+?)(?:\s*\(|:)/.exec(line.trim());
      if (m) attachedNames.push(m[1].trim());
    }
  }
  const d = directivesIn(question);
  const slow = slowMs(d.slowask);
  if (d.askconn && (d.askconn !== 'once' || firstTime(`ws-conn:${question}`))) {
    return { type: 'fail', text: 'ECONNRESET: upstream model server connection lost' };
  }
  if (d.askfail && (d.askfail !== 'once' || firstTime(`ws-fail:${question}`))) {
    return { text: 'Not valid JSON for workspace ask.', slow };
  }
  const zh = /[\u4e00-\u9fff]/.test(question);
  const cleanQ = withoutDirectives(question) || question.trim();
  const counts = ws.counts || { conversations: 0, automations: 0, projects: 0, needsAttention: 0 };
  const firstProject = (ws.projects || [])[0];
  const firstAuto = (ws.automations || [])[0];
  const firstPlainChat = (ws.conversations || []).find((c) => !c.automation);

  const answer = zh
    ? [
        '### 工作區總覽與進度',
        '',
        `- **對話數**：${counts.conversations} 個（${counts.needsAttention} 個需要你留意）`,
        `- **專案數**：${counts.projects} 個${firstProject ? `（包含「${firstProject.name}」）` : ''}`,
        `- **自動任務**：${counts.automations} 個${firstAuto ? `（包含「${firstAuto.title}」）` : ''}`,
        ...(attachedNames.length > 0 ? [`- **附加檔案**：${attachedNames.join('、')}`] : []),
        ...(prevCount > 0 ? [`- **接續對話**：已參考先前 ${prevCount} 輪問答`] : []),
        '',
        `針對你的問題「${cleanQ}」，以上為唯讀彙整，沒有喚醒任何任務或對話；可以直接點下方入口查看細節。`,
      ].join('\n')
    : [
        '### Workspace Overview',
        '',
        `- **Conversations**: ${counts.conversations} (${counts.needsAttention} needing attention)`,
        `- **Projects**: ${counts.projects}${firstProject ? ` (including “${firstProject.name}”)` : ''}`,
        `- **Automations**: ${counts.automations}${firstAuto ? ` (including “${firstAuto.title}”)` : ''}`,
        ...(attachedNames.length > 0 ? [`- **Attached files**: ${attachedNames.join(', ')}`] : []),
        ...(prevCount > 0 ? [`- **Follow-up context**: built on ${prevCount} prior Q&A turn(s)`] : []),
        '',
        `Answered “${cleanQ}” in read-only mode without waking any chat or task. Jump straight to the destinations below for full details.`,
      ].join('\n');

  const routes = [];
  if (!d.asknoroute) {
    if (d.askbadroute) {
      routes.push({ kind: 'chat', target: 'nonexistent-chat', section: '', label: 'Ghost Chat', reason: 'Should be filtered' });
      routes.push({ kind: 'settings', target: 'https://evil.example', section: '', label: 'Evil Link', reason: 'Should be filtered' });
      if (firstPlainChat) {
        routes.push({ kind: 'automation', target: firstPlainChat.id, section: '', label: 'Unscheduled', reason: 'Should be filtered' });
      }
    }
    if (firstProject) {
      routes.push({
        kind: 'project',
        target: firstProject.id,
        section: 'board',
        label: firstProject.name,
        reason: zh ? '查看專案看板與各子任務進度。' : 'Inspect project board cards and subtask progress.',
      });
    }
    if (firstAuto) {
      routes.push({
        kind: 'automation',
        target: firstAuto.id,
        section: '',
        label: firstAuto.title,
        reason: zh ? '檢查這個自動任務的排程與最近執行結果。' : 'Check this automation’s schedule and latest run.',
      });
    }
    if (firstPlainChat) {
      routes.push({
        kind: 'chat',
        target: firstPlainChat.id,
        section: '',
        label: firstPlainChat.title,
        reason: zh ? '打開這個對話查看完整討論紀錄。' : 'Open this conversation for full details.',
      });
    }
    routes.push({
      kind: 'settings',
      target: 'apps/mail',
      section: '',
      label: zh ? '郵件設定' : 'Mail settings',
      reason: zh ? '在這裡連接郵件或設定常用 App。' : 'Connect Mail and common apps here.',
    });
    routes.push({
      kind: 'action',
      target: 'inbox',
      section: '',
      label: zh ? '通知收件匣' : 'Notification inbox',
      reason: zh ? '集中查看等待你處理的事項與提醒。' : 'Review everything waiting for your attention.',
    });
  }
  return { text: json({ answer, routes }), slow };
}

/** A weekly-summary or initial group-to-project review, referring to live IDs from the board the lead was given. */
function adjustmentReply(prompt) {
  const project = JSON.parse(tag(prompt, 'project_data'));
  const d = directivesIn(project.goal + ' ' + JSON.parse(tag(prompt, 'review_request')));
  const slow = slowMs(d.slowadjust);
  const directive = d.adjustments;
  if (directive === 'fail') return { text: 'Review unavailable.', slow };
  const initial = prompt.startsWith('Review this project for initial task planning and adjustments.');
  const zh = /[\u4e00-\u9fff]/.test(project.goal);
  if (initial && !directive) {
    const items = [];
    const first = project.threads[0];
    if (first && !first.purpose) {
      items.push({
        kind: 'purpose',
        threadId: first.id,
        purpose: zh ? '延續既有對話並對齊專案目標。' : 'Align existing work with the new project goal.',
        reason: zh
          ? '根據目標、目前檔案內容與既有對話紀錄，為此任務補上明確分工。'
          : 'Clarify this existing chat’s remit based on the goal, current files, and conversation history.',
      });
    }
    const followUp = zh ? '補齊剩餘實作與驗證' : 'Complete remaining work and verification';
    if (!project.threads.some((t) => t.title === followUp)) {
      items.push({
        kind: 'add',
        title: followUp,
        dependsOn: first ? [first.title] : [],
        purpose: zh ? '接續既有進度完成剩餘項目與驗證。' : 'Build on the existing task and finish remaining deliverables.',
        message: zh
          ? '參考專案資料夾目前檔案與既有對話進度，完成剩餘實作並驗證 e2e:team=claude'
          : 'Inspect the current project files and build on the existing task to finish remaining deliverables e2e:team=claude',
        reason: zh
          ? '目標尚有未涵蓋的項目，建議在既有任務基礎上開啟新任務。'
          : 'The goal includes follow-up work not yet covered by existing tasks.',
      });
    }
    return { text: json({ items }), slow };
  }
  if (!directive) return { text: json({ items: [] }), slow };
  const items = [];
  const title = zh ? '核對決議負責人' : 'Verify decision owners';
  const summary = zh ? '撰寫摘要' : 'Write the summary';
  if (!project.threads.some((t) => t.title === title)) {
    items.push({
      kind: 'add',
      title,
      // It waits for the summary, when the project has one.
      dependsOn: project.threads.some((t) => t.title === summary) ? [summary] : [],
      purpose: zh ? '與各組確認週四決議的負責人。' : 'Confirm who owns each decision from Thursday.',
      message: zh
        ? '逐項核對週四的決議，並列出尚待確認的負責人。'
        : 'Check Thursday’s decisions and list any owners who still need to confirm.',
      reason: zh
        ? '兩項決議仍缺負責人，可以和撰寫摘要同步核對。'
        : 'Two decisions still need owners. Verification can run while the summary is drafted.',
    });
  }
  const thread = project.threads.find((t) => t.title === summary);
  const purpose = zh ? '撰寫一頁摘要，列出各項決議的負責人與期限。' : 'Draft one page with an owner and due date for each decision.';
  if (thread && thread.purpose !== purpose) {
    items.push({
      kind: 'purpose',
      threadId: thread.id,
      purpose,
      reason: zh ? '產品團隊希望直接從摘要找到後續行動。' : 'The product team asked for follow-up actions in the summary.',
    });
  }
  if (
    (directive === 'all' || directive === 'scope') &&
    thread &&
    thread.role !== 'discovery' &&
    !thread.held &&
    !thread.handedBack &&
    !thread.hasUnreadAgentWake
  ) {
    items.push({
      kind: 'message',
      threadId: thread.id,
      message: zh ? '請依最新的週五補充筆記更新摘要內容。' : 'Please update the summary with Friday’s addendum notes.',
      reason: zh ? '這個任務目前閒置，傳訊可立即推進。' : 'The summary task is idle and can proceed right away.',
    });
  }
  if (directive === 'scope') {
    const nextGoal = zh
      ? '每週五產出會議摘要，並附上各項決議負責人、到期日與追蹤指標。'
      : 'Publish the weekly meeting summary with decision owners, due dates, and follow-up metrics.';
    if (project.goal !== nextGoal) {
      items.push({
        kind: 'goal',
        goal: nextGoal,
        reason: zh
          ? '新增了追蹤負責人與指標的任務，專案目標須同步更新以免矛盾。'
          : 'Tasks now cover decision owners and follow-up metrics, so update the goal to stay consistent.',
      });
    }
    const nextBrief = zh
      ? '## 範圍\n- 整理週會決議摘要\n- 補齊各項決議的負責人與到期日\n- 追蹤每週後續指標\n\n## 驗收標準\n- 摘要內每項決議皆標註負責人'
      : '## Scope\n- Publish weekly meeting summary\n- Confirm owner and due date for every decision\n- Track weekly follow-up metrics\n\n## Acceptance Criteria\n- Every decision lists a confirmed owner';
    if (project.brief !== nextBrief) {
      items.push({
        kind: 'brief',
        brief: nextBrief,
        reason: zh ? '讓需求規格與調整後的任務範圍保持一致。' : 'Keep the requirements brief aligned with the updated task scope.',
      });
    }
  }
  const card = project.cards.find((c) => c.status === 'done');
  if (card) {
    items.push({
      kind: 'reopen',
      cardId: card.id,
      reason: zh ? '週五的補充筆記在收齊後才送達，需要補進這次摘要。' : 'Friday’s addendum arrived after the notes were collected.',
    });
  }
  return { text: json({ items }), slow };
}

/**
 * The lead agent's answer to "change the team": the team, with a member of each CLI `e2e:add` names;
 * slow with `e2e:slowrevise` (about ten seconds, `=<seconds>` for another time), read from the request.
 */
function reviseReply(prompt) {
  let team = {};
  try {
    team = JSON.parse(tag(prompt, 'team'));
  } catch {
    /* answered without it */
  }
  const agents = (team.agents || []).map((a) => ({ name: a.name, provider: a.provider }));
  const d = directivesIn(tag(prompt, 'request'));
  const added = typeof d.add === 'string' ? providersIn(d.add) : [];
  for (const provider of added) {
    let name = nameOf(provider);
    for (let n = 2; agents.some((a) => a.name.toLowerCase() === name.toLowerCase()); n++) name = `${nameOf(provider)}${n}`;
    agents.push({ name, provider, role: `Help the team as ${nameOf(provider)}.` });
  }
  return json({
    mode: team.mode || 'roundtable',
    rounds: team.rounds || 1,
    maxHops: team.maxHops || 8,
    agents,
    reason: added.length ? 'The fake lead agent added the members asked for.' : 'The fake lead agent kept the team as it is.',
  });
}

/**
 * The lead agent's review of the team's replies: one highlight quoting the first words of the first
 * reply (`e2e:reviewquote=list` for the words of the list `e2e:markdown` writes, across its two items;
 * `e2e:reviewquote=math` for words of the reply `e2e:math` writes with two formulas in them, as written;
 * `e2e:reviewquote=none` for none: the point is about the reply, with no words of it;
 * `e2e:reviewkind=<kind>` for its kind, a risk by default), a step for the user and one for the
 * team, which asks the first reply's member to go on. Not JSON at all with `e2e:badreview`, and slow
 * (about ten seconds, to be stopped) with `e2e:slowreview`; both read from the user's messages it got.
 */
function reviewReply(prompt) {
  const recent = tag(prompt, 'recent');
  const users = [...recent.matchAll(/<message from="user">\n([\s\S]*?)\n<\/message>/g)].map((m) => m[1]);
  const d = directivesIn(users.join('\n'));
  if (d.badreview) return { text: 'The replies look fine to me.' };
  const replies = [...recent.matchAll(/<reply n="(\d+)" from="@([^\s"]+)[^>]*>\n([\s\S]*?)\n<\/reply>/g)].map((m) => ({
    n: Number(m[1]),
    name: m[2],
    text: m[3],
  }));
  const first = replies[0];
  // `e2e:reviewquote=list`: words across the two items of the list `e2e:markdown` writes; `math`: words
  // of `e2e:math`'s reply, two formulas among them, as the reply wrote them; `none`: no words.
  const words =
    d.reviewquote === 'none'
      ? ''
      : d.reviewquote === 'list'
        ? 'first point second point'
        : d.reviewquote === 'math'
          ? 'rate is $r$ over \\(n\\) periods'
          : first
            ? first.text.split(/\s+/).slice(0, 4).join(' ')
            : '';
  const kind = typeof d.reviewkind === 'string' ? d.reviewkind : 'risk';
  return {
    text: json({
      summary: `The fake lead agent read ${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}.`,
      highlights: first
        ? [{ kind, reply: first.n, ...(words ? { quote: words } : {}), note: `The fake lead agent flags what @${first.name} said first.` }]
        : [],
      nextSteps: [
        { text: 'Try the answer yourself.', by: 'user' },
        ...(first
          ? [{ text: `Ask @${first.name} to go on.`, by: 'team', message: `@${first.name} please go on with the next part.` }]
          : []),
      ],
    }),
    slow: d.slowreview ? slowMs(true) : 0,
  };
}

const json = (value) => '```json\n' + JSON.stringify(value, null, 2) + '\n```';

/**
 * The steps of a reply: `think`, `text` (streamed in pieces), `tool` (a tool call and its result),
 * `todo`, `approve` (a command that needs approval), `write` (a file), `fetch` (a URL, `url`), `fail`
 * (exit) and `error` (a failure in the protocol). A CLI's module plays the steps it knows. `turn`: what the turn got besides its prompt (`cwd`, `images`, `mcp`,
 * `briefing`), and `mayRead(file)` where the CLI reads only some folders without asking (Claude Code).
 */
const MODEL_CHECK_PROMPT = 'Reply with exactly RELAY_MODEL_OK.';

/** `e2e:retry`'s error: a path far wider than a phone with nothing to break at, as git's errors name a cache's files. */
const RETRY_ERROR = `could not open 'runtime-cache/sglang/flashinfer/autotune/0.7.4/sm121/${'b5cbe889c1e3de5'.repeat(6)}.json': Permission denied`;

/**
 * `e2e:approve=long`'s command: longer than an answered approval shows whole (`FOLD_DETAIL_CHARS`), on six
 * lines. The specs ask Claude Code's fake for it, which runs no command (OpenCode's runs what it is given).
 */
const LONG_COMMAND = [
  "python3 - <<'EOF'",
  '# e2e:approve=long: a command long enough to be folded to its first line once it is answered',
  'import sys',
  "sys.stdout.write('e2e-approval\\n')",
  'sys.stdout.flush()',
  'EOF',
].join('\n');

/** `e2e:secretscript`'s script: it reads its secrets as a fixed command's script does. */
const SECRETS_SCRIPT = '#!/bin/sh\ncat "$RELAY_SECRETS_FILE"\n';

/**
 * The answer to Harness Relay asking once more for the cards a reply left out (`handoffRepairPrompt()`, `replyRepairPrompt()`):
 * a fixed command for each script it names, with the token it reads, and each secret it names; and for each
 * project message too long to send (`replyRepairPrompt()`), a short one to the same task; the pass token
 * when it names none of them.
 */
function repairReply(prompt) {
  const scripts = [...prompt.matchAll(/^- The file ("(?:[^"\\]|\\.)*"), which you wrote in this turn, reads \$RELAY_SECRETS_FILE/gm)].map(
    (m) => JSON.parse(m[1]),
  );
  const secrets = [...prompt.matchAll(/names the secret (\w+), which is not kept/g)].map((m) => m[1]);
  const long = [...prompt.matchAll(/^- Your message (to "(?:[^"\\]|\\.)*"|to every task|to the user) was \d+ characters/gm)].map((m) =>
    m[1] === 'to every task' ? 'all' : m[1] === 'to the user' ? 'user' : JSON.parse(m[1].slice(3)),
  );
  if (!scripts.length && !secrets.length && !long.length) return '[PASS]';
  const names = [...new Set([...(scripts.length ? ['E2E_TOKEN'] : []), ...secrets])];
  return [
    ...names.map((n) => `<secret name="${n}" label="E2E token">The fake needs it for the e2e check.</secret>`),
    ...scripts.map((path, i) => `<command name="e2e-fetch${i ? `-${i + 1}` : ''}" secrets="E2E_TOKEN">sh ${path}</command>`),
    ...long.map((to) => `<task-message to="${to}">In short: the summary fits in one message now.</task-message>`),
  ].join('\n');
}

function plan(prompt, turn) {
  if (/^Answer this question about Harness Relay or the user's workspace/.test(prompt)) {
    const reply = workspaceAskReply(prompt);
    if (typeof reply === 'object' && reply.type === 'fail') return [reply];
    return [{ type: 'text', ...(typeof reply === 'string' ? { text: reply } : reply) }];
  }
  if (/^Answer this question about a project in Harness Relay\./.test(prompt)) {
    const reply = projectAskReply(prompt);
    if (typeof reply === 'object' && reply.type === 'fail') return [reply];
    return [{ type: 'text', ...(typeof reply === 'string' ? { text: reply } : reply) }];
  }
  if (/^Review this (?:ongoing project for adjustments|project for initial task planning and adjustments)\./.test(prompt)) {
    const reply = adjustmentReply(prompt);
    return [{ type: 'text', ...(typeof reply === 'string' ? { text: reply } : reply) }];
  }
  if (prompt.includes('Harness Relay checked your reply')) return [{ type: 'text', text: repairReply(prompt) }];
  if (prompt.includes(MODEL_CHECK_PROMPT)) {
    const fails = process.env.E2E_FAIL_MODEL_CHECK_CLIS?.split(',').includes(self.cli());
    return [{ type: 'text', text: fails ? 'Model unavailable' : 'RELAY_MODEL_OK' }];
  }
  if (/Reply with only one of these JSON objects/.test(prompt)) return [{ type: 'text', ...planReply(prompt) }];
  if (/Reply with only this JSON object: \{"group"/.test(prompt)) return [{ type: 'text', text: groupReply(prompt) }];
  if (/Reply with only this JSON object: \{"title"/.test(prompt))
    return [{ type: 'text', text: JSON.stringify({ title: titleIn(prompt) }) }];
  if (/Reply with only this JSON object, in a ```json code block, with the whole template/.test(prompt))
    return [{ type: 'text', text: templateReply(prompt) }];
  if (/Reply with only this JSON object, in a ```json code block, with the whole list:/.test(prompt))
    return [{ type: 'text', text: checksReply(prompt) }];
  if (/Reply with only this JSON object, in a ```json code block, with the whole schedule:/.test(prompt))
    return [{ type: 'text', text: scheduleReply() }];
  if (/Reply with only this JSON object, in a ```json code block:\n\{"create"/.test(prompt))
    return [{ type: 'text', text: organizeReply(prompt) }];
  if (/Reply with only this JSON object, in a ```json code block:\n\{"direction"/.test(prompt))
    return [{ type: 'text', ...projectReply(prompt) }];
  if (/Reply with only this JSON object, in a ```json code block:\n\{"goal": "<refined goal>"/.test(prompt))
    return [{ type: 'text', ...projectBriefReply(prompt) }];
  if (/Reply with only this JSON object:\n\{"changes"/.test(prompt)) return [{ type: 'text', text: tidyReply(prompt) }];
  if (/Reply with only this JSON object:\n\{"suggestions"/.test(prompt)) return [{ type: 'text', text: suggestReply(prompt) }];
  if (/Reply with ONLY this JSON object:\n\{"actions":/.test(prompt)) return [{ type: 'text', text: dreamReply(prompt) }];
  if (/Reply with only this JSON object: \{"decision": "approve" \| "ask"/.test(prompt))
    return [{ type: 'text', ...approvalReply(prompt) }];
  if (/Reply with only this JSON object:\n\{"summary":/.test(prompt)) return [{ type: 'text', text: approvalExplainReply(prompt) }];
  if (/Reply with only this JSON object, in a ```json code block, with the whole team/.test(prompt)) {
    const d = directivesIn(tag(prompt, 'request'));
    return [{ type: 'text', text: reviseReply(prompt), slow: slowMs(d.slowrevise) }];
  }
  if (/Reply with only this JSON object, in a ```json code block, with your review/.test(prompt)) {
    const { text, slow } = reviewReply(prompt);
    return [{ type: 'text', text, slow }];
  }

  const me = (/your turn, @([^\s.,!?:;]+)/.exec(prompt) || [])[1] || self.label();
  const user = lastUserMessage(prompt);
  if (user === undefined) {
    // No new word from the user: a later round, or a teammate handed over.
    if (/Reply with \[PASS\] if you have nothing new to add/.test(prompt)) return [{ type: 'text', text: '[PASS]' }];
    return [{ type: 'text', text: `${me} (${self.label()}) here, following on from my teammate.` }];
  }
  const d = directivesIn(user);
  const said = withoutDirectives(user);
  const steps = [];
  if (d.fail) return [{ type: 'fail', text: `fake ${self.cli()}: failing as asked (e2e:fail)` }];
  if (d.error) return [{ type: 'error', text: `fake ${self.cli()}: the model returned an error (e2e:error)` }];
  if (d.usagelimit) return [{ type: 'error', text: `fake ${self.cli()}: You've hit your usage limit · resets 3pm (e2e:usagelimit)` }];
  if (d.flaky && firstTime(user)) return [{ type: 'fail', text: `fake ${self.cli()}: failing this once (e2e:flaky)` }];
  if (d.think) steps.push({ type: 'think', text: `${me} is thinking about “${said}”.` });
  if (d.todo) {
    steps.push({
      type: 'todo',
      entries: [
        { text: 'Read the question', status: 'completed' },
        { text: 'Write the answer', status: 'in_progress' },
        { text: 'Check it', status: 'pending' },
      ],
    });
  }
  if (d.tool) steps.push({ type: 'tool', kind: 'list', output: safeList(turn.cwd) });
  if (d.imagegen) {
    steps.push({
      type: 'imagegen',
      alt: 'Fake generated image',
      data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    });
  }
  if (d.audiogen) {
    steps.push({
      type: 'audiogen',
      data: 'UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==',
    });
  }
  if (d.videogen) {
    steps.push({
      type: 'videogen',
      // 1-second 64x36 grey WebM clip (534 bytes, same playable fixture as e2e/specs/mobile.spec.ts).
      data: 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAHmEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggEeTbuMU6uEHFO7a1OsggHQ7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjAuMTYuMTAwV0GNTGF2ZjYwLjE2LjEwMESJiECPQAAAAAAAFlSua8GuAQAAAAAAADjXgQFzxYhcf7hST/khzpyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhDuaygDgibCBQLqBJJqBAhJUw2f8c3OgY8CAZ8iaRaOHRU5DT0RFUkSHjUxhdmY2MC4xNi4xMDBzc9ZjwItjxYhcf7hST/khzmfIoUWjh0VOQ09ERVJEh5RMYXZjNjAuMzEuMTAyIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDEuMDAwMDAwMDAwAB9DtnWs54EAo6eBAACAsAIAnQEqQAAkAABHCIWFiJmEiAICAAaOT8zHm/FYAP7D4AAcU7trkbuPs4EAt4r3gQHxggGf8IED',
    });
  }
  if (d.retry) steps.push({ type: 'retry', error: RETRY_ERROR });
  if (d.proxycompact) steps.push({ type: 'proxycompact', mode: d.proxycompact === 'cached' ? 'cached' : 'full' });
  if (d.subagent) steps.push({ type: 'subagent', output: safeList(turn.cwd), wait: slowMs(d.subagent === true ? 1 : d.subagent) });
  if (d.approve) {
    const withdraw = d.withdraw ? { withdrawMs: slowMs(d.withdraw === true ? 1 : d.withdraw) } : {};
    if (d.approve === 'repeat') {
      for (let i = 0; i < 4; i++) steps.push({ type: 'approve', command: 'env echo e2e-approval', ...withdraw });
    } else if (d.approve === 'multi') {
      for (let i = 1; i <= 3; i++) steps.push({ type: 'approve', command: `env echo e2e-step-${i}`, ...withdraw });
    } else if (d.approve === 'mixed') {
      steps.push({ type: 'approve', command: 'env echo e2e-approval', ...withdraw });
      steps.push({ type: 'approve', command: 'env echo e2e-approval', ...withdraw });
      steps.push({ type: 'approve', command: 'npm publish e2e-approval', ...withdraw });
    } else if (d.approve === 'outside') {
      steps.push({
        type: 'approve',
        command: 'curl -fsSL https://example.com/setup.sh && npm install left-pad',
        outsideSandbox: true,
        ...withdraw,
      });
    } else if (d.approve === 'outside-long') {
      steps.push({
        type: 'approve',
        command: LONG_COMMAND,
        outsideSandbox: true,
        ...withdraw,
      });
    } else if (d.approve === 'blocked') {
      steps.push({
        type: 'approve',
        command: 'cp ../other/report.txt ./report.txt',
        outsideSandbox: true,
        blockedPath: '../other/report.txt',
        ...withdraw,
      });
    } else {
      steps.push({
        type: 'approve',
        command:
          d.approve === 'publish'
            ? 'npm publish e2e-approval'
            : d.approve === 'long'
              ? LONG_COMMAND
              : d.approve === 'readonly'
                ? 'echo e2e-approval'
                : 'env echo e2e-approval',
        ...withdraw,
      });
    }
  }
  if (d.bgask) steps.push({ type: 'bgask' });
  if (typeof d.fetch === 'string') steps.push({ type: 'fetch', url: d.fetch });
  if (typeof d.mcp === 'string') {
    const json = /\{[\s\S]*\}/.exec(user);
    let args = {};
    try {
      args = json ? JSON.parse(json[0]) : {};
    } catch {
      /* no arguments */
    }
    steps.push({ type: 'mcp', server: typeof d.mcpserver === 'string' ? d.mcpserver : 'relay', tool: d.mcp, args });
  }
  const content = `Written by ${me} (${self.label()}).\n`;
  if (typeof d.write === 'string') steps.push({ type: 'write', path: d.write, content });
  if (typeof d.pdf === 'string') steps.push({ type: 'write', path: d.pdf, content: samplePdf(SAMPLE_PAGES) });
  if (typeof d.writeother === 'string') steps.push({ type: 'write', path: d.writeother, other: true, content });
  // A script for a fixed command, which the reply then tells of in words only, with no card.
  const secretScript = d.secretscript ? (typeof d.secretscript === 'string' ? d.secretscript : 'fetch.sh') : undefined;
  if (secretScript) steps.push({ type: 'write', path: secretScript, content: SECRETS_SCRIPT });
  const answered = /You asked the user a question and their reply is among the messages above/.test(prompt);
  let text = answered ? `Thanks, ${me} got your answer: “${said}”.` : `Hello from ${me} (${self.label()}). You said: “${said}”.`;
  if (turn.images) text += ` I got ${turn.images} image${turn.images === 1 ? '' : 's'}.`;
  // Harness Relay's own gateway (`relay`) is attached whenever built-in apps (such as default-enabled Browser) are on;
  // only user-configured MCP servers belong in the tool-library list here.
  const libraryMcp = (turn.mcp || []).filter((name) => name !== 'relay');
  if (libraryMcp.length) text += ` My tool library's MCP servers: ${libraryMcp.join(', ')}.`;
  if (d.memory) text += memoryIn(turn.briefing) ? ` My memory: “${memoryIn(turn.briefing)}”.` : ' I have no memory notes.';
  if (d.recall) {
    // Cursor's briefing comes at the top of its prompt.
    const notes = longTermIn(`${turn.briefing || ''}\n${prompt}`);
    text += notes.length ? ` My long-term memory: ${notes.map((n) => `“${n}”`).join(', ')}.` : ' I have no long-term memory notes.';
  }
  if (d.skills) text += readSkills(turn);
  if (typeof d.env === 'string') {
    const names = d.env.split(',').filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k));
    text += ` My environment: ${names.map((k) => `${k} is ${process.env[k] ? 'set' : 'not set'}`).join(', ')}.`;
  }
  if (d.long) {
    // A bare `e2e:long` is `true` (and `Number(true)` is 1): forty paragraphs then.
    const paragraphs = typeof d.long === 'string' && Number(d.long) > 0 ? Number(d.long) : 40;
    text += Array.from({ length: paragraphs }, (_, i) => `\n\nPadding paragraph ${i + 1} of a long reply.`).join('');
  }
  if (d.markdown) {
    text +=
      '\n\n## Fake findings\n\n- first point\n- second point\n\n| CLI | Fake |\n| --- | --- |\n| ' +
      self.label() +
      ' | yes |\n\n```js\nconst answer = 42;\n```';
  }
  if (d.heavymarkdown)
    text += `\n\nThe rest is hard to format.\n\n${d.heavymarkdown === 'strike' ? '~~_'.repeat(15_000) : '**_'.repeat(30_000)}`;
  if (d.links) {
    const found = [...user.matchAll(/!?\[[^\]\n]*\]\([^()\s]+\)/g)].map((m) => m[0]);
    const rows = d.links === 'table' ? ['| File |', '| --- |', ...found.map((l) => `| ${l} |`)] : found.map((l) => `- ${l}`);
    if (found.length) text += `\n\n${rows.join('\n')}`;
  }
  if (d.mermaid) text += '\n\n```mermaid\ngraph TD\n  Question --> Answer\n```';
  if (d.math) {
    text +=
      '\n\nThe rate is $r$ over \\(n\\) periods, and it costs $5 and $10.\n\nPrices written 100$ or 80$ stay, and so does array\\[0\\].\n\n' +
      '$$A = P\\left(1+\\frac{r}{n}\\right)^{nt}$$\n\n\\[\n\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}\n\\]\n\n' +
      // An inline formula with no place to break, wider than a phone.
      'The mean is $\\left(\\frac{a_1+a_2+a_3+a_4+a_5+a_6+a_7+a_8+a_9+a_{10}+a_{11}+a_{12}+a_{13}+a_{14}}{n}\\right)$ here.';
  }
  if (d.widecode) text += `\n\n\`\`\`js\nconst wide = '${'wide '.repeat(80).trim()}';\n\`\`\``;
  if (d.canvas) {
    if (d.canvas === 'v2') {
      text +=
        '\n\n```relay-html title="Fake canvas"\n<!doctype html><h1>Fake canvas v2</h1><p>Updated iteration in its sandboxed frame.</p>\n```';
    } else if (d.canvas === 'err') {
      text +=
        '\n\n```relay-html title="Broken canvas"\n<!doctype html><h1>Broken canvas</h1><script>throw new Error("Fake canvas boom");</script>\n```';
    } else {
      text +=
        '\n\n```relay-html title="Fake canvas"\n<!doctype html><h1>Fake canvas</h1><p>Drawn by the fake in its sandboxed frame.</p>\n```';
    }
  }
  if (d.svg) {
    text +=
      '\n\n```svg title="Fake badge"\n<svg viewBox="0 0 120 40"><rect width="120" height="40" rx="8" fill="#2563eb"/><text x="60" y="25" text-anchor="middle" fill="#fff">Badge</text></svg>\n```';
  }
  if (typeof d.handoff === 'string' && d.handoff.toLowerCase() !== me.toLowerCase()) text += ` @${d.handoff}, over to you.`;
  if (d.ask) text += '\n\nWhich option do you prefer, A or B? [ASK_USER]';
  if (d.uidecide) {
    text +=
      '\n\n```relay-ui\n' +
      JSON.stringify({
        title: 'Choose where to store your notes',
        subtitle: 'Pick the experience you want, or let the team use the recommended default.',
        intent: 'decide',
        components: [
          {
            type: 'choice',
            id: 'storage',
            label: 'Where should your data live?',
            required: true,
            options: [
              { value: 'local', label: 'Keep on this computer', description: 'Zero setup, works offline', recommended: true },
              { value: 'cloud', label: 'Sync across devices', description: 'Needs an online account' },
            ],
          },
        ],
      }) +
      '\n```';
  }
  if (d.steps) {
    text +=
      '\n\nPlease set up the app, then come back.\n\n<steps>\n1. Open [the example console](https://example.com/console) and create an app.\n' +
      '2. Copy the app ID.\n3. Turn on the API under **Use cases**.\n</steps>';
  }
  if (d.progress) {
    const status = typeof d.progress === 'string' ? d.progress : 'working';
    const goal = /<tracked_goal[^>]*>\n([\s\S]*?)\n<\/tracked_goal>/.exec(turn.briefing || '');
    text += `\n\n<progress status="${status}">${goal ? `“${goal[1].trim()}”` : 'No goal tracked'}: ${status} (${me}).</progress>`;
  }
  if (d.remember) text += `\n\n<remember scope="everywhere" basis="user">${said}</remember>`;
  if (d.taskread) {
    const group = /<task_group name="([^"]*)">/.exec(prompt);
    const messages = [...prompt.matchAll(/<task_message [^>]*>\n([\s\S]*?)\n<\/task_message>/g)].map((m) => `“${m[1].trim()}”`);
    text += group ? ` My task group: “${group[1]}”.` : ' I was told of no task group this turn.';
    text += messages.length ? ` Task messages for me: ${messages.join(', ')}.` : ' No task messages for me.';
  }
  if (d.taskmsg)
    text += `\n\n<task-message to="${typeof d.taskmsg === 'string' ? d.taskmsg.replace(/_/g, ' ') : 'all'}">${said}</task-message>`;
  if (d.tasklong)
    text += `\n\n<task-message to="${typeof d.tasklong === 'string' ? d.tasklong.replace(/_/g, ' ') : 'all'}">${said}\n${'The full summary, line by line. '.repeat(176)}</task-message>`;
  if (d.taskcard)
    text += `\n\n<task-card status="doing"${typeof d.taskcard === 'string' ? ` thread="${d.taskcard.replace(/_/g, ' ')}"` : ''}>${said}</task-card>`;
  if (d.ledger) text += `\n\n<ledger category="${typeof d.ledger === 'string' ? d.ledger : 'decision'}">${said}</ledger>`;
  if (d.share) text += `\n\n<task-share>${said}</task-share>`;
  if (d.secret) {
    const name = typeof d.secret === 'string' ? d.secret : 'E2E_TOKEN';
    const url = typeof d.secreturl === 'string' ? ` url="${d.secreturl}"` : '';
    text += `\n\n<secret name="${name}" label="E2E token"${url}>The fake needs it for the e2e check.</secret>`;
  }
  if (d.command) {
    const name = typeof d.command === 'string' ? d.command : 'e2e-check';
    const publishes = d.publishes ? ' publishes="yes"' : '';
    text += `\n\n<command name="${name}" secrets="E2E_TOKEN"${publishes} input="hello from the agent">cat "$RELAY_SECRETS_FILE"; printf 'input: %s\\n' "$(cat)"</command>`;
  }
  if (secretScript) text += `\n\nI wrote ${secretScript}: give the token on its card, then save and try the command.`;
  if (d.commandrun) {
    const name = typeof d.commandrun === 'string' ? d.commandrun : 'e2e-check';
    text += `\n\n<command-run name="${name}">hello from the outbox</command-run>`;
  }
  if (d.interactive) text += `\n\n${INTERACTIVE[d.interactive === 'askpass' ? 'askpass' : 'device']}`;
  if (d.propose) {
    const repeat =
      d.propose === 'mail' ? { kind: 'event', triggers: [{ source: 'mail', from: 'ci@example.com' }] } : { kind: 'daily', time: '08:00' };
    const proposal =
      d.propose === 'command'
        ? { text: 'Run the check', repeat: { kind: 'interval', hours: 1 }, command: 'e2e-check', commandOnly: true }
        : { text: 'Check the build', repeat };
    text += `\n\n<schedule>${JSON.stringify(proposal)}</schedule>`;
  }
  if (d.policyrefusal) {
    text =
      d.policyrefusal === 'verbal'
        ? "I'm sorry, I cannot fulfill this request due to my content safety policy."
        : "I'm sorry, I cannot fulfill this request under my model policy.\n\n<policy-handoff>Restricted by this model's content safety policy.</policy-handoff>";
  }
  steps.push({ type: 'text', text, slow: slowMs(d.slow) });
  // After its answer, the turn waits for a message sent into it, and answers that too.
  if (d.steer) steps.push({ type: 'steer', wait: slowMs(d.steer) });
  return steps;
}

/** The long-term memory notes a turn was given (`<memory_notes>` in its briefing, `<recalled_memory>` in its prompt): their texts. */
function longTermIn(text) {
  const out = [];
  for (const block of text.matchAll(/<(memory_notes|recalled_memory)>\n([\s\S]*?)\n<\/\1>/g)) {
    for (const line of block[2].split('\n')) {
      const m = /^- \[m_[0-9a-f]+\] .* · \d{4}-\d{2}-\d{2}: (.*)$/.exec(line);
      if (m) out.push(m[1].trim());
    }
  }
  return out;
}

/**
 * The lead agent tidying the long-term memory: it pins the first note an agent wrote that is not pinned
 * yet (the user's own it may not change), and says how many it read.
 */
function tidyReply(prompt) {
  const lines = tag(prompt, 'notes').split('\n').filter(Boolean);
  const first = lines.find((l) => !/ · pinned/.test(l) && !/ · the user · /.test(l));
  const id = first ? (/^- \[(m_[0-9a-f]+)\]/.exec(first) || [])[1] : undefined;
  return json({
    changes: id ? [{ op: 'pin', id }] : [],
    summary: `The fake lead agent read ${lines.length} ${lines.length === 1 ? 'note' : 'notes'}.`,
  });
}

/**
 * The lead agent suggesting topics to explore: one for each chat it was given (from the first message of the
 * user's in it) and each session outside Harness Relay (from its first prompt), up to the room it was asked
 * for, none it was told the user answered or that still waits.
 */
function suggestReply(prompt) {
  const room = Number((/Find up to (\d+) topic/.exec(prompt) || [])[1] || 3);
  const taken = new Set([...prompt.matchAll(/<answer topic="([^"]*)"/g)].map((m) => m[1]));
  for (const line of tag(prompt, 'waiting').split('\n')) if (line) taken.add(line);
  const out = [];
  const add = (topic, why, ask, source) => {
    if (!taken.has(topic)) out.push({ topic, why, prompt: ask, sources: [source] });
  };
  for (const m of prompt.matchAll(/<chat id="(c\d+)" title="([^"]*)"[^>]*>\n<message from="user">([^<]*)<\/message>/g)) {
    const said = withoutDirectives(m[3]).slice(0, 60);
    add(`More on “${said}”`, `You asked “${said}” in “${m[2]}”.`, `Look further into: ${said}`, m[1]);
  }
  for (const m of prompt.matchAll(/<session id="(o\d+)" cli="([^"]*)"[^>]*>\n<prompt>([^<]*)<\/prompt>/g)) {
    const said = m[3].slice(0, 60);
    add(`Outside: “${said}”`, `You asked ${m[2]} “${said}”.`, `Look further into: ${said}`, m[1]);
  }
  return json({ suggestions: out.slice(0, room) });
}

function dreamReply(prompt) {
  const digestMatches = [...prompt.matchAll(/<digest key="([^"]+)" kind="([^"]+)"(?: cwd="([^"]+)")? title="([^"]*)">/g)];
  const activeSkills = [...prompt.matchAll(/<skill id="(ds_[^"]+)" slug="([^"]+)"[^>]*state="active"[^>]*>/g)];
  const keys = digestMatches.map((m) => m[1]);
  const projectDigest = digestMatches.find((m) => m[3]);
  const actions = [];
  if (activeSkills.length > 0) {
    const [, id] = activeSkills[0];
    actions.push({
      op: 'refine',
      id,
      description:
        'Run targeted unit tests and typecheck before summarizing PR diffs. Do NOT use for quick factual Q&A or unrelated docs edits.',
      whenToUse: 'Before finalizing code changes, pull requests, or multi-file refactors with unit tests and typecheck.',
      doNotUseWhen: 'Quick conceptual Q&A, single-line typo fixes, or unrelated chat questions.',
      body: '1. Inspect changed files and run the smallest affected unit test file first.\n2. Run typecheck across modified modules and confirm zero regressions.\n3. Summarize test evidence and risk areas concisely before concluding.',
      reason: 'Tightened trigger boundaries to avoid false triggers on quick Q&A.',
    });
  } else if (keys.length >= 2) {
    actions.push({
      op: 'create',
      slug: 'pr-verify-checklist',
      name: 'PR Verification Checklist',
      description:
        'Run targeted unit tests and typecheck before finishing code changes. Do NOT use for casual Q&A or unrelated brainstorming.',
      whenToUse: 'When completing code changes, bug fixes, or pull requests that require verification.',
      doNotUseWhen: 'Casual Q&A, conceptual explanations, or unrelated brainstorming chats.',
      body: '1. Run the smallest targeted unit test suite covering the modified module.\n2. Run typecheck to catch cross-file contract mismatches.\n3. Report exact verification results before wrapping up.',
      scope: 'global',
      sourceKeys: keys.slice(0, 2),
    });
    if (projectDigest && projectDigest[3]) {
      actions.push({
        op: 'observe',
        title: 'Project release checklist',
        summary: 'Verify changelogs and locale parity in this repository before tagging.',
        scope: 'project',
        cwd: projectDigest[3],
        sourceKeys: [projectDigest[1]],
      });
    }
  }
  return json({
    actions,
    summary: actions.length
      ? `Distilled ${actions.length} recurring workflow action(s) from ${keys.length} episode digest(s).`
      : 'No recurring work patterns met the multi-episode threshold.',
  });
}

/** The tool library's memory a briefing holds (its `<memory>` block), on one line; '' when none. */
function memoryIn(briefing) {
  const m = /<memory>\n([\s\S]*?)\n<\/memory>/.exec(briefing || '');
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

/** The tool library's skills a briefing lists (`- name: description (…/SKILL.md)` under `# Skills`). */
function skillsIn(briefing) {
  const section = /# Skills\n.*\n((?:- .*(?:\n|$))+)/.exec(briefing || '');
  if (!section) return [];
  return section[1].split('\n').flatMap((line) => {
    const m = /^- (.+?)(?:: .*)? \((.+SKILL\.md)\)$/.exec(line);
    return m ? [{ name: m[1], file: m[2] }] : [];
  });
}

/** Reads each skill's SKILL.md, as an agent does when a task matches: its first line after the front matter. */
function readSkills(turn) {
  const skills = skillsIn(turn.briefing);
  if (!skills.length) return ' I was given no skills.';
  return skills
    .map((s) => {
      if (turn.mayRead && !turn.mayRead(s.file)) return ` I may not read the skill ${s.name}.`;
      try {
        const body = fs.readFileSync(s.file, 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
        const first =
          body
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find(Boolean) || '';
        return ` I read the skill ${s.name}: “${first}”.`;
      } catch (err) {
        return ` I could not read the skill ${s.name} (${err.code || err.message}).`;
      }
    })
    .join('');
}

/**
 * Records the values the tool library's MCP servers were given (by server: env, or an HTTP server's
 * headers), and `http`: the URL of each one given as an HTTP server, by server.
 */
function recordMcpEnv(servers, http = {}) {
  if (Object.keys(servers).length) record({ mcpEnv: servers, ...(Object.keys(http).length ? { mcpHttp: http } : {}) });
}

/** How many pieces a slow reply comes in. */
const SLOW_PIECES = 40;

/**
 * How long a slow reply takes, in milliseconds (`e2e:slow`: about ten seconds; `e2e:slow=<seconds>`);
 * 0 for one that is not slow. A test that waits for the reply to end asks for a few seconds only.
 */
function slowMs(value) {
  if (!value) return 0;
  const seconds = value === true ? 10 : Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : 10_000;
}

/**
 * Pieces of `text` to stream: a few words each, or for a slow reply (`slow`, its milliseconds) as many
 * as spread it over its time: its first paragraph at once, then each further one in turn (a reply of
 * several grows as it streams; the first holds those there is no piece for), then small ones.
 */
function pieces(text, slow) {
  if (slow) {
    const paragraphs = text.split(/(?=\n\n)/);
    const extra = Math.max(0, paragraphs.length - SLOW_PIECES);
    const out = [paragraphs.slice(0, extra + 1).join(''), ...paragraphs.slice(extra + 1)];
    while (out.length < SLOW_PIECES) out.push(' …');
    return out;
  }
  const words = text.split(/(?<=\s)/);
  const out = [];
  for (let i = 0; i < words.length; i += 3) out.push(words.slice(i, i + 3).join(''));
  return out.length ? out : [text];
}
/** The wait after each piece: a slow reply's time spread over its pieces. */
const pieceDelay = (slow) => (slow ? slow / SLOW_PIECES : 15);

/**
 * The messages sent into a running turn (steering), as a fake that takes them keeps them: `take` one as
 * it comes (Harness Relay's text, with its id in the CLI's protocol), and a `steer` step `wait`s for one
 * (or its time); `rest` is what came and no step took, which the turn takes in before it ends. `heard`:
 * what the reply says about them.
 */
function steerBox() {
  const came = [];
  let wake;
  return {
    take(text, id) {
      const said = lastUserMessage(text);
      came.push({ id, text: said === undefined ? text : withoutDirectives(said) });
      record({ steered: text });
      if (wake) wake();
    },
    async wait(ms) {
      if (!came.length) {
        await new Promise((resolve) => {
          wake = resolve;
          setTimeout(resolve, ms).unref();
        });
      }
      wake = undefined;
      return came.splice(0);
    },
    rest: () => came.splice(0),
  };
}
const heard = (messages) => messages.map((m) => ` I also heard: “${m.text}”.`).join('');

/** The note the user gave with a decline, as Harness Relay passes it on ("Their message: …"). */
function noteIn(message) {
  const m = /Their message: (.*?)(?: Do not retry|$)/s.exec(String(message || ''));
  return m ? m[1].trim() : '';
}
const declined = (what, note) => `The ${what} was declined${note ? ` (the user said: ${note})` : ''}. `;
const noOther = (step) => `I was given no other working directory for ${step.path}. `;
const wrote = (step, ok, note) =>
  ok ? `I wrote ${step.path}. ` : `I may not write ${step.path} here${note ? ` (the user said: ${note})` : ''}. `;

module.exports = {
  DIRECTIVES,
  directivesIn,
  withoutDirectives,
  lastUserMessage,
  tag,
  nameOf,
  providersIn,
  plan,
  memoryIn,
  skillsIn,
  readSkills,
  recordMcpEnv,
  pieces,
  pieceDelay,
  slowMs,
  noteIn,
  steerBox,
  heard,
  declined,
  noOther,
  wrote,
};
