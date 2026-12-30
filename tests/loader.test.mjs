import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VaultLoader } from '../vault-loader.js';

const text = b => b.text();
const required = { required: true };
function fixture(t, fetch, timeout) {
  const controller = new AbortController(), events = [];
  t.mock.method(globalThis, 'fetch', fetch);
  const loader = new VaultLoader(progress => events.push(progress), controller.signal, timeout);
  return { controller, events, loader };
}
test('packed transfer, decode failure and raw fallback share a single slot', async t => {
  const calls = [];
  const { loader, events } = fixture(t, async url => {
    calls.push(url);
    return new Response(url, { headers: { 'content-length': url.length } });
  });
  const job = loader.load('hero', ['packed','original'], async (b, url) => {
    if (url === 'packed') throw Error('invalid gzip');
    return b.text();
  }, required);
  assert.equal(job, loader.load('hero',['extra'],text));
  assert.equal(await job, 'original');
  assert.deepEqual(calls,['packed','original']);
  assert.ok(events.some(e => e.stage === 'Decoding models'));
  assert.ok(events.every((e,i) => e.value < 1 && (!i || e.value >= events[i-1].value)));
});
test('unknown length is indeterminate until the stream ends', async t => {
  const { loader, events } = fixture(t, async () => new Response('unknown'));
  assert.equal(await loader.load('map',['map'],text),'unknown');
  assert.ok(events.some(e => e.unknown));
  assert.equal(events.at(-1).unknown,false);
});
test('two explicit retries reuse successful jobs and do not duplicate pending work', async t => {
  const calls = [];
  const { loader } = fixture(t, async url => {
    calls.push(url);
    if (url === 'hero' && calls.filter(c=>c==='hero').length < 3) return new Response(null,{status:503});
    return new Response(url);
  });
  const job = loader.load('hero',['hero'],text,required);
  await loader.load('wall',['wall'],text);
  for (let i=0;i<2;i++) {
    await new Promise(ok=>setImmediate(ok));
    assert.equal(loader.waiting.size,1);
    loader.retry(); loader.retry();
  }
  assert.equal(await job,'hero');
  assert.deepEqual(calls,['hero','wall','hero','hero']);
});
test('stall offers recovery and 2D cancellation ends the pending job', async t => {
  const { loader, events, controller } = fixture(t, (_, {signal}) =>
    new Promise((_, reject)=>signal.addEventListener('abort',()=>reject(signal.reason))), 10);
  const job = loader.load('hero',['hero'],text,required);
  await new Promise(ok=>setTimeout(ok,30));
  assert.equal(events.at(-1).stalled,true);
  assert.equal(events.at(-1).canSwitch,true);
  controller.abort();
  await assert.rejects(job,{name:'AbortError'});
  assert.equal(loader.waiting.size,0);
});
test('2D waits for active foreground transfers and decoders even after a required file fails', async t=>{
  let release, decoded, blocked=true;
  const {loader,events}=fixture(t,async url=>{
    if(url==='moves' && blocked)return new Response(null,{status:503});
    if(url==='explorer')await new Promise(ok=>release=ok);
    return new Response(url);
  });
  const moves=loader.load('moves',['moves'],text,required);
  const explorer=loader.load('explorer',['explorer'],()=>new Promise(ok=>decoded=ok),required);
  await new Promise(ok=>setImmediate(ok));
  assert.equal(events.at(-1).stalled,true);
  assert.equal(events.at(-1).canSwitch,false);
  release();
  await new Promise(ok=>setImmediate(ok));
  assert.equal(events.at(-1).canSwitch,false);
  decoded('hero');await explorer;
  assert.equal(events.at(-1).canSwitch,true);
  const substitute=loader.load('statue',['substitute'],text);
  assert.equal(events.at(-1).canSwitch,false);
  await substitute;
  assert.equal(events.at(-1).canSwitch,true);
  blocked=false;loader.retry();
  assert.equal(events.at(-1).canSwitch,false);
  assert.equal(await moves,'moves');
  assert.equal(events.at(-1).canSwitch,false);
});
test('background failures and slow assets do not gate the hero or progress', async t => {
  let finish;
  const { loader, events } = fixture(t, url => url==='chest'
    ? new Promise(resolve=>{finish=resolve}) : Promise.resolve(new Response(url)));
  const chest = loader.load('chest',['chest'],text,{background:true});
  assert.equal(await loader.load('hero',['hero'],text,required),'hero');
  const count=events.length;
  finish(new Response(null,{status:404}));
  assert.equal(await chest,null);
  assert.equal(events.length,count);
});
test('cancelling while decoding discards late results', async t=>{
  const {loader,controller,events}=fixture(t, async()=>new Response('data'));
  let done;
  const job=loader.load('hero',['hero'],()=>new Promise(ok=>{done=ok}),required);
  await new Promise(ok=>setImmediate(ok));
  controller.abort();
  const n=events.length;
  done('late');
  await assert.rejects(job,{name:'AbortError'});
  assert.equal(events.length,n);
});
test('continuous chunk progress outlasts the per-chunk deadline', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let stream;
  const {loader,events}=fixture(t,async (_, {signal})=>{
    const body=new ReadableStream({start(c){stream=c}});
    signal.addEventListener('abort',()=>stream.error(signal.reason));
    return new Response(body,{headers:{'content-length':3}});
  });
  const job=loader.load('hero',['hero'],text,required);
  for(let i=0;i<3;i++){
    await new Promise(ok=>setImmediate(ok));
    t.mock.timers.tick(10000);
    stream.enqueue(Uint8Array.of(65+i));
  }
  stream.close();
  assert.equal(await job,'ABC');
  assert.ok(events.every(e=>!e.stalled));
  assert.ok(new Set(events.map(e=>e.value)).size>=3);
});
test('network concurrency is bounded and waiting jobs cancel cleanly', async t=>{
  let started=0;
  const {loader,controller}=fixture(t,(_, {signal})=>new Promise((resolve,reject)=>{
    started++;
    signal.addEventListener('abort',()=>reject(signal.reason));
  }));
  const jobs=Array.from({length:12},(_,i)=>loader.load('item'+i,['url'+i],text));
  const all=Promise.allSettled(jobs);
  await new Promise(ok=>setImmediate(ok));
  assert.equal(started,5);
  controller.abort();
  assert.ok((await all).every(r=>r.status==='rejected'&&r.reason.name==='AbortError'));
  assert.equal(started,5);
  assert.equal(loader.active,0);
});
test('retry clears stalled state even before the next byte arrives',async t=>{
  let count=0;
  const {loader,events}=fixture(t,async()=>++count===1?new Response(null,{status:503}):new Response('ok'));
  const job=loader.load('main',['main'],text,required);
  await new Promise(ok=>setImmediate(ok));
  assert.equal(events.at(-1).stalled,true);
  loader.retry();
  assert.equal(events.at(-1).stalled,false);
  assert.equal(await job,'ok');
});
