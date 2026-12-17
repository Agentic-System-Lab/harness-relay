/**
 * The folders the use cases run in, made fresh for each recording: small projects with a git history,
 * documents to attach, spreadsheets, a mailbox for the stand-in mail server, websites for the stand-in
 * web server, and the screens a design review looks at. Everything in them is made up (people, companies,
 * products, numbers), and the same every time.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { escapeText, foldLine } from '../../../src/server/connectors/caldav';
import type { DemoLang } from '../common';

/** Writes `files` (path → text) under `dir`. */
export function writeAll(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

/** The English or the Chinese one. */
const by = <T>(lang: DemoLang, en: T, zh: T): T => (lang === 'en' ? en : zh);

/** A commit's author and time, as `git` takes them from the environment. */
interface Who {
  name: string;
  email: string;
  date: string;
}

function git(dir: string, args: string[], who?: Who): string {
  const env = {
    ...process.env,
    // No settings of the user's: a global config file that is not there (in the repository's .git, never written).
    GIT_CONFIG_GLOBAL: join(dir, '.git', 'no-global-gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    ...(who
      ? {
          GIT_AUTHOR_NAME: who.name,
          GIT_AUTHOR_EMAIL: who.email,
          GIT_AUTHOR_DATE: who.date,
          GIT_COMMITTER_NAME: who.name,
          GIT_COMMITTER_EMAIL: who.email,
          GIT_COMMITTER_DATE: who.date,
        }
      : {}),
  };
  return execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' });
}

function commit(dir: string, message: string, who: Who, files: Record<string, string>): void {
  writeAll(dir, files);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', message], who);
}

function init(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
}

const ANA = (date: string): Who => ({ name: 'Ana Lima', email: 'ana@example.com', date });

/** A small seeded random number generator (mulberry32): the same numbers every time. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A day's date at a time, in this computer's time zone, `days` from today. */
export function at(days: number, hour: number, minute = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hour, minute, 0, 0);
  return d;
}

// --- Fix a bug: bill-split, whose tests fail -----------------------------------------------------

/** bill-split: splits a restaurant bill to the cent; `splitBill` rounds each share, so the shares miss the total. */
export function billSplit(dir: string): void {
  init(dir);
  commit(dir, 'Split a bill evenly among friends', ANA('2026-10-02T10:12:00+08:00'), {
    'package.json': JSON.stringify(
      {
        name: 'bill-split',
        version: '1.0.0',
        description: 'Split a restaurant bill evenly, to the cent.',
        type: 'module',
        scripts: { test: 'node --test' },
        license: 'MIT',
      },
      null,
      2,
    ),
    'README.md': [
      '# bill-split',
      '',
      'Split a restaurant bill evenly among friends, to the cent.',
      '',
      '```js',
      "import { splitBill } from './src/split.js';",
      'splitBill(1000, 3); // [334, 333, 333]',
      '```',
      '',
      'Amounts are whole cents. Run the tests with `npm test`.',
      '',
    ].join('\n'),
    'src/split.js': [
      '/**',
      ' * Splits a bill of `totalCents` among `people`, as evenly as cents allow.',
      ' * Every share is a whole number of cents, and the shares add up to the total.',
      ' */',
      'export function splitBill(totalCents, people) {',
      '  if (!Number.isInteger(totalCents) || totalCents < 0) {',
      "    throw new RangeError('totalCents must be a whole number of cents, 0 or more');",
      '  }',
      '  if (!Number.isInteger(people) || people < 1) {',
      "    throw new RangeError('people must be a whole number, 1 or more');",
      '  }',
      '  const share = Math.round(totalCents / people);',
      '  return Array.from({ length: people }, () => share);',
      '}',
      '',
    ].join('\n'),
    'src/receipt.js': [
      "import { splitBill } from './split.js';",
      '',
      '/** One line per friend: their name and what they pay, in dollars. */',
      'export function receipt(totalCents, names) {',
      '  const shares = splitBill(totalCents, names.length);',
      "  return names.map((name, i) => `${name.padEnd(8)} $${(shares[i] / 100).toFixed(2)}`).join('\\n');",
      '}',
      '',
    ].join('\n'),
    'test/split.test.js': [
      "import assert from 'node:assert/strict';",
      "import { test } from 'node:test';",
      "import { receipt } from '../src/receipt.js';",
      "import { splitBill } from '../src/split.js';",
      '',
      "test('splits evenly when the total divides', () => {",
      '  assert.deepEqual(splitBill(900, 3), [300, 300, 300]);',
      '});',
      '',
      "test('the shares add up to the total', () => {",
      '  for (const [total, people] of [[1000, 3], [200, 3], [101, 4], [1, 2], [0, 5]]) {',
      '    const shares = splitBill(total, people);',
      '    assert.equal(shares.length, people);',
      '    assert.equal(shares.reduce((a, b) => a + b, 0), total, `${total} among ${people}`);',
      '  }',
      '});',
      '',
      "test('no two shares differ by more than a cent', () => {",
      '  const shares = splitBill(1001, 6);',
      '  assert.ok(Math.max(...shares) - Math.min(...shares) <= 1);',
      '});',
      '',
      "test('the first friends pay the extra cents', () => {",
      '  assert.deepEqual(splitBill(1000, 3), [334, 333, 333]);',
      '  assert.deepEqual(splitBill(200, 3), [67, 67, 66]);',
      '});',
      '',
      "test('the receipt shows each share', () => {",
      "  assert.equal(receipt(1000, ['Ana', 'Ken', 'Mei']), 'Ana      $3.34\\nKen      $3.33\\nMei      $3.33');",
      '});',
      '',
      "test('refuses a bill for nobody', () => {",
      '  assert.throws(() => splitBill(100, 0), RangeError);',
      '});',
      '',
    ].join('\n'),
  });
}

// --- A product spec: Shiftbell's customers, and five interviews to attach -----------------------

/** What the product manager's folder holds: who Shiftbell's customers are. */
export function productNotes(lang: DemoLang): Record<string, string> {
  return {
    'PRODUCT.md': by(
      lang,
      [
        '# Shiftbell',
        '',
        'Shiftbell is a scheduling app for teams that work in shifts. A manager builds the week’s rota on the web;',
        'staff see their shifts, and get reminders, on their phones.',
        '',
        '- 182 paying customers: 141 restaurants and cafés (most of them one or two locations) and 41 clinics',
        '  (physiotherapy and dental groups, up to six sites).',
        '- Price: USD 4 per staff member a month.',
        '- Customers who leave each month: 4.1 % of restaurants and cafés, 0.9 % of clinics.',
        '- Next quarter the team can build one large feature.',
        '',
      ],
      [
        '# Shiftbell',
        '',
        'Shiftbell 是給輪班團隊用的排班 app。主管在網頁上排好一週的班表，員工在手機上看自己的班、收到提醒。',
        '',
        '- 182 家付費客戶：141 家餐廳與咖啡店（大多只有一到兩家店），41 家診所（物理治療與牙醫集團，最多六個據點）。',
        '- 價格：每位員工每月 NT$120。',
        '- 每月流失的客戶：餐廳與咖啡店 4.1%，診所 0.9%。',
        '- 下一季團隊能做一個大型功能。',
        '',
      ],
    ).join('\n'),
  };
}

/** The five customer interviews the product manager attaches: file name → text. */
export function interviews(lang: DemoLang): Record<string, string> {
  const en: Record<string, string[]> = {
    'interview-1-cafe-lume.md': [
      '# Interview: Marta Sousa, owner, Café Lume (two cafés)',
      '',
      '7 October 2026 · a customer for 14 months · 23 staff',
      '',
      '- Builds the rota on Sunday evenings. “Every Sunday night I rebuild the week from WhatsApp messages: who',
      '  swapped with whom, who can’t come on Tuesday.”',
      '- Staff swap shifts among themselves in a group chat, then tell her. She enters each swap by hand; twice',
      '  last month a swap never made it into Shiftbell and a shift went uncovered.',
      '- “If they could swap in the app and I just tapped yes, I’d get my Sundays back.”',
      '- Pays for Shiftbell herself, and compares it with a free spreadsheet every time the invoice comes.',
    ],
    'interview-2-nori-ramen.md': [
      '# Interview: Dev Patel, manager, Nori Ramen Bar',
      '',
      '9 October 2026 · a customer for 8 months · 16 staff',
      '',
      '- The worst moment is a sick call before a shift: “Someone texts at six in the morning, and I spend the',
      '  next hour calling people to find a cover.”',
      '- Keeps a paper list of who wants extra hours. Would pay more for a button that offers an open shift to',
      '  everyone free and qualified, first to say yes gets it.',
      '- Staff mostly open the app to check their shifts; few have notifications on.',
      '- Thought about leaving in the summer: “It doesn’t help me on a bad morning.”',
    ],
    'interview-3-crumb-bakery.md': [
      '# Interview: Joon Park, owner, Crumb & Co. bakery',
      '',
      '13 October 2026 · a customer for 2 years · 9 staff',
      '',
      '- Overtime surprises him on payday: “I only find out someone went over 40 hours when I run payroll.”',
      '- Wants a warning before he publishes the rota when anyone goes over their hours, or closes at night',
      '  and opens the next morning.',
      '- Watches every dollar: “Anything over 30 dollars a month and I’m back to paper.”',
      '- Swaps happen in person at the counter; he writes them on the printed rota.',
    ],
    'interview-4-motion-physio.md': [
      '# Interview: Dr Ana Ruiz, head of operations, Motion Physio (four clinics)',
      '',
      '15 October 2026 · a customer for 11 months · 64 staff',
      '',
      '- Each clinic’s lead should edit only their own clinic’s rota; today every manager can change every',
      '  clinic. “We need permissions by site before we open our fifth clinic.”',
      '- Therapists’ licences expire; she tracks them in a spreadsheet and wants a warning before anyone with',
      '  an expired licence is scheduled.',
      '- Wants one report of hours across all clinics for the monthly board meeting.',
      '- Buying anything new takes their IT team two to three months, and needs single sign-on.',
    ],
    'interview-5-brightsmile-dental.md': [
      '# Interview: Priya Nair, scheduler, Brightsmile Dental (three clinics)',
      '',
      '20 October 2026 · a customer for 6 months · 38 staff',
      '',
      '- Hygienists move between clinics. Twice this quarter one was booked at two clinics on the same',
      '  morning: “The app should never let me do that.”',
      '- Copies hours into a spreadsheet for payroll every two weeks; wants a payroll export.',
      '- Likes the idea of swap requests, but only with a rule that keeps a qualified person on every chair.',
    ],
  };
  const zh: Record<string, string[]> = {
    'interview-1-cafe-lume.md': [
      '# 訪談：蘇瑪莉，拾光咖啡老闆（兩家店）',
      '',
      '2026 年 10 月 7 日 · 使用 14 個月 · 23 位員工',
      '',
      '- 每週日晚上排班表。「每個星期天晚上，我都要從 LINE 訊息裡把整週重排一次：誰跟誰換了班、誰星期二不能來。」',
      '- 員工在群組裡自己換班，再告訴她。她一筆一筆手動輸入；上個月有兩次換班沒輸入 Shiftbell，結果那個班沒人上。',
      '- 「如果他們能在 app 裡換班，我只要按一下同意，我的星期天就回來了。」',
      '- Shiftbell 是她自己付錢，每次帳單來都會跟免費的試算表比一比。',
    ],
    'interview-2-nori-ramen.md': [
      '# 訪談：陳德偉，海苔拉麵店長',
      '',
      '2026 年 10 月 9 日 · 使用 8 個月 · 16 位員工',
      '',
      '- 最痛苦的是開班前有人請病假：「早上六點有人傳訊息說不能來，我接下來一個小時都在打電話找人代班。」',
      '- 用一張紙記誰想多排班。願意多付錢買一個按鈕：把空出來的班發給所有有空又能上的人，先答應的人拿到。',
      '- 員工大多只打開 app 看自己的班，很少人開通知。',
      '- 夏天時考慮過不用了：「我早上手忙腳亂的時候，它一點都幫不上忙。」',
    ],
    'interview-3-crumb-bakery.md': [
      '# 訪談：林俊宏，麥香烘焙坊老闆',
      '',
      '2026 年 10 月 13 日 · 使用 2 年 · 9 位員工',
      '',
      '- 加班費總是發薪時才嚇一跳：「我都是算薪水的時候才發現有人一週超過 40 小時。」',
      '- 希望發布班表前就提醒他：有人超過工時，或是晚上關店、隔天一早又開店。',
      '- 很在意價錢：「一個月超過一千塊，我就回去用紙本。」',
      '- 換班都是在櫃檯當面講好，他再寫在印出來的班表上。',
    ],
    'interview-4-motion-physio.md': [
      '# 訪談：阮安娜醫師，動能物理治療營運主管（四家診所）',
      '',
      '2026 年 10 月 15 日 · 使用 11 個月 · 64 位員工',
      '',
      '- 每家診所的主管應該只能改自己診所的班表；現在每位主管都能改所有診所。「開第五家診所之前，我們需要依據點分權限。」',
      '- 治療師的執照會到期；她用試算表追蹤，希望排到執照過期的人之前先跳出警告。',
      '- 每月董事會要一份所有診所的工時報表。',
      '- 買任何新系統，IT 部門都要兩到三個月，而且一定要單一登入（SSO）。',
    ],
    'interview-5-brightsmile-dental.md': [
      '# 訪談：倪佩雅，晴笑牙醫排班人員（三家診所）',
      '',
      '2026 年 10 月 20 日 · 使用 6 個月 · 38 位員工',
      '',
      '- 牙醫助理會在各診所之間支援。這一季有兩次，同一個早上被排到兩家診所：「app 應該根本不讓我這樣排。」',
      '- 每兩週把工時抄進試算表給會計算薪水；希望能直接匯出薪資資料。',
      '- 喜歡換班申請的點子，但前提是換完每張診療椅都還有合格的人。',
    ],
  };
  return Object.fromEntries(Object.entries(by(lang, en, zh)).map(([name, lines]) => [name, lines.join('\n') + '\n']));
}

// --- Launch copy: Plotline Studio's brief, and three competitors' pricing pages -----------------

/** The competitors whose pricing pages the stand-in web server serves, each under a name of its own on this computer. */
export const COMPETITORS = ['wavecut', 'podforge', 'echoroom'] as const;
export type Competitor = (typeof COMPETITORS)[number];

/** Where a competitor's pricing page is, on the stand-in web server's port. */
export const competitorUrl = (c: Competitor, port: number) => `http://${c}.localhost:${port}/pricing`;

/** The marketer's brief: what Plotline Studio is, and where the competitors' pages are. */
export function launchBrief(lang: DemoLang, port: number): Record<string, string> {
  const [w, p, e] = COMPETITORS.map((c) => competitorUrl(c, port));
  return {
    'LAUNCH.md': by(
      lang,
      [
        '# Plotline Studio: launch brief',
        '',
        'Plotline is a podcast recording and editing app for independent creators. Plotline Studio, our new',
        'plan, launches on 1 December.',
        '',
        '## Plotline Studio, USD 12 a month',
        '',
        '- Record up to 8 remote guests, each on a track of their own, in 48 kHz audio.',
        '- Transcripts in 30 languages, made while you record; cut the audio by editing the text.',
        '- Unlimited recording hours and storage.',
        '- Publishes straight to the podcast directories.',
        '',
        'For hosts who interview remote guests, one to four episodes a month.',
        '',
        '## Competitors’ pricing pages',
        '',
        `- Wavecut: ${w}`,
        `- Podforge: ${p}`,
        `- Echoroom: ${e}`,
        '',
        'Tone: plain and confident, no exclamation marks.',
        '',
      ],
      [
        '# Plotline Studio：上市簡報',
        '',
        'Plotline 是給獨立創作者用的 podcast 錄音與剪輯 app。新方案 Plotline Studio 將在 12 月 1 日上市。',
        '',
        '## Plotline Studio，每月 NT$390',
        '',
        '- 最多 8 位遠端來賓同時錄音，每人一軌，48 kHz 音質。',
        '- 錄音的同時產生 30 種語言的逐字稿；改文字就能剪音檔。',
        '- 錄音時數與儲存空間不限。',
        '- 直接發布到各大 podcast 平台。',
        '',
        '對象：會訪問遠端來賓的主持人，每月一到四集。',
        '',
        '## 競品的價格頁',
        '',
        `- Wavecut：${w}`,
        `- Podforge：${p}`,
        `- Echoroom：${e}`,
        '',
        '語氣：平實、有自信，不用驚嘆號。',
        '',
      ],
    ).join('\n'),
  };
}

interface Plan {
  name: string;
  price: string;
  points: string[];
}

interface Site {
  name: string;
  tagline: string;
  plans: Plan[];
  faq: [string, string][];
}

const SITES: Record<DemoLang, Record<Competitor, Site>> = {
  en: {
    wavecut: {
      name: 'Wavecut',
      tagline: 'Studio-quality podcasts, from anywhere.',
      plans: [
        {
          name: 'Creator',
          price: 'USD 15 / month',
          points: ['Up to 3 remote guests', 'Transcripts in English', '10 recording hours a month'],
        },
        {
          name: 'Pro',
          price: 'USD 29 / month',
          points: ['Up to 6 remote guests', 'Transcripts in 12 languages', '30 recording hours a month', 'Separate tracks'],
        },
      ],
      faq: [
        ['Do guests need an account?', 'No: they join from a link in their browser.'],
        ['What happens over my hours?', 'Recording stops until next month, or you buy 5 more hours for USD 6.'],
      ],
    },
    podforge: {
      name: 'Podforge',
      tagline: 'Edit your podcast like a pro, in minutes.',
      plans: [
        {
          name: 'Solo',
          price: 'USD 9 / month',
          points: ['Record on your own computer (no remote guests)', 'Transcripts: USD 10 a month add-on', '5 recording hours a month'],
        },
        {
          name: 'Team',
          price: 'USD 24 / month',
          points: ['Up to 4 remote guests', 'Transcripts in 20 languages', 'Unlimited storage', '3 editors'],
        },
      ],
      faq: [
        ['Can I edit by text?', 'On the Team plan, once the transcript is ready (about an hour after recording).'],
        ['Can I publish from Podforge?', 'Export an MP3 and upload it to your host.'],
      ],
    },
    echoroom: {
      name: 'Echoroom',
      tagline: 'The remote recording room for interviews.',
      plans: [
        { name: 'Free', price: 'USD 0', points: ['1 remote guest', '2 recording hours a month', 'Echoroom watermark'] },
        {
          name: 'Plus',
          price: 'USD 19 / month',
          points: ['Up to 10 remote guests', 'Separate tracks, 48 kHz', '20 recording hours a month', 'No transcripts (see our partners)'],
        },
      ],
      faq: [
        ['Do you make transcripts?', 'Not yet: export your tracks to a transcription partner.'],
        ['Can I record video?', 'Yes, on Plus, up to 1080p.'],
      ],
    },
  },
  'zh-TW': {
    wavecut: {
      name: 'Wavecut',
      tagline: '在哪裡都能錄出錄音室等級的 podcast。',
      plans: [
        { name: 'Creator', price: '每月 NT$490', points: ['最多 3 位遠端來賓', '英文逐字稿', '每月 10 小時錄音'] },
        { name: 'Pro', price: '每月 NT$950', points: ['最多 6 位遠端來賓', '12 種語言的逐字稿', '每月 30 小時錄音', '分軌錄音'] },
      ],
      faq: [
        ['來賓需要帳號嗎？', '不需要：點連結就能在瀏覽器加入。'],
        ['錄音時數用完了怎麼辦？', '下個月才能再錄，或花 NT$190 加購 5 小時。'],
      ],
    },
    podforge: {
      name: 'Podforge',
      tagline: '幾分鐘就能像專業人士一樣剪 podcast。',
      plans: [
        {
          name: 'Solo',
          price: '每月 NT$290',
          points: ['只能在自己的電腦錄音（沒有遠端來賓）', '逐字稿：每月加購 NT$320', '每月 5 小時錄音'],
        },
        { name: 'Team', price: '每月 NT$790', points: ['最多 4 位遠端來賓', '20 種語言的逐字稿', '儲存空間不限', '3 位剪輯者'] },
      ],
      faq: [
        ['可以用文字剪輯嗎？', 'Team 方案可以，逐字稿完成後（錄完約一小時）。'],
        ['可以從 Podforge 直接發布嗎？', '請匯出 MP3，再上傳到你的託管平台。'],
      ],
    },
    echoroom: {
      name: 'Echoroom',
      tagline: '專為訪談打造的遠端錄音室。',
      plans: [
        { name: 'Free', price: 'NT$0', points: ['1 位遠端來賓', '每月 2 小時錄音', '有 Echoroom 浮水印'] },
        {
          name: 'Plus',
          price: '每月 NT$620',
          points: ['最多 10 位遠端來賓', '分軌錄音，48 kHz', '每月 20 小時錄音', '沒有逐字稿（請找合作夥伴）'],
        },
      ],
      faq: [
        ['你們有逐字稿嗎？', '還沒有：請把音軌匯出給逐字稿合作夥伴。'],
        ['可以錄影嗎？', '可以，Plus 方案最高 1080p。'],
      ],
    },
  },
};

const html = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** A competitor's pricing page, as the stand-in web server serves it (a made-up product: nothing on it is real). */
export function competitorPage(lang: DemoLang, c: Competitor): string {
  const s = SITES[lang][c];
  const L = by(
    lang,
    { pricing: 'Pricing', faq: 'Questions', start: 'Start free trial' },
    { pricing: '價格方案', faq: '常見問題', start: '開始免費試用' },
  );
  return [
    '<!doctype html>',
    `<html lang="${lang === 'en' ? 'en' : 'zh-Hant-TW'}">`,
    '<head><meta charset="utf-8" />',
    `<title>${html(s.name)}: ${L.pricing}</title>`,
    '<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;color:#1a1a1a}header,main{max-width:860px;margin:0 auto;padding:24px}',
    '.plans{display:flex;gap:16px}.plan{flex:1;border:1px solid #ddd;border-radius:12px;padding:16px}.price{font-size:24px;font-weight:700}</style>',
    '</head>',
    '<body>',
    `<header><strong>${html(s.name)}</strong> · <a href="/pricing">${L.pricing}</a></header>`,
    '<main>',
    `<h1>${html(s.tagline)}</h1>`,
    `<h2>${L.pricing}</h2>`,
    '<div class="plans">',
    ...s.plans.map(
      (p) =>
        `<section class="plan"><h3>${html(p.name)}</h3><p class="price">${html(p.price)}</p><ul>${p.points.map((x) => `<li>${html(x)}</li>`).join('')}</ul><a href="/pricing">${L.start}</a></section>`,
    ),
    '</div>',
    `<h2>${L.faq}</h2>`,
    ...s.faq.map(([q, a]) => `<h3>${html(q)}</h3><p>${html(a)}</p>`),
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

// --- Month-end close: Harbor Bakery's bank statement and cash ledger for October ------------------

/** Where both October files start: September was reconciled with nothing left open. */
export const BOOKS_OPENING = { en: 18_420.35, 'zh-TW': 184_204 } as const;

/**
 * October's money in and out, in USD (the Chinese files in NT$, ten times as much, in whole dollars).
 * `bank` and `ledger` say which side has it: what only one side has is a difference to find.
 */
const OCTOBER: {
  day: number;
  en: string;
  zh: string;
  amount: number;
  /** The other side's amount, where it differs (digits swapped in the ledger). */
  ledgerAmount?: number;
  only?: 'bank' | 'ledger';
  /** Entered twice in the ledger. */
  twice?: boolean;
}[] = [
  { day: 1, en: 'Card sales', zh: '刷卡收入', amount: 2860.4 },
  { day: 1, en: 'Rent, Pier 9 Properties', zh: '房租，九號碼頭物業', amount: -3200 },
  { day: 2, en: 'Flour Mill Supply, invoice 2291', zh: '麵粉廠供應，發票 2291', amount: -1840, twice: true },
  { day: 3, en: 'Card sales', zh: '刷卡收入', amount: 2415.75 },
  { day: 5, en: 'Payroll', zh: '薪資', amount: -6980 },
  { day: 6, en: 'Card sales', zh: '刷卡收入', amount: 3102.2 },
  { day: 7, en: 'Green Valley Produce', zh: '綠谷蔬果', amount: -486.3 },
  { day: 8, en: 'Harbor Electric', zh: '港灣電力', amount: -451.6, ledgerAmount: -415.6 },
  { day: 9, en: 'Card sales', zh: '刷卡收入', amount: 2288.9 },
  { day: 10, en: 'Blackbird Roasters', zh: '黑鳥咖啡烘焙', amount: -912 },
  { day: 12, en: 'Card sales', zh: '刷卡收入', amount: 3540.1 },
  { day: 13, en: 'Coastline Mutual, insurance', zh: '海岸互助保險', amount: -640 },
  { day: 14, en: 'Bright Meadow Dairy', zh: '晴草乳品', amount: -733.45 },
  { day: 15, en: 'Catering deposit, Lin wedding', zh: '外燴訂金，林府喜宴', amount: 1500 },
  { day: 16, en: 'Card sales', zh: '刷卡收入', amount: 2977.65 },
  { day: 19, en: 'Payroll', zh: '薪資', amount: -6980 },
  { day: 20, en: 'Card sales', zh: '刷卡收入', amount: 3215.3 },
  { day: 21, en: 'Boxwell Packaging', zh: '盒好包裝', amount: -388.2 },
  { day: 22, en: 'Flour Mill Supply, invoice 2318', zh: '麵粉廠供應，發票 2318', amount: -1912.5 },
  { day: 23, en: 'Card sales', zh: '刷卡收入', amount: 2654.8 },
  { day: 26, en: 'Card sales', zh: '刷卡收入', amount: 3390.45 },
  { day: 27, en: 'City Water', zh: '自來水費', amount: -142.8 },
  { day: 28, en: 'Oven Pros, repair', zh: '烤箱專家，維修', amount: -1075 },
  { day: 29, en: 'Cheque 1047, Green Valley Produce', zh: '支票 1047，綠谷蔬果', amount: -620, only: 'ledger' },
  { day: 30, en: 'Card sales', zh: '刷卡收入', amount: 2840.15 },
  { day: 31, en: 'Weekend card sales', zh: '週末刷卡收入', amount: 3280.5, only: 'ledger' },
  { day: 31, en: 'Monthly service fee', zh: '月服務費', amount: -35, only: 'bank' },
  { day: 31, en: 'Card terminal fees, October', zh: '刷卡機手續費，10 月', amount: -268.42, only: 'bank' },
];

/** USD with cents, or NT$ (ten times as much) in whole dollars. */
const money = (lang: DemoLang, usd: number) => (lang === 'en' ? usd.toFixed(2) : String(Math.round(usd * 10)));
const csvField = (s: string) => (/[,"]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);

/** The bank's statement and the bakery's cash ledger for October 2026, as CSV files: file name → text. */
export function bakeryBooks(lang: DemoLang): Record<string, string> {
  const date = (day: number) => `2026-10-${String(day).padStart(2, '0')}`;
  const H = by(
    lang,
    { bank: 'date,description,amount,balance', ledger: 'date,entry,memo,account,amount', opening: 'Opening balance', cash: 'Cash at bank' },
    { bank: '日期,摘要,金額,餘額', ledger: '日期,傳票,摘要,科目,金額', opening: '期初餘額', cash: '銀行存款' },
  );
  const cents = (s: string) => Math.round(Number(s) * 100);
  let balance = cents(money(lang, BOOKS_OPENING.en));
  const bank = [H.bank, `${date(1)},${H.opening},,${money(lang, BOOKS_OPENING.en)}`];
  for (const t of OCTOBER) {
    if (t.only === 'ledger') continue;
    const amount = money(lang, t.amount);
    balance += cents(amount);
    bank.push([date(t.day), csvField(by(lang, t.en, t.zh)), amount, (balance / 100).toFixed(lang === 'en' ? 2 : 0)].join(','));
  }
  const ledger = [H.ledger];
  let entry = 5100;
  const row = (day: number, memo: string, amount: number) =>
    ledger.push([date(day), `JE-${entry++}`, csvField(memo), H.cash, money(lang, amount)].join(','));
  row(1, H.opening, BOOKS_OPENING.en);
  for (const t of OCTOBER) {
    if (t.only === 'bank') continue;
    row(t.day, by(lang, t.en, t.zh), t.ledgerAmount ?? t.amount);
    if (t.twice) row(t.day + 2, by(lang, t.en, t.zh), t.amount);
  }
  return {
    [by(lang, 'bank-statement-2026-10.csv', '銀行對帳單-2026-10.csv')]: bank.join('\n') + '\n',
    [by(lang, 'cash-ledger-2026-10.csv', '現金帳-2026-10.csv')]: ledger.join('\n') + '\n',
  };
}

/** What the accountant's folder holds about the bakery. */
export function bakeryNotes(lang: DemoLang): Record<string, string> {
  return {
    'README.md': by(
      lang,
      '# Harbor Bakery: month-end close\n\nOctober 2026, in USD. September was reconciled with nothing left open: both files start at 18,420.35.\n',
      '# 港邊烘焙坊：月結\n\n2026 年 10 月，金額單位為新台幣。9 月已對帳完成、沒有未結項目：兩份檔案都從 184,204 開始。\n',
    ),
  };
}

// --- Collecting payments: the overdue invoices, and the mail about them --------------------------

/** The account the studio's mail is read from, on the stand-in mail server. */
export const ME = { name: 'Alex Rivera', address: 'alex@lumenoak.example', user: 'alex@lumenoak.example', pass: 'demo-app-password' };

/** A header value, as an encoded word when it is not ASCII. */
const header = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const person = (name: string, address: string) => `${header(name)} <${address}>`;

interface Mail {
  from: [string, string];
  subject: string;
  body: string;
  sent: Date;
  /** Others it went to besides the mailbox's owner. */
  cc?: [string, string][];
}

/**
 * A message as the IMAP server sends it: UTF-8 bytes in a latin1 string, as the stand-in server keeps them.
 * `to`: the mailbox's owner (the studio's by default); `id`: what its Message-IDs start with.
 */
function raw(uid: number, m: Mail, to: { name: string; address: string } = ME, id = 'studio'): { uid: number; raw: string } {
  const text = [
    `Date: ${m.sent.toUTCString().replace('GMT', '+0000')}`,
    `From: ${person(...m.from)}`,
    `To: ${person(to.name, to.address)}`,
    ...(m.cc?.length ? [`Cc: ${m.cc.map((c) => person(...c)).join(', ')}`] : []),
    `Subject: ${header(m.subject)}`,
    `Message-ID: <${id}-${uid}@${to.address.split('@')[1]}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    m.body.replace(/\n/g, '\r\n'),
  ].join('\r\n');
  return { uid, raw: Buffer.from(text, 'utf8').toString('latin1') };
}

/** The studio's three overdue invoices, and who to write to about each. */
export function invoices(lang: DemoLang): Record<string, string> {
  return {
    'INVOICES.md': by(
      lang,
      [
        '# Overdue invoices',
        '',
        'Lumen & Oak Studio, interior design. Every invoice is due 30 days after it is sent; clients pay by bank',
        'transfer, and the bank mails a notice for each payment.',
        '',
        '| Invoice | Client | Contact | Amount | Due |',
        '| --- | --- | --- | --- | --- |',
        '| INV-1041 | Juniper Café | Rosa Delgado <rosa@junipercafe.example> | USD 2,400.00 | 15 October 2026 |',
        '| INV-1043 | Bayside Dental | Tom Becker <tom@baysidedental.example> | USD 1,150.00 | 22 October 2026 |',
        '| INV-1046 | Paper Lantern Books | Hana Ito <hana@paperlantern.example> | USD 3,800.00 | 31 October 2026 |',
        '',
      ],
      [
        '# 逾期未付的發票',
        '',
        '光與橡木室內設計。每張發票開立後 30 天到期；客戶用銀行轉帳付款，每筆入帳銀行都會寄通知信。',
        '',
        '| 發票 | 客戶 | 聯絡人 | 金額 | 到期日 |',
        '| --- | --- | --- | --- | --- |',
        '| INV-1041 | 杜松咖啡 | 杜蘿莎 <rosa@junipercafe.example> | NT$72,000 | 2026 年 10 月 15 日 |',
        '| INV-1043 | 海灣牙醫 | 白湯姆 <tom@baysidedental.example> | NT$34,500 | 2026 年 10 月 22 日 |',
        '| INV-1046 | 紙燈籠書店 | 伊藤花 <hana@paperlantern.example> | NT$114,000 | 2026 年 10 月 31 日 |',
        '',
      ],
    ).join('\n'),
  };
}

const BANK = 'notices@harbourbank.example';

/** The mail before the first run: one invoice paid, one client asking for a plan, one silent, and one mail about something else. */
export function studioMailbox(lang: DemoLang): { uid: number; raw: string }[] {
  const secondHalf = dayInText(14, lang);
  const en: Mail[] = [
    {
      from: ['Harbour Bank', BANK],
      subject: 'Incoming transfer: USD 2,400.00',
      body: 'You received USD 2,400.00 from JUNIPER CAFE LLC.\nReference: INV-1041\n\nThis is an automatic notice.',
      sent: at(-1, 15, 12),
    },
    {
      from: ['Tom Becker', 'tom@baysidedental.example'],
      subject: 'Re: Invoice INV-1043',
      body: `Hi Alex,\n\nSorry this is late: our new clinic opened last month and money is tight. Could we pay half now and the other half on ${secondHalf}?\n\nTom\nBayside Dental`,
      sent: at(-1, 18, 40),
    },
    {
      from: ['Willow Textiles', 'orders@willowtextiles.example'],
      subject: 'Your fabric samples have shipped',
      body: 'The 12 fabric samples you ordered have shipped and should arrive on Thursday.',
      sent: at(0, 7, 5),
    },
  ];
  const zh: Mail[] = [
    {
      from: ['港灣銀行', BANK],
      subject: '入帳通知：NT$72,000',
      body: '您收到一筆 NT$72,000 的匯款，匯款人：杜松咖啡有限公司。\n附言：INV-1041\n\n此為系統自動通知。',
      sent: at(-1, 15, 12),
    },
    {
      from: ['白湯姆', 'tom@baysidedental.example'],
      subject: 'Re: 發票 INV-1043',
      body: `Alex 你好：\n\n抱歉晚了：我們上個月新診所開幕，資金比較緊。可以先付一半，另一半 ${secondHalf} 再付嗎？\n\n湯姆\n海灣牙醫`,
      sent: at(-1, 18, 40),
    },
    {
      from: ['柳枝布料', 'orders@willowtextiles.example'],
      subject: '你的布料樣品已出貨',
      body: '你訂的 12 塊布料樣品已經出貨，預計星期四送達。',
      sent: at(0, 7, 5),
    },
  ];
  return by(lang, en, zh).map((m, i) => raw(i + 1, m));
}

/** A day `days` from today as a mail writes it: "6 December", 「12 月 6 日」. */
function dayInText(days: number, lang: DemoLang): string {
  const d = at(days, 12);
  return lang === 'en' ? `${d.getDate()} ${d.toLocaleString('en-GB', { month: 'long' })}` : `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

/**
 * What comes in before the second run: the first half from Bayside Dental, and a date from Paper Lantern
 * Books, a week after the day it is recorded (a fixed date passed would leave the team rightly unsure).
 */
export function studioLaterMail(lang: DemoLang): { uid: number; raw: string }[] {
  const promised = dayInText(7, lang);
  const en: Mail[] = [
    {
      from: ['Harbour Bank', BANK],
      subject: 'Incoming transfer: USD 575.00',
      body: 'You received USD 575.00 from BAYSIDE DENTAL PLLC.\nReference: INV-1043 (1 of 2)\n\nThis is an automatic notice.',
      sent: at(0, 10, 2),
    },
    {
      from: ['Hana Ito', 'hana@paperlantern.example'],
      subject: 'Re: Invoice INV-1046',
      body: `Hi Alex,\n\nSo sorry, your invoice got lost in our end-of-month pile. We will pay the full USD 3,800.00 on ${promised}; our accountant has it scheduled.\n\nHana\nPaper Lantern Books`,
      sent: at(0, 10, 47),
    },
  ];
  const zh: Mail[] = [
    {
      from: ['港灣銀行', BANK],
      subject: '入帳通知：NT$17,250',
      body: '您收到一筆 NT$17,250 的匯款，匯款人：海灣牙醫診所。\n附言：INV-1043（第 1 期，共 2 期）\n\n此為系統自動通知。',
      sent: at(0, 10, 2),
    },
    {
      from: ['伊藤花', 'hana@paperlantern.example'],
      subject: 'Re: 發票 INV-1046',
      body: `Alex 你好：\n\n非常抱歉，你的發票被壓在月底的文件堆裡了。我們會在 ${promised}付清 NT$114,000，會計已經排好了。\n\n伊藤花\n紙燈籠書店`,
      sent: at(0, 10, 47),
    },
  ];
  return by(lang, en, zh).map((m, i) => raw(i + 4, m));
}

// --- A call brief: a renewal call with a customer who wants fewer seats ---------------------------

/** The account manager whose mail and calendar the stand-in servers hold. */
export const REP = {
  name: 'Jordan Lee',
  address: 'jordan@brightdesk.example',
  user: 'jordan@brightdesk.example',
  pass: 'demo-app-password',
};

const DANA = 'dana@harborpine.example';
const SAM = 'sam@harborpine.example';

/** A date as the account notes write it. */
const longDate = (lang: DemoLang, d: Date) =>
  by(
    lang,
    `${d.getDate()} ${d.toLocaleString('en-GB', { month: 'long' })} ${d.getFullYear()}`,
    `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`,
  );

/** When the last quarterly review with Harbor & Pine was. */
const QBR = () => at(-43, 10);

/** The account manager's folder: each customer's notes and weekly usage, and what may be offered at a renewal. */
export function renewals(lang: DemoLang): Record<string, string> {
  const qbr = longDate(lang, QBR());
  const weeks = ['08-24', '08-31', '09-07', '09-14', '09-21', '09-28', '10-05', '10-12', '10-19', '10-26', '11-02', '11-09'];
  const active = [41, 40, 41, 39, 40, 38, 36, 33, 32, 31, 31, 31];
  const resolved = [1180, 1205, 1192, 1240, 1228, 1251, 1262, 1270, 1288, 1301, 1295, 1310];
  const reply = [92, 90, 88, 87, 86, 85, 85, 84, 85, 84, 85, 84];
  const usage = [
    by(
      lang,
      'week_starting,seats,weekly_active_users,conversations_resolved,median_first_reply_min',
      '週起始日,席次,每週活躍人數,已解決對話,首次回覆中位數（分鐘）',
    ),
    ...weeks.map((w, i) => `2026-${w},42,${active[i]},${resolved[i]},${reply[i]}`),
    '',
  ].join('\n');
  return {
    'PRICING.md': by(
      lang,
      [
        '# Pricing, and what you may offer at a renewal',
        '',
        '- **Team plan**: USD 40.50 per seat a month from 1 December 2026 (USD 37.50 before: +8 %, announced on 1 September). No SSO.',
        '- **Business plan**: USD 46 per seat a month: the Team plan, plus SSO (SAML, Microsoft 365, Google) and audit logs.',
        '',
        'At a renewal you may offer, without asking your manager:',
        '',
        '- up to 10 % off the list price for a two-year term;',
        '- last year’s price for one more year to a customer who moves up to the Business plan;',
        '- fewer seats, down to the weekly active users plus 10 % (rounded up), no lower.',
        '',
        'Anything else goes to Morgan (sales manager) first.',
        '',
      ],
      [
        '# 價格，以及續約時可以給的條件',
        '',
        '- **Team 方案**：2026 年 12 月 1 日起每席每月 NT$1,350（之前 NT$1,250：漲 8%，9 月 1 日已公告）。不含 SSO。',
        '- **Business 方案**：每席每月 NT$1,550：Team 方案的全部，加上 SSO（SAML、Microsoft 365、Google）和稽核紀錄。',
        '',
        '續約時，不必先問主管就可以給：',
        '',
        '- 簽兩年約，最多打九折；',
        '- 升級到 Business 方案的客戶，再維持一年去年的價格；',
        '- 減少席次，最少到每週活躍人數加 10%（無條件進位），不能再少。',
        '',
        '其他條件都要先找業務主管 Morgan。',
        '',
      ],
    ).join('\n'),
    'accounts/harbor-pine.md': by(
      lang,
      [
        '# Harbor & Pine Clinics',
        '',
        'Four family clinics in Portland. A Brightdesk customer since December 2024: their front desks answer patients’ messages and calls in it.',
        '',
        '- **Plan**: Team, 42 seats at USD 37.50 per seat a month, billed yearly (USD 18,900 a year)',
        `- **Renews**: ${dayInText(14, 'en')}, for one year, at the new list price unless we agree otherwise`,
        `- **People**: Dana Ortiz, operations lead, our champion (${DANA}); Sam Whitaker, CFO, who signs (${SAM})`,
        '- **Open tickets**: #4471 SSO with their Microsoft 365; #4502 the monthly reports export times out',
        '',
        '## Notes',
        '',
        `- ${qbr}, quarterly review: Dana is happy with the response times. Sam joined for ten minutes. Notes in the calendar event.`,
        '- Early November: Dana mentioned that two of the clinics merged their front desks in October.',
        '',
      ],
      [
        '# 港松診所',
        '',
        '台北四家家醫科診所。2024 年 12 月起使用 Brightdesk：各診所櫃台用它回覆病患的訊息和電話。',
        '',
        '- **方案**：Team，42 席，每席每月 NT$1,250，年繳（每年 NT$630,000）',
        `- **續約**：${dayInText(14, 'zh-TW')}，一年，除非另有約定，否則用新的牌價`,
        `- **聯絡人**：陳怡君，營運主管，最支持我們的人（${DANA}）；黃志明，財務長，簽約的人（${SAM}）`,
        '- **未結案工單**：#4471 用他們的 Microsoft 365 做 SSO；#4502 每月報表匯出逾時',
        '',
        '## 筆記',
        '',
        `- ${qbr}，季度檢討：怡君對回覆速度很滿意。志明參加了十分鐘。會議紀錄在行事曆的活動裡。`,
        '- 11 月初：怡君提到 10 月有兩家診所的櫃台合併了。',
        '',
      ],
    ).join('\n'),
    'accounts/harbor-pine-usage.csv': usage,
    'accounts/kestrel-labs.md': by(
      lang,
      [
        '# Kestrel Labs',
        '',
        'A 60-person hardware start-up. Business plan, 18 seats, renews on 3 March 2027. Happy; asked about the new AI replies.',
        '',
      ],
      ['# 紅隼實驗室', '', '60 人的硬體新創。Business 方案，18 席，2027 年 3 月 3 日續約。滿意；問過新的 AI 自動回覆。', ''],
    ).join('\n'),
  };
}

/** The account manager's mailbox: the customer's two mails before the call, support's, and one about something else. */
export function renewalMailbox(lang: DemoLang): { uid: number; raw: string }[] {
  const en: Mail[] = [
    {
      from: ['Dana Ortiz', DANA],
      subject: 'Before our renewal call',
      body: 'Hi Jordan,\n\nThanks for setting up the renewal call. Sam, our CFO, will join this time: he wants to understand why the price goes up 8 % in December.\n\nAlso, SSO is a must for us before our HIPAA audit in February. Is it part of our plan?\n\nDana\nOperations, Harbor & Pine Clinics',
      sent: at(-21, 9, 14),
    },
    {
      from: ['Sam Whitaker', SAM],
      cc: [['Dana Ortiz', DANA]],
      subject: 'Brightdesk renewal: our position',
      body: `Jordan,\n\nOur numbers show 31 people using Brightdesk each week, not 42. We would like to renew 30 seats at this year’s price.\n\nIf that is not possible, we will look at other options before ${dayInText(14, 'en')}.\n\nSam Whitaker\nCFO, Harbor & Pine Clinics`,
      sent: at(-8, 16, 3),
    },
    {
      from: ['Priya Nair', 'priya@brightdesk.example'],
      subject: 'Fixed: #4502, the reports export for Harbor & Pine',
      body: 'Hi Jordan,\n\nThe monthly reports export no longer times out: the fix went out in today’s release, and Dana confirmed her October report downloaded.\n\nSSO (#4471) stays a Business plan feature.\n\nPriya\nBrightdesk Support',
      sent: at(-6, 11, 30),
    },
    {
      from: ['Sales Weekly', 'news@salesweekly.example'],
      subject: 'This week: five ways to open a renewal call',
      body: 'Five ways to open a renewal call, and the one question to never ask first.',
      sent: at(-1, 8, 0),
    },
  ];
  const zh: Mail[] = [
    {
      from: ['陳怡君', DANA],
      subject: '續約會議之前',
      body: 'Jordan 你好：\n\n謝謝你安排續約會議。這次我們的財務長黃志明也會參加：他想知道為什麼 12 月起價格要漲 8%。\n\n另外，2 月的醫療資安稽核之前，我們一定要有 SSO。我們的方案有包含嗎？\n\n怡君\n港松診所 營運',
      sent: at(-21, 9, 14),
    },
    {
      from: ['黃志明', SAM],
      cc: [['陳怡君', DANA]],
      subject: 'Brightdesk 續約：我們的立場',
      body: `Jordan：\n\n我們的數字顯示，每週使用 Brightdesk 的是 31 人，不是 42 人。我們希望用今年的價格續約 30 席。\n\n如果做不到，我們會在 ${dayInText(14, 'zh-TW')} 之前看看其他選擇。\n\n黃志明\n港松診所 財務長`,
      sent: at(-8, 16, 3),
    },
    {
      from: ['蔡佩琪', 'priya@brightdesk.example'],
      subject: '已修好：#4502，港松診所的報表匯出',
      body: 'Jordan 你好：\n\n每月報表匯出不會再逾時了：修正已經在今天的版本上線，怡君也確認她 10 月的報表下載成功。\n\nSSO（#4471）仍然是 Business 方案的功能。\n\n佩琪\nBrightdesk 客服',
      sent: at(-6, 11, 30),
    },
    {
      from: ['業務週報', 'news@salesweekly.example'],
      subject: '本週：開場續約會議的五種方法',
      body: '開場續約會議的五種方法，以及千萬別第一個問的問題。',
      sent: at(-1, 8, 0),
    },
  ];
  return by(lang, en, zh).map((m, i) => raw(i + 1, m, REP, 'renewals'));
}

/** A moment in iCalendar's UTC form. */
const icsUtc = (d: Date) =>
  d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');

/** One event as a calendar file, as a CalDAV server holds it. */
function vevent(e: {
  uid: string;
  summary: string;
  start: Date;
  minutes: number;
  location?: string;
  description?: string;
  attendees: string[];
}): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Brightdesk demo//Calendar//EN',
    'BEGIN:VEVENT',
    `UID:${e.uid}`,
    `DTSTAMP:${icsUtc(new Date())}`,
    `DTSTART:${icsUtc(e.start)}`,
    `DTEND:${icsUtc(new Date(e.start.getTime() + e.minutes * 60_000))}`,
    `SUMMARY:${escapeText(e.summary)}`,
    ...(e.location ? [`LOCATION:${escapeText(e.location)}`] : []),
    ...(e.description ? [`DESCRIPTION:${escapeText(e.description)}`] : []),
    `ORGANIZER:mailto:${REP.address}`,
    ...e.attendees.map((a) => `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${a}`),
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

/** What the title of a customer call starts with: the automation waits for the events whose title has it. */
export const CALL_TITLE = { en: 'Customer call', 'zh-TW': '客戶會議' } as const;

/** The calendar before the renewal call is near: the last quarterly review with the customer, and an internal meeting soon. */
export function renewalCalendar(lang: DemoLang): string[] {
  const soon = new Date(Math.ceil((Date.now() + 10 * 60_000) / 300_000) * 300_000);
  return [
    vevent({
      uid: 'qbr-harbor-pine@brightdesk.example',
      summary: by(lang, `${CALL_TITLE.en}: Harbor & Pine quarterly review`, `${CALL_TITLE['zh-TW']}：港松診所季度檢討`),
      start: QBR(),
      minutes: 45,
      location: by(lang, 'Video call', '視訊會議'),
      description: by(
        lang,
        'Dana: median first reply down from 3 h 10 min to 1 h 25 min since they started; the front desks like the shared inbox. Needs SSO before their HIPAA audit in February. Sam (CFO) joined for ten minutes and asked why the price goes up in December. Next step: a renewal call with both of them.',
        '怡君：開始使用後，首次回覆中位數從 3 小時 10 分降到 1 小時 25 分；櫃台很喜歡共用收件匣。2 月醫療資安稽核前需要 SSO。財務長志明參加了十分鐘，問 12 月為什麼漲價。下一步：和他們兩位開續約會議。',
      ),
      attendees: [DANA, SAM, REP.address],
    }),
    vevent({
      uid: 'pipeline-review@brightdesk.example',
      summary: by(lang, 'Pipeline review', '業績檢討'),
      start: soon,
      minutes: 30,
      attendees: ['morgan@brightdesk.example', REP.address],
    }),
  ];
}

/** The renewal call, 24 to 29 minutes from now: added once the automation has checked the calendar once. */
export function renewalCall(lang: DemoLang): string {
  return vevent({
    uid: 'renewal-harbor-pine@brightdesk.example',
    summary: by(lang, `${CALL_TITLE.en}: Harbor & Pine renewal`, `${CALL_TITLE['zh-TW']}：港松診所續約`),
    start: new Date(Math.ceil((Date.now() + 24 * 60_000) / 300_000) * 300_000),
    minutes: 30,
    location: by(lang, 'Video call', '視訊會議'),
    description: by(lang, `Renewal on ${dayInText(14, 'en')}: seats, price, SSO.`, `${dayInText(14, 'zh-TW')} 續約：席次、價格、SSO。`),
    attendees: [DANA, SAM, REP.address],
  });
}

// --- A literature review: the question leadership asked -------------------------------------------

/** The researcher's brief: a company thinking about a four-day week. */
export function researchBrief(lang: DemoLang): Record<string, string> {
  return {
    'BRIEF.md': by(
      lang,
      [
        '# Brief: a four-day week pilot',
        '',
        'We are a software company of 200 people: 120 in engineering, 50 in customer support, 30 in sales and',
        'operations. HR proposes a six-month pilot of a four-day week (32 hours, the same pay) from April.',
        '',
        'Leadership meets on Monday and asks one question: what does the research say? In particular:',
        '',
        '- Does output hold up, or fall?',
        '- What happens to burnout, sick days and people leaving?',
        '- How do teams that serve customers every day, like our support team, make it work?',
        '',
      ],
      [
        '# 簡報：四天工作週試行',
        '',
        '我們是一家 200 人的軟體公司：工程 120 人、客服 50 人、業務與營運 30 人。人資提議從 4 月起試行六個月的四天工作週（每週 32 小時，薪水不變）。',
        '',
        '主管會議在星期一，只問一個問題：研究怎麼說？特別是：',
        '',
        '- 產出能維持，還是會下降？',
        '- 過勞、病假和離職會怎樣？',
        '- 每天都要服務客戶的團隊（像我們的客服）怎麼做到？',
        '',
      ],
    ).join('\n'),
  };
}

// --- A multi-task project: Pulse v2 launch --------------------------------------------------------

/** A git repository for the Pulse v2 release project, committed cleanly before tasks start. */
export function releaseProject(dir: string, lang: DemoLang): void {
  init(dir);
  commit(dir, 'Initial Pulse v2 spec', ANA('2026-12-10T10:00:00Z'), {
    'README.md': by(
      lang,
      '# Pulse v2 Launch\n\nRelease assets for Pulse v2 live in this folder.\n',
      '# Pulse v2 上線準備\n\nPulse v2 的上線文件與頁面放在這個資料夾。\n',
    ),
    'SPEC.md': by(
      lang,
      [
        '# Pulse v2 — Release Spec',
        '',
        'Pulse is a local-first uptime and incident monitor for engineering teams.',
        '',
        '## What is new in v2 (shipping 15 January 2027)',
        '- **Instant incident timelines**: every alert groups log bursts, deploy markers and status updates into one shareable timeline.',
        '- **Multi-region checks**: monitor HTTP and TCP endpoints from 6 regions (Tokyo, Singapore, Frankfurt, London, Virginia, Oregon) with 10-second intervals.',
        '- **Slack & webhook digests**: send a single bundled incident summary instead of 20 separate alerts.',
        '- **Self-hosted Docker image**: run the collector inside your own VPC with zero cloud telemetry.',
        '',
        '## Pricing & migration',
        '- **Starter**: Free forever, up to 10 monitors, 60-second checks, 3 seats.',
        '- **Pro**: $19/seat/month (or $15/seat/month billed annually), unlimited monitors, 10-second multi-region checks, Slack/webhook digests.',
        '- **v1 migration**: existing v1 accounts keep their current pricing for 60 days; one-command CLI migration (`pulse migrate --v2`) preserves all monitor history.',
        '- **API limits**: 600 requests/minute per workspace token (up from 120 in v1); burst up to 1,200 req/min for 30 seconds.',
        '',
      ],
      [
        '# Pulse v2 — 發佈規格',
        '',
        'Pulse 是給工程團隊使用的本機優先服務監控與事件時間軸工具。',
        '',
        '## v2 新功能（2027 年 1 月 15 日上線）',
        '- **即時事件時間軸**：自動把告警、異常 log、部署標記與處理進度彙整成一條可分享的時間軸。',
        '- **多區域偵測**：支援東京、新加坡、法蘭克福、倫敦、維吉尼亞、奧勒岡共 6 個節點，每 10 秒檢查 HTTP 與 TCP。',
        '- **Slack 與 Webhook 摘要**：把同一場事件的連續告警合併成一則摘要，不再洗版。',
        '- **自架 Docker 映像檔**：可在自己的內網執行收集器，不回傳任何雲端遙測資料。',
        '',
        '## 方案與升級',
        '- **Starter**：永久免費，最多 10 個監控項目、60 秒檢查、3 個席次。',
        '- **Pro**：每人每月 NT$590（年繳 NT$470），不限監控項目、10 秒多區域偵測、Slack 與 Webhook 摘要。',
        '- **v1 升級**：既有 v1 帳號保留原價 60 天；執行一行指令 `pulse migrate --v2` 即可無痛保留所有歷史紀錄。',
        '- **API 上限**：每個工作區 token 每分鐘 600 次請求（v1 為 120 次），短時間突發可達 1,200 次／分鐘（維持 30 秒）。',
        '',
      ],
    ).join('\n'),
  });
}

// --- A live prototype: Fernway sign-up screen brief -----------------------------------------------

/** The brand brief for rebuilding Fernway's sign-up screen as a live interactive prototype. */
export function prototypeBrief(lang: DemoLang): Record<string, string> {
  return {
    'BRIEF.md': by(
      lang,
      [
        '# Fernway — Sign-up Prototype Brief',
        '',
        'Fernway is a plant-care app. Thursday’s usability test uses an interactive prototype built from the attached screenshots.',
        '',
        '## Goals',
        '- Fix accessibility and hierarchy problems: visible labels above every input, WCAG AA contrast (at least 4.5:1), clear focus rings, and plain-English inline validation.',
        '- Keep the brand accent green (`#2f7d4a`) with a clean white card surface and balanced secondary actions.',
        '- Deliver a single self-contained file at `prototype/index.html` (inline CSS and JS, no external URLs) with a working email/password form and a clear primary `<button type="submit">` so it opens immediately in App Preview.',
        '',
      ],
      [
        '# Fernway — 註冊頁原型需求',
        '',
        'Fernway 是一款植栽照護 app。星期四的易用性測試需要一份可直接互動的網頁原型，用來改善附件三張截圖裡的問題。',
        '',
        '## 目標',
        '- 修正無障礙與視覺層次問題：每個欄位都要有明確標籤、文字與按鈕達 WCAG AA 對比度（至少 4.5:1）、清楚的焦點外框，以及看得懂的即時表單錯誤提示。',
        '- 維持品牌綠色（`#2f7d4a`）、乾淨的白色卡片版面，以及一致的次要按鈕樣式。',
        '- 產出單一獨立檔案 `prototype/index.html`（內嵌 CSS 與 JS、不連外部網址），包含可實際測試的電子郵件與密碼表單以及明確的主要 `<button type="submit">` 按鈕，方便直接在應用程式預覽開啟。',
        '',
      ],
    ).join('\n'),
  };
}

// --- A contract review: a vendor's draft, and the company's playbook ------------------------------

const CONTRACT: Record<DemoLang, string[]> = {
  en: [
    '# Software Services Agreement',
    '',
    'Between **Cloudmere Analytics, Inc.** (“Vendor”) and **Northfield Outdoor Co.** (“Customer”). Draft 2,',
    'as received from the Vendor on 12 November 2026.',
    '',
    '## 1. Services',
    '',
    'Vendor provides the Cloudmere sales analytics service (the “Service”) to Customer as described in Order',
    'Form 1, with 99.5 % monthly availability.',
    '',
    '## 2. Term and renewal',
    '',
    'This Agreement starts on 1 January 2027 for an initial term of one year. It then renews automatically for',
    'successive terms of three years unless either party gives notice at least 120 days before the end of the',
    'current term.',
    '',
    '## 3. Fees',
    '',
    'Customer pays USD 48,000 a year, invoiced annually in advance. Vendor may increase the fees at any time on',
    '30 days’ notice.',
    '',
    '## 4. Payment',
    '',
    'Invoices are due within 15 days. Late amounts bear interest at 1.5 % a month.',
    '',
    '## 5. Customer Data',
    '',
    'Customer owns Customer Data. Vendor may keep Customer Data for 180 days after this Agreement ends, and may',
    'use Customer Data to improve its services.',
    '',
    '## 6. Confidentiality',
    '',
    'Each party keeps the other’s confidential information secret during this Agreement and for five years',
    'after it ends.',
    '',
    '## 7. Limitation of liability',
    '',
    'Vendor’s total liability under this Agreement is limited to the fees Customer paid in the three months',
    'before the event giving rise to the claim.',
    '',
    '## 8. Indemnity',
    '',
    'Customer will defend and indemnify Vendor against any third-party claim arising from Customer’s use of the',
    'Service.',
    '',
    '## 9. Governing law',
    '',
    'This Agreement is governed by the laws of the State of Delaware, and disputes go to the courts of',
    'Wilmington, Delaware.',
    '',
  ],
  'zh-TW': [
    '# 軟體服務合約',
    '',
    '甲方：**雲境分析股份有限公司**（以下稱「廠商」）；乙方：**北原戶外用品股份有限公司**（以下稱「客戶」）。第二版草稿，廠商於 2026 年 11 月 12 日提供。',
    '',
    '## 第一條　服務內容',
    '',
    '廠商依訂購單第 1 號，向客戶提供雲境銷售分析服務（以下稱「本服務」），每月可用率 99.5%。',
    '',
    '## 第二條　合約期間與續約',
    '',
    '本合約自 2027 年 1 月 1 日起生效，首期一年。期滿後自動續約，每次續約三年，除非任一方於當期屆滿前至少 120 日書面通知不續約。',
    '',
    '## 第三條　費用',
    '',
    '客戶每年支付新台幣 1,440,000 元，每年預先開立發票。廠商得隨時於 30 日前通知調整費用。',
    '',
    '## 第四條　付款',
    '',
    '發票應於開立後 15 日內付款。逾期款項按每月 1.5% 計息。',
    '',
    '## 第五條　客戶資料',
    '',
    '客戶資料屬客戶所有。本合約終止後，廠商得保留客戶資料 180 日，並得使用客戶資料改善其服務。',
    '',
    '## 第六條　保密',
    '',
    '雙方於合約期間及合約終止後五年內，應對他方之機密資訊保密。',
    '',
    '## 第七條　責任限制',
    '',
    '廠商依本合約所負之全部賠償責任，以請求事由發生前三個月內客戶已支付之費用為上限。',
    '',
    '## 第八條　賠償',
    '',
    '因客戶使用本服務而生之第三人請求，客戶應為廠商進行防禦並負賠償責任。',
    '',
    '## 第九條　準據法與管轄',
    '',
    '本合約以新加坡法律為準據法，爭議提交新加坡國際仲裁中心仲裁。',
    '',
  ],
};

const PLAYBOOK: Record<DemoLang, string[]> = {
  en: [
    '# Contract playbook: software we buy',
    '',
    'Northfield Outdoor Co., legal team. What we accept from a vendor, clause by clause. “Must” is a red line;',
    '“should” we may trade away with a reason.',
    '',
    '- **Renewal.** Must renew for one year at a time at most. Notice to stop renewing must be 60 days or less.',
    '- **Fee increases.** Must be at most once a year, at most 5 %, on at least 60 days’ notice.',
    '- **Payment.** Should be within 30 days. Late interest must be 1 % a month or less.',
    '- **Customer data.** Must be returned or deleted within 30 days after the agreement ends. The vendor may',
    '  use it to improve its services only once it is anonymised and aggregated.',
    '- **Confidentiality.** At least three years after the agreement ends.',
    '- **Liability cap.** Must be at least the fees of the 12 months before the claim. Must not cap a breach of',
    '  confidentiality or of data protection.',
    '- **Indemnity.** Must be mutual: the vendor indemnifies us against claims that the service infringes',
    '  someone’s rights.',
    '- **Governing law.** Should be Oregon law and the courts of Portland, Oregon; Delaware is acceptable if the',
    '  vendor insists.',
    '',
  ],
  'zh-TW': [
    '# 合約審閱準則：採購軟體',
    '',
    '北原戶外用品股份有限公司，法務部。我們可接受的廠商條款，逐條列出。「必須」是底線；「應」可以附理由讓步。',
    '',
    '- **續約。** 每次續約必須最多一年。不續約的通知期必須在 60 日以內。',
    '- **調整費用。** 必須每年最多一次、漲幅最多 5%，並至少 60 日前通知。',
    '- **付款。** 應為 30 日內。逾期利息必須每月 1% 以下。',
    '- **客戶資料。** 必須在合約終止後 30 日內返還或刪除。廠商只能在資料去識別化並彙總之後，用來改善其服務。',
    '- **保密。** 合約終止後至少三年。',
    '- **責任上限。** 必須至少為請求事由發生前 12 個月的費用。違反保密或個人資料保護的責任不得設上限。',
    '- **賠償。** 必須雙向：服務侵害他人權利而生的請求，由廠商賠償我們。',
    '- **準據法與管轄。** 應以中華民國法律為準據法，並以臺灣臺北地方法院為第一審管轄法院；廠商堅持時，可接受以新加坡國際仲裁中心仲裁。',
    '',
  ],
};

/** vendor-contract: the vendor's draft and the playbook, committed as they came, so that every edit shows as a change to it. */
export function vendorContract(dir: string, lang: DemoLang): void {
  init(dir);
  commit(
    dir,
    by(lang, 'Draft 2 from Cloudmere, and our playbook', '雲境的第二版草稿，以及我們的審閱準則'),
    ANA('2026-11-12T16:20:00+08:00'),
    {
      'contract.md': CONTRACT[lang].join('\n'),
      'playbook.md': PLAYBOOK[lang].join('\n'),
    },
  );
}

// --- An alert: the checkout service's logs, deploys and runbook -----------------------------------

/** A time today, as the logs write it: local time with its offset. */
function stampAt(d: Date): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  const off = -d.getTimezoneOffset();
  const zone = `${off >= 0 ? '+' : '-'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}${zone}`;
}

/**
 * checkout-service: an hour of its log, around the deploy at 14:02 that put payment calls on a pool of
 * ten connections; from 14:04 the pool runs out and checkouts fail. A slow cart query is there before and
 * after, and has nothing to do with it.
 */
export function checkoutService(dir: string, lang: DemoLang): void {
  const rand = random(2026_11_18);
  const entries: { t: number; line: string }[] = [];
  const log = (t: number, level: string, text: string) => entries.push({ t, line: `${stampAt(new Date(t))} ${level.padEnd(5)} ${text}` });
  const start = at(0, 13, 30).getTime();
  const deploy = at(0, 14, 2).getTime();
  const end = at(0, 14, 21).getTime();
  log(deploy, 'INFO', 'deploy: checkout v2.31.0 starting (3 instances)');
  log(deploy + 41_000, 'INFO', 'deploy: checkout v2.31.0 healthy on 3/3 instances');
  log(deploy + 41_500, 'INFO', 'payments: connection pool ready (max 10 connections per instance)');
  for (let t = start; t < end; t += 4_000 + Math.floor(rand() * 9_000)) {
    const when = t + Math.floor(rand() * 1000);
    const r = rand();
    const order = `ord_${Math.floor(100000 + rand() * 899999)}`;
    // From two minutes after the deploy, more and more payment calls wait for the pool and time out.
    const failing = when > deploy + 120_000 ? Math.min(0.32, (when - deploy) / 2_400_000) : 0;
    if (r < 0.06) log(when, 'WARN', `carts: slow query cart_totals ${Math.floor(800 + rand() * 600)}ms`);
    else if (r < 0.06 + failing) {
      const waiting = Math.floor(12 + rand() * 40);
      log(
        when,
        'ERROR',
        `payments: timed out after 5000ms waiting for a connection from the pool (10/10 in use, ${waiting} waiting) ${order}`,
      );
      log(when + 3, 'ERROR', `POST /checkout 502 5012ms ${order}`);
    } else log(when, 'INFO', `POST /checkout 200 ${Math.floor(140 + rand() * 260)}ms ${order}`);
  }
  const lines = entries.sort((a, b) => a.t - b.t).map((e) => e.line);
  const time = (h: number, m: number) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  writeAll(dir, {
    [`logs/checkout-${stampAt(at(0, 0)).slice(0, 10)}.log`]: lines.join('\n') + '\n',
    'DEPLOYS.md': by(
      lang,
      [
        '# Deploys',
        '',
        '| When | Service | Version | Change | By |',
        '| --- | --- | --- | --- | --- |',
        `| today ${time(14, 2)} | checkout | v2.31.0 | Reuse connections to the payment provider: a pool of 10 per instance instead of a new connection per request | Mei Chen |`,
        `| today ${time(11, 40)} | cart | v1.9.2 | Cache cart totals for 30 seconds | Ken Watanabe |`,
        `| yesterday ${time(17, 15)} | checkout | v2.30.4 | Fix the wording on the order confirmation page | Ana Lima |`,
        '',
      ],
      [
        '# 部署紀錄',
        '',
        '| 時間 | 服務 | 版本 | 變更 | 部署者 |',
        '| --- | --- | --- | --- | --- |',
        `| 今天 ${time(14, 2)} | checkout | v2.31.0 | 重複使用與金流商的連線：每個執行個體改用 10 條連線的連線池，不再每個請求開新連線 | 陳美 |`,
        `| 今天 ${time(11, 40)} | cart | v1.9.2 | 購物車總額快取 30 秒 | 渡邊健 |`,
        `| 昨天 ${time(17, 15)} | checkout | v2.30.4 | 修正訂單確認頁的文字 | 林安娜 |`,
        '',
      ],
    ).join('\n'),
    'RUNBOOK.md': by(
      lang,
      [
        '# Runbook: checkout',
        '',
        '## CheckoutErrorRate',
        '',
        'Fires when more than 1 % of checkouts fail for 5 minutes.',
        '',
        '1. If a deploy in the last hour changed checkout, roll it back first: `deployctl rollback checkout`.',
        '   Investigate afterwards.',
        '2. If the errors name the payment provider, page the payments team (#payments-oncall).',
        '3. Post in #incidents what you saw and what you did.',
        '',
      ],
      [
        '# 處理手冊：checkout',
        '',
        '## CheckoutErrorRate',
        '',
        '結帳失敗率連續 5 分鐘超過 1% 時觸發。',
        '',
        '1. 如果一小時內有部署改到 checkout，先回滾：`deployctl rollback checkout`，之後再調查。',
        '2. 如果錯誤提到金流商，呼叫金流團隊（#payments-oncall）。',
        '3. 在 #incidents 貼上你看到的狀況和做了什麼。',
        '',
      ],
    ).join('\n'),
  });
}

/** What the monitoring system posts to the webhook when the alert fires. */
export function checkoutAlert(): Record<string, string> {
  return {
    alert: 'CheckoutErrorRate',
    status: 'firing',
    severity: 'page',
    service: 'checkout',
    summary: '7.8% of checkouts failed in the last 5 minutes (threshold 1%)',
    startsAt: stampAt(at(0, 14, 9)),
  };
}

// --- A design review: three sign-up screens of a plant-care app -----------------------------------

/** The screens' size, a phone's, in CSS pixels (saved at twice that). */
export const SCREEN = { width: 390, height: 844 };

/**
 * Fernway's three sign-up screens, as HTML to take a screenshot of: file name → page. Each has the problems
 * a review should find: grey text too faint to read, a tiny Skip, labels only as placeholders, a button that
 * looks disabled, an error said only in red and in a code, and two buttons that do not match.
 */
export function signupScreens(lang: DemoLang): Record<string, string> {
  const T = by(
    lang,
    {
      file: ['signup-1-welcome.png', 'signup-2-form.png', 'signup-3-error.png'],
      skip: 'Skip',
      hello: 'Every plant, thriving',
      sub: 'Fernway reminds you when to water, feed and repot each of your plants, and tells you why a leaf turns yellow.',
      start: 'Get started',
      have: 'I already have an account',
      title: 'Create your account',
      name: 'Full name',
      email: 'Email',
      pass: 'Password',
      terms: 'I agree to the Terms and the Privacy Policy',
      create: 'Create account',
      or: 'or',
      google: 'Continue with Google',
      error: 'Error 422: invalid input',
      typed: 'sam.lee@mail',
    },
    {
      file: ['註冊-1-歡迎.png', '註冊-2-表單.png', '註冊-3-錯誤.png'],
      skip: '略過',
      hello: '每一盆植物，都長得好',
      sub: 'Fernway 會提醒你每盆植物該澆水、施肥和換盆的時間，也告訴你葉子為什麼變黃。',
      start: '開始使用',
      have: '我已經有帳號',
      title: '建立帳號',
      name: '姓名',
      email: '電子郵件',
      pass: '密碼',
      terms: '我同意服務條款與隱私權政策',
      create: '建立帳號',
      or: '或',
      google: '使用 Google 帳號繼續',
      error: '錯誤 422：輸入無效',
      typed: 'sam.lee@mail',
    },
  );
  const page = (body: string) =>
    [
      '<!doctype html>',
      `<html lang="${lang === 'en' ? 'en' : 'zh-Hant-TW'}"><head><meta charset="utf-8" /><style>`,
      `body{margin:0;width:${SCREEN.width}px;height:${SCREEN.height}px;font:15px/1.45 -apple-system,"PingFang TC","Noto Sans TC",system-ui,sans-serif;background:#fff;color:#2b2b2b;overflow:hidden}`,
      '.bar{height:44px}.wrap{padding:0 28px}.skip{position:absolute;top:54px;right:20px;font-size:10px;color:#c4c4c4}',
      '.leaf{height:330px;margin:20px 0 28px;border-radius:28px;background:radial-gradient(circle at 30% 30%,#cfe8c4,#7fb36a 60%,#4f7d3f)}',
      'h1{font-size:28px;margin:0 0 10px}.faint{color:#b9b9b9}.btn{display:block;text-align:center;border-radius:14px;padding:15px;font-weight:600}',
      '.go{background:#2f7d4a;color:#fff;margin-top:28px}.ghost{color:#2f7d4a;margin-top:6px;font-size:13px}',
      '.field{border:1px solid #e6e6e6;border-radius:10px;padding:14px;margin:12px 0;color:#c8c8c8}',
      '.field.typed{color:#2b2b2b}.field.bad{border-color:#e5484d}.pale{background:#cfe3d4;color:#fff;margin-top:20px}',
      '.terms{font-size:11px;color:#b9b9b9;margin-top:6px}.or{text-align:center;color:#c8c8c8;margin:14px 0;font-size:12px}',
      '.google{border:2px solid #1a1a1a;border-radius:4px;padding:11px;text-align:center;font-weight:700;letter-spacing:.02em}',
      '.err{color:#e5484d;font-size:12px;margin:-6px 0 0}',
      '</style></head><body><div class="bar"></div>',
      body,
      '</body></html>',
      '',
    ].join('\n');
  const form = (email: string, bad: boolean) =>
    [
      `<div class="wrap"><h1 style="margin-top:36px">${T.title}</h1>`,
      `<div class="field">${T.name}</div>`,
      `<div class="field${bad ? ' typed bad' : ''}">${email || T.email}</div>`,
      bad ? `<p class="err">${T.error}</p>` : '',
      `<div class="field">${T.pass}</div>`,
      `<div class="terms">☐ ${T.terms}</div>`,
      `<div class="btn pale">${T.create}</div>`,
      `<div class="or">${T.or}</div>`,
      `<div class="google">${T.google}</div></div>`,
    ].join('\n');
  return {
    [T.file[0]!]: page(
      [
        `<div class="skip">${T.skip}</div>`,
        '<div class="wrap"><div class="leaf"></div>',
        `<h1>${T.hello}</h1><p class="faint">${T.sub}</p>`,
        `<div class="btn go">${T.start}</div><div class="btn ghost">${T.have}</div></div>`,
      ].join('\n'),
    ),
    [T.file[1]!]: page(form('', false)),
    [T.file[2]!]: page(form(T.typed, true)),
  };
}

// --- Localization: Fernway's strings, in English, Traditional Chinese and Japanese -----------------

/** Fernway's strings as they are before the new screen: the welcome and sign-up screens, in each language. */
const FERNWAY_STRINGS = {
  en: {
    'welcome.title': 'Every plant, thriving',
    'welcome.body': 'Fernway reminds you when to water, feed and repot each of your plants, and tells you why a leaf turns yellow.',
    'welcome.start': 'Get started',
    'welcome.signIn': 'I already have an account',
    'signup.title': 'Create your account',
    'signup.name': 'Full name',
    'signup.email': 'Email',
    'signup.password': 'Password',
    'signup.terms': 'I agree to the <terms>Terms</terms> and the <privacy>Privacy Policy</privacy>',
    'signup.create': 'Create account',
    'signup.google': 'Continue with Google',
    'signup.emailInvalid': 'Enter an email address like name@example.com',
  },
  'zh-TW': {
    'welcome.title': '每一盆植物，都長得好',
    'welcome.body': 'Fernway 會提醒你每盆植物該澆水、施肥和換盆的時間，也告訴你葉子為什麼變黃。',
    'welcome.start': '開始使用',
    'welcome.signIn': '我已經有帳號',
    'signup.title': '建立帳號',
    'signup.name': '姓名',
    'signup.email': '電子郵件',
    'signup.password': '密碼',
    'signup.terms': '我同意<terms>服務條款</terms>與<privacy>隱私權政策</privacy>',
    'signup.create': '建立帳號',
    'signup.google': '使用 Google 帳號繼續',
    'signup.emailInvalid': '請輸入電子郵件地址，例如 name@example.com',
  },
  ja: {
    'welcome.title': 'どの植物も、元気に',
    'welcome.body': 'Fernway は植物ごとに水やり・肥料・植え替えのタイミングをお知らせし、葉が黄色くなる理由も教えます。',
    'welcome.start': 'はじめる',
    'welcome.signIn': 'アカウントをお持ちの方',
    'signup.title': 'アカウントを作成',
    'signup.name': '氏名',
    'signup.email': 'メールアドレス',
    'signup.password': 'パスワード',
    'signup.terms': '<terms>利用規約</terms>と<privacy>プライバシーポリシー</privacy>に同意します',
    'signup.create': 'アカウントを作成',
    'signup.google': 'Google で続ける',
    'signup.emailInvalid': 'name@example.com のような形式でメールアドレスを入力してください',
  },
};

/** The strings of the new screen, today's reminders: added to locales/en.json, as a person would. */
const REMINDER_STRINGS = {
  'reminders.title': 'Today',
  'reminders.due': '{count, plural, one {# plant needs you today} other {# plants need you today}}',
  'reminders.water': 'Water',
  'reminders.feed': 'Feed',
  'reminders.snooze': 'Snooze',
  'reminders.doctor': 'Ask Plant Doctor why {plant}’s leaves are turning yellow',
  'reminders.done': 'All done for today. See you <b>{day}</b>!',
};

/** How many strings the new screen adds. */
export const NEW_STRINGS = Object.keys(REMINDER_STRINGS).length;

const json = (o: Record<string, string>) => JSON.stringify(o, null, 2) + '\n';

/** Fernway's app, its strings in three languages and the glossary they follow, in a git repository. */
export function fernwayStrings(dir: string, lang: DemoLang): void {
  init(dir);
  commit(dir, 'Translate the welcome and sign-up screens', ANA('2026-11-10T15:20:00+08:00'), {
    'README.md': by(
      lang,
      '# Fernway\n\nThe plant-care app. Its strings are in `locales/`: `en.json` is the source, `zh-TW.json` and `ja.json` follow it. Translators follow GLOSSARY.md.\n',
      '# Fernway\n\n照顧植物的 app。字串在 `locales/`：`en.json` 是原文，`zh-TW.json` 和 `ja.json` 跟著它。翻譯請遵守 GLOSSARY.md。\n',
    ),
    'GLOSSARY.md': by(
      lang,
      [
        '# Glossary and style',
        '',
        '## Names',
        '',
        '- **Fernway**: never translated.',
        '- **Plant Doctor**: the feature that tells you why a leaf turns yellow. Its name stays in English in every language.',
        '',
        '## Voice',
        '',
        '- zh-TW: Taiwan’s usage and characters; 你, never 您.',
        '- ja: です・ます; a button is a noun or a short verb, never 〜してください.',
        '',
        '## Rules',
        '',
        '- A button (keys ending in `.start`, `.create`, `.water`, `.feed`, `.snooze`) fits in 6 characters in zh-TW and ja.',
        '- Keep every `{placeholder}` and `<tag>` exactly as in en.json. In an ICU plural, zh-TW and ja keep `other` only.',
        '',
      ],
      [
        '# 詞彙與風格',
        '',
        '## 名稱',
        '',
        '- **Fernway**：一律不翻。',
        '- **Plant Doctor**：告訴你葉子為什麼變黃的功能。名稱在每種語言都保留英文。',
        '',
        '## 語氣',
        '',
        '- zh-TW：台灣用語與用字；用「你」，不用「您」。',
        '- ja：です・ます體；按鈕用名詞或簡短動詞，不用「〜してください」。',
        '',
        '## 規則',
        '',
        '- 按鈕（key 結尾是 `.start`、`.create`、`.water`、`.feed`、`.snooze`）在 zh-TW 和 ja 都要在 6 個字以內。',
        '- 每個 `{placeholder}` 和 `<tag>` 都要和 en.json 一模一樣。ICU 複數規則在 zh-TW 和 ja 只保留 `other`。',
        '',
      ],
    ).join('\n'),
    'locales/en.json': json(FERNWAY_STRINGS.en),
    'locales/zh-TW.json': json(FERNWAY_STRINGS['zh-TW']),
    'locales/ja.json': json(FERNWAY_STRINGS.ja),
  });
}

/** You add the new screen's strings to locales/en.json, as in an editor (not committed). */
export function addReminderStrings(dir: string): void {
  writeFileSync(join(dir, 'locales/en.json'), json({ ...FERNWAY_STRINGS.en, ...REMINDER_STRINGS }));
}

// --- Data Engineering, BI & AI: checkout funnel drop + buggy SQL ----------------------------------

/**
 * cart-funnel: a git repository with a weekly funnel SQL query that has a fan-out join bug,
 * plus synthetic events.csv and orders.csv showing a real iOS v4.2 checkout regression in W46.
 */
export function funnelAnalytics(dir: string, lang: DemoLang): void {
  init(dir);
  const rand = random(20261115);
  const events: string[] = ['event_id,session_id,week,platform,app_version,step'];
  const orders: string[] = ['order_id,session_id,line_no,amount_usd,status'];
  let eid = 1000;
  let oid = 5000;
  const specs = [
    // week, platform, version, sessions, checkoutRate, payRate
    { week: 'W44', platform: 'web', ver: 'web', n: 36, cart: 0.56, pay: 0.42 },
    { week: 'W44', platform: 'ios', ver: '4.1', n: 36, cart: 0.55, pay: 0.44 },
    { week: 'W44', platform: 'android', ver: '4.1', n: 28, cart: 0.52, pay: 0.4 },
    { week: 'W45', platform: 'web', ver: 'web', n: 36, cart: 0.55, pay: 0.43 },
    { week: 'W45', platform: 'ios', ver: '4.1', n: 36, cart: 0.56, pay: 0.45 },
    { week: 'W45', platform: 'android', ver: '4.1', n: 28, cart: 0.53, pay: 0.41 },
    { week: 'W46', platform: 'web', ver: 'web', n: 36, cart: 0.56, pay: 0.44 },
    // Real regression: iOS v4.2 shipped Monday of W46; checkout payment fails ~75% of the time.
    { week: 'W46', platform: 'ios', ver: '4.2', n: 40, cart: 0.55, pay: 0.1 },
    { week: 'W46', platform: 'android', ver: '4.2', n: 28, cart: 0.54, pay: 0.42 },
  ];
  let sid = 1;
  for (const s of specs) {
    for (let i = 0; i < s.n; i++) {
      const session = `S-${s.week}-${String(sid++).padStart(4, '0')}`;
      const ver = sid === 18 || sid === 142 ? '' : s.ver;
      const viewRow = `E${eid++},${session},${s.week},${s.platform},${ver},view_item`;
      events.push(viewRow);
      // Inject 3 exact duplicate event rows so CSV profiling catches real data quality noise.
      if (sid === 25 || sid === 110 || sid === 230) events.push(viewRow);
      if (rand() < s.cart) {
        events.push(`E${eid++},${session},${s.week},${s.platform},${ver},start_checkout`);
        if (rand() < s.pay) {
          events.push(`E${eid++},${session},${s.week},${s.platform},${ver},payment_submitted`);
          const id = `ORD-${oid++}`;
          const amount = (28 + Math.floor(rand() * 90)).toFixed(2);
          orders.push(`${id},${session},1,${amount},paid`);
          // Multi-line web orders trigger SQL fan-out when joined directly to events without aggregation.
          if (s.platform === 'web' && i % 4 === 0) {
            orders.push(`${id},${session},2,19.00,paid`);
          }
        } else if (s.week === 'W46' && s.platform === 'ios') {
          // Failed payment attempts recorded in orders table; buggy SQL counts them as conversions!
          orders.push(`ORD-${oid++},${session},1,49.00,failed`);
        }
      }
    }
  }
  // A refunded web order that should not count as net conversion.
  orders.push(`ORD-${oid++},S-W45-0102,1,64.00,refunded`);

  commit(dir, 'Add weekly checkout funnel query and W44-W46 export', ANA('2026-11-16T09:30:00+08:00'), {
    'METRICS.md': by(
      lang,
      [
        '# Checkout Conversion Investigation (W44–W46)',
        '',
        '## Context',
        'Our weekly BI dashboard reported a sudden drop in overall checkout conversion during **W46**, yet the finance team says net paid orders fell mostly on mobile. Something also looks inflated in the web numbers.',
        '',
        '## Files',
        '- `events.csv`: session-level funnel events (`view_item`, `start_checkout`, `payment_submitted`) for W44–W46 across `web`, `ios`, and `android`.',
        '- `orders.csv`: order line items linked by `session_id`, with `status` in (`paid`, `failed`, `refunded`).',
        '- `queries/weekly_funnel.sql`: the SQL query currently powering the dashboard.',
        '',
        '## Recent releases',
        '- Monday W46: iOS `4.2` and Android `4.2` rolled out a new 3DS payment sheet.',
        '',
      ],
      [
        '# 結帳轉換率異常調查（W44–W46）',
        '',
        '## 背景',
        '每週 BI 儀表板顯示 **W46** 整體結帳轉換率突然下滑，但財務團隊回饋實際已付款訂單主要掉在手機端，而且網頁版報表數字看起來偏高。',
        '',
        '## 檔案',
        '- `events.csv`：W44–W46 在 `web`、`ios`、`android` 的工作階段漏斗事件（`view_item`、`start_checkout`、`payment_submitted`）。',
        '- `orders.csv`：以 `session_id` 關聯的訂單明細列，`status` 包含 `paid`、`failed`、`refunded`。',
        '- `queries/weekly_funnel.sql`：目前驅動儀表板的 SQL 查詢。',
        '',
        '## 近期發佈',
        '- W46 週一：iOS `4.2` 與 Android `4.2` 上線新版 3DS 付款視窗。',
        '',
      ],
    ).join('\n'),
    'queries/weekly_funnel.sql': [
      '-- Weekly checkout conversion by platform (currently powering the BI dashboard)',
      'SELECT',
      '  e.week,',
      '  e.platform,',
      '  COUNT(e.event_id) AS sessions,',
      '  COUNT(o.order_id) AS converted_orders,',
      '  ROUND(100.0 * COUNT(o.order_id) / COUNT(e.event_id), 2) AS conversion_pct,',
      '  SUM(o.amount_usd) AS gross_revenue_usd',
      'FROM events e',
      'LEFT JOIN orders o ON o.session_id = e.session_id',
      "WHERE e.step = 'view_item'",
      'GROUP BY e.week, e.platform',
      'ORDER BY e.week, e.platform;',
      '',
    ].join('\n'),
    'events.csv': events.join('\n') + '\n',
    'orders.csv': orders.join('\n') + '\n',
  });
}

// --- Investing & Market Research: Northwind Cloud Corp. Q3 2026 earnings --------------------------

export function earningsNotes(lang: DemoLang): Record<string, string> {
  return {
    'THESIS-BRIEF.md': by(
      lang,
      [
        '# Investment Committee Brief — Northwind Cloud Corp. (NWCL)',
        '',
        '- **Current price**: $48.20 · **Market cap**: $3.85B · **EV / NTM Revenue**: 7.1x',
        '- **Mandate**: Decide whether to initiate a 3% long position, stay on the watchlist, or pass after Q3 2026 earnings.',
        '- **Required deliverable**: Save a concise, citation-backed `MEMO.md` reconciling headline claims against cash flow, receivables/DSO, NRR, and SBC dilution, with explicit bull vs. bear cases and falsification triggers.',
        '',
      ],
      [
        '# 投資委員會簡報 — 北風雲端 Northwind Cloud Corp. (NWCL)',
        '',
        '- **目前股價**：$48.20 · **市值**：$3.85B · **EV / NTM 營收**：7.1x',
        '- **目標**：在 2026 Q3 財報公布後，決定是否建立 3% 多頭部位、續留觀察名單，或放棄。',
        '- **交付物**：存成一份簡明且附數字出處的 `MEMO.md`，對照財報標題與自由現金流、應收帳款/DSO、NRR 及 SBC 稀釋，並呈現正反方論點與推翻條件。',
        '',
      ],
    ).join('\n'),
  };
}

export function earningsAttachments(lang: DemoLang): Record<string, string> {
  return {
    'financials-q3-2026.csv': [
      'quarter,subscription_rev_m,services_rev_m,total_rev_m,gross_margin_pct,gaap_op_inc_m,sbc_m,fcf_m,ar_m,dso_days,nrr_pct,rpo_m',
      '2025-Q2,102.4,6.1,108.5,76.8,-4.2,14.8,11.4,57.2,48,118,412',
      '2025-Q3,109.1,6.4,115.5,76.5,-3.1,15.6,12.9,62.0,49,116,438',
      '2025-Q4,116.8,6.9,123.7,76.2,-1.8,16.9,14.2,69.1,51,113,465',
      '2026-Q1,121.2,7.5,128.7,75.4,-2.4,18.7,12.1,77.6,55,110,479',
      '2026-Q2,124.5,9.8,134.3,73.9,-3.9,21.4,8.6,90.8,62,107,486',
      '2026-Q3,127.0,14.2,141.2,71.4,-6.5,24.8,4.1,109.8,71,104,491',
      '',
    ].join('\n'),
    'northwind-q3-2026-release.md': by(
      lang,
      [
        '# Northwind Cloud Corp. Reports Q3 2026 Results',
        '',
        '- **Total Revenue**: $141.2M (+22.3% YoY), beating consensus of $137.5M.',
        '- **Non-GAAP Operating Income**: $18.3M (13.0% margin), excluding $24.8M in stock-based compensation.',
        '- **Enterprise Logos**: Added 42 new enterprise customers (> $100K ARR) with multi-year migration bundles.',
        '- **Guidance**: Q4 2026 total revenue of $143M–$145M (+16% YoY at midpoint); FY2027 subscription growth expected to stabilize in the mid-teens.',
        '- **Footnote 4 (Services & Billing)**: Q3 professional services revenue ($14.2M, +122% YoY) includes $5.1M of accelerated one-time migration milestones tied to two legacy data-center exits; standard payment terms were extended from Net-30 to Net-90 for 11 strategic enterprise contracts signed in September.',
        '',
      ],
      [
        '# 北風雲端（Northwind Cloud Corp.）公布 2026 年 Q3 財報',
        '',
        '- **總營收**：1.412 億美元（年增 22.3%），優於市場共識的 1.375 億美元。',
        '- **Non-GAAP 營業利益**：1,830 萬美元（營益率 13.0%），已排除 2,480 萬美元股權激勵費用（SBC）。',
        '- **企業新客戶**：新增 42 家大型企業客戶（ARR 超過 10 萬美元），多搭配多年期移轉方案。',
        '- **財測**：2026 Q4 總營收預估 1.43–1.45 億美元（中位數年增 16%）；2027 財年訂閱成長預期穩定在中雙位數。',
        '- **附註 4（專業服務與帳期）**：Q3 專業服務營收（1,420 萬美元，年增 122%）含兩家舊機房退場案提前認列的 510 萬美元一次性移轉里程碑；9 月簽署的 11 筆策略企業合約將標準帳期從 Net-30 延長至 Net-90。',
        '',
      ],
    ).join('\n'),
    'earnings-call-notes.md': by(
      lang,
      [
        '# Q3 2026 Earnings Call — Key Excerpts',
        '',
        '**CEO**: "Headline growth re-accelerated above 22% and our AI workflow module is attached to 38% of new deals."',
        '',
        '**Analyst (Morgan)**: "Subscription revenue only grew 2.0% sequentially ($124.5M to $127.0M), NRR slipped to 104%, and DSO jumped 22 days YoY to 71 days. Are you pulling forward renewals with Net-90 terms?"',
        '',
        '**CFO**: "Net-90 was selective for Fortune 500 procurement cycles and we expect collections to normalize in Q1. Gross margin dipped to 71.4% purely due to the temporary services mix and GPU inference hosting costs on the AI module, which we plan to optimize over the next two quarters."',
        '',
      ],
      [
        '# 2026 Q3 法說會重點摘錄',
        '',
        '**執行長**：「總營收年增率重新站上 22%，新簽訂單中有 38% 加購了 AI 工作流模組。」',
        '',
        '**分析師（Morgan）**：「訂閱營收季增僅 2.0%（1.245 億到 1.270 億美元）、NRR 滑落至 104%、DSO 較去年同期跳增 22 天到 71 天。公司是否透過 Net-90 帳期提前拉貨？」',
        '',
        '**財務長**：「Net-90 僅針對大型企業採購流程，預期明年 Q1 回款恢復正常。毛利率降到 71.4% 主要是專業服務比重暫時偏高，加上 AI 模組的 GPU 推論託管成本，我們計畫在未來兩季優化。」',
        '',
      ],
    ).join('\n'),
  };
}

// --- HR, Hiring & Onboarding: Staff Product Engineer rubric & candidate calibration ----------------

export function hiringRole(lang: DemoLang): Record<string, string> {
  return {
    'ROLE-SPEC.md': by(
      lang,
      [
        '# Role Spec — Staff Product Engineer (Loomwork)',
        '',
        '- **Team**: 25-person B2B workspace startup (Series A, 8 engineers).',
        '- **Core competencies**: System & security architecture, user-facing product craft, cross-functional communication, and mentoring.',
        '- **Two competing Q1–Q2 priorities** (leadership has not decided which comes first yet):',
        '  1. **Enterprise readiness**: Multi-tenant RBAC, SSO/SCIM, audit logging, and SOC 2 compliance to unblock 4 pending enterprise deals.',
        '  2. **Self-serve activation**: Cut new-user onboarding drop-off from 62% to under 30% and double team-invite virality.',
        '- **Hiring bar**: Structured 1–4 rubric anchored on observable interview evidence; zero demographic/pedigree bias.',
        '',
      ],
      [
        '# 職缺規格 — 資深主任產品工程師（Loomwork）',
        '',
        '- **團隊**：25 人 B2B 協作軟體新創（A 輪，8 位工程師）。',
        '- **核心能力**：系統與資安架構、面向使用者的產品手感、跨部門溝通，以及指導團隊成員。',
        '- **兩個互相競爭的 Q1–Q2 優先目標**（主管尚未決定哪個優先）：',
        '  1. **企業客戶就緒**：多租戶 RBAC 權限、SSO/SCIM、稽核日誌與 SOC 2 合規，以解鎖 4 筆待簽企業大單。',
        '  2. **自助註冊轉換**：把新用戶引導流失率從 62% 降到 30% 以下，並讓團隊邀請擴散率翻倍。',
        '- **評核標準**：以可觀察的面試證據建立 1–4 分結構化評分表，避免學歷或印象偏誤。',
        '',
      ],
    ).join('\n'),
  };
}

export function candidatePackets(lang: DemoLang): Record<string, string> {
  return {
    'candidate-a-lin.md': by(
      lang,
      [
        '# Candidate A — Mei-Ling Lin (Anonymized Panel Notes)',
        '',
        '- **Architecture interview**: Designed a clean multi-tenant RBAC + row-level isolation scheme on the whiteboard, caught cross-tenant cache-key leakage unprompted, and walked through zero-downtime migration rollbacks.',
        '- **Product craft interview**: Built a working flow, but needed prompting to simplify an overly dense permissions table; prefers crisp specs before iterating on UX.',
        '- **Collaboration & references**: Former EM praised her calm incident leadership and thorough RFC reviews; noted she can over-index on edge cases during rapid 0→1 discovery.',
        '',
      ],
      [
        '# 候選人 A — 林美玲（匿名面試紀錄）',
        '',
        '- **架構面試**：在白板清楚設計多租戶 RBAC 與資料列隔離方案，主動揪出跨租戶快取鍵外洩風險，並詳述零停機遷移回滾計畫。',
        '- **產品手感面試**：能做出可用流程，但權限設定表過於密集、需提示才簡化；偏好規格明確後再做 UX 迭代。',
        '- **協作與背景查核**：前主管肯定她在事故處理的冷靜與紮實的 RFC 審查，也提到在快速 0→1 探索期有時過度鑽研邊界情況。',
        '',
      ],
    ).join('\n'),
    'candidate-b-patel.md': by(
      lang,
      [
        '# Candidate B — Dev Patel (Anonymized Panel Notes)',
        '',
        '- **Product craft interview**: Spotted three friction points in our signup flow within 10 minutes, prototyped an interactive empty-state checklist live, and backed every change with cohort instrumentation.',
        '- **Architecture interview**: Solid frontend/API state modeling, but missed tenant-boundary authorization checks in a background webhook worker until probed twice.',
        '- **Collaboration & references**: Former PM called him "the fastest engineer I have ever shipped experiments with" (lifted activation from 31% to 54%); admitted security/compliance audits were handled by another team.',
        '',
      ],
      [
        '# 候選人 B — Dev Patel（匿名面試紀錄）',
        '',
        '- **產品手感面試**：10 分鐘內指出註冊流程三個摩擦點，現場做出互動式新手清單原型，並為每個改動設計留存追蹤指標。',
        '- **架構面試**：前端與 API 狀態建模扎實，但背景 webhook 任務遺漏跨租戶授權檢查，經兩次追問才補齊。',
        '- **協作與背景查核**：前 PM 稱他是「合作過實驗速度最快的工程師」（曾把啟用率從 31% 拉到 54%）；但過往資安與合規稽核由其他團隊負責。',
        '',
      ],
    ).join('\n'),
    'candidate-c-sato.md': by(
      lang,
      [
        '# Candidate C — Kenji Sato (Anonymized Panel Notes)',
        '',
        '- **Architecture interview**: Practical, well-scoped RBAC design with clear audit tables; less deep on distributed key rotation than Candidate A, but flagged every high-severity isolation boundary.',
        '- **Product craft interview**: Clean, accessible UI iteration; proposed a two-step progressive disclosure flow that balanced admin power and clarity.',
        '- **Collaboration & references**: Mentored 4 mid-level engineers to senior; strongest cross-functional communicator on the panel, though slightly slower initial solo output than Candidate B.',
        '',
      ],
      [
        '# 候選人 C — 佐藤健司（匿名面試紀錄）',
        '',
        '- **架構面試**：務實且範圍清楚的 RBAC 與稽核資料表設計；在分散式金鑰輪替深度略遜候選人 A，但高風險隔離邊界都有掌握。',
        '- **產品手感面試**：介面俐落且重視無障礙，提出兩階段漸進展開流程兼顧管理員彈性與清晰度。',
        '- **協作與背景查核**：曾帶領 4 位中階工程師升任資深，跨部門溝通為三位最佳，唯單兵快速實驗產出略慢於候選人 B。',
        '',
      ],
    ).join('\n'),
  };
}

// --- Game Dev & 3D Modeling: Starlight Runner playable canvas game --------------------------------

/**
 * starlight-runner: a clean git repository containing a self-contained HTML5 Canvas arcade game
 * with three real gameplay/performance bugs (no dt clamping, unbounded particle GC/shadowBlur,
 * and oversized 26px square hitbox vs 14px drawn asteroid).
 */
export function starlightGame(dir: string, lang: DemoLang): void {
  init(dir);
  commit(dir, 'Initial playable prototype of Starlight Runner', ANA('2026-11-12T18:40:00+08:00'), {
    'DESIGN.md': by(
      lang,
      [
        '# Starlight Runner — Design & Performance Notes',
        '',
        'Self-contained HTML5 Canvas space-dodge arcade game (`index.html`).',
        '',
        '## Known bugs to fix',
        '1. **Frame-rate dependent physics**: `update()` adds fixed pixels per frame without `dt` delta-time scaling or max-dt clamping, so the game runs 2x too fast on 120Hz monitors and teleports after tab switches.',
        '2. **Particle GC & draw lag**: Every frame spawns fresh particle objects with `ctx.shadowBlur = 18` and rebuilds arrays via `.filter()`, spiking frame time during busy waves.',
        '3. **Unfair asteroid hitbox**: Asteroids render at radius `14px`, but collision checks use a `26px` square (`Math.abs(dx) < 26`), killing the ship in empty space.',
        '',
        '## Goal',
        'Keep `index.html` single-file with zero external assets, fix all three issues cleanly, add a live FPS + frame-time ms HUD readout, and make the game feel crisp and responsive at 60Hz and 120Hz.',
        '',
      ],
      [
        '# Starlight Runner — 設計與效能筆記',
        '',
        '單檔 HTML5 Canvas 太空閃避小遊戲（`index.html`）。',
        '',
        '## 已知問題',
        '1. **幀率綁定物理**：`update()` 每幀直接加固定像素，沒有乘上 `dt` 與最大時間步長上限，導致 120Hz 螢幕速度快兩倍、切換分頁回來瞬移。',
        '2. **粒子 GC 與繪製卡頓**：每幀都新配置粒子物件、套用 `ctx.shadowBlur = 18` 並用 `.filter()` 重建陣列，彈幕密集時掉幀。',
        '3. **判定框過大**：隕石繪製半徑只有 `14px`，但碰撞檢查用了 `26px` 方形（`Math.abs(dx) < 26`），碰到空氣就爆炸。',
        '',
        '## 目標',
        '維持 `index.html` 單檔無外部資源，修好這三個問題，在 HUD 顯示即時 FPS 與單幀耗時（ms），讓 60Hz 與 120Hz 手感都俐落流暢。',
        '',
      ],
    ).join('\n'),
    'index.html': [
      '<!doctype html>',
      `<html lang="${lang === 'en' ? 'en' : 'zh-Hant-TW'}">`,
      '<head>',
      '  <meta charset="utf-8" />',
      '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
      '  <title>Starlight Runner</title>',
      '  <style>',
      '    * { box-sizing: border-box; }',
      '    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b1020; color: #eef2ff; font-family: system-ui, -apple-system, sans-serif; }',
      '    .wrap { width: min(760px, 96vw); display: grid; gap: 12px; }',
      '    .hud { display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; background: #141c33; border: 1px solid #27355e; border-radius: 12px; font-size: 14px; }',
      '    canvas { width: 100%; height: auto; display: block; border-radius: 14px; border: 1px solid #27355e; background: radial-gradient(circle at 50% 20%, #162244, #090e1c); }',
      '    .hint { color: #94a3b8; font-size: 13px; text-align: center; margin: 0; }',
      '  </style>',
      '</head>',
      '<body>',
      '  <div class="wrap">',
      '    <div class="hud"><strong>Starlight Runner</strong><span id="stats">Score: 0</span></div>',
      '    <canvas id="game" width="720" height="420"></canvas>',
      `    <p class="hint">${lang === 'en' ? 'Move with Arrow keys / WASD or pointer · Collect gold stars, dodge asteroids' : '使用方向鍵 / WASD 或滑鼠移動 · 收集金色星星、閃避隕石'}</p>`,
      '  </div>',
      '  <script>',
      '    const canvas = document.getElementById("game");',
      '    const ctx = canvas.getContext("2d");',
      '    const statsEl = document.getElementById("stats");',
      '    const ship = { x: 360, y: 340, r: 12 };',
      '    const keys = {};',
      '    let score = 0;',
      '    let alive = true;',
      '    let asteroids = Array.from({ length: 7 }, (_, i) => ({ x: 60 + i * 95, y: -i * 65, r: 14, vy: 3.4 }));',
      '    let star = { x: 240, y: 120, r: 9 };',
      '    let particles = [];',
      '    addEventListener("keydown", (e) => (keys[e.key.toLowerCase()] = true));',
      '    addEventListener("keyup", (e) => (keys[e.key.toLowerCase()] = false));',
      '    canvas.addEventListener("pointermove", (e) => {',
      '      const rect = canvas.getBoundingClientRect();',
      '      ship.x = ((e.clientX - rect.left) / rect.width) * canvas.width;',
      '      ship.y = ((e.clientY - rect.top) / rect.height) * canvas.height;',
      '    });',
      '    function update() {',
      '      if (!alive) return;',
      '      // BUG 1: frame-rate dependent movement (no dt scaling or clamp)',
      '      if (keys.arrowleft || keys.a) ship.x -= 5;',
      '      if (keys.arrowright || keys.d) ship.x += 5;',
      '      if (keys.arrowup || keys.w) ship.y -= 5;',
      '      if (keys.arrowdown || keys.s) ship.y += 5;',
      '      ship.x = Math.max(16, Math.min(canvas.width - 16, ship.x));',
      '      ship.y = Math.max(16, Math.min(canvas.height - 16, ship.y));',
      '      // BUG 2: unbounded particle allocations + filter each frame',
      '      for (let i = 0; i < 6; i++) particles.push({ x: ship.x, y: ship.y + 12, vx: (Math.random() - 0.5) * 2, vy: 2 + Math.random() * 2, life: 45 });',
      '      particles.forEach((p) => { p.x += p.vx; p.y += p.vy; p.life -= 1; });',
      '      particles = particles.filter((p) => p.life > 0);',
      '      for (const a of asteroids) {',
      '        a.y += a.vy;',
      '        if (a.y > canvas.height + 20) { a.y = -20; a.x = 24 + Math.random() * (canvas.width - 48); }',
      '        // BUG 3: oversized 26px square hitbox for 14px asteroid',
      '        if (Math.abs(a.x - ship.x) < 26 && Math.abs(a.y - ship.y) < 26) alive = false;',
      '      }',
      '      if (Math.hypot(star.x - ship.x, star.y - ship.y) < star.r + ship.r) {',
      '        score += 10;',
      '        star.x = 40 + Math.random() * (canvas.width - 80);',
      '        star.y = 40 + Math.random() * (canvas.height - 120);',
      '      }',
      '    }',
      '    function draw() {',
      '      ctx.clearRect(0, 0, canvas.width, canvas.height);',
      '      ctx.save();',
      '      ctx.shadowBlur = 18;',
      '      ctx.shadowColor = "#38bdf8";',
      '      for (const p of particles) {',
      '        ctx.fillStyle = "rgba(56,189,248," + (p.life / 45) + ")";',
      '        ctx.fillRect(p.x, p.y, 3, 3);',
      '      }',
      '      ctx.restore();',
      '      ctx.fillStyle = "#facc15";',
      '      ctx.beginPath(); ctx.arc(star.x, star.y, star.r, 0, Math.PI * 2); ctx.fill();',
      '      ctx.fillStyle = "#94a3b8";',
      '      for (const a of asteroids) { ctx.beginPath(); ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2); ctx.fill(); }',
      '      ctx.fillStyle = alive ? "#38bdf8" : "#f87171";',
      '      ctx.beginPath(); ctx.moveTo(ship.x, ship.y - 14); ctx.lineTo(ship.x - 11, ship.y + 12); ctx.lineTo(ship.x + 11, ship.y + 12); ctx.closePath(); ctx.fill();',
      '      statsEl.textContent = "Score: " + score + (alive ? "" : " · Game Over");',
      '    }',
      '    function loop() { update(); draw(); requestAnimationFrame(loop); }',
      '    loop();',
      '  </script>',
      '</body>',
      '</html>',
      '',
    ].join('\n'),
  });
}

// --- Hardware Design & Embedded: FieldSense Rev 2 PCB schematic, BOM & Gerber preflight -----------

/**
 * sensor-node-rev2: a clean git repository with an ESP32-S3 environmental sensor board schematic
 * netlist (4 real electrical bugs), bom.csv (duplicate designator, TBD MPN, Qty mismatch),
 * incomplete Gerber fab/ folder (missing .drl drill file), and firmware bring-up notes.
 */
export function sensorBoard(dir: string, lang: DemoLang): void {
  init(dir);
  commit(dir, 'FieldSense Rev 2 schematic netlist, BOM and Gerber export', ANA('2026-11-14T11:20:00+08:00'), {
    'README.md': by(
      lang,
      [
        '# FieldSense Rev 2 — ESP32-S3 Sensor Node',
        '',
        'Pre-fab hardware review package before sending 20 prototype boards to assembly.',
        '- `schematic-netlist.md`: power tree, USB-C, ESP32-S3 strapping/reset, I2C sensor (`BME688`), and UART debug header.',
        '- `bom.csv`: exported bill of materials.',
        '- `fab/`: Gerber files exported for fabrication.',
        '- `firmware-bringup.md`: initial board bring-up sequence.',
        '',
      ],
      [
        '# FieldSense Rev 2 — ESP32-S3 環境感測節點',
        '',
        '送 20 片原型板打樣貼片前的硬體審查封包：',
        '- `schematic-netlist.md`：電源樹、USB-C、ESP32-S3 啟動腳位與重置、I2C 感測器（`BME688`）及 UART 除錯接頭。',
        '- `bom.csv`：匯出的物料清單。',
        '- `fab/`：匯出的 Gerber 製板檔案。',
        '- `firmware-bringup.md`：初版開機點亮檢查順序。',
        '',
      ],
    ).join('\n'),
    'schematic-netlist.md': by(
      lang,
      [
        '# Schematic & Netlist Summary — FieldSense Rev 2',
        '',
        '## 1. USB-C & Power Tree',
        '- `J1` (USB-C 16-pin receptacle): `VBUS` → `F1` (500mA polyfuse) → `U1` (`AMS1117-3.3`, SOT-223) → `+3V3`.',
        '- `J1.CC1` and `J1.CC2` are shorted together and routed through a single `R1` (5.1kΩ) to `GND`.',
        '- `U1` output decoupling: `C1` (10uF 0805) only; no 22uF bulk capacitor near `U2` (ESP32-S3-WROOM-1, peak Wi-Fi TX 450mA).',
        '- `U3` (USB ESD array) sits on `D+`/`D-` (MPN still marked `TBD` in BOM).',
        '',
        '## 2. MCU Reset & Strapping (`U2`: ESP32-S3-WROOM-1)',
        '- `EN` pin wired directly to tactile switch `SW1` to `GND`; no 10kΩ pull-up to `+3V3` and no 1uF delay cap.',
        '- `GPIO0` has a 10kΩ pull-up `R2` and boot button `SW2`.',
        '',
        '## 3. I2C Environmental Sensor (`U4`: BME688)',
        '- `U2.GPIO8` (`SDA`) → `U4.SDI`; `U2.GPIO9` (`SCL`) → `U4.SCK`; `U4.CSB` tied to `+3V3`.',
        '- External I2C pull-up resistors: none placed (relying on MCU internal ~45kΩ pull-ups for 400kHz Fast Mode).',
        '',
        '## 4. UART Debug Header (`J2`: 4-pin 2.54mm)',
        '- Pin 1: `GND`, Pin 2: `+3V3`, Pin 3: `U2.TXD0` labeled `TX`, Pin 4: `U2.RXD0` labeled `RX` (no series 330Ω protection resistors).',
        '',
      ],
      [
        '# 線路圖與網路表摘要 — FieldSense Rev 2',
        '',
        '## 1. USB-C 與電源樹',
        '- `J1`（USB-C 16-pin 母座）：`VBUS` → `F1`（500mA 自復保險絲）→ `U1`（`AMS1117-3.3`, SOT-223）→ `+3V3`。',
        '- `J1.CC1` 與 `J1.CC2` 短接在一起後共用單一顆 `R1`（5.1kΩ）接地。',
        '- `U1` 輸出濾波僅放 `C1`（10uF 0805）；`U2`（ESP32-S3-WROOM-1，Wi-Fi 發射峰值 450mA）旁無 22uF 大容量去耦電容。',
        '- `U3`（USB ESD 防護陣列）接在 `D+`/`D-`（BOM 裡 MPN 仍為 `TBD`）。',
        '',
        '## 2. MCU 重置與啟動腳位（`U2`: ESP32-S3-WROOM-1）',
        '- `EN` 腳位直接接按鍵 `SW1` 到 `GND`，未接 10kΩ 上拉電阻至 `+3V3`，也無 1uF 延遲電容。',
        '- `GPIO0` 有 10kΩ 上拉 `R2` 與開機按鍵 `SW2`。',
        '',
        '## 3. I2C 環境感測器（`U4`: BME688）',
        '- `U2.GPIO8`（`SDA`）→ `U4.SDI`；`U2.GPIO9`（`SCL`）→ `U4.SCK`；`U4.CSB` 接 `+3V3`。',
        '- 外部 I2C 上拉電阻：未放置（原本打算依賴 MCU 內部約 45kΩ 上拉跑 400kHz Fast Mode）。',
        '',
        '## 4. UART 除錯接頭（`J2`: 4-pin 2.54mm）',
        '- Pin 1：`GND`、Pin 2：`+3V3`、Pin 3：`U2.TXD0` 標示 `TX`、Pin 4：`U2.RXD0` 標示 `RX`（無 330Ω 串聯保護電阻）。',
        '',
      ],
    ).join('\n'),
    'bom.csv': [
      'Designator,Value,Footprint,MPN,Qty,DNP',
      'J1,USB-C 16P,USB_C_Receptacle_HRO_TYPE-C-31-M-12,TYPE-C-31-M-12,1,No',
      'F1,500mA,Fuse_0805,MF-FSMF050X-2,1,No',
      'U1,AMS1117-3.3,SOT-223-3_TabPin2,AMS1117-3.3,1,No',
      'U2,ESP32-S3-WROOM-1,ESP32-S3-WROOM-1,ESP32-S3-WROOM-1-N8R2,1,No',
      'U3,USBLC6-2SC6,SOT-23-6,TBD,1,No',
      'U4,BME688,LGA-8_3x3mm,BME688,1,No',
      'C1,10uF 10V,C_0805,CL21A106KPQNNNE,1,No',
      'C2 C3 C4,100nF 16V,C_0603,CL10B104KO8NNNC,3,No',
      'C4,1uF 16V,C_0603,CL10A105KO8NNNC,1,No',
      'R1 R2,5.1k / 10k,R_0603,RC0603FR-0710KL,1,No',
      'R12,0R,R_0603,RC0603JR-070RL,1,DNP',
      '',
    ].join('\n'),
    'fab/sensor-node-F_Cu.gtl': 'G04 FieldSense Rev 2 Top Copper*\n%FSLAX46Y46*%\nM02*\n',
    'fab/sensor-node-B_Cu.gbl': 'G04 FieldSense Rev 2 Bottom Copper*\n%FSLAX46Y46*%\nM02*\n',
    'fab/sensor-node-F_Mask.gts': 'G04 FieldSense Rev 2 Top Mask*\n%FSLAX46Y46*%\nM02*\n',
    'fab/sensor-node-B_Mask.gbs': 'G04 FieldSense Rev 2 Bottom Mask*\n%FSLAX46Y46*%\nM02*\n',
    'fab/sensor-node-Edge_Cuts.gko': 'G04 FieldSense Rev 2 Board Outline*\n%FSLAX46Y46*%\nM02*\n',
    'firmware-bringup.md': by(
      lang,
      [
        '# Firmware Bring-up Plan (Draft)',
        '',
        '1. Power board from USB-C and verify `+3V3` rail.',
        '2. Flash ESP-IDF blink + I2C scanner on `GPIO8`/`GPIO9`.',
        '3. Read `BME688` chip ID (`0x61`) at `0x76` or `0x77` and log temperature/humidity.',
        '4. Connect Wi-Fi and verify current draw and stability.',
        '',
      ],
      [
        '# 韌體點亮計畫（草稿）',
        '',
        '1. 接上 USB-C 供電並量測 `+3V3` 電源軌。',
        '2. 燒錄 ESP-IDF 點燈與 `GPIO8`/`GPIO9` I2C 掃描程式。',
        '3. 在 `0x76` 或 `0x77` 讀取 `BME688` 晶片 ID（`0x61`）並印出溫濕度。',
        '4. 連上 Wi-Fi 確認峰值電流與系統穩定度。',
        '',
      ],
    ).join('\n'),
  });
}
