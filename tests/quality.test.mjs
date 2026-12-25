import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Quality } from '../quality.js';
const hints = { limit:8192, pixels:1280*720, dpr:2 };
test('sustained overload, cooldown, outliers and recovery',()=>{
  const q=new Quality('AUTO',hints);
  let t=0;
  const sample=(n,ms)=>{for(let i=0;i<n;i++)q.sample(ms,t+=ms,2)};
  sample(1000,500);
  sample(90,30);
  assert.equal(q.ratio(2),2);
  sample(90,30);
  assert.equal(q.ratio(2),1.75);
  sample(40,50);
  assert.equal(q.ratio(2),1.75);
  sample(900,16);
  assert.equal(q.ratio(2),2);
  sample(1500,45);
  assert.equal(q.ratio(2),.75);
});
test('explicit presets, pixel caps, constrained hardware and optional hints',()=>{
  for(const [name,dpr] of [['HIGH',2],['MEDIUM',1.5],['LOW',1]]){
    const q=new Quality(name,hints);
    for(let i=0;i<500;i++)q.sample(50,i*50,2);
    assert.equal(q.ratio(3),dpr);assert.equal(q.ratio(1),1);
  }
  assert.equal(new Quality(null,{...hints,limit:4096}).profile,'LOW');
  assert.equal(new Quality(null,{...hints,pixels:2560*1440}).ratio(2),1);
  assert.equal(new Quality(null,{...hints,pixels:1366*768}).ratio(2),1.25);
});
test('calibration only changes AUTO, stable recovery needs consecutive samples',()=>{
  const q=new Quality('AUTO',hints);
  q.calibrate(40,2);
  assert.equal(q.ratio(2),1.25);
  for(let i=0;i<449;i++) q.sample(16,i*16,2);
  assert.equal(q.ratio(2),1.25);
  q.sample(16,7200,2);
  assert.equal(q.ratio(2),1.5);
  const high=new Quality('HIGH',hints);
  high.calibrate(60,2);
  assert.equal(high.ratio(2),2);
});

for(const dpr of [1,1.25,1.5,2]){
  test('AUTO recovers effects at native DPR '+dpr,()=>{
    const q=new Quality('AUTO',{...hints,dpr});
    let t=0;
    const feed=(count,ms)=>{
      for(let i=0;i<count;i++){
        const until=q.cooldown;
        if(q.sample(ms,t+=ms,dpr))assert.ok(t>=until);
        assert.ok(q.ratio(dpr)<=dpr);
      }
    };
    q.calibrate(32,dpr);
    assert.equal(q.profile,dpr===2?'MEDIUM':'LOW');
    feed(1800,16.67);
    assert.equal(q.profile,'HIGH');
    feed(1500,45);
    assert.equal(q.ratio(dpr),.75);
    for(let i=0;i<8;i++){feed(90,16);feed(90,26)}
    assert.equal(q.profile,'LOW');
    feed(449,16);q.reset();feed(449,16);
    assert.equal(q.ratio(dpr),.75);
    q.reset();feed(2700,16);
    assert.equal(q.profile,'HIGH');
  });
}

test('ULTRA requests native density and is opt-in only',()=>{
  const q=new Quality('ULTRA',hints);
  q.calibrate(50,3);
  assert.equal(q.profile,'ULTRA');
  assert.equal(q.ratio(3),3);
  assert.equal(new Quality('HIGH',hints).ratio(3),2);
});
