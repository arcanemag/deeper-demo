const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(process.env.GAME_HTML || path.join(__dirname,'../index.html'),'utf8');
const ledger = fs.readFileSync(path.join(__dirname,'../desktop-ledger.js'),'utf8');
function section(start,end,source=html) {
  const a=source.indexOf(start), b=source.indexOf(end,a+1);
  assert.ok(a>=0 && b>a, start);
  return source.slice(a,b);
}
// Use the shipped state, input handlers, settlement, result templates and ledger.
// Only presentation, clock, and initialization outcomes are supplied by the fixture.
const code = [
  section('const RTP =','//============ HERO'),
  section('function showWin(', 'function toast('),
  section('const BETS=', '//============ VERIFY'),
  section("$('deeperBtn').onclick=", '// Draw the bet panels'),
  section('function stepBet(', 'const ledger ='),
  section("document.addEventListener('keydown',e=>{","// live feed:"),
  section('function remember(entries)', '// Avoid replacing',ledger),
].join('\n');

function game(level=1,turbo=true) {
  const elements={}, timers=[], noop=()=>{};
  const el=id=>elements[id]??=Object.assign(new EventTarget(),{
    classList:{add:noop,remove:noop,toggle:noop,contains:()=>false},
    firstChild:{},querySelector:()=>null,value:'37.50',innerHTML:''
  });
  const g={
    window:{},document:{getElementById:el,querySelectorAll:()=>[],
      addEventListener:(event,fn)=>{g.key=code=>fn({code,preventDefault:noop,repeat:true})}},
    LOADING:false,performance:{now:()=>g.time},time:0,
    setTimeout:(fn,ms)=>timers.push({fn,ms}),setInterval:fn=>{g.topup=fn},
    clearInterval:noop,wait:ms=>ms===420||ms===950?new Promise(fn=>timers.push({fn,ms})):Promise.resolve(),
    sfx:new Proxy({},{get:()=>noop}),HAS_AUDIO:()=>false,S3D:()=>false,
    Math:Object.assign(Object.create(Math),{random:()=>0.75}),
    setHero:noop,heroHome:noop,heroRunDeeper:noop,requestAnimationFrame:noop,setCap:noop,
    refreshBets:noop,setScene:noop,updateDanger:noop,hazardText:noop,
    refreshDepthBar:noop,tierScene:noop,floaty:noop,spawnCoins:noop,spawnCollapse:noop,
    newSeeds:async()=>{},drawCollapse:async()=>g.fall,fall:2,toast:m=>{g.error=m},
    render:noop,totals:{rounds:0,wins:0,count:0,paid:0,stake:0},rounds:[],recent:[],top:[],current:null,tab:'all',
    pushFeed:(...args)=>g.result(...args),el,timers,
    async drain(){
      while(timers.length){
        const {fn}=timers.shift();
        fn();
        await new Promise(resolve=>setImmediate(resolve));
      }
    },
    async start(){await g.enterVault();g.time+=451},
    state:()=>vm.runInContext('({balance,busy,inRound,ending,pos,nonce,bets,stake:roundStake(),level:VAULTS[vaultIdx]})',g),
    run:src=>vm.runInContext(src,g)
  };
  vm.createContext(g);
  g.run(code);
  g.desktopLedger={started:g.started};
  g.run('vaultIdx='+level+';turbo='+turbo);
  return g;
}
function near(actual,expected){assert.ok(Math.abs(actual-expected)<1e-8,actual+' != '+expected)}
function money(v){return '€'+v.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})}

for(const desktop of [true,false]) test(`${desktop?'desktop':'mobile'} Top renumbers cached rows and clears ranks in other views`,()=>{
  const g=game();
  g.desktop={matches:desktop};
  g.tab='top';
  g.createRow=item=>{
    const rank={textContent:''};
    return {el:{item,rank},rank};
  };
  g.run(section('const rows = new WeakMap();','function createRow(',ledger));
  const a={x:7.56,paid:7561.73}, b={x:7.56,paid:75.62}, higher={x:8.19,paid:null};
  g.remember([a,b]);
  const [first,second]=g.top.map(g.row);
  assert.equal(first.rank.textContent,'#1');
  g.remember([higher]);
  const ranked=g.top.map(g.row);
  assert.deepEqual(ranked.map(r=>r.item),[higher,a,b]);
  assert.equal(ranked[1],first);
  assert.equal(ranked[2],second);
  assert.deepEqual(ranked.map(r=>r.rank.textContent),['#1','#2','#3']);
  for(const tab of ['all','prev']){
    g.tab=tab;
    assert.equal(g.row(a,0).rank.textContent,'');
    g.tab='top';
    assert.equal(g.row(a,1).rank.textContent,'#2');
  }
  g.desktop.matches=!desktop;
  assert.equal(g.row(a,1).rank.textContent,'#2');
});

const maxBalances=['€199,513.91','€197,370.88','€192,148.76','€196,484.72'];
for(const [level,rooms] of [226,72,41,18].entries()){
  for(const turbo of [false,true]){
    test('001 max room '+rooms+' turbo='+turbo,async()=>{
      for(const mode of ['single','dual','prior']){
        for(const extra of [false,true]){
          const g=game(level,turbo);
          if(mode!=='single'){g.el('addBet').onclick();g.setStake(1,20)}
          g.fall=rooms+1;
          await g.start();
          const {N,p}=g.state().level;
          assert.equal(N,rooms);
          if(mode==='prior'){await g.goDeeper();await g.doEscape(false,1)}
          g.run('pos='+ (N-1));
          const move=g.goDeeper();
          await new Promise(resolve=>setImmediate(resolve));
          assert.equal(g.state().pos,N);
          assert.ok(g.el('take0').disabled && g.el('take1').disabled);
          const beforeTimers=g.state().balance;
          if(extra){
            await g.goDeeper();
            g.el('deeperBtn').onclick();g.key('Space');g.key('Enter');
            g.el('take0').onclick();await g.doEscape(false,1);
          }
          const delayed=g.timers.filter(t=>t.ms===420);
          await g.drain();await move;
          const final=g.state();
          const paid=10*.98/p**N;
          const expected=100000-10+paid+(mode==='single'?0:20*.98/p**(mode==='prior'?1:N)-20);
          near(final.balance,expected);
          if(extra) near(beforeTimers,expected);
          assert.equal(g.el('bal').textContent,money(expected));
          if(mode==='single')assert.equal(money(expected),maxBalances[level]);
          assert.equal(final.pos,N);assert.equal(final.inRound,false);
          assert.match(g.el('scrim').innerHTML,/MAX WIN!/);
          assert.equal(g.rounds.length,1);
          if(extra) assert.equal(g.el('plaqueAmt').textContent,money((mode==='dual'?30:10)*(.98/p**N)));
          const rows=g.rounds[0].entries;
          assert.equal(rows.length,mode==='single'?1:2);
          near(rows[0].paid,paid);
          if(rows[1])near(rows[1].paid,mode==='prior'?20*.98/p:2*paid);
          g.closeOverlay();await g.start();await g.goDeeper();
          const next=g.state().balance;
          if(extra) for(const t of delayed)t.fn();
          await g.drain();assert.equal(g.state().inRound,true);
          near(g.state().balance,next);assert.equal(g.rounds.length,1);
        }
      }
    });
  }
}
test('both stake fields reject invalid edits and mixed pastes without submitting a different amount',()=>{
  const g=game();
  g.el('addBet').onclick();
  for(const i of [0,1]){
    const field=Object.assign(g.el('betIn'),{
      value:'12.50',selectionStart:0,selectionEnd:5,validity:{},
      setCustomValidity(message){this.validity.customError=!!message},
      setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end}
    });
    g.openBetPicker(i);
    for(const data of ['a','ж','ა','!@#','-25','+5','1e2','2 3','1.2.3','12,50','€10','2\n5']){
      let prevented=false;
      const preventDefault=()=>{prevented=true};
      field.onbeforeinput({data,preventDefault});
      assert.ok(prevented,data);
      prevented=false;
      field.onpaste({clipboardData:{getData:()=>data},preventDefault});
      assert.ok(prevented,data);
      assert.equal(field.value,'12.50');
      assert.match(g.el('betErr').textContent,/digits/);
      g.typeBet(i);g.typeBet(i,2);g.typeBet(i,0.5);
      assert.equal(g.run('stakeOf(bets['+i+'])'),10);
    }
    field.selectionStart=field.selectionEnd=2;
    let blocked=false;
    field.onbeforeinput({data:'.',preventDefault(){blocked=true}});
    assert.ok(blocked,'a second decimal point must not be inserted');
    field.value='12abc.50';field.oninput({});
    assert.equal(field.value,'12.50');
    assert.deepEqual([field.selectionStart,field.selectionEnd],[2,2]);
    field.selectionEnd=5;
    field.onbeforeinput({data:'.75',preventDefault:()=>assert.fail('valid replacement blocked')});
    field.value='12.75';field.oninput({});
    assert.equal(g.el('betErr').textContent,'');
    g.typeBet(i);
    assert.equal(g.run('stakeOf(bets['+i+'])'),12.75);
  }
});

test('stake entry rejects out-of-range and over-precision amounts before rounding',()=>{
  const g=game();
  g.el('addBet').onclick();
  for(const i of [0,1]){
    for(const raw of ['0.99','0.9999','1000.00001','1000.1','23.00001','1.000','2.345','1e2','2abc','-1','']){
      g.el('betIn').value=raw;
      g.el('betErr').textContent='';
      g.typeBet(i);
      assert.ok(g.el('betErr').textContent,raw);
      assert.equal(g.state().stake,20,raw);
    }
  }
  for(const raw of ['1','1.00','1.01','2.5','37.50','999.99','1000.00']){
    g.el('betIn').value=raw;
    g.el('betErr').textContent='';
    g.typeBet(0);
    assert.equal(g.el('betErr').textContent,'');
    assert.equal(g.run('stakeOf(bets[0])'),Number(raw));
  }
});

test('both stake fields show whole euros without decimals and keep two digits for cents',()=>{
  const g=game();
  g.el('addBet').onclick();
  g.drawLevels=()=>{};
  g.run(section('function refreshBets(){','function refreshBet(){'));
  for(const i of [0,1]){
    g.pickBet(i,g.run('BETS.indexOf(100)'));
    const field=g.el('betVal'+i);
    assert.equal(field.textContent,'€100');
    for(const [raw,label] of [['19','€19'],['19.00','€19'],['19.5','€19.50'],['19.05','€19.05'],['100.00','€100']]){
      g.el('betIn').value=raw;
      g.typeBet(i);
      assert.equal(field.textContent,label);
      assert.equal(g.run('stakeOf(bets['+i+'])'),Number(raw));
    }
  }
});

test('stake adjustments use cents, respect limits and keep each slot independent',async()=>{
  const g=game();
  g.el('addBet').onclick();
  g.drawLevels=()=>{};
  g.run(section('function refreshBets(){','function refreshBet(){'));
  for(const i of [0,1]){
    const other=g.run('stakeOf(bets['+(1-i)+'])');
    for(const [amount,factor,expected,label] of [
      [2,2,4,'€4'],[3,2,6,'€6'],[5,0.5,2.50,'€2.50'],[2.01,0.5,1.01,'€1.01'],[4.35,0.5,2.18,'€2.18'],
      [2.49,2,4.98,'€4.98'],[1,0.5,1,'€1'],[1.99,0.5,1,'€1'],[500.01,2,1000,'€1000'],[1000,2,1000,'€1000']
    ]){
      g.setStake(i,amount);
      g.el('betIn').value='';
      g.typeBet(i,factor);
      assert.equal(g.run('stakeOf(bets['+i+'])'),expected);
      assert.equal(g.state().stake,expected+other);
      assert.equal(g.el('betVal'+i).textContent,label);
    }
  }
  g.el('betIn').value='2.001';g.typeBet(0,2);
  assert.ok(g.el('betErr').textContent);
  assert.equal(g.state().stake,2000);
  g.el('betIn').value='3';g.typeBet(0,2);
  g.el('betIn').value='5';g.typeBet(1,0.5);
  assert.equal(g.el('plaqueAmt').textContent,'€8.50');
  await g.start();
  assert.equal(g.state().balance,99991.50);
  await g.goDeeper();await g.doEscape(false,0);await g.doEscape(false,1);
  near(g.state().balance,99991.50+8.50*.98/.88);
});

test('removing bet 1 keeps bet 2 as the one remaining bet; it is refused with a single bet or mid-round',async()=>{
  const g=game();
  g.el('delBet0').onclick();
  assert.equal(g.state().bets[0].on,true);near(g.state().stake,10);           // nothing to remove with one bet
  g.el('addBet').onclick();g.setStake(0,999.99);g.setStake(1,500);
  g.el('delBet0').onclick();
  assert.equal(g.state().bets[1].on,false);near(g.state().stake,500);         // bet 2's amount moved into bet 1
  g.el('addBet').onclick();g.setStake(0,25);g.setStake(1,40);
  await g.enterVault();
  g.el('delBet0').onclick();
  assert.equal(g.state().bets[1].on,true);                                    // locked while the round runs
});

function mutate(g){
  g.stepBet(0,1);g.pickBet(0,8);g.typeBet(0);g.chipBet(0,500);
  g.setStake(0,1);g.el('delBet').onclick();g.el('addBet').onclick();
}
for(const direction of [1,-1])test('002 pending step '+direction,async()=>{
  const g=game();
  let resume;
  g.newSeeds=()=>new Promise(r=>resume=r);
  const start=g.start();
  assert.equal(g.state().busy,true);assert.equal(g.state().inRound,false);
  g.stepBet(0,direction);await g.enterVault();
  resume();await start;await g.goDeeper();await g.doEscape(false);
  near(g.state().balance,99990+10*.98/.88);
  assert.equal(g.el('bal').textContent,'€100,001.14');
  assert.equal(g.state().nonce,1);
});
test('Cash Out stays disabled on both bets until the first room clears',async()=>{
  const g=game();
  g.el('addBet').onclick();
  g.run(section('function refreshBets(){','function refreshBet(){'));
  await g.start();
  const buttons=[g.el('take0'),g.el('take1')];
  assert.deepEqual(buttons.map(b=>b.disabled),[true,true]);
  const balance=g.state().balance;
  for(const button of buttons){button.onclick();button.onclick();}
  assert.equal(g.state().balance,balance);
  assert.equal(g.state().pos,0);
  await g.goDeeper();
  assert.equal(g.state().pos,1);
  assert.deepEqual(buttons.map(b=>b.disabled),[false,false]);
});

test('disabled Cash Out consumes both taps without intercepting stake edits, pinch or enabled taps',async()=>{
  const g=game();
  g.el('addBet').onclick();
  g.drawLevels=()=>{};
  g.run(section('function refreshBets(){','function refreshBet(){'));
  const slots=[g.el('bet0'),g.el('bet1')];
  for(const slot of slots){
    const classes=new Set();
    slot.classList.toggle=(name,on)=>on?classes.add(name):classes.delete(name);
    slot.classList.contains=name=>classes.has(name);
  }
  const tap=(slot,remaining=0,ended=1)=>{
    const e=new Event('touchend',{cancelable:true});
    e.touches=Array(remaining);
    e.changedTouches=Array(ended);
    slot.dispatchEvent(e);
    return e.defaultPrevented;
  };
  g.refreshBets();
  for(const slot of slots)assert.equal(tap(slot),false);
  await g.start();
  const balance=g.state().balance;
  for(const slot of slots){
    assert.equal(tap(slot),true);
    assert.equal(tap(slot),true);
    assert.equal(tap(slot,1),false);
    assert.equal(tap(slot,0,2),false);
  }
  assert.equal(g.state().balance,balance);
  assert.equal(g.state().pos,0);
  await g.goDeeper();
  for(const slot of slots)assert.equal(tap(slot),false);
  await g.doEscape(false,0);
  for(const slot of slots)assert.equal(tap(slot),false);
});

test('Cash Out follows live slots through movement, partial payout, settlement and collapse',async()=>{
  for(const level of [0,1,2,3]) for(const first of [0,1]){
    const g=game(level,false);
    g.el('addBet').onclick();
    g.drawLevels=()=>{};
    g.run(section('function refreshBets(){','function refreshBet(){'));
    const enabled=()=>[0,1].filter(i=>!g.el('take'+i).disabled);
    for(const collapse of [false,true]){
      g.fall=collapse?2:3;
      await g.start();
      assert.deepEqual(enabled(),[]);
      await g.goDeeper();
      assert.deepEqual(enabled(),[0,1]);
      await g.doEscape(false,first);
      assert.deepEqual(enabled(),[1-first]);
      const balance=g.state().balance;
      const move=g.goDeeper();
      assert.ok(g.state().busy);
      assert.deepEqual(enabled(),[]);
      g.el('take'+(1-first)).onclick();
      assert.equal(g.state().balance,balance);
      await move;
      if(!collapse){
        assert.deepEqual(enabled(),[1-first]);
        await g.doEscape(false,1-first);
      }
      assert.ok(g.state().ending);
      assert.deepEqual(enabled(),[]);
      await g.drain();
      g.closeOverlay();
      assert.deepEqual(enabled(),[]);
    }
  }
});

test('002 dual stakes stay locked through draw, play, partial cash-out and collapse',async()=>{
  const g=game();g.el('addBet').onclick();g.setStake(1,20.25);
  let resume;g.drawCollapse=()=>new Promise(r=>resume=r);
  const start=g.start();await new Promise(resolve=>setImmediate(resolve));mutate(g);resume(2);await start;
  near(g.state().balance,99969.75);mutate(g);
  await g.goDeeper();g.el('take0').onclick();g.el('take0').onclick();
  await g.goDeeper();mutate(g);await g.drain();
  near(g.state().balance,99969.75+10*.98/.88);
  assert.equal(g.rounds.length,1);
  const [a,b]=g.rounds[0].entries;
  near(a.stake,10);near(a.paid,10*.98/.88);near(b.stake,20.25);near(b.paid,0);
  assert.match(g.el('scrim').innerHTML,/− €20.25/);
  g.closeOverlay();g.stepBet(0,1);g.el('delBet').onclick();near(g.state().stake,15);
});
for(const [stakes,slot,room,fall,result] of [
  [[1000,10],0,1,4,'NET PROFIT +€623.33'],
  [[10,1000],1,1,3,'NET PROFIT +€623.33'],
  [[10,10],1,1,2,'NET LOSS −€3.67'],
  [[30,19],0,1,3,'BREAK EVEN €0.00'],
  [[8.10,5.13],0,1,2,'BREAK EVEN €0.00'],
  [[1000,633.33],0,1,2,'NET PROFIT <€0.01'],
  [[20,12.67],0,1,2,'NET LOSS <€0.01'],
  [[10,10],0,2,4,'NET PROFIT +€7.22'],
]){
  test('mixed collapse, Bet '+(slot+1)+' exits in room '+room+' / '+fall+' — '+result,async()=>{
    const g=game(3);
    g.el('addBet').onclick();stakes.forEach((stake,i)=>g.setStake(i,stake));g.fall=fall;
    await g.start();
    for(let i=1;i<=fall;i++){
      await g.goDeeper();
      if(i===room)g.el('take'+slot).onclick();
    }
    await g.drain();
    const multiplier=.98/.6**room, paid=stakes[slot]*multiplier, total=stakes[0]+stakes[1];
    const text=g.el('scrim').innerHTML.replace(/<[^>]*>/g,' ').replace(/&lt;/g,'<').replace(/\s+/g,' ').trim();
    assert.ok(text.startsWith('ROUND COMPLETED '+result),text);
    assert.ok(text.includes('Total bet '+money(total)+' Total payout '+money(paid)),text);
    assert.ok(text.includes('Bet '+(slot+1)+' Cashed out at '+multiplier.toFixed(2)+'x '+money(paid)),text);
    assert.ok(text.includes('Bet '+(2-slot)+' Trapped − '+money(stakes[1-slot])),text);
    assert.ok(text.indexOf('Bet 1')<text.indexOf('Bet 2'));
    assert.ok(text.includes('The vault collapsed in room '+fall));
    assert.doesNotMatch(text,/YOU LOST|other bet had already/);
    near(g.state().balance,100000-total+paid);
    assert.equal(g.totals.rounds,1);near(g.totals.stake,total);near(g.totals.paid,paid);
    assert.equal(g.run('lastReveal.collapseAt'),fall);
  });
}
test('collapse without a cash-out keeps the original loss for all accepted stakes',async()=>{
  for(const dual of [false,true]){
    const g=game();
    if(dual){g.el('addBet').onclick();g.setStake(1,20)}
    g.fall=1;await g.start();await g.goDeeper();await g.drain();
    const html=g.el('scrim').innerHTML;
    assert.match(html,/THE VAULT FELL DOWN/);assert.match(html,/YOU LOST/);
    assert.ok(html.includes('− '+money(dual?30:10)));
    assert.doesNotMatch(html,/ROUND COMPLETED/);
  }
});
for(const failure of ['newSeeds','drawCollapse']){
  test('003 retry after '+failure,async()=>{
    for(const opening of [100000,30]){
      const g=game();
      if(opening===30){g.el('addBet').onclick();g.setStake(1,20)}
      else g.stepBet(0,1);
      g.run('balance='+opening);
      const original=g[failure];
      g[failure]=async()=>{g.topup();throw Error('fixture')};
      for(let i=0;i<2;i++){
        await Promise.all([g.enterVault(),g.enterVault()]);
        const s=g.state();near(s.balance,opening);
        assert.ok(!s.busy&&!s.inRound&&!s.ending&&!s.bets.some(b=>b.live));
        assert.ok(g.error);assert.equal(g.rounds.length,0);
      }
      g[failure]=original;g.fall=1;await g.start();g.topup();
      near(g.state().balance,opening-g.state().stake);
      await g.goDeeper();await g.drain();assert.equal(g.rounds.length,1);
      g.closeOverlay();g.topup();g.topup();
      near(g.state().balance,opening===30?100000:99985);
    }
  });
}
test('ordinary win, repeated settlement and next round loss',async()=>{
  const g=game();g.fall=4;await g.start();g.key('Space');g.key('Enter');
  await g.doEscape(false);await g.drain();
  near(g.state().balance,99990+10*.98/.88);
  assert.match(g.el('scrim').innerHTML,/YOU ESCAPED/);
  g.closeOverlay();g.fall=1;await g.start();await g.goDeeper();await g.drain();
  near(g.state().balance,99980+10*.98/.88);assert.equal(g.rounds.length,2);
  assert.match(g.el('scrim').innerHTML,/YOU LOST/);
});
test('001 late maximum callback cannot pay the next round',async()=>{
  const g=game(3);
  g.fall=19;await g.start();g.run('pos=17');
  const move=g.goDeeper();
  const delayed=g.timers.find(t=>t.ms===420);
  assert.ok(delayed);
  g.el('take0').onclick();
  await g.drain();await move;
  g.closeOverlay();await g.start();await g.goDeeper();
  const opening=g.state().balance;
  delayed.fn();await g.drain();
  assert.ok(g.state().inRound);near(g.state().balance,opening);
  assert.equal(g.rounds.length,1);
});
test('002 accepted slots survive selection drift, including ledger and summary',async()=>{
  const g=game();
  g.el('addBet').onclick();g.setStake(1,20);g.fall=4;
  await g.start();
  // Simulate a future UI writer bypassing the input guards.
  g.run('bets[0].idx=5;bets[1].on=false;bets[1].custom=99');
  await g.goDeeper();await g.doEscape(false,1);await g.doEscape(false,1);
  await g.goDeeper();await g.doEscape(false);
  near(g.state().balance,99970+20*.98/.88+10*.98/.88**2);
  assert.match(g.el('scrim').innerHTML,/€30.00 bets/);
  const [a,b]=g.rounds[0].entries;
  near(a.stake,10);near(b.stake,20);near(a.paid,10*.98/.88**2);near(b.paid,20*.98/.88);
});
test('003 exact balance remains intact throughout pending initialization',async()=>{
  const g=game();g.run('balance=10');
  let reject;
  g.newSeeds=()=>new Promise((_,fail)=>reject=fail);
  const attempt=g.enterVault();
  g.topup();g.topup();
  const pending=g.state().balance;
  reject(Error('offline'));reject(Error('duplicate'));
  await attempt;
  near(pending,10);near(g.state().balance,10);assert.ok(!g.state().busy);
  g.newSeeds=async()=>{};await g.start();near(g.state().balance,0);
  await g.goDeeper();await g.doEscape(false);near(g.state().balance,10*.98/.88);
});
test('003 failure after commitment never refunds the accepted debit',async()=>{
  const g=game();
  g.setScene=()=>{throw Error('presentation')};
  await assert.rejects(g.enterVault(),/presentation/);
  near(g.state().balance,99990);assert.ok(g.state().inRound&&!g.state().busy);
  await g.enterVault();near(g.state().balance,99990);
});
test('002 every editing path is locked until the result is dismissed',async()=>{
  const g=game();
  let resume;
  g.newSeeds=()=>new Promise(r=>resume=r);
  const pending=g.start();
  function checkLocks(){
    const snapshot=()=>g.state().bets.map(b=>[b.on,b.idx,b.custom,b.lastChip]);
    const before=snapshot();
    for(const action of [()=>g.stepBet(0,-1),()=>g.pickBet(0,2),()=>g.chipBet(0,500),
      ()=>g.openBetPicker(0),()=>g.typeBet(0),()=>g.typeBet(0,2),()=>g.typeBet(0,0.5),
      ()=>g.setStake(0,37.50),g.el('addBet').onclick]){
      action();assert.deepEqual(snapshot(),before);
    }
    assert.equal(g.el('mcard').innerHTML,'');
  }
  checkLocks();resume();await pending;checkLocks();
  await g.goDeeper();await g.doEscape(false);checkLocks();
  g.closeOverlay();g.typeBet(0);near(g.state().stake,37.50);
  g.el('addBet').onclick();near(g.state().stake,75);
});
test('001 credit precedes both the 420 ms pause and 3D cheer',async()=>{
  const g=game(3,false);
  g.S3D=()=>true;
  g.SCENE3D={run:async()=>{},cheer:()=>{}};
  g.fall=19;await g.start();g.run('pos=17');
  const advancing=g.goDeeper();
  await new Promise(resolve=>setImmediate(resolve));
  const expected=99990+10*.98/.60**18;
  near(g.state().balance,expected);
  assert.equal(g.el('scrim').innerHTML,'');
  g.timers.find(t=>t.ms===420).fn();
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(g.timers.some(t=>t.ms===950));
  near(g.state().balance,expected);
  assert.equal(g.rounds.length,1);
  await g.drain();await advancing;
  assert.match(g.el('scrim').innerHTML,/MAX WIN!/);
  near(g.state().balance,expected);
});

test('1000 consecutive controlled settlements retain full totals and bounded history',async()=>{
  const g=game();
  let expected=100000, wins=0;
  for(let i=0;i<1000;i++){
    g.fall=i%3===0?1:4;
    await g.start();
    await g.goDeeper();
    expected-=10;
    if(g.fall>1){
      await g.doEscape(false);
      expected+=10*.98/.88;
      wins++;
    }
    await g.drain();
    near(g.state().balance,expected);
    assert.equal(g.state().inRound,false);
    assert.equal(g.totals.rounds,i+1);
    assert.equal(g.rounds.length,Math.min(i+1,100));
    g.closeOverlay();
  }
  assert.equal(g.totals.wins,wins);
  assert.equal(g.totals.count,1000);
  near(g.totals.paid,wins*10*.98/.88);
  near(g.totals.stake,10000);
});

function seedGame(){
  const g=game();
  g.run(section('function openVerify()', 'function openHelp()'));
  g.save=value=>{g.el('csIn').value=value;g.saveSeed()};
  g.run("clientSeed='original'");
  return g;
}

test('client seed stays fixed through initialization, each draw and verification',async()=>{
  const g=seedGame(), messages=[];
  g.run(section('async function drawCollapse()', '//============ LIVING SCENE'));
  let resume;
  g.newSeeds=()=>new Promise(ok=>resume=ok);
  g.hmac=async (_,message)=>{
    messages.push(message);
    if(messages.length===1)g.save('during-draw');
    return message.endsWith(':1')?'00000000':'ffffffff';
  };
  const starting=g.start();
  g.save('during-init');
  resume();await starting;
  assert.deepEqual(messages,['original:1:1','original:1:2']);
  g.save('next');await g.goDeeper();await g.doEscape(false);
  g.openVerify();
  assert.equal(g.el('revealedClient').textContent,'original');
  assert.equal(g.el('csIn').value,'next');
  g.closeOverlay();
  g.newSeeds=async()=>{};
  await g.start();
  assert.deepEqual(messages.slice(2),['next:2:1','next:2:2']);
  await g.goDeeper();await g.goDeeper();await g.drain();
  assert.equal(g.run('lastReveal.clientSeed'),'next');
});

test('partial cash-out and loss reveal the same seed even after edits',async()=>{
  const g=seedGame();
  g.el('addBet').onclick();
  g.save('first');
  await g.start();await g.goDeeper();await g.doEscape(false,1);
  g.save('second');g.save('   ');
  await g.goDeeper();await g.drain();
  g.openVerify();
  assert.equal(g.el('revealedClient').textContent,'first');
  assert.equal(g.el('csIn').value,'second');
  g.closeOverlay();await g.start();
  assert.equal(g.run('clientSeed'),'second');
});

test('failed initialization keeps the saved seed for retry without charging',async()=>{
  const g=seedGame();
  g.newSeeds=async()=>{g.save('retry');throw Error('fixture')};
  await g.start();assert.equal(g.state().balance,100000);
  g.newSeeds=async()=>{};await g.start();
  assert.equal(g.run('clientSeed'),'retry');
  assert.equal(g.state().balance,99990);
});

test('the shared quick amounts follow the highlighted row even when the picker is dismissed',()=>{
  const g=game(), focus=[], chip={dataset:{q:'50'},setAttribute(){}};
  g.drawLevels=()=>{};
  g.document.querySelectorAll=selector=>selector==='#chips button'?[chip]:[];
  for(const i of [0,1])g.el('bet'+i).classList.toggle=(name,on)=>{if(name==='focus')focus[i]=on};
  g.run(section('function refreshBets(){','function refreshBet(){'));
  g.run(section("document.querySelectorAll('#chips button')","document.querySelectorAll('.bv[data-pick]')"));
  g.el('addBet').onclick();
  assert.deepEqual(focus,[false,true]);
  chip.onclick();chip.onclick();
  assert.equal(g.el('betVal1').textContent,'€100');
  g.openBetPicker(0);
  assert.deepEqual(focus,[true,false]);
  chip.onclick();
  assert.equal(g.el('betVal0').textContent,'€50');
  assert.equal(g.el('betVal1').textContent,'€100');
  assert.equal(g.el('deeperSub').textContent,'€150.00');
  g.el('delBet').onclick();g.el('addBet').onclick();
  chip.onclick();
  assert.equal(g.el('betVal1').textContent,'€50');
  assert.equal(g.el('deeperSub').textContent,'€100.00');
  assert.equal(g.state().balance,100000);
});
