// DEEPER — bakes the explorer's animations onto a differently built skeleton (Allyce).
// For every frame: each target bone takes the source bone's change from its rest pose (in world space), then is swung so
// it points along the source limb, which absorbs the difference between the two rest poses (T-pose against A-pose).
// The hips also follow the source's movement, scaled to the target's height. Fingers and hair are left at rest.
import * as THREE from 'three';

const Q = () => new THREE.Quaternion(), V = () => new THREE.Vector3();
const worldQ = (o, root) => { const q = o.getWorldQuaternion(Q()); return root.getWorldQuaternion(Q()).invert().multiply(q); };
const worldP = (o, root) => root.worldToLocal(o.getWorldPosition(V()));

/**
 * @param src      source rig root (the explorer scene); its bones are found by name
 * @param tgt      target rig root (Allyce's scene). Measured in its parent's frame, so a parent group can turn it to face
 *                 the same way as the source (+z)
 * @param map      { targetBone: [sourceBone, sourceChildForDirection | null, targetChild | null] }, parents before children
 * @param layers   [{ clip, keep(trackName) }]: the source clips played together for this bake
 * @param duration seconds; fps of the bake
 */
export function bakeRetarget(src, tgt, map, layers, duration, fps = 30, name = 'baked') {
  const sb = n => src.getObjectByName(n), tb = n => tgt.getObjectByName(n), TR = tgt.parent || tgt;
  const names = Object.keys(map).filter(n => tb(n) && sb(map[n][0]));
  const rest = {}; src.updateMatrixWorld(true); TR.updateMatrixWorld(true);
  // rest poses: both rigs as loaded (bind pose)
  const mixer = new THREE.AnimationMixer(src); mixer.stopAllAction(); src.updateMatrixWorld(true);
  const tRest = {}, tLocal = {};
  for (const n of names) { const s = sb(map[n][0]); rest[n] = worldQ(s, src); tRest[n] = worldQ(tb(n), TR); tLocal[n] = tb(n).quaternion.clone(); }
  const hipT = tb(names[0]), hipS = sb(map[names[0]][0]), hipRestS = worldP(hipS, src), hipRestT = hipT.position.clone();
  const scale = (worldP(tb(names[0]), TR).y || 1) / (hipRestS.y || 1);
  for (const { clip, keep } of layers) { const c = keep ? new THREE.AnimationClip(clip.name, clip.duration, clip.tracks.filter(t => keep(t.name))) : clip; mixer.clipAction(c).play(); }
  const frames = Math.max(2, Math.round(duration * fps) + 1), times = new Float32Array(frames), qv = {}, hipV = new Float32Array(frames * 3);
  for (const n of names) qv[n] = new Float32Array(frames * 4);
  for (let f = 0; f < frames; f++) {
    const t = Math.min(duration, f / fps); times[f] = t; mixer.setTime(t); src.updateMatrixWorld(true);
    for (const n of names) tb(n).quaternion.copy(tLocal[n]);
    for (const n of names) {
      const [sName, sChild, tChild] = map[n], bone = tb(n), parent = bone.parent; TR.updateMatrixWorld(true);
      // 1. the source's rotation since its rest pose, applied to the target's rest orientation
      const want = worldQ(sb(sName), src).multiply(rest[n].clone().invert()).multiply(tRest[n]);
      // 2. swing so the bone points along the source limb
      if (sChild && tChild && sb(sChild) && tb(tChild)) {
        const dS = worldP(sb(sChild), src).sub(worldP(sb(sName), src)).normalize();
        const dT = tb(tChild).position.clone().applyQuaternion(want).normalize();      // child offset in this bone's frame, rotated to world
        want.premultiply(Q().setFromUnitVectors(dT, dS));
      }
      bone.quaternion.copy(worldQ(parent, TR).invert().multiply(want));
      bone.quaternion.toArray(qv[n], f * 4);
    }
    // hips move with the source, scaled to the target's size (the rig is in its own units)
    const d = worldP(hipS, src).sub(hipRestS).multiplyScalar(scale);
    const p = hipRestT.clone().add(d.applyQuaternion(worldQ(hipT.parent, TR).invert())); p.toArray(hipV, f * 3);
  }
  mixer.stopAllAction(); for (const n of names) tb(n).quaternion.copy(tLocal[n]); hipT.position.copy(hipRestT);
  const tracks = names.map(n => new THREE.QuaternionKeyframeTrack(tb(n).name + '.quaternion', times, qv[n]));
  tracks.push(new THREE.VectorKeyframeTrack(hipT.name + '.position', times, hipV));
  return new THREE.AnimationClip(name, duration, tracks);
}
