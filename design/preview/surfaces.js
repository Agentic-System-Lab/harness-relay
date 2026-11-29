'use strict';

// The deck owns navigation. These examples only change their local preview state.
const surfaceCopy = {
  slow: '還在處理，可以先去做別的。',
  offline: '連不上這台電腦上的 Harness Relay。草稿還在。',
  mail: '郵件還沒接上。摘要可以先留在這台電腦。',
  denied: '這份檔案現在不能改。目前只能讀。'
};

function slideLink(label, page, style = '') {
  return '<a class="btn ' + style + '" href="#' + page + '">' + label + '</a>';
}
function stateLine(label, tone = 'neutral') {
  return '<span class="state-line"><i class="signal ' + tone + '" aria-hidden="true"></i>' + label + '</span>';
}
function surfaceHead(title) {
  return '<header class="surface-head">' + wordmark + '<span>' + title + '</span></header>';
}
function specimen(label, html) {
  return '<section class="specimen"><h2>' + label + '</h2><div class="screen ui">' + html + '</div></section>';
}
function skeleton() {
  return '<div class="skeleton" aria-hidden="true"><i></i><i></i></div>';
}
function offline(hasDecision = false) {
  return '<div class="offline">' + stateLine(surfaceCopy.offline, hasDecision ? 'info' : 'warn') + '<small>正在重新連線</small></div>';
}
function contactRow(service, action) {
  return '<div class="service-item"><b>' + service + '</b>' + (action || '') + '</div>';
}
function serviceIndex(mode) {
  const services = ['郵件','行事曆','Google Drive'];
  return '<div class="service-list">' + services.map(service => {
    if (mode === 'app' && service === '郵件') {
      return '<button type="button" class="service-item account-row" data-account="郵件" data-connect="郵件"><span><b>郵件</b><small>郵件還沒接上。</small></span><span class="btn">連接</span></button>';
    }
    if (mode === 'app') return '<details class="linked-account"><summary class="service-item"><b>' + service + '</b>' + stateLine('已可用','ok') + '</summary><small>登入設定</small></details>';
    if (mode === 'site') return '<a class="service-item" href="#27" data-doc-link="8"><b>' + service + '</b>' + icon('next') + '</a>';
    return contactRow(service);
  }).join('') + '</div>';
}

const settingsTabs = ['成員','App 連線','通知','外觀','進階'];
const settingsIntro = [
  '這裡列出可以開始工作的成員。','把郵件、行事曆和檔案接到對話旁。',
  '團隊做完，或需要你決定時告訴你。','選語言、深淺色，和提問框上的麥克風。',
  '沙箱、實驗室、環境變數，以及其他不常改的項目。'
];
function settingsNote(index) {
  const notes = [
    ['已可用的成員','Claude 留在主清單。打開「＋ 加入成員」，就能在 Codex 的列上看到「還不能用」和「連接」。','改了就儲存','切換「自動為新對話命名」後，原處顯示「已儲存」兩秒。'],
    ['連接郵件','在郵件列按「連接」，完成後該列會顯示「已可用」。','查看其他連線','展開行事曆或 Google Drive 的列，可看到各自的登入設定。'],
    ['通知','團隊做完，或需要你決定時，可透過系統通知和提示音提醒你。','其他裝置','電腦上的「其他裝置」收納連接手機的入口。'],
    ['外觀','介面語言、深淺色和語音輸入放在一起。','語音輸入','提問框的麥克風設定放在「語音輸入」。'],
    ['進階','實驗室、沙箱和環境變數列在這一區的最前面。','第一次提問','這些選項可以沿用預設值。']
  ];
  if (index === 1 && location.hash === '#draft-settings') {
    return note(notes[1][0],notes[1][1],'接著寫原來的問題','完成連接或取消登入後，按上方的「‹ 返回新對話草稿」，就能繼續編輯或送出。');
  }
  return note(...notes[index]);
}
function memberSettings() {
  return '<div class="pref-row"><div><small>首席成員</small><b>Claude Code</b></div>' +
    '<label class="switch-label"><input type="checkbox" role="switch" checked>自動為新對話命名</label></div>' +
    '<div class="save-status" role="status"></div><div class="member-entry"><span class="face" style="--c:var(--claude)">C</span>' +
    '<div><b>Claude Code</b><small>' + stateLine('Claude 可以開始。','ok') + '</small></div></div>' +
    '<details class="join-member"><summary>＋ 加入成員</summary><div class="service-item"><div><b>Codex</b><small>還不能用</small></div>' +
    '<button type="button" data-connect="Codex" class="btn">連接</button></div></details>';
}
function settingsContent(index) {
  const contents = [
    memberSettings(), serviceIndex('app'),
    contactRow('系統通知') + contactRow('提示音') + contactRow('其他裝置'),
    contactRow('介面語言') + contactRow('外觀') + contactRow('語音輸入'),
    contactRow('實驗室') + contactRow('沙箱') + contactRow('環境變數') + slideLink('團隊檢查',34) + '<details class="check-detail"><summary>詳細設定</summary><label>路徑樣式<input value="*.md"></label><label>指令<input value="npm test"></label></details>'
  ];
  return '<h2>' + settingsTabs[index] + '</h2><p>' + settingsIntro[index] + '</p>' + contents[index];
}
function settingsNav() {
  return '<nav aria-label="設定分類" class="settings-tabs">' + settingsTabs.map((name,i) =>
    '<button type="button" data-category="' + i + '"' + (i === 0 ? ' aria-current="page"' : '') + '>' + name + '</button>').join('') + '</nav>';
}
function sidebar() {
  return '<div class="side-example"><div class="side-top"><button type="button" class="nav-icon" aria-label="開啟側邊欄" aria-expanded="false">' + icon('menu') + '</button>' +
    '<b>本週會議摘要</b><span aria-hidden="true">⋯</span></div><div class="side-layout"><nav class="conversation-nav" aria-label="對話清單">' +
    slideLink('新對話',20,'main') + '<label class="nav-search">' + icon('search') + '<input type="search" placeholder="搜尋" aria-label="搜尋對話"></label><small>今天</small>' +
    '<a class="found-chat" href="#21">本週會議摘要 ' + icon('next') + '</a><div class="search-empty" role="status" hidden>你的對話（0）</div>' +
    '<small>成員</small><a href="#24" class="ready-member" data-category="0">' + stateLine('Claude','ok') + '</a><a href="#24" data-add-member>＋ 加入成員</a><a class="settings-link" href="#24" data-category="0">設定</a></nav>' +
    '<div class="side-reading"><h2>本週會議摘要</h2>' + result() + '</div></div></div>';
}
function stateExample(name, app, docs) {
  return '<div class="atlas-row"><h3>' + name + '</h3><div class="atlas-cell"><small>App</small>' + app +
    '</div><div class="atlas-cell"><small>使用說明</small>' + docs + '</div></div>';
}
function addSurfacePages() {
  slide('App／首頁', '第一次打開，下一步由成員狀態決定', 'h1 32/44　／　surface　／　成員識別　／　觸控 ≥ 44',
    '<div class="surface-pair">' +
    specimen('已有成員',surfaceHead('首頁') + '<div class="onboard">' + brandMark + '<h2>還沒有對話</h2>' + stateLine('Claude 可以開始。','ok') + slideLink('開始新對話',20,'main') + '<a href="#5">第一次用？看 1 分鐘導覽</a></div>') +
    specimen('尚未加入成員',surfaceHead('首頁') + '<div class="onboard">' + brandMark + '<h2>還沒有成員</h2>' + '<a class="btn main" href="#24" data-add-member>加入成員</a>' + '</div>') +
    '<p class="surface-caption">有成員時可以直接問第一題。沒有成員時，主要按鈕直接開啟設定的成員區。</p></div>');

  slide('App／新對話', '信箱還沒接上，也能先整理摘要', 'body 16/28　／　按鈕 44　／　圓角 12　／　區段距 24',
    frame(surfaceHead('新對話') + '<div class="surface-body new-task"><h2>新對話</h2>' + composer('filled',true) +
      moreSettings() + '<div class="connection-status"><div><b>郵件</b><p>' + surfaceCopy.mail + '</p></div><a href="#draft-settings" class="btn">連接</a></div></div>') +
    note('先整理摘要','信箱還沒接上時，仍可送出問題，請團隊整理筆記。','接上信箱再送出','按郵件旁的「連接」前往設定。完成或取消後，按「‹ 返回新對話草稿」。剛寫的原文還在，可以接著送出。'));

  slide('App／對話', '等得久和工作中斷，有不同的下一步', 'info　／　danger　／　small 14/22　／　次要按鈕 44',
    '<div class="surface-pair">' +
    specimen('等候超過 10 秒',surfaceHead('本週會議摘要') + '<div class="surface-body chat-example"><div class="userbubble draft-echo">' + task + '</div>' +
      stateLine('Claude 正在整理筆記…','info') + skeleton() + '<p>' + surfaceCopy.slow + '</p>' + replyComposer('empty') + '</div>') +
    specimen('這位成員中斷',surfaceHead('本週會議摘要') + '<div class="surface-body chat-example"><div class="userbubble draft-echo">' + task + '</div>' +
      '<div class="retry-example" aria-live="polite"><b>Claude</b>' + stateLine('沒能整理完筆記。','danger') + '<button class="btn" type="button">重試</button>' +
      '<details><summary>詳細資訊</summary><p>Claude Code · 連線中斷</p></details></div></div>') +
    '<p class="surface-caption">載入超過 300 毫秒才顯示骨架列。失敗時，重試放在同一位成員的回覆下方。</p></div>');

  slide('App／決定卡與待送出匣', '從待送出匣核對這一封信', 'warn 單一位置　／　ok　／　卡片圓角 14　／　列高 ≥ 44',
    frame(surfaceHead('待送出匣') + '<div class="outbox-layout"><div class="outbox-list"><h3>待送出匣</h3><a href="#outbox-card" class="letter-row">' +
      '<b>本週會議摘要</b><small data-outbox-state>需要你決定</small></a></div><div class="outbox-letter"><h2>本週會議摘要</h2>' + mail +
      '<div class="attach">' + icon('file') + '本週會議摘要.pdf</div><div class="outbox-decision" aria-live="polite">' + decision('outbox-card',true) +
      '</div></div></div>','exp-wide') +
    note('只標出待做的決定','清單列出信件，右側顯示收件人、主旨和附件。橘色只用在這封信的決定卡。','決定之後','清單和卡片一起更新。可在預覽試按兩種結果，沒有信件會從這裡寄出。'));

  slide('App／側邊欄', '從標題找回做到一半的事', '搜尋框圓角 12　／　列高 ≥ 44　／　分隔線 border　／　區段距 24',
    frame(sidebar()) + note('桌面','最上方是「新對話」，下方可搜尋對話標題。可用成員與加入入口放在同一區。','手機','按選單或從左緣右滑打開清單。選取對話、左滑或點遮罩時收合。'));

  slide('App／設定', '從成員開始，其他設定各有入口', 'h1　／　body　／　五個分類　／　ok　／　儲存回饋 2 秒',
    frame(surfaceHead('設定') + '<div id="draft-settings" class="settings-view"><a class="draft-return" href="#new-chat-draft">‹ 返回新對話草稿</a><div class="settings-layout">' +
      settingsNav() + '<div class="settings-content">' + settingsContent(0) + '</div></div></div>') + settingsNote(0));

  slide('App 與使用說明／狀態', '等候、連接與重試', 'small 14/22　／　骨架 surface　／　info　／　danger　／　觸控 ≥ 44',
    '<div class="atlas">' +
    stateExample('空白','<p>還沒有對話。</p>' + slideLink('開始新對話',20),'<p>沒有符合的頁面。換個詞，或從左邊「開始使用」找。</p>') +
    stateExample('載入',skeleton() + '<p>' + surfaceCopy.slow + '</p>',stateLine('搜尋中…','info')) +
    stateExample('部分可用','<p>' + surfaceCopy.mail + '</p><a href="#24" data-open-services class="btn">連接</a>','<p>圖片還沒載入。下面的步驟可以先做。</p>' + btn('重新載入圖片')) +
    stateExample('錯誤',stateLine('沒能整理完筆記。','danger') + slideLink('重試',21),'<p>目前無法搜尋。左邊的目錄仍可開。</p>' + btn('重試')) + '</div>');

  slide('App 與使用說明／狀態', '斷線保留草稿，權限說明下一步', '中性底　／　warn 或 info 單點　／　ok　／　body　／　就地回饋',
    '<div class="atlas atlas-three">' +
    stateExample('離線',offline(true) + '<div class="decision-peek"><b>需要你決定</b><span>本週會議摘要.pdf</span></div>','<p>這頁的文字還在。圖片等網路恢復再顯示。</p>') +
    stateExample('成功',stateLine('已儲存','ok'),stateLine('已複製','ok')) +
    stateExample('無權限','<p>' + surfaceCopy.denied + '</p>' + btn('改為允許修改檔案'),'<p>這一步要在 App 裡按。這一頁只說明按哪一顆。</p>') +
    '<p class="surface-caption">重新連線時保留草稿。若同屏已有橘色決定卡，離線點改用藍色。儲存與複製成功都在原處顯示兩秒。</p></div>');

  slide('使用說明／任務文章', '從讀完能做到的事開始', 'h1　／　body 16/28　／　閱讀欄 ≤ 720　／　區段距 32　／　文字連結',
    frame(docsHeader() + '<div class="reader-layout"><nav class="reader-nav" aria-label="文件頁面">' + readerNav() + '</nav>' +
      '<article class="reader-article" aria-live="polite"></article></div>', 'reader-frame') +
    note('同一套文章結構','三組目錄涵蓋 11 頁。可選一頁，對照開場、遇到問題與下一步；「給團隊的工具」另示範有編號的步驟和 App 元件圖。','文章的最後','「下一步」連到下一篇任務。到了疑難排解，下一站回到第一次對話。'));

  slide('官網／使用情境', '安裝前，先看摘要會交到哪裡', 'display　／　body　／　留白 64　／　首屏單一下載按鈕',
    frame(siteHeader() + '<div class="case-hero"><div><small>整理會議筆記</small><h2 class="display">本週會議摘要</h2>' +
      '<p>把郵件、行事曆和檔案接到對話旁。</p><p>寄出前仍會先問你。</p><a href="#27" data-doc-link="3">第一次對話 ' + icon('next') + '</a></div>' +
      '<article class="paper-preview"><div>' + icon('file') + ' 本週會議摘要.pdf</div><h3>本週會議摘要</h3><p>' + filenames[0] + '</p><p>' + filenames[1] + '</p><p>' + filenames[2] + '</p></article></div>','case-frame') +
    note('使用情境頁','成果放在說明旁，訪客能先看到一頁摘要的樣子。想試用的人可下載，想照著做的人可直接進入同一個任務的說明。','和 App 的差別','官網展示成果範例。連接自己的帳號與確認寄件，都在 App 裡完成。'));

  slide('三處對照／服務清單', '同一份服務清單，三種用途', '同一列骨架　／　App 區段 24　／　官網區段 64　／　文件區段 32',
    '<div class="compare-surfaces">' +
    specimen('App · 管理連線','<div class="compare-body"><h3>App 連線</h3><p>把郵件、行事曆和檔案接到對話旁。</p>' + serviceIndex('app') + '</div>') +
    specimen('官網 · 發現用途','<div class="compare-body compare-site"><h3>給團隊的工具</h3><p>把郵件、行事曆和檔案接到對話旁。</p>' + serviceIndex('site') + '</div>') +
    specimen('使用說明 · 對照畫面','<div class="compare-body compare-doc"><h3>給團隊的工具</h3><p>讀完你就能把信箱接到對話旁。寄出前仍會先問你。</p>' +
      serviceIndex('docs') + '<a href="#27" data-doc-link="9">下一步 → 在手機上打開</a></div>') +
    '<p class="surface-caption">三處沿用相同名稱、順序與分隔線。App 提供連接動作，官網各列連往用途說明，文件把清單當作操作時的對照圖。</p></div>');
}

// Article titles, opening sentences, support text and reading order from section 9.1.
const readerPages = [
  ["開始使用", "先做一件事", "讀完你就能知道第一次要做的三件事：裝好、問一句、卡住時對照句子。", "不知道先做哪一件，點「安裝 App」。", "下一步 → 在這台電腦打開 App"],
  ["開始使用", "安裝 Harness Relay", "讀完你就能下載、打開，並看到跟官網同一個提問框。", "打開後看不到提問框，到「疑難排解」對照你看到的句子。", "下一步 → 加入第一位成員"],
  ["開始使用", "加入成員", "讀完你就能加入一位成員，讓第一個問題有人回答。", "成員是灰的，按該列的「連接」。", "下一步 → 交出第一份摘要"],
  ["開始使用", "第一次對話", "讀完你就能用這週的會議筆記交出一頁摘要，並自己決定要不要寄出。", "摘要在、信還沒寄出。卡片還在，就還沒寄。按「確認寄出」才寄出。", "下一步 → 看成員怎麼輪流"],
  ["和團隊一起工作", "團隊與對話模式", "讀完你就能看出誰先做、誰接著做，也能把這個團隊存下來。", "不知道這句會交給誰，看提問框上方那一行。", "下一步 → 遇到要你決定的時候"],
  ["和團隊一起工作", "權限與核准", "讀完你就能在卡片上允許修改檔案，或決定要不要寄出。", "決定卡還在，就還沒做。提問框仍可打字。", "下一步 → 找回這個對話"],
  ["和團隊一起工作", "你的對話", "讀完你就能從側邊欄找回對話、打開成果檔，並在做完時得到通知。", "側邊欄找不到對話，用上方搜尋，找的是標題。", "下一步 → 到時間自己做"],
  ["和團隊一起工作", "自動任務", "讀完你就能定一個時間，讓團隊自己送出同一句話。", "到了時間沒有新訊息，先確認這台電腦上的 App 開著。", "下一步 → 接上郵件"],
  ["和團隊一起工作", "給團隊的工具", "讀完你就能把信箱接到對話旁。寄出前仍會先問你。", "郵件列寫還沒接上，按旁邊的「連接」。", "下一步 → 在手機上打開"],
  ["更多", "在手機上使用", "讀完你就能在手機上打開電腦裡的同一個對話。", "人已經在手機上時，畫面上不放「連接手機」。", "下一步 → 對照畫面上的句子"],
  ["更多", "疑難排解", "讀完你就能對照畫面上的句子，做完再回到同一個對話。", "這裡沒有你看到的句子，回到對話，按該成員的「重試」。", "回到第一次對話 →"],
];
function readerNav() {
  return ['開始使用','和團隊一起工作','更多'].map(group => {
    const links = readerPages.map(([category,title],index) => category === group
      ? '<button type="button" data-article="' + index + '">' + title + '</button>' : '').join('');
    return '<details name="reader-groups"><summary>' + group + '</summary>' + links + '</details>';
  }).join('');
}
function wireSurfaceExamples(deck) {
  const reader = deck.querySelector('.reader-frame');
  const article = reader.querySelector('.reader-article');
  const picker = document.createElement('select');
  picker.className = 'reader-picker';
  picker.setAttribute('aria-label','文件目錄');
  let group;
  for (const [i,[category,title]] of readerPages.entries()) {
    if (group?.label !== category) {
      group = document.createElement('optgroup');
      group.label = category;
      picker.append(group);
    }
    group.append(new Option(title,String(i)));
  }
  reader.querySelector('.reader-layout').prepend(picker);
  function openArticle(index) {
    const [category,title,lead,trouble,next] = readerPages[index];
    const destination = index === readerPages.length - 1 ? 3 : index + 1;
    const sample = index === 8 ? '<div class="reader-step"><h3>1　App 連線</h3><div class="doc-sample">' +
      contactRow('郵件',btn('連接')) + '</div><h3>2　確認寄出</h3><div class="doc-sample decision-peek"><b>需要你決定</b><span>本週會議摘要.pdf</span></div></div>' : '';
    article.innerHTML = '<small>文件 / ' + category + ' / ' + title + '</small><h2>' + title + '</h2><p>' + lead + '</p>' +
      sample + '<h3>遇到問題</h3><p>' + trouble + '</p><button class="next-article" type="button" data-article="' + destination + '">' + next + '</button>';
    for (const item of reader.querySelectorAll('.reader-nav button')) {
      if (Number(item.dataset.article) === index) {
        item.setAttribute('aria-current','page');
        item.closest('details').open = true;
      }
      else item.removeAttribute('aria-current');
    }
    picker.value = String(index);
  }
  openArticle(8);
  picker.addEventListener('change', () => openArticle(Number(picker.value)));
  reader.addEventListener('click',event => {
    const link = event.target.closest('[data-article]');
    if (link) {
      openArticle(Number(link.dataset.article));
      article.querySelector('h2').tabIndex = -1;
      article.querySelector('h2').focus({preventScroll:true});
    }
  });

  const settings = deck.querySelector('.settings-content');
  let autoTitle = true;
  const connected = new Set();
  const setup = document.createElement('dialog');
  setup.className = 'account-demo ui';
  setup.setAttribute('aria-labelledby','setup-account-title');
  setup.innerHTML = '<form method="dialog"><small>登入設定</small><h2 id="setup-account-title"></h2><div class="cluster"><button class="btn main" value="connect">連接</button><button class="btn" value="cancel">取消</button></div></form>';
  document.body.append(setup);

  function reflectConnections() {
    if (connected.has('郵件')) {
      for (const entry of deck.querySelectorAll('[data-account="郵件"]')) {
        entry.outerHTML = '<details class="linked-account"><summary class="service-item"><b>郵件</b>' + stateLine('已可用','ok') + '</summary><small>登入設定</small></details>';
      }
      deck.querySelector('.connection-status').innerHTML = '<b>郵件</b>' + stateLine('已可用','ok');
    }
    const join = settings.querySelector('.join-member');
    if (connected.has('Codex') && join) {
      join.outerHTML = '<div class="member-entry"><span class="face" style="--c:var(--codex)">C</span><div><b>Codex</b><small>' + stateLine('已可用','ok') + '</small></div></div>';
    }
  }
  setup.addEventListener('close', () => {
    if (setup.returnValue !== 'connect') return;
    connected.add(setup.dataset.account);
    reflectConnections();
  });
  let saveTimer;
  function category(index) {
    clearTimeout(saveTimer);
    settings.innerHTML = settingsContent(index);
    settings.closest('.slide').querySelector('.note').outerHTML = settingsNote(index);
    reflectConnections();
    const toggle = settings.querySelector('input');
    if (toggle) toggle.checked = autoTitle;
    for (const tab of deck.querySelectorAll('[data-category]')) {
      if (Number(tab.dataset.category) === index) tab.setAttribute('aria-current','page');
      else tab.removeAttribute('aria-current');
    }
  }
  function syncSettingsEntry() {
    if (location.hash === '#draft-settings') category(1);
    else if (location.hash === '#24') {
      const selected = settings.closest('.settings-layout').querySelector('[aria-current="page"]');
      settings.closest('.slide').querySelector('.note').outerHTML = settingsNote(Number(selected.dataset.category));
    }
  }
  window.addEventListener('hashchange',syncSettingsEntry);
  syncSettingsEntry();
  settings.addEventListener('change',event => {
    if (!event.target.matches('[role="switch"]')) return;
    autoTitle = event.target.checked;
    const status = settings.querySelector('.save-status');
    status.textContent = '已儲存';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {status.textContent = '';},2000);
  });
  deck.addEventListener('click',event => {
    const entry = event.target.closest('[data-category],[data-doc-link],[data-open-services],[data-add-member],[data-connect]');
    if (!entry) return;
    if (entry.hasAttribute('data-connect')) {
      setup.dataset.account = entry.dataset.connect;
      setup.querySelector('h2').textContent = entry.dataset.connect;
      setup.returnValue = '';
      setup.showModal();
      return;
    }
    if (entry.hasAttribute('data-doc-link')) openArticle(Number(entry.dataset.docLink));
    if (entry.hasAttribute('data-category')) category(Number(entry.dataset.category));
    if (entry.hasAttribute('data-open-services')) category(1);
    if (entry.hasAttribute('data-add-member')) {
      category(0);
      const join = settings.querySelector('.join-member');
      if (join) join.open = true;
    }
  });

  const first = deck.querySelector('.new-task form');
  const field = first.querySelector('textarea');
  field.id = 'new-chat-draft';
  const send = first.querySelector('[type="submit"]');
  field.addEventListener('input', () => {send.disabled = !field.value.trim();});
  first.addEventListener('click',event => {
    const item = event.target.closest('[data-example]');
    if (!item) return;
    field.value = [task,'幫我比較這三份報價，用一頁說出差在哪裡','幫我把這週做完的事寫成一頁週報'][Number(item.dataset.example)];
    send.disabled = false;
    field.focus();
  });
  first.addEventListener('submit',event => {
    event.preventDefault();
    if (!field.value.trim()) return;
    for (const bubble of deck.querySelectorAll('.draft-echo')) bubble.textContent = field.value;
    location.hash = '21';
  });

  const retry = deck.querySelector('.retry-example');
  retry.querySelector('button').addEventListener('click', () => {
    retry.innerHTML = '<b>Claude</b>' + stateLine('正在整理筆記…','info') + skeleton();
    setTimeout(() => {retry.innerHTML = '<b>Claude</b>' + stateLine('已整理完筆記','ok');},900);
  });
  const card = deck.querySelector('#outbox-card');
  card.addEventListener('click',event => {
    const choice = event.target.closest('[data-mail]');
    if (!choice) return;
    const status = choice.dataset.mail === 'send' ? '已寄出。' : '已留在這台電腦。';
    card.classList.add('resolved');
    card.innerHTML = stateLine(status,'ok');
    deck.querySelector('[data-outbox-state]').textContent = status;
    card.focus();
  });
  const side = deck.querySelector('.side-example');
  const menu = side.querySelector('.nav-icon');
  menu.addEventListener('click', () => {
    const open = side.classList.toggle('drawer-open');
    menu.setAttribute('aria-expanded',String(open));
    menu.setAttribute('aria-label',open ? '關閉側邊欄' : '開啟側邊欄');
  });
  const search = side.querySelector('input');
  search.addEventListener('input', () => {
    const match = '本週會議摘要'.includes(search.value.trim());
    side.querySelector('.found-chat').hidden = !match;
    side.querySelector('.search-empty').hidden = match;
  });
}
