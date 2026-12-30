import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { Group } from '../vendor/three/three.module.min.js';
import { VaultLoader } from '../vault-loader.js';

const scene = readFileSync(new URL('../scene3d.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
test('3D module preload and entry point request the same version once', () => {
  const entry = html.match(/<script[^>]*id="vaultModule"[^>]*src="([^"]+)"/);
  assert.ok(entry);
  const preloads = [...html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="(scene3d\.js[^"]*)"/g)];
  assert.deepEqual(preloads.map(m => m[1]), [entry[1]]);
});

function section(start, end) {
  const from = scene.indexOf(start), to = scene.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return scene.slice(from, to);
}

// Run the actual loader UI with controllable frame, boot and image readiness.
function loadingScreen(t) {
  t.mock.timers.enable({apis:['setTimeout']});
  const elements = {}, frames = [], images = [], events = [];
  const el = id => elements[id] ??= Object.assign(new EventTarget(), {
    hidden:true, disabled:true, inert:true, style:{}, dataset:{},
    classList:{add(){},remove(){},toggle(){}}, setAttribute(){}, removeAttribute(){},
    focus(){}, remove(){}
  });
  const document = new EventTarget();
  for(const name of ['scene3d-retry','scene3d-cancel'])
    document.addEventListener(name,()=>events.push(name));
  const ctx = vm.createContext({
    document, Event, $:el, setTimeout, clearTimeout, requestAnimationFrame:f=>frames.push(f),
    Image:class {constructor(){images.push(this)}}, SCENES:{entrance:'art/scene-1-entrance.png'},
    GLS:{ok:false}, initSceneGL(){}, glResize(){}, curScene:'', setScene(){}, sfx:{card(){}},
    location:{reload:()=>events.push('reload')}
  });
  vm.runInContext(html.slice(html.indexOf('let LOADING='),html.indexOf('//============ INPUT')),ctx);
  const fire = name=>document.dispatchEvent(new Event('scene3d-'+name));
  const progress = (stalled,canSwitch=stalled)=>{
    const e = new Event('scene3d-progress');
    e.detail={stage:'Downloading vault',value:.4,unknown:true,stalled,canSwitch};
    document.dispatchEvent(e);
  };
  return {el, events, images, fire, progress, flush:()=>frames.splice(0).forEach(fn=>fn()),
    boot:ctx.ldGameDone, failBoot:ctx.ldBootFailed};
}

test('slow downloads never enable 2D, and late clicks cannot cancel a ready vault',t=>{
  const {el,events,boot,progress,flush,fire}=loadingScreen(t);
  boot();
  for(let i=0;i<5;i++){
    progress(false);flush();t.mock.timers.tick(10000);
    assert.ok(el('ldOptions').hidden && el('ld2d').disabled);
    el('ld2d').onclick();el('ldEnter').onclick();
    assert.ok(el('frame').inert);
  }
  t.mock.timers.tick(30000);
  assert.ok(!el('ldRetry').hidden && el('ld2d').hidden && el('ld2d').disabled);
  progress(false);flush();
  assert.ok(el('ldOptions').hidden);
  progress(true);fire('ready');flush();
  el('ld2d').onclick();fire('failed');
  assert.deepEqual(events,[]);
  assert.equal(el('ldEnter').hidden,false);
  el('ldEnter').onclick();
  assert.equal(el('frame').inert,false);
});

test('one failed file does not unlock 2D during other transfers or entrance loading',t=>{
  const {el,events,images,boot,progress,flush}=loadingScreen(t);
  boot();
  progress(true,false);flush();
  assert.ok(!el('ldRetry').hidden && el('ld2d').hidden && el('ld2d').disabled);
  el('ld2d').onclick();
  assert.equal(images.length,0);
  progress(true);flush();
  assert.equal(images[0].src,'art/scene-1-entrance.png');
  el('ld2d').onclick();el('ldEnter').onclick();
  assert.ok(el('ld2d').disabled && el('frame').inert);
  images[0].onload();
  assert.ok(!el('ld2d').disabled && !el('ld2d').hidden);
  progress(true,false); // The event arrived but the next UI frame hasn't run yet.
  el('ld2d').onclick();flush();
  assert.ok(el('ld2d').disabled && el('frame').inert);
  assert.deepEqual(events,[]);
});

test('retry revokes the stalled 2D choice immediately, including queued progress',t=>{
  const {el,events,images,boot,progress,flush,fire}=loadingScreen(t);
  boot();
  for(let i=0;i<2;i++){
    progress(true);flush();
    images[i].onload();
    assert.equal(el('ld2d').disabled,false);
    progress(true);
    el('ldRetry').onclick();flush();el('ld2d').onclick();
    assert.ok(el('ldOptions').hidden && el('ld2d').disabled);
  }
  fire('ready');
  assert.deepEqual(events,['scene3d-retry','scene3d-retry']);
  assert.equal(el('ldMsg').textContent,'3D ready · 100%');
});

test('a late entrance response cannot expose 2D after retry or 3D success',t=>{
  const {el,events,images,boot,progress,flush,fire}=loadingScreen(t);
  boot();
  progress(true);flush();
  el('ldRetry').onclick();
  progress(true);flush();
  images[0].onload();el('ld2d').onclick();
  assert.ok(el('ld2d').disabled && !el('ldRetry').hidden);
  fire('ready');
  images[1].onerror();el('ld2d').onclick();
  assert.equal(el('ldMsg').textContent,'3D ready · 100%');
  assert.ok(el('ld2d').disabled && el('ldOptions').hidden);
  assert.deepEqual(events,['scene3d-retry']);
});

test('an outstanding automatic 2D load cannot bypass failed game initialization',t=>{
  const {el,images,failBoot,fire}=loadingScreen(t);
  fire('failed');
  failBoot();
  images[0].onload();
  el('ld2d').onclick();el('ldEnter').onclick();
  assert.ok(el('ld2d').disabled && el('ldEnter').hidden && el('frame').inert);
  assert.equal(el('ldMsg').textContent,'Game initialization failed');
});

test('manual recovery waits for boot and the 2D entrance, ignoring late 3D completion',t=>{
  const {el,events,images,boot,progress,flush,fire}=loadingScreen(t);
  progress(true);flush();el('ld2d').onclick();
  assert.ok(el('ld2d').disabled);
  assert.deepEqual(events,[]);
  boot();
  assert.equal(el('ld2d').disabled,true);
  assert.equal(images[0].src,'art/scene-1-entrance.png');
  images[0].onerror();
  assert.equal(el('ld2d').textContent,'Retry 2D');
  assert.equal(el('ld2d').disabled,false);
  el('ld2d').onclick();
  assert.ok(el('ld2d').disabled && el('ldEnter').hidden);
  images[1].onload();
  assert.deepEqual(events,[]);
  assert.equal(el('ldMsg').textContent,'Download interrupted');
  assert.ok(!el('ld2d').disabled && !el('ldRetry').hidden && el('ldEnter').hidden);
  el('ld2d').onclick();el('ld2d').onclick();
  fire('ready');progress(true);flush();
  assert.deepEqual(events,['scene3d-cancel']);
  assert.ok(el('ldOptions').hidden && el('frame').inert);
  assert.equal(el('ldMsg').textContent,'2D ready · 100%');
  assert.equal(el('ldEnter').hidden,false);
});

test('unsupported WebGL can load 2D first but cannot open the game before boot',t=>{
  const {el,images,boot,fire}=loadingScreen(t);
  fire('failed');images[0].onload();
  el('ldEnter').onclick();
  assert.ok(el('ldEnter').hidden && el('frame').inert);
  boot();
  assert.equal(el('ldEnter').hidden,false);
});

test('late progress cannot unlock either mode if shared initialization fails',t=>{
  const {el,events,failBoot,progress,flush,fire}=loadingScreen(t);
  progress(true);failBoot();flush();fire('ready');fire('failed');
  assert.ok(el('ldEnter').hidden && el('ld2d').disabled && el('frame').inert);
  assert.equal(el('ldRetry').hidden,false);
  el('ldRetry').onclick();
  assert.deepEqual(events,['scene3d-cancel','reload']);
});

test('an unavailable 3D module offers recovery without auto-selecting 2D',t=>{
  const {el,events,images,boot}=loadingScreen(t);
  boot();
  el('vaultModule').dispatchEvent(new Event('error'));
  assert.ok(!el('ldRetry').hidden && el('ld2d').disabled);
  images[0].onload();
  assert.ok(!el('ldOptions').hidden && !el('ld2d').disabled && el('ldEnter').hidden);
  assert.deepEqual(events,[]);
  el('ldRetry').onclick();
  assert.deepEqual(events,['reload']);
});

// Exercise the production placement code with real Three.js object hierarchies.
function hall() {
  const segs = Array.from({length:5}, () => new Group());
  const controller = new AbortController();
  const ctx = vm.createContext({
    THREE: {Group}, segs, SEGMENTS:5, ROOM:14, KITS:5, API:{ready:false},
    signal:controller.signal, room:0, runTween:null, fitEmblem:g=>g, tex:{}
  });
  vm.runInContext(section('const EMBLEM_NAMES', 'function fitEmblem') +
    'for (const g of segs) {g.userData.kits=[];' +
    section('  g.userData.emblems =', '  addGlint(g, 0, 5.16') + '}' +
    section('const kitOf =', '// ---------- particles'), ctx);
  const put = i => { const scene = new Group(); scene.name = ['horus','udjat','ankh','uraeus'][i]; ctx.installEmblem(i,{scene}); };
  const move = n => {ctx.room = n; ctx.placeSegments()};
  return {ctx,controller,segs,put,move};
}

test('failed and reversed model completions never renumber the five recycled segments', () => {
  const {put,move,segs} = hall();
  put(3); put(0); put(2); put(2);
  for (const n of [0,1,3,4,5,11,41,72,226,0]) {
    move(n);
    for (const s of segs) {
      const r = -s.position.z / 14;
      const active = s.userData.emblems.filter(slot=>slot.visible);
      assert.equal(active.length,1);
      assert.deepEqual(active[0].position.toArray(),[0,5.2,-12.735]);
      const name = ['horus',undefined,'ankh','uraeus'][(r+4)%4];
      assert.equal(active[0].children.length, name ? 1 : 0);
      assert.equal(active[0].children[0]?.name,name);
    }
  }
});

test('a late emblem respects current visibility and reset, without inserting into a visible doorway', () => {
  const {put,move,segs,ctx} = hall();
  move(2); ctx.API.ready=true;
  put(2);
  assert.equal(segs[2].userData.emblems[2].children.length,0);
  move(0); put(3); move(3);
  assert.equal(segs[2].userData.emblems[2].children[0].name,'ankh');
  assert.equal(segs[3].userData.emblems[3].children[0].name,'uraeus');
});

test('fallback cancellation prevents a late model from touching any segment', () => {
  const {controller,move,segs,put} = hall();
  move(0); controller.abort(); put(3);
  for (const s of segs) assert.equal(s.userData.emblems[3].children.length,0);
});

test('the near doors gate preparation and turbo doors gate gameplay', async () => {
  const release = new Map(), jobs = new Map();
  const model = name => {
    const job = new Promise(resolve=>release.set(name,resolve));
    jobs.set(name,job);
    return job;
  };
  const ctx = vm.createContext({model,signal:{aborted:false},document:{dispatchEvent(){}},Event,
    location:{search:''},URLSearchParams,assets:{load:async()=>null}});
  vm.runInContext(section('const EMBLEM_NAMES','const emblemIndex') +
    section('  const packChoice =','  await loadHieroglyphs()') +
    'this.start = models;this.doors=upcoming;',ctx);
  let prepared=false;
  ctx.start.then(()=>prepared=true);
  for(const [name,done] of release) if(name!=='emblems/udjat' && name!=='explorer/Moves') done({});
  await new Promise(ok=>setImmediate(ok));assert.equal(prepared,false);
  release.get('emblems/udjat')({});
  await new Promise(ok=>setImmediate(ok));assert.equal(prepared,false);
  release.get('explorer/Moves')({});await ctx.start;assert.equal(prepared,true);
  assert.ok(scene.indexOf('await upcoming') < scene.indexOf('await finishHero()'));
  assert.deepEqual([...jobs.keys()].slice(-2),['emblems/ankh','emblems/uraeus']);
  release.get('emblems/uraeus')({});release.get('emblems/ankh')({});await ctx.doors;
});

test('background slot retries a corrupt pack once and shares the successful decode', async t => {
  const loader = new VaultLoader(()=>assert.fail('background progress leaked'), new AbortController().signal);
  const calls=[];
  t.mock.method(globalThis,'fetch',async url=>{calls.push(url);return new Response(url)});
  let successes=0;
  const load=()=>loader.load('emblems/uraeus',['pack','raw'],async blob=>{
    if(await blob.text()==='pack')throw Error('invalid pack');
    return ++successes;
  },{background:true});
  const a=load();assert.equal(a,load());assert.equal(await a,1);
  assert.equal(await load(),1);assert.deepEqual(calls,['pack','raw']);
});

test('a stalled packed response is cancelled before trying the original exactly once', async t => {
  const loader = new VaultLoader(()=>{},new AbortController().signal);
  const calls=[];
  t.mock.method(globalThis,'fetch',async (url,{signal})=>{
    calls.push(url);
    if(url==='raw')return new Response('original');
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>{
      calls.push('cancel');
      reject(signal.reason);
    }));
  });
  const load=()=>loader.load('door',['packed','raw'],blob=>blob.text(),{required:true,firstResponseMs:10});
  const job=load();assert.equal(job,load());
  assert.equal(await job,'original');
  assert.deepEqual(calls,['packed','cancel','raw']);
  assert.equal(loader.active,0);
});

test('idle HUD follows the selected room preview without replacing the active multiplier', () => {
  const part = (from,to) => html.slice(html.indexOf(from),html.indexOf(to,html.indexOf(from)));
  const mult = {textContent:'1.00x'};
  const ctx = vm.createContext({
    document:{createElement:()=>({style:{},setAttribute(){}})}, stripSide:()=>2, stripMotion:{matches:true},
    stripCell:textContent=>({textContent,style:{},setAttribute(){}}),
    stripStart:mult.textContent, inRound:false, ending:false, pos:0,
    stripLevel:0,stripRoom:0,stripSideNow:0
  });
  const strip={replaceChildren(first){this.current=first.textContent}};
  ctx.$=id=>id==='mult'?mult:strip;
  vm.runInContext(part('const RTP =','const HEAT_ROOMS')+
    part('const mulOf','const clamp=')+part('const fmtX=', 'const stripStart')+
    part('function refreshDepthBar()', 'function floaty('),ctx);
  for (const i of [0,1,2,3,2,1,0,3]) {
    ctx.vaultIdx=i;
    ctx.refreshDepthBar();
    assert.equal(mult.textContent,strip.current);
    assert.equal(strip.current,vm.runInContext('fmtX(mul(1))',ctx));
  }
  mult.textContent='1.00x';
  ctx.inRound=true;
  ctx.refreshDepthBar();
  assert.equal(mult.textContent,'1.00x');
});
