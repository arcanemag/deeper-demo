const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {gunzipSync} = require('node:zlib');

test('packed geometry, textures and animations restore byte-for-byte',()=>{
  const root = path.join(__dirname,'../art/3d');
  const scene = fs.readFileSync(path.join(__dirname,'../scene3d.js'),'utf8');
  const names = scene.match(/const packed = new Set\(\[(.*?)\]/)[1].split(',').map(n=>n.replaceAll("'","")+'.glb.bin');
  const packed = fs.readdirSync(root,{recursive:true}).filter(f=>f.endsWith('.glb.bin'));
  assert.deepEqual(packed.map(f=>path.basename(f)).sort(),names.sort());
  for(const file of packed){
    const asset = path.join(root,file);
    const compressed = fs.readFileSync(asset);
    const original = fs.readFileSync(asset.slice(0,-4));
    assert.ok(compressed.length < original.length,file);
    assert.ok(gunzipSync(compressed).equals(original),file);
  }
});

test('scene model paths resolve to original GLBs, including the statue fallback',()=>{
  const root = path.join(__dirname,'../art/3d');
  const scene = fs.readFileSync(path.join(__dirname,'../scene3d.js'),'utf8');
  const models = Array.from(scene.matchAll(/\bmodel\('([^']+)'(?=[,)])/g), match=>match[1]);
  const names = text=>text.split(',').map(name=>name.trim().replaceAll("'",""));
  const emblems = scene.match(/\[([a-z', ]+)\]\.map\(n => model\('emblems\//);
  const later = scene.match(/const queue = \[([^\]]+)\]/);
  models.push(...names(emblems[1]).map(name=>'emblems/'+name), ...names(later[1]));
  assert.ok(models.includes('explorer/StatueBody.web'));
  for(const model of models){
    const file = path.join(root,model+'.glb');
    assert.ok(fs.statSync(file).isFile(),model);
  }
});
