import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as THREE from '../vendor/three/three.module.min.js';
import { coinSamples } from '../coin-synth.js';

const source = name => readFileSync(new URL('../'+name, import.meta.url),'utf8');
const scene = source('scene3d.js'), audio = source('audio.js');
function section(text, start, end) {
  const i = text.indexOf(start), j = text.indexOf(end, i);
  assert.ok(i >= 0 && j > i, start);
  return text.slice(i, j);
}

test('3D camera settles after a run and stays fixed through repeated debris drops',()=>{
  const camera=new THREE.PerspectiveCamera(50,16/9,.1,36);
  const ctx=vm.createContext({
    camera,camZ:-285,heroZ:-285,fovK:1,heat:1,window:{},KX:4,HEIGHT:6,
    collapsed:false,cheering:false,nextRumble:1,trickle:2,
    rnd:(a,b)=>(a+b)/2,cloud(){},drops:0,dropRock(){ctx.drops++}
  });
  vm.runInContext(section(scene,'const cam =','const CAM_HOME')+
    'function advance(dt,now,running){'+section(scene,'  // chase camera:', '  // key light')+'}',ctx);
  ctx.heroZ-=14;
  ctx.advance(1/60,50,true);
  assert.notEqual(camera.position.y,3.1);
  assert.ok(ctx.camZ < -285 && ctx.camZ > ctx.heroZ);
  for(let i=1;i<=300;i++)ctx.advance(1/60,50+i*1000/60,false);
  assert.equal(ctx.camZ,ctx.heroZ);
  camera.updateMatrixWorld();
  const idle=camera.matrixWorld.clone(), before=ctx.drops;
  for(let i=1;i<=900;i++){
    ctx.advance(1/30,5050+i*1000/30,false);
    camera.updateMatrixWorld();
    assert.ok(camera.matrixWorld.equals(idle));
  }
  assert.ok(ctx.drops>before);
});

test('room depth never moves the idle stage in either renderer',()=>{
  const html=source('index.html');
  for(const three of [true,false]){
    const stage={style:{},classList:{toggle(){}}};
    const c=vm.createContext({
      $:()=>stage,S3D:()=>three,SCENE3D:{setHeat(){}},HAS_AUDIO:()=>false,
      document:{},LOADING:false,inRound:true,ending:false,particles:[],CW:400,CH:800,
      performance:{now:()=>c.time},requestAnimationFrame(){},ctx:{clearRect(){}},
      drawSceneGL(){},drawHero(){},spawnEmber(){},spawnDust(){},spawnDebris(){},
      lerp:(a,b,t)=>a+(b-a)*t,clamp:(v,a,b)=>Math.max(a,Math.min(b,v))
    });
    vm.runInContext(section(html,'const HEAT_ROOMS','const SCENES')+
      section(html,'// camera state','//============ SCENE / UI')+
      section(html,'function updateDanger()', '// Plain hint'),c);
    for(const room of [1,9,19,20,21,100,225]){
      c.pos=room; c.updateDanger();
      const transforms=new Set();
      for(let i=0;i<120;i++){
        c.time=i*1000/60; c.tick();
        transforms.add(stage.style.transform);
      }
      assert.equal(transforms.size,1,'Room '+room);
    }
  }
});

function rubble() {
  const ctx = vm.createContext({
    scene:new THREE.Scene(), camera:new THREE.Camera(), THREE, rocks:[], rubblePool:[],
    mats:{rubble:new THREE.MeshBasicMaterial()},
    G:{rocks:[1,2,3].map(()=>new THREE.IcosahedronGeometry(1))},
    rnd:(a,b)=>(a+b)/2, collapsed:false, cloud(){}
  });
  vm.runInContext(section(scene, 'const FLOOR_LIMIT', '// ---------- explorer') +
    'function advance(dt){' + section(scene,'  for (let i = rocks.length - 1;', '  for (const c of coins)') +
    '} Object.assign(globalThis,{floorRocks, floorBatches, collapseRocks, FLOOR_LIMIT})', ctx);
  return ctx;
}

test('stationary debris stays bounded, preserves transforms, sweeps behind the camera and resets',()=>{
  const c = rubble(), m = new THREE.Matrix4();
  const frame = () => c.advance(1/60);
  // One drop every six simulation frames, for 15 minutes.
  for (let i=0;i<54000;i++) {
    if (i%6===0) c.dropRock((i%17)/4,6,-(i%19),.1);
    frame();
    assert.ok(c.rocks.length<24);
    assert.ok(c.floorRocks.length<=c.FLOOR_LIMIT);
  }
  for(let i=0;i<120;i++)frame();
  assert.equal(c.rocks.length,0);
  assert.equal(c.floorRocks.length,384);
  assert.ok(c.scene.children.length<=3);
  const check = () => {
    for(const slot of c.floorRocks){
      slot.batch.getMatrixAt(slot.index,m);
      assert.equal(m.elements[12],slot.x);
      assert.equal(m.elements[14],slot.z);
      assert.equal(slot.batch.slots[slot.index],slot);
      assert.ok(slot.batch.castShadow);
    }
    assert.equal([...c.floorBatches.values()].reduce((n,b)=>n+b.count,0),c.floorRocks.length);
  };
  check();
  c.camera.position.z=-14;
  c.sweepFloor();
  assert.ok(c.floorRocks.length>0 && c.floorRocks.length<384);
  check();
  c.resetRocks();check();
  assert.equal(c.floorRocks.length,0);
  for(const batch of c.floorBatches.values())assert.equal(batch.visible,false);
  c.dropRock(1,6,-10,.1);
  for(let i=0;i<120;i++)frame();
  check();
  assert.equal(c.floorRocks.length,1);
});

test('collapse debris and final wall rotation never enter the ambient instance budget',()=>{
  const c=rubble(), wall=new THREE.Mesh(), pose=new THREE.Euler(.2,.3,.4);
  c.collapsed=true;
  wall.userData.rest=.47;
  c.dropRock(1,12,0,1,wall);
  wall.userData.settle=pose;
  for(let i=0;i<80;i++)c.dropRock(i,10,1,.9);
  for(let i=0;i<240;i++)c.advance(1/60);
  assert.equal(c.collapseRocks.length,81);
  assert.equal(c.rocks.length,0);
  assert.equal(wall.position.y,.47);
  assert.ok(wall.rotation.equals(pose));
  assert.equal(c.floorRocks.length,0);
  c.resetRocks();
  assert.equal(c.scene.children.length,0);
  assert.equal(c.rubblePool.length,80);
  assert.ok(!c.rubblePool.includes(wall));
});

test('loss releases old targets before restore, without restarting the loop',()=>{
  const calls=[], target=id=>({dispose:()=>calls.push(id)});
  const ctx=vm.createContext({
    environmentTarget:target('env'),composer:{renderTarget1:target(1),renderTarget2:target(2)},
    bloom:{renderTargetBright:target(3),renderTargetsHorizontal:[target(4)],renderTargetsVertical:[target(5)]},
    key:{shadow:{map:target(6)}}
  });
  vm.runInContext(section(scene,'function releaseLostTargets','function torchlitEnvironment')+'releaseLostTargets()',ctx);
  assert.deepEqual(calls,['env',1,2,3,4,5,6]);
  assert.equal(ctx.environmentTarget,null);
  assert.match(section(scene,"canvas.addEventListener('webglcontextlost'", "canvas.addEventListener('webglcontextrestored'"),/releaseLostTargets\(\)/);
  assert.doesNotMatch(section(scene,"canvas.addEventListener('webglcontextrestored'", "document.addEventListener('visibilitychange'"),/tick\(|requestAnimationFrame|releaseLostTargets/);
});

test('coin samples use the requested rate and never publish incomplete PCM',()=>{
  for (const sr of [44100,48000,96000]) {
    const stream=coinSamples(sr);
    assert.equal(stream.next().value,null);
    const samples=Array.from(stream).filter(Boolean);
    assert.equal(samples.length,10);
    assert.ok(samples.every(x=>x.length===Math.floor(.42*sr)&&x.every(Number.isFinite)&&x.some(v=>v!==0)));
    assert.equal(Array.from(coinSamples(sr,9)).filter(Boolean).length,1);
  }
});

test('a win during worker startup queues once and keeps the absolute start time and bus',()=>{
  const played=[],workers=[],bus={win:{},sfx:{}};
  const ctx=vm.createContext({bus,defBus:'win',now:()=>1,
    Worker:class {constructor(){workers.push(this)}postMessage(rate){assert.equal(rate,48000)}},
    ctx:{sampleRate:48000,createBuffer:()=>({copyToChannel(){}}),
      createGain:()=>({gain:{},connect(b){assert.equal(b,bus.win)}}),
      createBufferSource:()=>({playbackRate:{},connect(){},start(t){assert.ok(this.buffer);played.push(t)}})}
  });
  vm.runInContext(section(audio,'  const tings =','  // A long recording')+'prepareTings()',ctx);
  ctx.ting(.1,.5,.1,1);
  ctx.defBus='sfx';
  assert.equal(played.length,0);
  for(let i=0;i<10;i++)workers[0].onmessage({data:new Float32Array(20160)});
  assert.deepEqual(played,[1.1]);
  assert.equal(workers.length,1);
  for(const fn of ['coinsWin','coinsBurst']){
    const body=section(audio,'function '+fn,'\n  }');
    assert.match(body,/ting\(/);
    assert.doesNotMatch(body,/makeTings|prepareTings|coinSamples/);
  }
});
