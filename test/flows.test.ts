import { describe, expect, it } from 'vitest';
import type { AgentConfig, CheckList } from '../src/shared/types';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';
import { EMPTY_TRIGGER, draftFrom, type ScheduleDraft } from '../src/web/schedule';
import { listFrom } from '../src/web/checks';
import {
  SECRET_PATHS,
  TEST_COMMAND,
  addCheckExample,
  applyTeamExample,
  automationStarted,
  checkSentences,
  draftStore,
  firstOpenStep,
  flowStep,
  hasCheckExample,
  isWhenChoice,
  moveMember,
  newAutomationForm,
  nextRunLine,
  relativeWhen,
  removeCheckRule,
  retryAtStart,
  roleLine,
  scheduleStepProblems,
  scheduleSummary,
  teamSentence,
  type ChecksFields,
} from '../src/web/flows';

// Sunday 29 November 2026, 10:00 in Taipei (02:00 UTC).
const NOW = Date.UTC(2026, 10, 29, 2, 0);
const TAIPEI = 'Asia/Taipei';

const form = (patch: Partial<ScheduleDraft> = {}): ScheduleDraft => ({
  ...newAutomationForm(draftFrom(undefined, NOW, TAIPEI)),
  timeZone: TAIPEI,
  ...patch,
});

describe('the automation flow', () => {
  it('a new automation runs every day at nine, the three choices first', () => {
    const f = form();
    expect(f.kind).toBe('daily');
    expect(f.time).toBe('09:00');
    expect(isWhenChoice('daily') && isWhenChoice('weekly') && isWhenChoice('event')).toBe(true);
    expect(isWhenChoice('once') || isWhenChoice('interval') || isWhenChoice('manual')).toBe(false);
  });

  it('says which step has something to fix: the message first, then the times', () => {
    const empty = form({ text: '' });
    expect(scheduleStepProblems(empty, 0, NOW, en)).toEqual([en.schedule.problems.text]);
    // The times are fine without a message.
    expect(scheduleStepProblems(empty, 1, NOW, en)).toEqual([]);
    const noDays = form({ text: 'Sum up', kind: 'weekly', days: [] });
    expect(scheduleStepProblems(noDays, 0, NOW, en)).toEqual([]);
    expect(scheduleStepProblems(noDays, 1, NOW, en)).toEqual([en.schedule.problems.days]);
    expect(scheduleStepProblems(noDays, 2, NOW, en)).toEqual([en.schedule.problems.days]);
    expect(firstOpenStep((s) => scheduleStepProblems(empty, s, NOW, en))).toBe(0);
    expect(firstOpenStep((s) => scheduleStepProblems(noDays, s, NOW, en))).toBe(1);
    expect(firstOpenStep((s) => scheduleStepProblems(form({ text: 'Sum up' }), s, NOW, en))).toBe(2);
    // A command a proposal named and not saved yet is about what it does: the first step.
    const named = form({ text: 'Sum up', commandName: 'Fetch' });
    expect(scheduleStepProblems(named, 0, NOW, en)).toEqual([en.schedule.commandNotSaved('Fetch')]);
    expect(scheduleStepProblems(named, 1, NOW, en)).toEqual([]);
    // An invalid soft budget draft belongs only to step 2 (summary / More settings), never blocking steps 0 or 1.
    const badBudget = form({ text: 'Sum up', budget: { maxCostUsd: '0', maxTokens: '' } });
    expect(scheduleStepProblems(badBudget, 0, NOW, en)).toEqual([]);
    expect(scheduleStepProblems(badBudget, 1, NOW, en)).toEqual([]);
    expect(scheduleStepProblems(badBudget, 2, NOW, en)).toEqual([en.budget.invalidCost]);
  });

  it('says the next time as people do, from the schedule’s real next time, in its time zone', () => {
    // After nine on a Sunday: every day at nine is tomorrow.
    expect(nextRunLine(form({ text: 'x' }), NOW, 'zh-TW', zhTW)).toBe('下一次：明天 09:00');
    expect(nextRunLine(form({ text: 'x' }), NOW, 'en', en)).toBe('Next: tomorrow at 09:00');
    // Later today.
    expect(nextRunLine(form({ text: 'x', time: '18:30' }), NOW, 'zh-TW', zhTW)).toBe('下一次：今天 18:30');
    // Wednesdays only: a weekday of this week.
    expect(nextRunLine(form({ text: 'x', kind: 'weekly', days: [3] }), NOW, 'en', en)).toBe('Next: Wed at 09:00');
    expect(nextRunLine(form({ text: 'x', kind: 'weekly', days: [3] }), NOW, 'zh-TW', zhTW)).toBe('下一次：週三 09:00');
    // Sundays only: a week away, by its date.
    expect(nextRunLine(form({ text: 'x', kind: 'weekly', days: [0] }), NOW, 'en', en)).toBe('Next: Dec 6 at 09:00');
    expect(nextRunLine(form({ text: 'x', kind: 'weekly', days: [0] }), NOW, 'zh-TW', zhTW)).toBe('下一次：12月6日 09:00');
    // In New York, nine o'clock there is tomorrow too (Saturday evening there now).
    expect(relativeWhen(Date.UTC(2026, 10, 29, 14, 0), NOW, 'en', en, 'America/New_York')).toBe('tomorrow at 09:00');
  });

  it('says when it waits for something, or only runs when started, and nothing while the times are wrong', () => {
    const files = { kind: 'event' as const, triggers: [{ ...EMPTY_TRIGGER, source: 'file' as const, pattern: 'reports/*.csv' }] };
    expect(nextRunLine(form(files), NOW, 'en', en)).toBe(en.schedule.flow.onEvent);
    // A mail account to pick first: the problem is said instead.
    expect(nextRunLine(form({ kind: 'event' }), NOW, 'en', en)).toBeUndefined();
    expect(nextRunLine(form({ kind: 'manual' }), NOW, 'en', en)).toBe(en.schedule.flow.onDemand);
    expect(nextRunLine(form({ kind: 'weekly', days: [] }), NOW, 'en', en)).toBeUndefined();
    // A one-time automation switched off: it will not run again.
    expect(nextRunLine(form({ kind: 'once', at: '2026-11-28T09:00', enabled: false }), NOW, 'en', en)).toBe(en.schedule.never);
  });

  it('sums up what, when and the next time to confirm', () => {
    expect(scheduleSummary(form({ text: '  Sum up the notes  ', kind: 'weekly', days: [1] }), NOW, 'zh-TW', zhTW)).toEqual({
      what: 'Sum up the notes',
      when: '每週一 09:00',
      next: '明天 09:00',
    });
    const files = { kind: 'event' as const, triggers: [{ ...EMPTY_TRIGGER, source: 'file' as const, pattern: 'reports/*.csv' }] };
    expect(scheduleSummary(form({ text: 'x', ...files }), NOW, 'en', en).next).toBe(en.schedule.flow.onEvent);
    expect(scheduleSummary(form({ text: 'x', kind: 'weekly', days: [] }), NOW, 'en', en).next).toBeUndefined();
  });

  it('keeps a draft worth coming back to: something typed or attached, or a step past the first', () => {
    const d = (patch: Partial<ScheduleDraft> = {}, rest: { step?: number } = {}) => ({ form: form(patch), step: rest.step });
    expect(automationStarted(d())).toBe(false);
    expect(automationStarted(d({ text: '  ' }))).toBe(false);
    expect(automationStarted(d({ text: 'Sum up' }))).toBe(true);
    expect(automationStarted(d({ goal: 'Done' }))).toBe(true);
    expect(automationStarted(d({}, { step: 1 }))).toBe(true);
    // A step from anything kept: a draft from before the steps has none.
    expect([flowStep(undefined), flowStep(1), flowStep(2), flowStep(3), flowStep('2')]).toEqual([0, 1, 2, 0, 0]);
  });
});

const agent = (name: string, role = '', provider: AgentConfig['provider'] = 'claude'): AgentConfig => ({ id: name, name, provider, role });

describe('the team flow', () => {
  it("a member's role in one line, cut short", () => {
    expect(roleLine('\n  Gather the notes.\nThen hand over.')).toBe('Gather the notes.');
    expect(roleLine('')).toBe('');
    expect(roleLine('a'.repeat(80), 10)).toBe(`${'a'.repeat(9)}…`);
  });

  it('moves a member one place, and not past either end', () => {
    expect(moveMember(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveMember(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b']);
    expect(moveMember(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c']);
    expect(moveMember(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'b', 'c']);
  });

  it("gives an example team's roles in order to the members with none, leaving out the extra ones without a role", () => {
    const fresh = [agent('Claude'), agent('Codex', '', 'codex'), agent('Grok', '', 'grok')];
    const [gather] = en.template.flow.examples;
    expect(applyTeamExample(fresh, gather!.roles).map((a) => [a.name, a.role])).toEqual([
      ['Claude', gather!.roles[0]],
      ['Codex', gather!.roles[1]],
      ['Grok', gather!.roles[2]],
    ]);
    // Just one: the others, with no role, are only a start.
    expect(applyTeamExample(fresh, ['Do it all']).map((a) => a.name)).toEqual(['Claude']);
    // What the user wrote stays.
    const written = [agent('Claude', 'Review'), agent('Codex', '', 'codex')];
    expect(applyTeamExample(written, ['Write', 'Check']).map((a) => a.role)).toEqual(['Review', 'Write']);
  });

  it('says the team in one sentence, in the order they take turns', () => {
    const team = [agent('Claude', 'Gather the notes'), agent('Codex', 'Write one page'), agent('Grok', 'Check the recipients')];
    expect(teamSentence(team, 'roundtable', zhTW)).toBe(
      '@Claude Gather the notes，接著 @Codex Write one page，最後 @Grok Check the recipients。',
    );
    expect(teamSentence(team, 'roundtable', en)).toBe(
      'First @Claude (Gather the notes), then @Codex (Write one page), and finally @Grok (Check the recipients).',
    );
    expect(teamSentence(team.slice(0, 2), 'roundtable', en)).toBe('First @Claude (Gather the notes), then @Codex (Write one page).');
    expect(teamSentence([agent('Claude')], 'roundtable', zhTW)).toBe('@Claude。');
    expect(teamSentence(team.slice(0, 2), 'parallel', en)).toBe(
      '@Claude (Gather the notes), @Codex (Write one page) answer at the same time, each on their own.',
    );
    expect(teamSentence(team, 'relay', zhTW)).toBe(
      '@Claude Gather the notes 先接，需要時交給 @Codex Write one page、@Grok Check the recipients。',
    );
    expect(teamSentence([], 'roundtable', en)).toBe(en.template.flow.noMembers);
  });
});

const fields = (patch: Partial<ChecksFields> = {}): ChecksFields => ({
  paths: '',
  pattern: '',
  commands: [],
  hooks: [],
  previewApp: false,
  ...patch,
});
let ids = 0;
const newId = () => `id${++ids}`;

describe('the checks flow', () => {
  it('adds a common rule once, after what is there', () => {
    const secrets = addCheckExample(fields({ paths: '.env\nconfig/prod.yml' }), 'secrets', newId);
    expect(secrets.paths.split('\n')).toEqual(['.env', 'config/prod.yml', ...SECRET_PATHS.filter((p) => p !== '.env')]);
    expect(hasCheckExample(secrets, 'secrets')).toBe(true);
    expect(addCheckExample(secrets, 'secrets', newId)).toBe(secrets);
    const tests = addCheckExample(fields(), 'tests', newId);
    expect(tests.commands).toEqual([{ id: expect.any(String), run: TEST_COMMAND }]);
    expect(hasCheckExample(tests, 'tests')).toBe(true);
    expect(addCheckExample(tests, 'tests', newId).commands).toHaveLength(1);
    expect(addCheckExample(fields(), 'preview', newId).previewApp).toBe(true);
  });

  it('says each rule as a sentence, and takes one out', () => {
    const list: CheckList = {
      protectedPaths: ['.env', '*.pem'],
      commitPattern: '^feat',
      commands: [
        { id: 'c1', run: 'npm test' },
        { id: 'c2', run: '  ' },
      ],
      previewApp: true,
      hooks: [{ id: 'h1', when: 'before', tools: 'command', run: './allow.sh' }],
    };
    const sentences = checkSentences(list, zhTW);
    expect(sentences.map((s) => s.text)).toEqual([
      '每次回答完，確認沒有改到 .env、*.pem',
      '每次回答完，確認 commit 標題符合格式',
      '每次回答完，確認 npm test 跑得過',
      '每次回答完，確認做好的 App 在預覽裡打得開',
      '成員每次執行指令前，先跑 ./allow.sh',
    ]);
    expect(checkSentences(list, en)[0]!.text).toBe('After each answer, check that nothing in .env, *.pem changed');
    expect(checkSentences(undefined, en)).toEqual([]);
    const f = fields({
      paths: '.env',
      pattern: '^feat',
      commands: [{ id: 'c1', run: 'npm test' }],
      hooks: [{ id: 'h1', when: 'after', tools: 'edit', run: 'lint' }],
      previewApp: true,
    });
    expect(removeCheckRule(f, 'paths').paths).toBe('');
    expect(removeCheckRule(f, 'pattern').pattern).toBe('');
    expect(removeCheckRule(f, 'preview').previewApp).toBe(false);
    expect(removeCheckRule(f, { command: 'c1' }).commands).toEqual([]);
    expect(removeCheckRule(f, { hook: 'h1' }).hooks).toEqual([]);
  });

  it('asks the member who just answered to retry by default for a new list, and keeps what a list with rules says', () => {
    expect(retryAtStart(undefined)).toBe(true);
    expect(retryAtStart({})).toBe(true);
    expect(retryAtStart({ protectedPaths: ['.env'] })).toBe(false);
    expect(retryAtStart({ protectedPaths: ['.env'], autoFix: true })).toBe(true);
    // The default is saved only with a rule to fix: a list without rules stays as it was.
    expect(listFrom('', '', undefined, [], [], {})).toBeUndefined();
  });
});

describe('a draft kept while its editor is closed', () => {
  it('is read, changed and listened to', () => {
    const store = draftStore<string>();
    let told = 0;
    const stop = store.subscribe(() => told++);
    expect(store.get()).toBeUndefined();
    store.set('draft');
    expect(store.get()).toBe('draft');
    store.set(undefined);
    stop();
    store.set('again');
    expect(told).toBe(2);
  });
});
