// A read-only view of the existing demo events. Nothing here seeds or settles a bet.
function createDesktopLedger(ledger) {
  const desktop = matchMedia('(min-width:1051px) and (min-height:541px)');
  const panel = ledger.querySelector('.desktop-panel');
  const tabs = [...panel.querySelectorAll('[role=tab]')];
  const summary = panel.querySelector('.session-summary');
  const scope = panel.querySelector('.scope');
  const list = panel.querySelector('.records');
  const totals = { rounds:0, wins:0, count:0, paid:0, stake:0 };
  const recent = [], rounds = [], top = [];
  const faces = [['🦊','#e67e22'],['🍀','#27ae60'],['🕶️','#34495e'],['🎲','#c0392b'],
    ['🚀','#2980b9'],['🦁','#d4a017'],['🦉','#8e44ad']];
  let tab = 'all', current = null;
  const money = n => n == null ? '—' : n.toFixed(2);
  function avatar(name) {
    const [icon,color] = faces[(NAMES.indexOf(name)+1)%faces.length];
    return '<i class="avatar" aria-hidden="true" style="background:'+color+'">'+icon+'</i>';
  }
  const rows = new WeakMap();
  function row(item, index) {
    if (!rows.has(item)) rows.set(item, createRow(item));
    const {el, rank} = rows.get(item);
    // The same bet can change position or appear in an unranked tab.
    const label = tab==='top' && desktop.matches ? '#'+(index+1) : '';
    if (rank.textContent!==label) rank.textContent=label;
    return el;
  }
  function createRow(item) {
    const {name,stake,x,paid} = item;
    const el = document.createElement('div');
    el.className = 'record' + (paid === 0 ? ' lost' : x ? ' won' : '');
    const player = document.createElement('div');
    player.className = 'who';
    player.innerHTML = '<span class="rank"></span>'+avatar(name)+'<span></span>';
    player.lastChild.textContent = name==='YOU' ? name : name.slice(0,2)+'***'+name.slice(-1);
    player.title = name==='YOU' ? 'Your demo bet' : 'Simulated player';
    el.append(player);
    for (const text of [money(stake),paid===0 ? 'TRAPPED' : x ? fmtX(x) : '—',money(paid)]) {
      const cell = document.createElement('span');
      cell.textContent = text;
      if(text==='TRAPPED') cell.className='trapped';
      else if(text.length>7) cell.style.fontSize='10px';
      el.append(cell);
    }
    return {el, rank:player.firstChild};
  }
  function render() {
    if(desktop.matches ? ledger.classList.contains('compact') : !ledger.classList.contains('expanded')) return;
    const personal = tab==='prev' ? rounds.flatMap(r=>r.entries) : [];
    const total = totals.paid;
    let data, empty;
    if(tab==='all'){
      const active = current ? current.entries : [];
      const settled = totals.count + active.filter(b=>b.paid!=null).length;
      const count = totals.count + active.length;
      const win = total + active.reduce((n,b)=>n+(b.paid??0),0);
      data = [...active,...recent];
      if(!summary.querySelector('.meter')){
        summary.innerHTML = '<div class="totals"><div class="faces"></div><div class="total-number"></div><span></span><span>Total win EUR</span><div class="meter"><i></i></div></div>';
      }
      const fields = summary.firstChild.children;
      fields[0].innerHTML = data.slice(0,3).map(b=>avatar(b.name)).join('');
      fields[1].textContent = money(win);
      fields[2].textContent = settled+'/'+count+' Bets';
      fields[4].title = 'Your settled bets / placed bets this session';
      fields[4].firstChild.style.width = (count ? 100*settled/count : 0)+'%';
      scope.textContent='Simulated feed · Totals for your session only';
      empty='No results yet.';
    }else if(tab==='prev'){
      data = personal;
      const net = total - totals.stake;
      const wins = totals.wins;
      summary.innerHTML = '<div class="totals"><span>'+totals.rounds+(totals.rounds===1?' round':' rounds')+' · '+wins+' won</span><div class="total-number">'+(net>=0?'+':'')+money(net)+'</div><span></span><span>Session P/L EUR</span></div>';
      scope.textContent=totals.rounds>100?'Latest 100 demo rounds · Session totals above':'Your completed demo rounds · Latest first';
      empty='No rounds yet. Your results will appear here.';
    }else{
      data = top;
      summary.innerHTML='<div class="headline">Biggest multipliers · This demo session</div>';
      scope.textContent='Includes simulated results · No daily ranking';
      empty='No winning results yet.';
    }
    const offset = list.scrollTop;
    list.replaceChildren(...data.map(row));
    if(!data.length){
      const message = document.createElement('p');
      message.className='empty';
      message.textContent=empty;
      list.append(message);
    }
    list.scrollTop=offset;
  }
  function select(next, open = true) {
    tab = next.dataset.view;
    for(const button of tabs){
      button.setAttribute('aria-selected',String(button===next));
      button.tabIndex = button===next ? 0 : -1;
    }
    list.setAttribute('aria-labelledby',next.id);
    if(open){
      const toggle = ledger.querySelector(desktop.matches ? '.rail' : '.grab');
      if(toggle.getAttribute('aria-expanded')==='false'){
        toggle.click();
        // Direct tab selection should not wait for the rail button's reveal delay.
        if(desktop.matches) ledger.classList.remove('resizing');
      }
      ledger.scrollTop=0;
    }
    list.scrollTop=0;
    render();
  }
  tabs.forEach((button,i)=>{
    button.onclick=()=>select(button);
    button.onkeydown=e=>{
      const keys={ArrowLeft:(i+2)%3,ArrowRight:(i+1)%3,Home:0,End:2};
      if(!Object.hasOwn(keys,e.key)) return;
      e.preventDefault();
      const next=tabs[keys[e.key]];
      next.focus();select(next);
    };
  });
  function remember(entries) {
    recent.unshift(...entries);
    recent.length=Math.min(100,recent.length);
    const winners=entries.filter(b=>b.x);
    if(winners.length){
      top.push(...winners);
      top.sort((a,b)=>b.x-a.x);
      top.length=Math.min(100,top.length);
    }
  }
  function snapshot(){
    return {entries:placedBets().map(b=>({name:'YOU',stake:stakeOf(b),
      x:b.tookAt ? mul(b.tookAt) : null,paid:b.live ? null : b.took}))};
  }
  function started(){current=snapshot();render()}
  function result(name,m,win){
    if(name==='YOU'){
      current=snapshot();
      if(!inRound){
        totals.rounds++;
        if(current.entries.some(b=>b.paid>0)) totals.wins++;
        for(const b of current.entries){
          totals.count++; totals.paid+=b.paid; totals.stake+=b.stake;
        }
        rounds.unshift(current);
        if(rounds.length>100) rounds.pop();
        remember(current.entries);
        current=null;
      }
    }else{
      // The existing simulated feed has no individual stakes or monetary winnings.
      remember([{name,x:win?m:null,stake:null,paid:win?null:0}]);
      if(tab==='prev'||list.scrollTop>0) return;
    }
    render();
  }
  // Avoid replacing the visible rows under a reader who has scrolled into history.
  list.addEventListener('scroll',()=>{
    if(list.scrollTop===0 && tab!=='prev') render();
  });
  desktop.addEventListener('change',render);
  select(tabs[0], false);
  return {started,result,render};
}
