'use strict';

// The website example, help illustrations and conversation use the same component markup.
const task = '幫我把這週的會議筆記整理成一頁摘要，寄給團隊';
const suggest = ['整理會議筆記', '比較三家報價', '幫我寫週報'];
const filenames = ['本週共 4 場會議。', '下週三前要交出報價比較。', '待辦留到你確認後再寄。'];
const brandMark = '<svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true"><circle cx="9" cy="16" r="6" fill="var(--claude)"/><circle cx="23" cy="10" r="5" fill="var(--codex)"/><circle cx="23" cy="23" r="5" fill="var(--grok)"/></svg>';
const wordmark = '<span class="wordmark">' + brandMark + 'Harness Relay</span>';
const symbols = {
  next: '<path d="m9 5 7 7-7 7"/>',
  file: '<path d="M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6"/>',
  paperclip: '<path d="m8 13 6-6a3 3 0 0 1 4.2 4.2L10 19.4a5 5 0 0 1-7.1-7.1l9-9 M7 15l8-8"/>',
  search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>',
  check: '<path d="m4.5 12 5 5L20 6.5"/>',
  download: '<path d="M12 3v12 m-5-5 5 5 5-5 M4 16v4h16v-4"/>',
  folder: '<path d="M3 6h6l2 2h10v12H3z"/>',
  ring: '<path d="M20 12a8 8 0 1 1-8-8"/>',
  menu: '<path d="M4 7h16 M4 12h16 M4 17h16"/>'
};
function icon(key) { return '<svg class="ico" aria-hidden="true" viewBox="0 0 24 24">' + symbols[key] + '</svg>'; }
function btn(label, style = '', glyph = '') { return '<span class="btn ' + style + '">' + (glyph ? icon(glyph) : '') + label + '</span>'; }
function composer(state = 'empty', editable = false) {
  const filled = state === 'filled';
  const prompt = filled ? task : '想請團隊幫你做什麼？';
  const field = editable
    ? '<textarea class="askline" rows="2" aria-label="問題" placeholder="想請團隊幫你做什麼？">' + (filled ? task : '') + '</textarea>'
    : '<div class="askline ' + (filled ? '' : 'placeholder') + '">' + prompt + '</div>';
  const send = editable ? '<button class="btn main" type="submit">送出問題</button>' : btn('送出問題', filled ? 'main' : 'main disabled');
  const suggestions = suggest.map((x,i) => editable ? '<button type="button" class="pill" data-example="' + i + '">' + x + '</button>' : '<span class="pill">' + x + '</span>').join('');
  const tag = editable ? 'form' : 'div';
  return '<' + tag + ' class="composer ui"><div class="askbox">' + field + '<div class="asktools"><span class="iconbtn" aria-label="附加檔案">' +
    icon('paperclip') + '</span>' + send + '</div></div><div class="cluster">' + suggestions + '</div></' + tag + '>';
}
function replyComposer(state, member = 'Claude', pendingDraft = '下週三前要完成哪些事？') {
  const pending = state === 'pending';
  const sending = state === 'sending';
  const text = state === 'empty' ? '' : pending ? pendingDraft : '把待辦依日期排序。';
  const empty = text.length === 0;
  const reminder = pending ? '<a class="pending-link" href="#pending-mail" aria-label="還有 1 件事等你決定，回到寄件卡"><span class="pending-dot" aria-hidden="true"></span><span><span class="pending-detail">還有 </span>1<span class="pending-detail"> 件事等你決定</span> ›</span></a>' : '';
  return '<form class="composer reply ui" data-member="' + member + '"><div class="context-row">' +
    '<div class="route"><span class="recipient">接下來由 ' + member + ' 回答</span><span aria-hidden="true">·</span><button type="button" class="route-choice"' +
    (sending ? ' disabled' : '') + '>改問全隊</button></div>' + reminder + '</div><div class="askbox">' +
    '<textarea rows="1" class="askline" aria-label="追問內容" placeholder="想接著問什麼？"' + (sending ? ' readonly' : '') + '>' + text + '</textarea>' +
    '<div class="asktools"><span class="iconbtn" aria-label="附加檔案">' + icon('paperclip') + '</span>' +
    '<button type="button" class="btn resume"' + (empty ? '' : ' hidden') + '>讓團隊繼續</button>' +
    '<button type="submit" class="btn main"' + (empty ? ' hidden' : '') + (sending ? ' disabled' : '') + '>' +
    (sending ? icon('ring') + '送出中' : '送出') + '</button></div></div><output aria-live="polite"></output></form>';
}
function moreSettings() {
  return '<details class="more-settings"><summary>更多設定</summary><dl><dt>資料夾</dt><dd>本週會議</dd><dt>檔案權限</dt><dd>唯讀</dd>' +
    '<dt>團隊範本</dt><dd>自動組隊</dd><dt>回答方式</dt><dd>直接開始回答</dd><dt>首席成員審閱</dt><dd>關閉</dd></dl></details>';
}
function decision(id, interactive = false) {
  const target = id ? ' id="' + id + '" tabindex="-1" aria-label="待寄摘要的決定卡" role="region"' : '';
  const actions = interactive
    ? '<button type="button" class="btn main" data-mail="send">確認寄出</button><button type="button" class="btn" data-mail="keep">先不要</button>'
    : btn('確認寄出', 'main') + btn('先不要');
  return '<div class="decision ui"' + target + '><h3>需要你決定</h3><p>摘要已放在上面的檔案。要現在寄給 3 位同事嗎？</p><div class="cluster">' + actions + '</div></div>';
}
function result() { return '<div class="result ui"><div class="filename">' + icon('file') + '本週會議摘要.pdf</div><div class="preview">' + filenames.join('<br>') + '</div><div class="cluster">' + btn('開啟') + btn('下載', '', 'download') + '</div></div>'; }
const members = [
  { name: 'Claude', color:'claude', work:'正在整理筆記…', done:'已整理完筆記', error:'沒能整理完筆記' },
  { name: 'Codex', color:'codex', work:'正在寫成一頁摘要…', done:'已寫好摘要', error:'沒能寫完摘要' },
  { name: 'Grok', color:'grok', work:'正在核對收件人…', done:'已準備好寄出', error:'沒能核對收件人' }
];
function team(states) {
  return '<div class="team ui">' + members.map((m,i) => {
    const s = states[i];
    const sign = s === 'done' ? icon('check') : '<i class="dot ' + (s === 'work' ? 'active' : s === 'error' ? 'error' : '') + '"></i>';
    return '<div class="person"><span class="face" style="--c:var(--' + m.color + ')">' + m.name[0] + '</span><b class="name" style="--c:var(--' + m.color + ')">' + m.name + '</b><span class="action">' + (m[s] || '等待中') + (s === 'error' ? '<br>' + btn('重試') : '') + '</span><span class="status">' + sign + '</span></div>';
  }).join('') + '</div>';
}
const mail = '<dl class="mailmeta"><dt>收件人</dt><dd>怡君、柏安、思妤</dd><dt>主旨</dt><dd>本週會議摘要</dd></dl>';
function shell(content, selected = '新對話') {
  return '<div class="shell"><aside class="rail">' + wordmark + '<span class="selected">' + selected + '</span><span class="rail-secondary">檔案</span>' + (selected === '設定與登入' ? '' : '<span class="bottom">設定與登入</span>') + '</aside>' + content + '</div>';
}
function siteHeader() {
  return '<div class="webnav">' + wordmark + '<div class="cluster"><span>使用說明</span>' + btn('免費下載','main','download') + '</div></div>';
}
function docsHeader(search = '搜尋文件') {
  return '<div class="docshead">' + wordmark + '<div class="search">' + icon('search') + search + '</div></div>';
}
function frame(body, cls = '') { return '<figure class="frame screen ui ' + cls + '">' + body + '</figure>'; }
function note(main, body, second = '', rest = '') {
  return '<aside class="note"><h3>' + main + '</h3><p>' + body + '</p>' + (second ? '<h3>' + second + '</h3><p>' + rest + '</p>' : '') + '</aside>';
}
function outcome(send) {
  return '<div class="delivery ui"><div class="outcome">' + (send ? icon('check') + '已寄出' : icon('folder') + '已留在這台電腦') + '</div>' + (send ? '<div class="cluster" style="margin-top:10px">' + btn('確認寄出','main disabled') + btn('先不要','disabled') + '</div>' : '') + '</div>';
}
function story(title, body, visual) { return '<div class="story"><div class="storytitle">' + title + '</div>' + visual + '<p class="explain">' + body + '</p></div>'; }
function screenPanel(title, contents) { return '<div class="screen ui panel"><div class="small muted">' + title + '</div>' + contents + '</div>'; }
function guideStep(n, h, desc, component) { return '<div class="guideitem"><div class="sample" aria-label="App 畫面縮圖"><div class="mini">' + component + '</div></div><span class="ranks">0' + n + '</span><h3>' + h + '</h3><p class="instruction">' + desc + '</p></div>'; }
function docRow(n,title,descr) { return '<div class="docrow"><span class="number">' + n + '</span><div><h3>' + title + '</h3><p>' + descr + '</p></div>' + icon('next') + '</div>'; }
function phone(title,contents) { return '<div class="phone-stage"><div class="phone"><div class="phoneview ui"><div class="sitebar">' + icon('menu') + '<b>' + title + '</b>' + icon('file') + '</div><div class="phoneinner">' + contents + '</div></div></div></div>'; }
function mapRow(a,b,c) { return '<div class="maprow"><b>' + a + '</b><span>' + b + '</span><span class="loc">' + c + '</span></div>'; }

const pages = [];
function slide(section, title, tokens, body, tone = '') {
  pages.push({section, title, tokens, body, tone});
}
slide('統一設計提案', '一頁會議摘要', 'bg 深色 #212121　／　text　／　body', 
  '<div><span class="plate">官網　／　使用說明　／　App</span><h1>一頁會議摘要</h1><p class="intro">把筆記交給團隊。摘要做好後，<br>由你決定要不要寄出。</p></div>' +
  '<article class="sheet"><div class="byline"><b>會議紀錄</b><span class="mono">1 / 1</span></div><h2>本週會議摘要</h2><dl><dt>本週進度</dt><dd>本週共 4 場會議。</dd><dt>下一個期限</dt><dd>下週三前要交出報價比較。</dd><dt>給團隊的信</dt><dd>摘要已備妥，等你確認寄出。</dd></dl><div class="filefoot">本週會議摘要.pdf</div></article>', 'cover');
slide('官網', '首頁的第一個問題', 'display 48/60　／　body 16/28　／　muted　／　圓角 12　／　膠囊 999',
  frame(siteHeader() + '<div class="hero stack centered"><p class="small">給已經在用 agent 的進階使用者</p><h2 class="display">把任務放心交給一支 AI 團隊</h2><p class="muted">Harness Relay 是可以高度客製化 agent 的任務助理：誰加入、怎麼分工、能做什麼、守哪些規則，你都可以決定。團隊在你的電腦上做事，超出你允許的範圍會先問你。</p>' + composer() + '</div>') +
  note('從一句範例開始', '點「整理會議筆記」，完整問題就會填進框裡。你可以改成自己的說法。', '想用自己的筆記？', '電腦按「免費下載」。手機連到安裝說明，提醒你到電腦開啟。'));
slide('官網', '安裝前，先看團隊怎麼交件', 'body　／　h2 22/32　／　border　／　warn #D97706　／　卡片圓角 14',
  frame(siteHeader() + '<div class="stack cardstage" style="flex:1;gap:9px"><div class="small muted">整理會議筆記　／　成果示例</div>' + result() + decision() + '</div>') +
  note('首頁的「送出問題」', '在官網按「送出問題」可預覽範例的交件過程。這裡的按鈕只展示寄件結果。', '帶到自己的電腦', '看完按「免費下載」，再用 App 附上自己的筆記。使用說明裡也看得到同一張決定卡。'));
slide('使用說明', '文件首頁的三個入口', 'h1 32/44　／　h2 22/32　／　body　／　border　／　區段間距 32',
  frame(docsHeader() + '<div class="docsbody"><h2>先做一件事</h2><p>讀完你就能知道第一次要做的三件事：裝好、問一句、卡住時對照句子。</p><div class="docslist">' +
    docRow('01','安裝 App','下載後打開，第一次的系統提示照頁面做。') +
    docRow('02','第一次對話','用一句話，交出這週的會議摘要。') +
    docRow('03','遇到問題','對照你看到的句子，做完再回到同一個對話。') + '</div></div>') +
  note('剛下載的人', '從「安裝 App」開始。已經打開 App 的人，可以直接進「第一次對話」。', '卡在半途的人', '在「搜尋文件」輸入畫面上的詞，例如「寄出」，直接找到該看哪張卡。'));
slide('使用說明', '「第一次對話」的三個步驟', 'h1　／　h2　／　body　／　info　／　warn　／　教學縮圖沿用 App 元件',
  frame(docsHeader() + '<div class="docsbody"><h2>第一次對話</h2><p>讀完你就能用這週的會議筆記交出一頁摘要，並自己決定要不要寄出。</p><div class="guidegrid">' +
    guideStep(1,'寫下要的結果','選「開始新對話」。貼上筆記，寫下「請整理成一頁摘要」，按「送出問題」。「更多設定」可以略過。',composer('filled')) +
    guideStep(2,'看是誰在工作','Claude 整理完筆記，換 Codex 寫成摘要。看名字旁邊那一句，就知道做到哪裡。',team(['done','work','wait'])) +
    guideStep(3,'決定要不要寄出','先看摘要與收件人。按「確認寄出」才會寄給 3 位同事。按「先不要」，摘要留在電腦。',decision()) +
    '</div></div>','guide'));
slide('App／首次設定', '第一次打開，先加入一位成員', 'h1　／　body　／　small　／　surface　／　border　／　按鈕高 44',
  frame(shell('<div class="pagebody"><h2>設定與登入</h2><div class="setupPane"><h3>可用的成員</h3><p class="small muted">還沒有可用的成員。請在下方選擇一位來完成設定。</p><div class="setupRow"><b>加入成員</b></div><div class="between setupRow"><b>Claude Code</b><span>需要登入　›</span></div><div class="between setupRow"><b>Codex</b><span>需要登入　›</span></div></div><div class="cluster">' + btn('重新檢查狀態') + '</div></div>', '設定與登入')) +
  note('從「需要登入」進去', '選一位成員，照畫面完成登入。回來按「重新檢查狀態」，看到「已可用」後，就能開始新對話。', '這個寄信範例', '示例使用三位已可用的成員，並已在「App 與工具」連好信箱、開放給負責寄信的成員。'));
slide('App／新對話', '附上筆記，寫下想要的結果', 'h1　／　body　／　small　／　按鈕高 44　／　圓角 12　／　間距 12',
  frame(shell('<div class="pagebody"><h2>新對話</h2><div class="attach">' + icon('file') + '本週會議筆記.txt</div>' + composer('filled') + moreSettings() + '</div>')) +
  note('問題和材料放一起', '從首頁選「開始新對話」。用迴紋針附上筆記，或把檔案拖進輸入框。', '按「送出問題」', '第一次沿用原有設定，團隊直接開始回答。想換資料夾或先確認團隊，再打開「更多設定」。'));
slide('App／團隊進度', '這一刻，輪到誰工作？', 'small 14/22　／　Claude、Codex、Grok　／　info #2563EB　／　ok #16A34A',
  '<div class="split2">' +
  story('先由 Claude 整理筆記','藍點旁有動作句。還沒輪到的兩位成員顯示「等待中」。',screenPanel('本週會議摘要','<div class="userbubble">' + task + '。</div>' + team(['work','wait','wait']))) +
  story('再由 Codex 寫成一頁','Claude 完成後出現勾號。藍點跟著下一位成員移動，同一時間只有一位正在工作。',screenPanel('本週會議摘要','<div class="userbubble">' + task + '。</div>' + team(['done','work','wait']))) + '</div>', 'dark');
slide('App／檔案授權', '修改檔案前，看清楚改的是哪一份', 'h2　／　body　／　small　／　warn　／　圓角 14　／　次要按鈕',
  frame(shell('<div class="pagebody"><div class="small muted">本週會議摘要</div><div class="decision ui"><h3>需要你決定</h3><p>Codex 想修改檔案</p><div class="userbubble"><b>本週會議摘要.md</b><br>補上下週三要交的報價比較。</div><div class="small muted" style="border:1px solid var(--border);border-radius:12px;padding:10px 12px;margin:12px 0">拒絕時告訴它該怎麼做（選填）</div><div class="cluster">' + btn('允許','main') + btn('拒絕') + '</div></div></div>','本週會議摘要')) +
  note('遇到修改請求時', '先看成員、檔名與修改理由。按「允許」只同意這次修改。寄信時還會再問你。', '想保留原稿', '可以寫「請另存一份摘要」，再按「拒絕」。如果成員已結束這一輪，把同一句話加到下一則訊息。'));
slide('App／寄出前', '摘要已做好，你可以繼續問', 'caption　／　body　／　small　／　ok　／　warn #D97706　／　卡片圓角 14',
  frame('<div class="sitebar">' + wordmark + '<b>本週會議摘要</b></div><div class="receipt-body">' +
    '<div class="receipt-column">' + mail + result() + decision('pending-mail') + '</div>' +
    '<div class="receipt-column receipt-chat"><h3>團隊</h3><div class="finished-team">' +
    members.map(m => '<div>' + icon('check') + '<b>' + m.name + '</b><span>' + m.done + '</span></div>').join('') +
    '</div>' + replyComposer('pending', 'Grok', '') + '</div></div><figcaption>提問框上方會提醒你還有一件事要決定。點提醒可回到寄件卡，也可以先問下一個問題。</figcaption>', 'receipt-frame'));
slide('App／取得結果', '兩種決定，都拿得到摘要', 'body　／　ok #16A34A　／　border　／　次要按鈕　／　停用 40%',
  '<div class="split2">' +
  story('按「確認寄出」','送出成功後，卡片顯示「已寄出」。原來的按鈕停用，避免再寄一次。',screenPanel('本週會議摘要',result() + outcome(true))) +
  story('按「先不要」','團隊捨棄這次寄件。回到成果卡，仍可開啟或下載同一份 PDF。',screenPanel('本週會議摘要',result() + outcome(false))) + '</div>');
slide('使用說明／找回卡住的任務', '摘要在，信還沒寄出', 'h1　／　body　／　small　／　warn　／　圓角 12、14',
  frame(docsHeader('寄出') + '<div class="docsbody stack"><div class="small muted">遇到問題　／　回覆與核准　／　待送出匣</div><h2>摘要在，信還沒寄出</h2><p>卡片還在，就還沒寄。按「確認寄出」才用你的帳號寄出。<br>按「先不要」則不寄，摘要檔留著。</p><div class="small muted">對話裡會看到</div>' + decision() + '</div>') +
  note('找回同一個對話', '從搜尋「寄出」或「遇到問題」進到這一頁。回 App 後，在側邊欄找標著「需要你決定」的對話。', '點提問框上方的提醒', '畫面會捲回待寄的那張卡。核對收件人和摘要，再決定要不要寄出。'));
slide('App／錯誤復原', '成員中斷時，從原處再試', 'small　／　danger #DC2626　／　info　／　ok　／　次要按鈕高 44',
  '<div class="split2">' +
  story('沒能寫完摘要','先看失敗原因。如果是登入失效，到「設定與登入」重新登入，再回到原對話。',screenPanel('本週會議摘要',team(['done','error','wait']) + '<div class="fline">Codex 需要登入。</div>')) +
  story('回到 Codex 的這一則','按「重試」後，Codex 重新回答。若後面已有訊息，先顯示重試會刪除幾則，讓你決定。',screenPanel('本週會議摘要',team(['done','work','wait']) + '<div class="fline">正在寫成一頁摘要…</div>')) + '</div>');
slide('手機與鍵盤', '小螢幕也看得見寄出的對象', '手機卡片內距 16　／　觸控目標 ≥ 44　／　focus 2px info　／　body',
  phone('本週會議摘要','<h3 class="mobile-title">本週會議摘要.pdf</h3><div class="cluster">' + btn('開啟') + btn('下載') + '</div>' + mail + decision()) +
  '<aside class="note"><h3>手機</h3><p>收件人、主旨和決定卡依序直排。對話中按 Enter 換行，點送出按鈕才傳訊息。</p><h3>鍵盤</h3><div class="keylist"><div class="keyline"><kbd>Tab</kbd><span>逐一移到可操作項目。</span></div><div class="keyline">' + btn('先不要','focus') + '<span>聚焦時出現藍框，按 Enter 啟用。</span></div><div class="keyline"><kbd>Shift</kbd> + <kbd>Enter</kbd><span>在電腦對話框換行。</span></div></div><p class="tiny" style="margin-top:16px">電腦對話框按 Enter 送訊息。中文輸入法選字時，Enter 只確認選字。</p></aside>', 'dark');
slide('App／追問框規格', '追問框的四個狀態', 'body 16/28　／　small 14/22　／　半徑 12　／　觸控目標 ≥ 44　／　warn 小點',
  '<div class="stategrid">' +
  [['empty','空白','可以追問，也可以讓團隊接著做。'],['filled','輸入中','回答成員持續可見，按「送出」傳草稿。'],['sending','送出中','保留問題和回答對象，等候送出。'],['pending','有待決定','聚焦或有草稿時顯示回答者，點右側件數可回到寄件卡。']].map(a => '<div class="state"><div class="state-title"><b>' + a[1] + '</b><span>' + a[2] + '</span></div><div class="statesample">' + replyComposer(a[0]) + '</div></div>').join('') + '</div>');
slide('跨介面／實作對照', '從提案用詞找到現行按鈕', '主要按鈕 text　／　次要按鈕 border　／　狀態 small　／　動作與結果分開命名',
  '<div class="screen ui tablewrap"><div class="maprow head"><span>提案畫面</span><span>現行介面</span><span class="loc">在哪裡找</span></div>' +
  mapRow('免費下載','下載 macOS 版等','官網，依作業系統顯示') +
  mapRow('第一次對話','第一個對話','使用說明的入門頁') +
  mapRow('送出問題','送出問題','App 的新對話') +
  mapRow('需要你決定','等你決定／等你核准','待送出匣的卡片／側邊欄') +
  mapRow('確認寄出／先不要','送出／捨棄','待送出匣的兩個選項') +
  mapRow('已寄出','已送出','成功寄出後的卡片') +
  mapRow('重試','重試','成員回覆，提示為「讓這位成員重新回答」') +
  mapRow('下載','下載 {檔名}','成員回覆中的檔案連結') +
  '<div class="footnote" style="padding-top:9px">依繁中官網、使用說明與 App 用語核對。現行待送出匣可以稍後處理，成員會繼續工作。提問框上方會提醒你還有一件事要決定。提案新增 PDF「開啟」預覽。</div></div>');

slide('本機走查／追問', '下一句交給誰？按下去會送出什麼？', 'small 14/22　／　body 16/28　／　按鈕高 44　／　聚焦 2px info',
  '<div class="review-grid"><div class="findings"><h2>現行手機畫面</h2><p class="source-label">兩次本機走查 · 390 px · 測試成員回覆</p>' +
  '<figure><img src="evidence/followup.png" width="377" height="63" alt="回答對象提示在「首席 age」之後被截斷。"><figcaption>直接輸入追問，「團隊設計」從 1 張增為 2 張。組隊規則寫在只露出半句的提示裡。</figcaption></figure>' +
  '<figure><img src="evidence/draft.png" width="377" height="63" alt="輸入框已有「把待辦依日期排序。」草稿，旁邊同時顯示「繼續」與送出箭頭。"><figcaption>有草稿時按「繼續」，成員回覆從 3 則增為 4 則。使用者訊息仍是 3 則，草稿還在框內。</figcaption></figure></div>' +
  '<div class="proposal"><h2>追問剛回答的成員</h2><div class="reply-demo">' + replyComposer('filled') + '</div>' +
  '<p>直接送出會沿用原成員。要重新組隊，先選「改問全隊」，草稿會保留。</p><p>有草稿時只顯示「送出」。清空文字，才顯示「讓團隊繼續」。</p>' +
  '<div class="criterion"><b>驗收</b>在 320 與 390 px 輸入追問，始終看得見回答對象。送出後，對話新增同文訊息，團隊設計卡數量維持原值。</div></div></div>');
slide('本機走查／第一次提問', '貼上筆記，就能送出第一題', 'h2 22/32　／　body 16/28　／　border　／　半徑 12　／　觸控目標 ≥ 44',
  '<div class="review-grid"><div class="findings"><h2>送出前會遇到哪些選項？</h2><p class="source-label">新對話設定區 · 390 px 本機實測截圖</p>' +
  '<figure><img src="evidence/settings.png" width="373" height="296" alt="工作目錄與對話設定露出系統路徑，下方列出團隊範本、確認方式與首席審閱。"><figcaption>我只想整理筆記，送出前已看見資料夾路徑、權限、範本、組隊確認與審閱。</figcaption></figure><div class="criterion"><b>驗收</b>第一次照文件貼上筆記、按「送出問題」，就能看到回覆。全程可略過設定。</div></div>' +
  '<div class="proposal"><h2>第一次提問</h2><div class="first-demo">' + composer('filled') + moreSettings() + '</div>' +
  '<p>保留既有預設。展開「更多設定」才顯示選項。資料夾顯示名稱，負責組隊的人統稱「首席成員」。</p>' +
  '<div class="criterion"><b>使用說明開場提案</b>點「開始新對話」，貼上兩三行會議筆記，加一句「請列出待辦事項」，再按「送出問題」。讀完回覆，可以追問每件事由誰負責。</div></div></div>');

addSurfacePages();
addCompletionPages();
const deck = document.getElementById('deck');
const select = document.getElementById('index');
const count = document.getElementById('count');
const prev = document.getElementById('prev');
const next = document.getElementById('next');
const pad = n => String(n).padStart(2, '0');
pages.forEach((p,i) => {
  const cover = p.tone === 'cover';
  const el = document.createElement('section');
  el.className = 'slide ' + p.tone;
  el.setAttribute('aria-label', (i + 1) + '，' + p.title);
  el.innerHTML = '<div class="mast">' + (cover ? wordmark : '<div>Harness Relay <span class="division">／ ' + p.section + '</span></div>') + '<span class="idx">' + pad(i+1) + ' / ' + pad(pages.length) + '</span></div>' + (cover ? '' : '<h1 class="slide-title">' + p.title + '</h1>') + '<div class="work">' + p.body + '</div><footer><span class="tokens"><strong>設計標記</strong>' + p.tokens + '</span><span>繁中介面設計稿</span></footer>';
  deck.append(el);
  select.add(new Option(pad(i+1) + '　' + p.title, String(i)));
});
wireSurfaceExamples(deck);
wireCompletion(deck);
const slideAnchors = {
  '#pending-mail': '#pending-mail',
  '#outbox-card': '#outbox-card',
  '#draft-settings': '#draft-settings .draft-return',
  '#new-chat-draft': '#new-chat-draft'
};
function pageFromUrl() {
  if (slideAnchors[location.hash]) {
    const target = deck.querySelector(slideAnchors[location.hash]).closest('.slide');
    return Array.from(deck.children).indexOf(target);
  }
  const value = Number(location.hash.slice(1));
  return Number.isInteger(value) && value >= 1 && value <= pages.length ? value - 1 : 0;
}
function show(i) {
  Array.from(deck.children).forEach((s,n) => { s.hidden = n !== i; });
  select.value = String(i);
  count.textContent = (i + 1) + '/' + pages.length;
  prev.disabled = i === 0;
  next.disabled = i === pages.length - 1;
  if (slideAnchors[location.hash]) {
    const target = deck.querySelector(slideAnchors[location.hash]);
    target.focus({preventScroll:true});
    target.scrollIntoView({block:location.hash === '#draft-settings' ? 'start' : 'center'});
  } else {
    window.scrollTo(0,0);
  }
}
function change(i) {
  if (i >= 0 && i < pages.length) location.hash = String(i + 1);
}
function resize() {
  document.documentElement.style.setProperty('--zoom', String(Math.min(window.innerWidth / 1280, (window.innerHeight - 58) / 720)));
}
for (const form of deck.querySelectorAll('form.reply')) {
  const question = form.querySelector('textarea');
  const start = form.querySelector('button[type="submit"]');
  const feedback = form.querySelector('output');
  if (question.readOnly) continue; // The sending example is a fixed snapshot.
  const route = form.querySelector('.route');
  const choice = form.querySelector('.route-choice');
  const resume = form.querySelector('.resume');
  const member = form.dataset.member;
  let wholeTeam = false;
  function updateActions() {
    const hasDraft = question.value.length > 0;
    resume.hidden = hasDraft;
    start.hidden = !hasDraft;
    start.disabled = !question.value.trim();
  }
  question.addEventListener('input', () => {
    updateActions();
    feedback.textContent = '';
  });
  choice.addEventListener('click', () => {
    wholeTeam = !wholeTeam;
    route.querySelector('.recipient').textContent = wholeTeam ? '這題會重新組隊' : '接下來由 ' + member + ' 回答';
    choice.textContent = wholeTeam ? '改問 ' + member : '改問全隊';
    question.focus();
  });
  resume.addEventListener('click', () => { feedback.textContent = '預覽：團隊接著處理上一題。'; });
  updateActions();
  question.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.shiftKey) return;
    if (matchMedia('(hover: none) and (pointer: coarse)').matches && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    if (!start.disabled) form.requestSubmit(start);
  });
  form.addEventListener('submit', e => {
    e.preventDefault();
    const sentText = question.value.trim();
    if (!sentText) return;
    question.value = '';
    updateActions();
    feedback.textContent = '已在預覽中交給' + (wholeTeam ? '全隊重新組隊' : ' ' + member) + '：「' + sentText + '」';
    question.focus();
  });
}
prev.addEventListener('click', () => change(pageFromUrl() - 1));
next.addEventListener('click', () => change(pageFromUrl() + 1));
select.addEventListener('change', () => change(Number(select.value)));
window.addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]') || e.target.closest('.drawer-stage,.flow-view')) return;
  if (e.target.matches('select, textarea, input') || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    e.preventDefault();
    change(pageFromUrl() + (e.key === 'ArrowRight' ? 1 : -1));
  }
});
window.addEventListener('hashchange', () => show(pageFromUrl()));
window.addEventListener('resize', resize);
resize();
show(pageFromUrl());
