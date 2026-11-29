'use strict';

const fileStates=[
  ['最近修改','剛剛由 Codex 修改'],['尚未選檔','選一個檔案，就能預覽。'],['空資料夾','這個資料夾是空的。'],
  ['載入中','還在處理，可以先去做別的。'],['無法預覽','這個檔案無法在這裡看。'],['錯誤','沒能打開這個資料夾。'],['無權限','這份檔案現在不能改。目前只能讀。']
];
const buildStates=[['準備','正在準備…'],['建置','正在建置…'],['啟動','正在啟動…'],['成功','預覽已開啟。'],['空白','團隊做出網頁後，預覽會出現在這裡。'],['等候','還在處理，可以先去做別的。'],['失敗','建置沒有完成。'],['部分可用','這個預覽需要 Docker。']];
const loginStates=[['取得連結','到你的電腦上的 Harness Relay 取得登入連結。'],['過期','這個連結已經用過或過期了。回到電腦上的 Harness Relay，再取一次連結。每個連結只能用一次。'],['離線','連不上這台電腦上的 Harness Relay。確認它開著，再試一次。']];
const shareStates=[['分享的副本','這是分享的副本'],['載入','正在載入這份分享…'],['失效','這個分享已經不在了。它可能已刪除，或連結沒有完整複製。'],['讀取失敗','現在無法載入這份分享。'],['沒有網路','這頁的文字還在。圖片等網路恢復再顯示。']];
const fileNames=['本週會議摘要.pdf','會議筆記.md','摘要預覽.png','摘要.js','摘要.diff'];
function copyDemo(text,button){
  const finish=()=>{button.textContent='已複製';};
  if(navigator.clipboard?.writeText)return navigator.clipboard.writeText(text).then(finish).catch(()=>fallback());
  return fallback();
  function fallback(){const box=document.createElement('textarea');box.value=text;button.parentElement.append(box);box.select();const copied=document.execCommand('copy');if(copied){box.remove();finish();button.focus();}else{box.focus();}}
}
function selector(kind,states,selected=0){
  return '<label class="state-selector">預覽狀態<select data-scene="'+kind+'">'+states.map(([name],i)=>'<option value="'+i+'"'+(i===selected?' selected':'')+'>'+name+'</option>').join('')+'</select></label>';
}
function stateAside(title,entries,control=''){
  return '<aside class="finish-aside"><h2>'+title+'</h2>'+entries.map(([label,msg])=>'<div class="state-spec"><b>'+label+'</b><p>'+msg+'</p></div>').join('')+control+'</aside>';
}
function fcSlide(section,title,tokens,body){slide(section,title,tokens,body,'fin');}
function drawerBody(live=true){
  const tag=live?'button':'span';
  return '<div class="drawer-list"><div class="drawer-primary"><'+tag+' class="fc-btn strong" data-jump="20">新對話</'+tag+'><'+tag+' class="fc-btn" data-close-drawer aria-label="關閉選單">‹</'+tag+'></div>'+
    '<label class="drawer-search">'+icon('search')+'<input type="search" aria-label="搜尋對話" placeholder="搜尋"></label><small>今天</small>'+
    '<'+tag+' class="drawer-convo" data-jump="10"><b>本週會議摘要</b><i class="signal warn"></i><span class="fc-sr">需要你決定</span></'+tag+'>'+
    '<small>成員</small><'+tag+' class="drawer-item" data-jump="24">Claude</'+tag+'><'+tag+' class="drawer-item" data-jump="24" data-join>＋ 加入成員</'+tag+'>'+
    '<'+tag+' class="drawer-item drawer-settings" data-jump="24">設定</'+tag+'></div>';
}
function drawerStage(frozen=false){
  return '<div class="drawer-stage'+(frozen?' drawer-frozen':'')+'" '+(frozen?'inert':'')+'><div class="drawer-base"><div class="fc-bar"><button class="drawer-menu" aria-label="開啟選單，還有 1 件事等你決定" aria-expanded="false">'+icon('menu')+'<i class="signal warn"></i></button><b>本週會議摘要</b><span>⋯</span></div><div class="drawer-content">'+miniPaper()+'</div></div>'+
    '<div class="drawer-shade" '+(frozen?'':'hidden')+'></div><div class="drawer-panel" role="dialog" aria-modal="true" aria-label="選單" '+(frozen?'':'hidden')+'>'+drawerBody(!frozen)+'</div></div>';
}
function miniPaper(){return '<div class="mini-paper"><small>本週會議摘要.pdf</small><h3>本週會議摘要</h3><p>'+filenames[0]+'</p><p>'+filenames[1]+'</p></div>';}
function addCompletionPages(){
  fcSlide('App／對話框','分享摘要與回報問題','桌面 480／560　／　手機底部面板　／　焦點環 2　／　觸控 ≥ 44',
    '<div class="modal-grid">'+modalPlate('share','分享摘要','<button class="fc-btn" data-open-modal="share" data-variant="github">尚未登入</button><button class="fc-btn" data-open-modal="share" data-variant="error">建立失敗</button>')+
      modalPlate('report','問題回報')+'<p class="end-caption">分享成功會在原框顯示連結；回報會先交給郵件程式。這裡的結果是示範，不會建立公開連結或寄信。</p></div>');
  fcSlide('App／對話框','更新等團隊做完，分支保留到這則回覆','寬 480　／　次要在左、主要在右　／　表單未儲存確認',
    '<div class="modal-grid">'+modalPlate('update','更新','<button class="fc-btn" data-open-modal="update" data-variant="idle">沒有人在工作</button>')+
      modalPlate('branch','從回覆分支')+'<p class="end-caption">更新框聚焦主要按鈕。分支框先選帶走紀錄的方式；勾選後按 Esc，仍可選「繼續編輯」。</p></div>');
  fcSlide('App／建立自動任務','先寫下要做的事，再確認時間','步驟 1–3　／　選項 ≥ 44　／　即時下一次　／　返回草稿',flowPlate('schedule'));
  fcSlide('App／團隊與範本','讓成員依你安排的順序工作','成員色　／　可鍵盤排序　／　範本選填　／　列高 ≥ 44',flowPlate('team'));
  fcSlide('App／進階・團隊檢查','每次回答完，要確認什麼？','進階入口　／　步驟 1–3　／　摘要確認　／　返回草稿',flowPlate('checks'));
  const monday=blankFlow();
  fcSlide('建立流程／第二步', '時間、分工與檢查，各用合適的欄位', '欄位標籤　／　成員色　／　次要按鈕　／　鍵盤排序',
    '<div class="second-steps">'+[
      ['自動任務','什麼時候做？',scheduleFields(monday)],
      ['團隊與範本','誰先做？',membersEditor(monday)],
      ['團隊檢查','沒過的時候誰來改？',formLabel('沒過的時候','<select>'+optionsOf(['請剛剛那位成員重試','先問我'])+'</select>')]
    ].map(([label,title,content],i)=>'<section><h2>'+label+'</h2><div class="fc-panel step-print" inert><small>2 / 3</small><h3>'+title+'</h3>'+content+'</div><a class="fc-btn" href="#'+(32+i)+'">從第一步開始</a></section>').join('')+
    '<p class="end-caption">週日 11 月 29 日結束時，下一個週一是明天。團隊順序可以用上移、下移調整；檢查只需先決定由誰修正。</p></div>');
  fcSlide('App／檔案瀏覽','在對話旁打開團隊剛完成的檔案','收合路徑　／　成員色　／　程式碼等寬　／　差異區專色',
    '<div class="finish-columns"><div class="fc-panel file-frame"><div class="fc-bar"><b>本週會議摘要</b>'+uiButton('檔案','file-sheet')+'</div><div class="file-body"><div class="file-conversation"><small>Codex</small><p>本週會議摘要.pdf</p></div><div class="file-pane" data-file-pane></div></div></div>'+
    stateAside('檔案狀態',[['無法預覽','這個檔案無法在這裡看。可直接下載。'],['權限','這份檔案現在不能改。目前只能讀。'],['手機','點「檔案」開全螢幕面板。']],selector('files',fileStates))+'</div>');
  fcSlide('App／預覽','從建置進度找到中斷的位置','info 工作中　／　danger 失敗　／　ok 完成　／　工具列 ≥ 44',
    '<div class="finish-columns"><div class="fc-panel build-view"></div>'+stateAside('預覽狀態',[['建置失敗','建置沒有完成。原地重試，技術紀錄收在「詳細資訊」。'],['部分可用','這個預覽需要 Docker。從「設定 Docker」進入設定。'],['成功','提供重新整理、新視窗和發布入口。']],selector('build',buildStates,1))+'</div>');
  fcSlide('其他裝置／登入','在這台裝置繼續','h1　／　編號步驟　／　錯誤就地說明　／　焦點環 2',
    '<div class="finish-columns"><div class="fc-panel login-view"></div>'+stateAside('登入連結',[['過期',loginStates[1][1]],['離線',loginStates[2][1]],['試用','使用欄位中的示範代碼即可走完這個畫面。']],selector('login',loginStates))+'</div>');
  fcSlide('官網／分享頁','讀一份對話副本，看見當時的成果','官網頂列　／　App 成員色與成果卡　／　副本動作停用',
    '<div class="finish-columns"><div class="fc-panel share-view"></div>'+stateAside('讀取分享',[['失效',shareStates[2][1]],['暫時無法讀取','現在無法載入這份分享。可原地重試。'],['離線',shareStates[4][1]]],selector('share',shareStates))+'</div>');
  fcSlide('App／手機導覽','選單關著，也看得見有事等你決定','抽屜寬 85%・上限 320　／　遮罩 40%　／　warn 單點　／　觸控 ≥ 44',
    '<div class="drawer-pair"><section><h2>收合 · 可試用</h2>'+drawerStage()+'</section><section><h2>展開 · 狀態示意</h2>'+drawerStage(true)+'</section>'+
    '<div class="end-caption drawer-caption"><p>按選單或從左緣右滑開啟。左滑、點遮罩、選取項目或按 Esc 收起。</p>'+selector('drawer',[['有待決定'],['已寄出']])+'</div></div>');
}
function filePane(pane,selection,state,onSheet=false){
  const file=fileNames[selection];
  let body;
  if(state===0){
    const previews=[miniPaper(),'<article class="mini-paper"><h3>會議筆記</h3><p>'+filenames[0]+'</p><p>'+filenames[1]+'</p></article>',
      '<img class="file-image" src="examples/摘要預覽.png" alt="本週會議摘要的圖片預覽">',
      '<pre class="file-code">1  const notes = [\n2    "下週三前交報價"\n3  ];</pre>',
      '<pre class="file-code"><span class="removed">− 本週交出報價</span>\n<span class="added">+ 下週三前交出報價</span></pre>'];
    body=previews[selection];
  }else body='<p class="callout '+(state===5?'danger-line':state===3?'info-line':'')+'">'+fileStates[state][1]+'</p>';
  const controls=state===5?uiButton('重試','file-retry'):state===6?uiButton('改為允許修改檔案','allow-file'):state===4?uiButton('下載','download-file'):'';
  pane.innerHTML='<div class="fc-bar"><b>工作 › 會議</b><button class="fc-btn path-options" aria-label="更多檔案動作" aria-expanded="false">⋯</button></div>'+
    '<div class="path-menu" hidden>'+uiButton('複製路徑','copy-path')+'</div>'+
    (state===2||state===5?'':'<div class="file-rows">'+fileNames.slice(0,2).map((n,i)=>'<button class="file-row" data-file="'+i+'" aria-pressed="'+(i===selection)+'">'+icon('file')+'<span><b>'+n+'</b><small>'+ (i===0?'<i class="codex-dot"></i>剛剛由 Codex 修改':'尚未修改')+'</small></span></button>').join('')+'</div><details class="file-others" '+(selection>1?'open':'')+'><summary>其他檔案</summary>'+formLabel('檔案','<select name="file">'+optionsOf(fileNames,file)+'</select>')+'</details>')+
    body+'<div class="fc-tools">'+controls+(state===0?((onSheet?'':uiButton('開啟','file-sheet'))+uiButton('下載','download-file')):'')+'</div>';
}
function wireFiles(deck){
  const pane=deck.querySelector('[data-file-pane]'),select=deck.querySelector('[data-scene=files]');
  const sheet=document.createElement('dialog');sheet.className='file-sheet fc-dialog';sheet.setAttribute('aria-label','檔案');document.body.append(sheet);
  sheet.innerHTML='<header class="fc-dialog-head"><h2>檔案</h2>'+uiButton('關閉','close-sheet')+'</header><div class="file-pane"></div>';
  const second=sheet.querySelector('.file-pane');let choice=0,state=0,opener;
  function render(){filePane(pane,choice,state);filePane(second,choice,state,true);select.value=state;}
  render();
  function change(e){
    if(e.target===select)state=Number(select.value);
    else if(e.target.name==='file'){choice=e.target.selectedIndex;state=0;}else return;
    const parent=e.target.closest('.file-pane');render();parent?.querySelector('select')?.focus();
  }
  function click(e){
    const b=e.target.closest('button');if(!b)return;
    if(b.hasAttribute('data-file')){const parent=b.closest('.file-pane');choice=Number(b.dataset.file);state=0;render();parent.querySelector('[data-file="'+choice+'"]').focus();return;}
    if(b.classList.contains('path-options')){const menu=b.closest('.file-pane').querySelector('.path-menu');menu.hidden=!menu.hidden;b.setAttribute('aria-expanded',String(!menu.hidden));return;}
    switch(b.dataset.action){
      case 'close-sheet':sheet.close();break;
      case 'file-sheet':opener=b;sheet.showModal();sheet.querySelector('[data-action=close-sheet]').focus();break;
      case 'copy-path':copyDemo('/工作/會議/'+fileNames[choice],b);break;
      case 'file-retry':case 'allow-file':state=0;render();break;
      case 'download-file':{
        const a=document.createElement('a');a.download=fileNames[choice];
        const src=['examples/本週會議摘要.pdf','','examples/摘要預覽.png','',''][choice];
        const data=['','# 會議筆記\n'+filenames.join('\n'),'','const notes = ["下週三前交報價"];','- 本週交出報價\n+ 下週三前交出報價'][choice];
        a.href=src||URL.createObjectURL(new Blob([data],{type:'text/plain;charset=utf-8'}));a.click();if(!src)setTimeout(()=>URL.revokeObjectURL(a.href),1200);break;}
    }
  }
  select.addEventListener('change',change);sheet.addEventListener('change',change);pane.addEventListener('change',change);
  deck.querySelector('.file-frame').addEventListener('click',click);sheet.addEventListener('click',click);
  sheet.addEventListener('close',()=>{if(opener?.isConnected)opener.focus();else pane.querySelector('select')?.focus();});
}
function wireBuild(deck){
  const surface=deck.querySelector('.build-view'),select=deck.querySelector('[data-scene=build]');let timers=[];
  function render(i){
    select.value=i;surface.dataset.status=i===6?'error':i===3?'success':'';const step=i===5?1:i;
    const rail=['準備','建置','啟動'].map((name,n)=>'<span class="'+(n===step?'step-current':'')+'">'+name+'</span>').join('<i aria-hidden="true">→</i>');
    surface.innerHTML='<div class="fc-bar"><b>App 預覽</b></div><div class="build-body"><div class="build-rail">'+rail+'</div><div aria-live="polite"><h2>'+buildStates[i][1]+'</h2></div>'+
      (i===6?'<details><summary>詳細資訊</summary><pre class="file-code">建置 · 1</pre></details>'+uiButton('重試','restart'):
       i===7?uiButton('設定 Docker','docker'):i===3?'<div class="fc-tools">'+uiButton('重新整理','restart')+'<a class="fc-btn" href="examples/summary.html" target="_blank" rel="noopener">在新視窗開啟</a>'+uiButton('發布','publish')+'</div>'+miniPaper():
       i<=2||i===5?'<div class="build-skeleton"><i></i><i></i></div>'+uiButton('重新整理','restart'):'')+'</div>';
  }
  function stop(){timers.forEach(clearTimeout);timers=[];}
  function start(){stop();render(0);[1,2,3].forEach((s,i)=>timers.push(setTimeout(()=>render(s),550*(i+1))));}
  render(1);
  select.addEventListener('change',()=>{stop();render(Number(select.value));});
  surface.addEventListener('click',e=>{const a=e.target.closest('button')?.dataset.action;
    if(a==='restart')start();
    if(a==='docker'){surface.querySelector('.build-body').innerHTML='<h2>設定 Docker</h2><p>這個預覽需要 Docker。</p>'+uiButton('返回','return-build')+uiButton('重試','restart',true);}
    if(a==='return-build')render(7);
    if(a==='publish')surface.querySelector('.build-body').innerHTML='<h2>發布</h2>'+miniPaper()+'<div class="fc-actions">'+uiButton('取消','published-back')+uiButton('發布','published',true)+'</div>';
    if(a==='published')surface.querySelector('.build-body').innerHTML='<h2>已完成</h2>'+uiButton('返回','published-back');
    if(a==='published-back')render(3);
  });
}
function wireLogin(deck){
  const surface=deck.querySelector('.login-view'),select=deck.querySelector('[data-scene=login]');let timer;
  function render(i){
    clearTimeout(timer);
    surface.innerHTML='<div class="login-stage">'+brandMark+'<h2>在這台裝置繼續</h2><p>'+loginStates[0][1]+'</p><ol class="login-steps"><li>在電腦上打開 Harness Relay</li><li>選「在其他裝置打開」，取得連結</li><li>在這台裝置打開那個連結</li></ol>'+
      (i?'<p role="status" class="callout '+(i===1?'danger-line':'info-line')+'">'+loginStates[i][1]+'</p>':'')+
      '<form>'+formLabel('貼上連結或代碼','<input name="demo" value="'+(i?'':'DEMO')+'" autocomplete="off" required>')+'<button type="submit" class="fc-btn strong">繼續</button></form></div>';
  }
  render(0);select.addEventListener('change',()=>render(Number(select.value)));
  window.addEventListener('hashchange',()=>{if(timer&&location.hash!=='#38'){clearTimeout(timer);timer=null;render(Number(select.value));}});
  surface.addEventListener('submit',e=>{e.preventDefault();if(e.target.elements.demo.value.trim()!=='DEMO'){select.value=1;render(1);surface.querySelector('input').focus();return;}
    surface.querySelector('form').innerHTML='<p role="status">正在登入…</p>';
    timer=setTimeout(()=>{location.hash='19';select.value=0;render(0);},400);
  });
}
function wireSharePage(deck){
  const surface=deck.querySelector('.share-view'),select=deck.querySelector('[data-scene=share]');let timer;
  function render(i){
    clearTimeout(timer);select.value=i;
    const site='<div class="fc-bar">'+wordmark+'<a class="fc-btn" href="#2">免費下載</a></div>';
    if(i===0||i===4){
      surface.innerHTML=site+'<div class="share-inner"><div><small>分享於 2026年11月29日</small><h2>本週會議摘要</h2><a class="fc-textlink" href="#2">用 Harness Relay 打開自己的團隊 →</a></div>'+
        (i===4?'<p class="callout info-line">'+shareStates[4][1]+'</p>':'')+
        '<div class="shared-thread"><span class="speaker-chip"><i class="member-initial Codex">C</i>Codex</span><div class="shared-cards">'+result()+decision()+'</div><small>這是分享的副本</small></div></div>';
      surface.querySelector('.shared-cards .decision h3').textContent = '當時等待決定';
      for(const control of surface.querySelectorAll('.shared-cards .btn')){
        const button=document.createElement('button');button.disabled=true;button.className='fc-btn';button.innerHTML=control.innerHTML;control.replaceWith(button);
      }
    }else surface.innerHTML=site+'<div class="share-inner"><h2>本週會議摘要</h2><p class="callout '+(i===3?'danger-line':i===1?'info-line':'')+'">'+shareStates[i][1]+'</p>'+(i===2?'<a href="#2" class="fc-btn">回到首頁</a>':i===3?uiButton('重試','retry-share'):'')+'</div>';
  }
  render(0);select.addEventListener('change',()=>render(Number(select.value)));
  surface.addEventListener('click',e=>{if(e.target.closest('[data-action=retry-share]')){render(1);timer=setTimeout(()=>render(0),420);}});
}
function wireDrawer(stage){
  const base=stage.querySelector('.drawer-base'),menu=stage.querySelector('.drawer-menu'),panel=stage.querySelector('.drawer-panel'),shade=stage.querySelector('.drawer-shade'),search=panel.querySelector('input');
  let start=null;
  function set(open){
    panel.hidden=shade.hidden=!open;base.inert=open;stage.classList.toggle('is-open',open);
    menu.setAttribute('aria-expanded',String(open));
    if(open)panel.querySelector('button').focus({preventScroll:true});else menu.focus({preventScroll:true});
  }
  menu.addEventListener('click',()=>set(true));shade.addEventListener('click',()=>set(false));
  panel.addEventListener('click',e=>{if(e.target.closest('[data-close-drawer]')){set(false);return;}const b=e.target.closest('[data-jump]');if(!b)return;set(false);
    if(b.dataset.jump==='24'){document.querySelector(b.hasAttribute('data-join')?'a[data-add-member]':'a.settings-link').click();}
    else location.hash=b.dataset.jump;
  });
  search.addEventListener('input',()=>{panel.querySelector('.drawer-convo').hidden=!'本週會議摘要'.includes(search.value.trim());});
  panel.addEventListener('keydown',e=>{
    if(e.key==='Escape'){e.preventDefault();set(false);}
    if(e.key==='Tab'){const controls=[...panel.querySelectorAll('button,input')].filter(el=>!el.hidden);
      if(e.shiftKey&&document.activeElement===controls[0]){e.preventDefault();controls.at(-1).focus();}
      else if(!e.shiftKey&&document.activeElement===controls.at(-1)){e.preventDefault();controls[0].focus();}
    }
  });
  function begin(x,y,id){
    start=(!panel.hidden||x-stage.getBoundingClientRect().left<=32)?{x,y,id}:null;
  }
  function finish(x,y,id){
    if(!start||id!==start.id)return;
    const dx=x-start.x,dy=y-start.y;start=null;
    if(Math.abs(dx)<42||Math.abs(dx)<1.4*Math.abs(dy))return;
    if((dx>0&&panel.hidden)||(dx<0&&!panel.hidden))set(dx>0);
  }
  // Native inputs in a scrollable drawer may cancel their pointer stream mid-swipe.
  stage.addEventListener('touchstart',e=>{const t=e.touches[0];if(e.touches.length===1)begin(t.clientX,t.clientY,t.identifier);else start=null;},{passive:true});
  stage.addEventListener('touchend',e=>{const t=e.changedTouches[0];finish(t.clientX,t.clientY,t.identifier);},{passive:true});
  stage.addEventListener('touchcancel',()=>{start=null;},{passive:true});
  stage.addEventListener('pointerdown',e=>{if(e.pointerType!=='touch'&&e.button===0)begin(e.clientX,e.clientY,e.pointerId);});
  stage.addEventListener('pointerup',e=>{if(e.pointerType!=='touch')finish(e.clientX,e.clientY,e.pointerId);});
  stage.addEventListener('pointercancel',e=>{if(e.pointerType!=='touch')start=null;});
}
function wireCompletion(deck){
  wireModals(deck);deck.querySelectorAll('.flow-view').forEach(wireFlow);
  wireFiles(deck);wireBuild(deck);wireLogin(deck);wireSharePage(deck);
  const side=deck.querySelector('.side-example');
  side.insertAdjacentHTML('afterend','<div class="side-mobile-finish">'+drawerStage()+'</div>');
  deck.querySelectorAll('.drawer-stage:not(.drawer-frozen)').forEach(wireDrawer);
  const drawerState=deck.querySelector('[data-scene=drawer]');
  function markPending(pending){
    drawerState.value=pending?'0':'1';
    for(const stage of deck.querySelectorAll('.drawer-stage')){
      stage.querySelector('.drawer-menu').setAttribute('aria-label',pending?'開啟選單，還有 1 件事等你決定':'開啟選單');
      for(const dot of stage.querySelectorAll('.signal.warn,.drawer-convo .fc-sr')) dot.hidden=!pending;
    }
  }
  drawerState.addEventListener('change',()=>markPending(drawerState.value==='0'));
  deck.addEventListener('click',e=>{if(e.target.closest('[data-mail]'))markPending(false);},true);
}
