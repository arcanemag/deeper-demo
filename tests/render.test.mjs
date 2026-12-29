import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { Quality } from '../quality.js';
import * as THREE from '../vendor/three/three.module.min.js';

// Drive the actual resize and tick functions with a fake frame clock.
const scene = readFileSync(new URL('../scene3d.js', import.meta.url),'utf8');
const source = scene.slice(scene.indexOf('class VaultBloom'),scene.indexOf('// one step of the whole scene'));
for (const dpr of [1,1.25,1.5,2]) {
  test('startup spike, resize, return and native effects at DPR '+dpr,()=>{
    const q=new Quality('AUTO',{limit:16384,pixels:1366*768,cores:8,memory:8,dpr});
    const noop=()=>{}, canvas={dataset:{}};
    let dt, buffers=0, particles, bloomWidth, now=0, width=1366, height=768, draws=0, bloomSizes=0;
    const ctx=vm.createContext({
      devicePixelRatio:dpr,q,canvas,document:{getElementById:()=>null},
      clock:{getDelta:()=>dt},step:noop,draw(){draws++},requestAnimationFrame:noop,
      runTween:null,collapsed:false,cheering:false,
      frame:{getBoundingClientRect:()=>({width,height}),classList:{contains:()=>true}},
      renderer:{setDrawingBufferSize(w,h,r){buffers++;canvas.width=Math.floor(w*r);canvas.height=Math.floor(h*r)}},
      composer:{setSize(w,h){ctx.bloom.setSize(w,h)}},grade:{uniforms:{aspect:{}}},
      UnrealBloomPass:class {setSize(w){bloomWidth=w;bloomSizes++}},camera:{updateProjectionMatrix:noop},cam:{fov:60},
      motes:{n:500,pts:{geometry:{setDrawRange(_,n){particles=n}}}}
    });
    vm.runInContext(source+'\nquality=q;globalThis.bloom=new VaultBloom();resize()',ctx);
    function feed(n,ms){dt=ms/1000;for(let i=0;i<n;i++)ctx.tick(now+=ms)}
    const initial=q.profile;feed(1,210);feed(23,16.67);
    assert.equal(q.profile,initial);
    width=1200;vm.runInContext('resizePending=true',ctx);
    feed(24,32);
    assert.equal(q.profile,'LOW');
    assert.equal(bloomSizes,3); // initial, width change, calibration to LOW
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

    // A rotation and the first frame after a background pause both draw
    // immediately. No stale aspect ratio or second allocation on return.
    for(let i=0;i<6;i++){
      [width,height]=i%2?[360,800]:[740,360];
      const before=[buffers,bloomSizes,draws];
      vm.runInContext('resizePending=true',ctx);
      feed(1,16.67);
      assert.equal(ctx.camera.aspect,width/height);
      assert.deepEqual([canvas.width,canvas.height],[Math.floor(width*dpr),Math.floor(height*dpr)]);
      ctx.document.hidden=true;feed(1,500);
      ctx.document.hidden=false;ctx.resetSampling();feed(1,16.67);
      assert.deepEqual([buffers,bloomSizes,draws],[before[0]+1,before[1]+1,before[2]+2]);
    }
  });
}

test('LOW and MEDIUM resizes size the bloom chain once, at its final resolution',()=>{
  const sizes=[];
  const ctx=vm.createContext({UnrealBloomPass:class {setSize(w,h){sizes.push([w,h])}}});
  vm.runInContext(source+'\nquality={profile:"LOW"}; const pass=new VaultBloom();pass.setSize(361,801);quality.profile="MEDIUM";pass.setSize(361,801)',ctx);
  assert.deepEqual(sizes,[[181,401],[271,601]]);
  assert.doesNotMatch(source,/if \(!resized \|\| quality.profile/);
});

test('pillar paint uses pixel coverage on the bundled Three.js standard shader',()=>{
  const ctx=vm.createContext({THREE});
  vm.runInContext(scene.slice(scene.indexOf('const bandGLSL'),scene.indexOf('function goldFoot')),ctx);
  const shaderFor = apply => {
    const mat=new THREE.MeshStandardMaterial();
    apply(mat);
    const shader={...THREE.ShaderLib.standard,uniforms:{}};
    mat.onBeforeCompile(shader);
    assert.match(shader.fragmentShader,/fwidth\(y\)/);
    assert.ok(mat.depthWrite && mat.depthTest && !mat.transparent);
    return shader;
  };
  const pedestal=shaderFor(ctx.pedestalBand), column=shaderFor(ctx.tealBands);
  assert.match(pedestal.vertexShader,/belowCap =/);
  assert.ok(pedestal.fragmentShader.includes('bandCoverage(belowCap, .025, .095)'));
  assert.equal(pedestal.uniforms.trimColor.value.getHex(),0x16aaa6);
  assert.match(column.fragmentShader,/float teal = \(bandCoverage/);
  assert.match(column.fragmentShader,/float gold = \(bandCoverage/);
});

test('each brazier keeps one shaft and a separate flame with or without the imported bowl',()=>{
  const ctx=vm.createContext({
    THREE, G:{ball:new THREE.SphereGeometry(),firebowl:new THREE.SphereGeometry()},
    mats:{pedStone:new THREE.MeshStandardMaterial()}, flames:[], BRAZ:{},
    tex:{halo:null,flame:null,tongue:null}, rnd:(a,b)=>(a+b)/2
  });
  const part=(from,to)=>scene.slice(scene.indexOf(from),scene.indexOf(to,scene.indexOf(from)));
  vm.runInContext(part('const BOX =','function addGlint')+part('function addFlame','function makeHandTorch')+
    part('const PEDESTAL_HEIGHT','function pedestalBand')+part('function makePedestal','function pedestalStone'),ctx);
  for(const bowl of [null,{g:new THREE.Group(),top:.55}]){
    ctx.BRAZ.snake=bowl;
    const group=ctx.makePedestal();
    const shafts=group.children.filter(m=>m.geometry instanceof THREE.BoxGeometry);
    assert.equal(shafts.length,1);
    assert.equal(shafts[0].material,ctx.mats.pedStone);
    const fire=ctx.flames.pop();
    assert.equal(fire.tongues.length,6);
    assert.equal(fire.size,.32);
    assert.ok(group.getObjectById(fire.flame.id));
    assert.equal(fire.flame.material.depthWrite,false);
  }
});
