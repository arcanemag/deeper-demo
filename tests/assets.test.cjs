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
