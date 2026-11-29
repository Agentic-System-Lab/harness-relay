'use strict';

const modalTypes = {
  share: {title:'把這份摘要分享出去', intro:'有連結的人可以看這段對話和摘要。連結不會被搜尋到。', primary:'建立分享連結', secondary:'取消'},
  report: {title:'告訴我們哪裡不順', intro:'會寄到開發者的信箱。只附上版本和系統，不含你的檔案。', primary:'寄出回報', secondary:'取消'},
  update: {title:'新版本已下載', intro:'這是 2026.11.29。你現在用的是 2026.11.28。', primary:'團隊工作完就更新', secondary:'稍後'},
  branch: {title:'從這則回覆另開一個對話', intro:'新對話帶到「摘要已放在上面的檔案」這則為止。之後的往來不會帶過去。', primary:'建立新對話', secondary:'取消'}
};
function safeText(value) {
  return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function uiButton(label,action,primary=false) {
  return '<button type="button" class="fc-btn' + (primary?' strong':'') + '" data-action="' + action + '">' + label + '</button>';
}
function optionsOf(items,selected) {
  return items.map(item => '<option' + (item===selected?' selected':'') + '>' + safeText(item) + '</option>').join('');
}
function formLabel(label,control) { return '<label class="fc-label"><span>'+label+'</span>'+control+'</label>'; }
function modalFields(kind,state='normal') {
  switch(kind) {
    case 'share': return formLabel('分享範圍','<select name="scope">'+optionsOf(['到這則回覆為止','整段對話'])+'</select>') +
      '<label class="fc-tick"><input name="pdf" type="checkbox" checked>一併附上「本週會議摘要.pdf」</label>';
    case 'report': return '<div class="form-twins">'+ formLabel('類型','<select name="kind">'+optionsOf(['問題','建議','其他'])+'</select>')+
      formLabel('主旨','<input name="subject" placeholder="可以不填">') + '</div>' +
      formLabel('內容','<textarea name="body" rows="2" required placeholder="你做了什麼，畫面上出現什麼？"></textarea>')+
      '<small>截圖（選填） · 可以稍後拖進信裡</small>';
    case 'update': return '<p class="callout">'+(state==='idle'?'沒有人在工作。按下去就會換上新版本。':'有成員還在工作。會等他們做完再換上新版本。')+'</p>';
    case 'branch': return '<p class="callout">到這裡為止：本週會議摘要.pdf</p>' +
      '<label class="fc-tick"><input type="radio" name="branch" value="separate" checked><span><b>帶著紀錄，換個問法</b><small>保留到這則為止的內容，新對話可以單獨歸類。</small></span></label>' +
      '<label class="fc-tick"><input type="radio" name="branch" value="child"><span><b>從這裡分出去</b><small>留在同一串對話裡，試另一個方向。</small></span></label>';
  }
}
function modalForm(kind,state='normal') {
  const m=modalTypes[kind];
  return '<header class="fc-dialog-head"><h2>'+m.title+'</h2>'+uiButton('關閉','close')+'</header><form class="fc-form"><div class="fc-fields"><p>'+m.intro+'</p>'+modalFields(kind,state)+'</div>'+
    '<div class="fc-actions">'+uiButton(m.secondary,'cancel')+'<button class="fc-btn strong" type="submit">'+m.primary+'</button></div></form>';
}
function modalPlate(kind,caption,extras='') {
  return '<section class="modal-plate"><h2>'+caption+'</h2><div class="mock-back"><div class="modal-card" inert>'+modalForm(kind)+'</div></div><div class="spec-actions"><button class="fc-btn" data-open-modal="'+kind+'">開啟對話框</button>'+extras+'</div></section>';
}
function wireModals(deck) {
  const modal=document.createElement('dialog');
  modal.className='fc-dialog';modal.setAttribute('aria-labelledby','active-modal-title');
  document.body.append(modal);
  let kind,variant,initial,discard,stage,timer,opener,lastField;
  const getForm=()=>modal.querySelector('form');
  const fields=()=>JSON.stringify([...new FormData(getForm())]);
  function focusFirst() {
    modal.querySelector('h2').id='active-modal-title';
    const target=modal.querySelector('form input:not([type=hidden]),form select,form textarea') || modal.querySelector('.strong') || modal.querySelector('button');
    target?.focus();
  }
  function result(title,content,buttons) {
    stage='result';
    modal.innerHTML='<header class="fc-dialog-head"><h2>'+title+'</h2>'+uiButton('關閉','close')+'</header><div class="fc-fields" role="status">'+content+'</div><div class="fc-actions">'+buttons+'</div>';
    focusFirst();
  }
  function showForm() {
    stage='form';discard=null;lastField=null;
    modal.innerHTML=modalForm(kind,variant);
    initial=fields();focusFirst();
  }
  function leave() {
    if(stage==='guard') {keep();return;}
    if(stage==='form' && fields()!==initial) {
      const active=lastField||document.activeElement;
      const holder=document.createDocumentFragment();holder.append(...modal.childNodes);
      discard={holder,active};stage='guard';
      modal.innerHTML='<header class="fc-dialog-head"><h2>要放棄剛輸入的內容嗎？</h2></header><div class="fc-fields">關掉後，剛打的內容不會留著。</div><div class="fc-actions">'+uiButton('繼續編輯','keep')+uiButton('放棄','discard',true)+'</div>';
      modal.querySelector('h2').id='active-modal-title';modal.querySelector('[data-action=keep]').focus();
    } else modal.close();
  }
  function keep() {
    modal.replaceChildren(discard.holder);stage='form';discard.active?.focus();discard=null;
  }
  function open(button) {
    opener=button;kind=button.dataset.openModal;variant=button.dataset.variant||'normal';
    modal.classList.toggle('wide-dialog',kind==='report');
    modal.showModal();
    if(variant==='github') result(modalTypes.share.title,'要先登入 GitHub，才能建立連結。',uiButton('登入 GitHub','retry'));
    else if(variant==='error') result(modalTypes.share.title,'現在無法建立連結。<details><summary>詳細資訊</summary>GitHub</details>',uiButton('重試','retry',true));
    else showForm();
  }
  deck.addEventListener('click',e=>{const b=e.target.closest('[data-open-modal]');if(b)open(b);});
  modal.addEventListener('focusin',e=>{if(e.target.matches('input,textarea,select'))lastField=e.target;});
  modal.addEventListener('cancel',e=>{e.preventDefault();leave();});
  modal.addEventListener('close',()=>{clearTimeout(timer);opener?.focus();});
  modal.addEventListener('click',async e=>{
    if(e.target===modal) {
      const r=modal.getBoundingClientRect();
      if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom) leave();
      return;
    }
    const b=e.target.closest('[data-action]');if(!b)return;
    switch(b.dataset.action){
      case 'cancel':
        if(kind==='update'){result('新版本已下載','之後可以到「設定 → 進階 → 版本」更新。',uiButton('關閉','close'));return;}
      case 'close':leave();break;
      case 'keep':keep();break;
      case 'discard':modal.close();break;
      case 'retry':variant='normal';showForm();break;
      case 'copy':await copyDemo(b.dataset.text||modal.querySelector('output')?.textContent||'',b);break;
      case 'manage':modal.close();location.hash='24';break;
      case 'view':modal.close();location.hash=kind==='branch'?'21':'39';break;
      case 'gmail':result('告訴我們哪裡不順','用 Gmail 寄 · '+safeText(modal.dataset.subject||'問題')+'<p>'+safeText(modal.dataset.report)+'</p>',uiButton('複製內容','copy').replace('data-action="copy"','data-action="copy" data-text="'+safeText(modal.dataset.report)+'"'));break;
    }
  });
  modal.addEventListener('submit',e=>{
    e.preventDefault();
    const values=new FormData(getForm());
    if(kind==='report'){
      modal.dataset.report=values.get('body');modal.dataset.subject=values.get('subject');
      result('告訴我們哪裡不順','已打開你的郵件程式。按寄出就會送達。',uiButton('用 Gmail 寄','gmail')+uiButton('複製內容','copy').replace('data-action="copy"','data-action="copy" data-text="'+safeText(values.get('body'))+'"'));return;
    }
    if(kind==='update'){result('新版本已下載',variant==='idle'?'已完成':'團隊工作完就更新',uiButton('關閉','close'));return;}
    const m=modalTypes[kind];
    result(m.title,kind==='share'?'正在建立連結…':'正在建立新對話…','');
    timer=setTimeout(()=>{
      if(kind==='share'){
        const link=new URL(location.href);link.hash='39';
        result('連結已建立','<a href="#39" data-action="view">本週會議摘要</a><output>'+safeText(link.protocol==='file:'?'index.html#39':link.href)+'</output>',uiButton('在設定裡管理','manage')+uiButton('複製','copy',true));
      }else result('建立新對話','到這裡為止：本週會議摘要.pdf',uiButton('開啟','view',true));
    },450);
  });
}

const flowSpecs={
  schedule:{name:'自動任務',titles:['要讓團隊做什麼？','什麼時候做？','確認後才會開始'],chips:['每日英文單字','規劃一週晚餐','五分鐘伸展'],examples:['給我一個實用的英文單字，附上意思、發音和兩個例句','幫我規劃下週五天的晚餐菜單，附上採買清單','給我一組五分鐘的辦公室伸展動作，一步一步說明']},
  team:{name:'團隊與範本',titles:['這個團隊要一起做什麼？','誰先做？','確認這個團隊'],chips:['整理再摘要','先寫再核對','只要一位'],examples:['整理再摘要','先寫再核對','只要一位']},
  checks:{name:'團隊檢查',titles:['每次回答完，要確認什麼？','沒過的時候誰來改？','確認這些規則'],chips:['不要改密鑰','摘要要能打開','先跑測試'],examples:['沒有改到密鑰檔','成果檔打得開','測試有過']}
};
const duties={Claude:'整理筆記',Codex:'寫成一頁',Grok:'核對收件人'};
function blankFlow(){return {step:0,text:'',names:Object.keys(duties),when:'每週幾',day:'一',time:'09:00',event:'收到郵件',owner:'請剛剛那位成員重試',template:true,templateName:'會議摘要'};}
function nextTime(f){
  if(f.when==='事情發生時')return f.event;
  // The illustrated reference date is Sunday, 2026-11-29, after 09:00.
  const delta=f.when==='每天'?1:('日一二三四五六'.indexOf(f.day)||7);
  return (delta===1?'明天':new Intl.DateTimeFormat('zh-TW',{month:'numeric',day:'numeric',timeZone:'UTC'}).format(new Date(Date.UTC(2026,10,29+delta))))+' '+f.time;
}
function membersEditor(f){
  return f.names.map((n,i)=>'<div class="order-row"><i class="member-initial '+n+'">'+n[0]+'</i><span><b>'+n+'</b><small>'+duties[n]+'</small></span>'+
    '<button class="fc-btn" data-shift="-1" data-i="'+i+'" aria-label="'+n+' 上移" '+(i===0?'disabled':'')+'>上移</button><button class="fc-btn" data-shift="1" data-i="'+i+'" aria-label="'+n+' 下移" '+(i===f.names.length-1?'disabled':'')+'>下移</button></div>').join('')+
    (f.names.length<3?uiButton('＋ 加入成員','member'):'');
}
function scheduleFields(f){
  return formLabel('何時','<select name="when">'+optionsOf(['每天','每週幾','事情發生時'],f.when)+'</select>')+
    '<div class="form-twins">'+(f.when==='每週幾'?formLabel('星期','<select name="day">'+optionsOf([... '一二三四五六日'],f.day)+'</select>'):'')+
    (f.when==='事情發生時'?formLabel('事情發生時','<select name="event">'+optionsOf(['收到郵件','檔案出現'],f.event)+'</select>'):formLabel('時間','<input type="time" name="time" required value="'+safeText(f.time)+'">'))+
    '</div><p class="callout">下一次：<output>'+safeText(nextTime(f))+'</output></p>';
}
function flowSummary(type,f){
  if(type==='team')return '<ol class="member-order">'+f.names.map(n=>'<li><b>'+n+'</b> '+duties[n]+'</li>').join('')+'</ol>';
  if(type==='checks')return '<p>每次回答完，確認'+safeText(f.text)+'。</p><p>沒過時，'+safeText(f.owner)+'。</p>';
  return '<dl class="flow-recap"><dt>做什麼</dt><dd>'+safeText(f.text)+'</dd><dt>何時</dt><dd>'+safeText(f.when==='每週幾'?'每週'+f.day+' '+f.time:f.when==='每天'?'每天 '+f.time:f.event)+'</dd><dt>下一次</dt><dd>'+safeText(nextTime(f))+'</dd></dl><p>寄出前仍會先問你。</p>';
}
function flowPlate(type){
  const spec=flowSpecs[type],f=blankFlow();f.text=spec.examples[0];
  return '<div class="finish-columns"><div class="flow-view fc-panel" data-flow="'+type+'"></div>'+
    '<aside class="flow-aside"><h2>三步建立</h2><ol>'+spec.titles.map(t=>'<li>'+t+'</li>').join('')+'</ol><h3>確認摘要範例</h3>'+flowSummary(type,f)+
    (type==='team'?'<p>存成範本 · 會議摘要</p>':'')+'<small>離開後可用「繼續填寫」找回同一份草稿。</small></aside></div>';
}
function wireFlow(root){
  const type=root.dataset.flow,spec=flowSpecs[type];let f=blankFlow(),view='edit';
  function edit(focus=true){
    view='edit';
    let fields;
    if(f.step===0)fields=formLabel(spec.titles[0],'<textarea name="text" rows="2" placeholder="'+(type==='schedule'?'例如：每天給我一個實用的英文單字和例句':'')+'">'+safeText(f.text)+'</textarea>')+
      '<div class="fc-tools">'+spec.chips.map((c,i)=>'<button class="fc-chip" data-chip="'+i+'">'+c+'</button>').join('')+'</div>';
    else if(f.step===1) fields=type==='team'?membersEditor(f):type==='schedule'?scheduleFields(f):formLabel('沒過的時候','<select name="owner">'+optionsOf(['請剛剛那位成員重試','先問我'],f.owner)+'</select>');
    else fields=flowSummary(type,f)+(type==='team'?'<label class="fc-tick"><input type="checkbox" name="template" '+(f.template?'checked':'')+'>存成範本</label>'+
      (f.template?formLabel('名稱','<input name="templateName" value="'+safeText(f.templateName)+'">'):''):'');
    root.innerHTML='<div class="fc-bar"><b>'+spec.name+'</b>'+uiButton('關閉','leave')+'</div><div class="flow-inner"><span class="fc-counter">'+(f.step+1)+' / 3</span><h2 tabindex="-1">'+spec.titles[f.step]+'</h2>'+
      '<div class="flow-input">'+fields+'</div><div class="fc-tools">'+uiButton('幫我填好','fill')+(f.step===2?uiButton('編輯','edit'):'')+'</div></div><div class="fc-actions">'+uiButton('返回','back')+uiButton(f.step===2?'建立':'下一步','next',f.step===2)+'</div>';
    const label=root.querySelector('.flow-input .fc-label > span');if(f.step===0&&label)label.classList.add('fc-sr');
    validate();
    if(focus)root.querySelector('h2').focus({preventScroll:true});
  }
  function validate(){const next=root.querySelector('[data-action=next]');if(next)next.disabled=!f.text.trim()||(type==='schedule'&&f.when!=='事情發生時'&&!f.time)||(type==='team'&&f.step===2&&f.template&&!f.templateName.trim());}
  function list(done,focus=true){
    view=done?'done':'list';root.innerHTML='<div class="flow-inner"><h2 tabindex="-1">'+spec.name+'</h2><p>'+ (done?'已完成':'有 1 份未完成的草稿')+'</p>'+
      (done?flowSummary(type,f):'')+uiButton(done?'建立':'繼續填寫',done?'again':'resume',true)+'</div>';if(focus)root.querySelector('h2').focus();
  }
  edit(false);
  root.addEventListener('input',e=>{
    const el=e.target;if(!el.name)return;
    f[el.name]=el.type==='checkbox'?el.checked:el.value;
    if(el.name==='time'){root.querySelector('output').textContent=nextTime(f);}
    validate();
  });
  root.addEventListener('change',e=>{
    const name=e.target.name;
    if(['when','day','event','template'].includes(name)){edit(false);root.querySelector('[name="'+name+'"]').focus();}
  });
  root.addEventListener('click',e=>{
    const b=e.target.closest('button');if(!b)return;
    if(b.hasAttribute('data-chip')){
      const i=Number(b.dataset.chip);f.text=spec.examples[i];
      if(type==='team')f.names=[['Claude','Codex','Grok'],['Codex','Grok','Claude'],['Claude']][i].slice();
      edit(false);root.querySelector('textarea').focus();return;
    }
    if(b.hasAttribute('data-shift')){
      const i=Number(b.dataset.i),j=i+Number(b.dataset.shift);
      [f.names[i],f.names[j]]=[f.names[j],f.names[i]];edit(false);root.querySelector('.order-row:nth-child('+(j+1)+') button:not(:disabled)')?.focus();return;
    }
    switch(b.dataset.action){
      case 'leave':list(false);break;
      case 'back':if(f.step===0)list(false);else{f.step--;edit();}break;
      case 'next':if(f.step===2)list(true);else{f.step++;edit();}break;
      case 'resume':edit();break;
      case 'again':f=blankFlow();edit();break;
      case 'edit':f.step=0;edit();break;
      case 'member':f.names.push(Object.keys(duties).find(n=>!f.names.includes(n)));edit();break;
      case 'fill':
        if(f.step===0){f.text=spec.examples[0];if(type==='team')f.names=Object.keys(duties);}
        if(f.step===1){if(type==='team')f.names=Object.keys(duties);if(type==='checks')f.owner='請剛剛那位成員重試';if(type==='schedule')Object.assign(f,{when:'每週幾',day:'一',time:'09:00'});}
        if(f.step===2){if(type==='team'){f.template=true;f.templateName='會議摘要';}else if(type==='checks')f.owner='請剛剛那位成員重試';else Object.assign(f,{when:'每週幾',day:'一',time:'09:00'});}
        edit(false);(root.querySelector('textarea, select, .order-row button:not(:disabled)')||root.querySelector('h2')).focus();break;
    }
  });
  // Leaving the demonstration via slide navigation also keeps the current draft.
  const pageNumber=Array.from(root.closest('#deck').children).indexOf(root.closest('.slide'))+1;
  window.addEventListener('hashchange',event=>{if(view==='edit'&&Number(new URL(event.oldURL).hash.slice(1))===pageNumber&&f.text.trim())list(false,false);});
}
