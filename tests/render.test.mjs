import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { Quality } from '../quality.js';

// Drive the actual resize and tick functions with a fake frame clock.
const scene = readFileSync(new URL('../scene3d.js', import.meta.url),'utf8');
const source = scene.slice(scene.indexOf('let quality, lastWidth'),scene.indexOf('// one step of the whole scene'));
for (const dpr of [1,1.25,1.5,2]) {
  test('startup spike, resize, return and native effects at DPR '+dpr,()=>{
    const q=new Quality('AUTO',{limit:16384,pixels:1366*768,cores:8,memory:8,dpr});
    const noop=()=>{}, canvas={dataset:{}};
    let dt, buffers=0, particles, bloomWidth, now=0, width=1366;
    const ctx=vm.createContext({
      devicePixelRatio:dpr,q,canvas,document:{getElementById:()=>null},
      clock:{getDelta:()=>dt},step:noop,draw:noop,requestAnimationFrame:noop,
      runTween:null,collapsed:false,cheering:false,
      frame:{getBoundingClientRect:()=>({width,height:768}),classList:{contains:()=>true}},
      renderer:{setDrawingBufferSize(w,h,r){buffers++;canvas.width=Math.floor(w*r);canvas.height=Math.floor(h*r)}},
      composer:{setSize(w){bloomWidth=w}},grade:{uniforms:{aspect:{}}},
      bloom:{setSize(w){bloomWidth=w}},camera:{updateProjectionMatrix:noop},cam:{fov:60},
      motes:{n:500,pts:{geometry:{setDrawRange(_,n){particles=n}}}}
    });
    vm.runInContext(source+'\nquality=q;resize()',ctx);
    function feed(n,ms){dt=ms/1000;for(let i=0;i<n;i++)ctx.tick(now+=ms)}
    const initial=q.profile;feed(1,210);feed(23,16.67);
    assert.equal(q.profile,initial);
    width=1200;vm.runInContext('resizePending=true',ctx);
    feed(24,32);
    assert.equal(q.profile,'LOW');
    feed(200,16.67);ctx.resetSampling();assert.equal(q.good,0);
    feed(24,16.67);
    if(dpr===1){
      feed(900,16.67);
      assert.equal(particles,160);
      const before=buffers;
      feed(450,16.67);
      assert.equal(canvas.dataset.quality,'MEDIUM');
      assert.equal(particles,500);assert.equal(bloomWidth,900);
      feed(450,16.67);assert.equal(buffers,before);
    }else feed(2700,16.67);
    assert.equal(canvas.dataset.quality,'HIGH');
    assert.equal(bloomWidth,canvas.width);
    assert.ok(canvas.width<=width*dpr);
  });
}
