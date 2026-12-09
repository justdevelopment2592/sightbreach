import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

let _cachedTextures = null;
const _loadedWeaponProtos = new Map(); // weaponId -> THREE.Group
const _loadingWeapons = new Set();
const _weaponReadyCallbacks = [];

const CUSTOM_GLB_SPECS = {
  pistol: { url: './assets/models/pistol.glb', normLen: 0.42, rotY: -Math.PI * 0.5 },
  smg: { url: './assets/models/smg.glb', normLen: 0.72, rotY: Math.PI },
  shotgun: { url: './assets/models/shotgun.glb', normLen: 0.78, rotY: Math.PI },
  rifle: { url: './assets/models/rifle.glb', normLen: 0.82, rotY: Math.PI },
  sniper: { url: './assets/models/sniper.glb', normLen: 0.96, rotY: Math.PI }
};

export function preloadCustomWeaponModels(onReady) {
  if (onReady) _weaponReadyCallbacks.push(onReady);

  const loader = new GLTFLoader();
  for (const [weaponId, spec] of Object.entries(CUSTOM_GLB_SPECS)) {
    if (_loadedWeaponProtos.has(weaponId)) {
      onReady?.(weaponId);
      continue;
    }
    if (_loadingWeapons.has(weaponId)) continue;
    _loadingWeapons.add(weaponId);

    loader.load(
      spec.url,
      (gltf) => {
        const scene = gltf.scene || gltf.scenes?.[0];
        if (!scene) return;
        scene.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(scene);
        const center = new THREE.Vector3();
        const size = new THREE.Vector3();
        box.getCenter(center);
        box.getSize(size);

        // Orient each GLB so its barrel muzzle points cleanly along -Z (camera forward)
        const wrapper = new THREE.Group();
        scene.position.set(-center.x, -center.y, -center.z);
        wrapper.add(scene);
        wrapper.rotation.y = spec.rotY ?? Math.PI;

        const maxDim = Math.max(size.x, size.y, size.z, 0.001);
        wrapper.scale.setScalar(spec.normLen / maxDim);

        const proto = new THREE.Group();
        proto.add(wrapper);
        _loadedWeaponProtos.set(weaponId, proto);

        for (const cb of _weaponReadyCallbacks) {
          try {
            cb(weaponId);
          } catch {
            // Ignore
          }
        }
      },
      undefined,
      (err) => {
        console.warn(`[SIGHTBREACH] Failed to load ${spec.url}, using procedural fallback:`, err);
        _loadingWeapons.delete(weaponId);
      }
    );
  }
}

export function isCustomWeaponReady(weaponId) {
  return _loadedWeaponProtos.has(weaponId);
}

export function isCustomRifleReady() {
  return _loadedWeaponProtos.has('rifle');
}

function cloneStyledGlb(proto, skinColor, withHands) {
  const clone = proto.clone(true);
  const isDefaultMatte = !skinColor || skinColor === 0x2b313a || skinColor === 0x3b4554 || skinColor === 0x465264;
  const tintCol = new THREE.Color(skinColor || 0xffffff);
  clone.traverse((child) => {
    if (child.isMesh && child.material) {
      const mat = child.material.clone();
      if (!isDefaultMatte) {
        mat.color.lerp(tintCol, 0.36);
      } else {
        mat.color.setHex(0xffffff);
      }
      // Valorant Ion material hierarchy: crisp satin ceramic white vs sleek anodized dark gunmetal
      mat.roughness = Math.min(mat.roughness ?? 0.44, 0.42);
      mat.metalness = Math.min(Math.max(mat.metalness ?? 0.45, 0.22), 0.76);
      mat.emissive = new THREE.Color(0x132436);
      mat.emissiveIntensity = 0.24;
      mat.needsUpdate = true;
      child.material = mat;
      child.castShadow = !withHands;
      child.receiveShadow = true;
    }
  });
  return clone;
}

/**
 * Spinning Valorant-Ion geodesic cyan plasma energy core + wireframe shell.
 */
function addIonEnergyCore(parent, x, y, z, radius = 0.022) {
  const coreGroup = new THREE.Group();
  coreGroup.position.set(x, y, z);
  parent.add(coreGroup);

  const innerMat = new THREE.MeshBasicMaterial({
    color: 0xb8fcff,
    transparent: true,
    opacity: 0.92
  });
  const inner = new THREE.Mesh(new THREE.IcosahedronGeometry(radius * 0.62, 0), innerMat);
  coreGroup.add(inner);

  const wireMat = new THREE.MeshBasicMaterial({
    color: 0x22e8ff,
    wireframe: true,
    transparent: true,
    opacity: 0.9
  });
  const cage = new THREE.Mesh(new THREE.IcosahedronGeometry(radius, 0), wireMat);
  coreGroup.add(cage);

  coreGroup.userData = { inner, cage, innerMat, wireMat, baseRadius: radius };
  return coreGroup;
}

function getGunTextures() {
  if (_cachedTextures) return _cachedTextures;

  // 1. Brushed tactical gunmetal texture (gives receivers & barrels realistic metallic sheen)
  const metalCanvas = document.createElement('canvas');
  metalCanvas.width = 128;
  metalCanvas.height = 128;
  const mctx = metalCanvas.getContext('2d');
  mctx.fillStyle = '#c8cfd8';
  mctx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y++) {
    const v = 188 + Math.floor(Math.sin(y * 1.7) * 14 + (Math.random() - 0.5) * 24);
    mctx.fillStyle = `rgb(${v},${v + 2},${v + 6})`;
    mctx.fillRect(0, y, 128, 1);
  }
  // Subtle machined edge highlight bands
  mctx.fillStyle = 'rgba(255,255,255,0.12)';
  mctx.fillRect(0, 6, 128, 4);
  mctx.fillStyle = 'rgba(0,0,0,0.14)';
  mctx.fillRect(0, 118, 128, 6);

  const brushedMetalTex = new THREE.CanvasTexture(metalCanvas);
  brushedMetalTex.colorSpace = THREE.SRGBColorSpace;
  brushedMetalTex.wrapS = THREE.RepeatWrapping;
  brushedMetalTex.wrapT = THREE.RepeatWrapping;

  // 2. Stippled tactical polymer / knurled grip texture
  const gripCanvas = document.createElement('canvas');
  gripCanvas.width = 64;
  gripCanvas.height = 64;
  const gctx = gripCanvas.getContext('2d');
  gctx.fillStyle = '#303640';
  gctx.fillRect(0, 0, 64, 64);
  for (let y = 0; y < 64; y += 4) {
    for (let x = 0; x < 64; x += 4) {
      const alt = ((x + y) / 4) % 2 === 0;
      gctx.fillStyle = alt ? '#454d5b' : '#21262e';
      gctx.fillRect(x, y, 2, 2);
    }
  }
  const gripStippleTex = new THREE.CanvasTexture(gripCanvas);
  gripStippleTex.colorSpace = THREE.SRGBColorSpace;
  gripStippleTex.wrapS = THREE.RepeatWrapping;
  gripStippleTex.wrapT = THREE.RepeatWrapping;
  gripStippleTex.repeat.set(3, 3);

  // 3. Tactical carbon / ballistic sleeve weave
  const weaveCanvas = document.createElement('canvas');
  weaveCanvas.width = 64;
  weaveCanvas.height = 64;
  const wctx = weaveCanvas.getContext('2d');
  wctx.fillStyle = '#2d3748';
  wctx.fillRect(0, 0, 64, 64);
  wctx.strokeStyle = 'rgba(255,255,255,0.09)';
  wctx.lineWidth = 2;
  for (let i = -64; i < 128; i += 8) {
    wctx.beginPath();
    wctx.moveTo(i, 0);
    wctx.lineTo(i + 64, 64);
    wctx.stroke();
  }
  const weaveTex = new THREE.CanvasTexture(weaveCanvas);
  weaveTex.colorSpace = THREE.SRGBColorSpace;
  weaveTex.wrapS = THREE.RepeatWrapping;
  weaveTex.wrapT = THREE.RepeatWrapping;
  weaveTex.repeat.set(2, 2);

  _cachedTextures = { brushedMetalTex, gripStippleTex, weaveTex };
  return _cachedTextures;
}

function createMaterials(skinColor = 0x465264) {
  const { brushedMetalTex, gripStippleTex, weaveTex } = getGunTextures();

  // Slightly brighten very dark skins so metallic contours read cleanly in first-person
  const baseCol = new THREE.Color(skinColor || 0x465264);
  const hsl = { h: 0, s: 0, l: 0 };
  baseCol.getHSL(hsl);
  if (hsl.l < 0.28) {
    baseCol.setHSL(hsl.h, hsl.s, 0.3);
  }

  return {
    receiver: new THREE.MeshStandardMaterial({
      color: baseCol,
      map: brushedMetalTex,
      roughness: 0.34,
      metalness: 0.62,
      emissive: baseCol.clone().multiplyScalar(0.12)
    }),
    darkSteel: new THREE.MeshStandardMaterial({
      color: 0x262d38,
      map: brushedMetalTex,
      roughness: 0.38,
      metalness: 0.72,
      emissive: 0x0b0f17,
      emissiveIntensity: 0.35
    }),
    barrelSteel: new THREE.MeshStandardMaterial({
      color: 0x353f4e,
      map: brushedMetalTex,
      roughness: 0.28,
      metalness: 0.82
    }),
    chromeBolt: new THREE.MeshStandardMaterial({
      color: 0xb8c2d1,
      roughness: 0.22,
      metalness: 0.88
    }),
    polymer: new THREE.MeshStandardMaterial({
      color: 0x2a303a,
      map: gripStippleTex,
      roughness: 0.78,
      metalness: 0.12
    }),
    boreBlack: new THREE.MeshBasicMaterial({ color: 0x04060a }),
    brass: new THREE.MeshStandardMaterial({
      color: 0xd9a84e,
      roughness: 0.3,
      metalness: 0.85
    }),
    shellRed: new THREE.MeshStandardMaterial({
      color: 0xc82828,
      roughness: 0.45,
      metalness: 0.12
    }),
    opticGlass: new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0284c7,
      emissiveIntensity: 0.42,
      roughness: 0.08,
      metalness: 0.2,
      transparent: true,
      opacity: 0.46
    }),
    reticleGlow: new THREE.MeshBasicMaterial({ color: 0x22f5c8 }),
    laserRed: new THREE.MeshBasicMaterial({ color: 0xff3b4e }),
    sleeve: new THREE.MeshStandardMaterial({
      color: 0x262a33,
      map: weaveTex,
      roughness: 0.78,
      metalness: 0.14
    }),
    wristBand: new THREE.MeshStandardMaterial({
      color: 0x1b1f27,
      roughness: 0.68,
      metalness: 0.2
    }),
    glove: new THREE.MeshStandardMaterial({
      color: 0x22262f,
      map: gripStippleTex,
      roughness: 0.56,
      metalness: 0.18
    }),
    gloveLeather: new THREE.MeshStandardMaterial({
      color: 0x2c313c,
      roughness: 0.48,
      metalness: 0.24
    }),
    bracerMetal: new THREE.MeshStandardMaterial({
      color: 0x677285,
      map: brushedMetalTex,
      roughness: 0.3,
      metalness: 0.78,
      emissive: 0x101826,
      emissiveIntensity: 0.25
    }),
    knuckleArmor: new THREE.MeshStandardMaterial({
      color: 0x7c5c42,
      roughness: 0.36,
      metalness: 0.68
    }),
    bronzeTrim: new THREE.MeshStandardMaterial({
      color: 0xa47852,
      roughness: 0.32,
      metalness: 0.78
    }),
    ceramicWhite: new THREE.MeshStandardMaterial({
      color: 0xeaf0f8,
      roughness: 0.28,
      metalness: 0.18,
      emissive: 0x121d2b,
      emissiveIntensity: 0.16
    }),
    ionGlow: new THREE.MeshBasicMaterial({
      color: 0x4ef4ff
    }),
    ionGlowHot: new THREE.MeshBasicMaterial({
      color: 0xc2fcff
    }),
    scopeLens: new THREE.MeshStandardMaterial({
      color: 0x164e63,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.35,
      roughness: 0.06,
      metalness: 0.85,
      transparent: true,
      opacity: 0.72
    }),
    glovePip: new THREE.MeshStandardMaterial({
      color: 0x22f5c8,
      emissive: 0x00e5ff,
      emissiveIntensity: 1.5,
      roughness: 0.2
    })
  };
}

function addBox(parent, w, h, l, x, y, z, mat, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), mat);
  m.position.set(x, y, z);
  if (rx || ry || rz) m.rotation.set(rx, ry, rz);
  parent.add(m);
  return m;
}

// Cylinder aligned along the gun barrel axis (-Z)
function addCylZ(parent, rTop, rBot, len, segs, x, y, z, mat) {
  const geo = new THREE.CylinderGeometry(rTop, rBot, len, segs);
  geo.rotateX(Math.PI / 2);
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}

// Vertical/angled cylinder (e.g. scope turrets, bolt handle, grips)
function addCylY(parent, rTop, rBot, len, segs, x, y, z, mat, rx = 0, ry = 0, rz = 0) {
  const geo = new THREE.CylinderGeometry(rTop, rBot, len, segs);
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  if (rx || ry || rz) m.rotation.set(rx, ry, rz);
  parent.add(m);
  return m;
}

function addPicatinnyRail(parent, y, zStart, zEnd, teeth, mat, width = 0.026) {
  const len = Math.abs(zEnd - zStart);
  const zMid = (zStart + zEnd) * 0.5;
  addBox(parent, width, 0.008, len, 0, y, zMid, mat);
  const step = len / Math.max(1, teeth);
  for (let i = 0; i < teeth; i++) {
    const z = Math.min(zStart, zEnd) + step * (i + 0.5);
    addBox(parent, width + 0.004, 0.006, step * 0.52, 0, y + 0.005, z, mat);
  }
}

function addReflexOptic(parent, y, z, mats, holographic = false) {
  const g = new THREE.Group();
  g.position.set(0, y, z);
  parent.add(g);

  // Rail mount base
  addBox(g, 0.036, 0.012, 0.072, 0, 0.006, 0, mats.darkSteel);
  if (holographic) {
    // EOTech armored rectangular shroud
    addBox(g, 0.044, 0.01, 0.064, 0, 0.016, -0.002, mats.darkSteel);
    addBox(g, 0.007, 0.042, 0.056, -0.021, 0.036, -0.002, mats.darkSteel);
    addBox(g, 0.007, 0.042, 0.056, 0.021, 0.036, -0.002, mats.darkSteel);
    addBox(g, 0.048, 0.007, 0.056, 0, 0.056, -0.002, mats.darkSteel);
    // Glass window + luminous reticle
    addBox(g, 0.035, 0.034, 0.003, 0, 0.036, -0.012, mats.opticGlass);
    addBox(g, 0.0045, 0.0045, 0.004, 0, 0.036, -0.01, mats.reticleGlow);
  } else {
    // Sleek open-frame reflex sight (Valorant/COD tactical red-dot)
    addBox(g, 0.005, 0.036, 0.036, -0.018, 0.028, -0.006, mats.darkSteel);
    addBox(g, 0.005, 0.036, 0.036, 0.018, 0.028, -0.006, mats.darkSteel);
    addBox(g, 0.04, 0.005, 0.034, 0, 0.045, -0.006, mats.darkSteel);
    addBox(g, 0.032, 0.03, 0.003, 0, 0.028, -0.01, mats.opticGlass);
    addBox(g, 0.004, 0.004, 0.004, 0, 0.028, -0.008, mats.reticleGlow);
  }
}

function addArmSegment(parent, startVec, endVec, rStart, rEnd, mat) {
  const dir = new THREE.Vector3().subVectors(endVec, startVec);
  const len = dir.length();
  if (len < 0.001) return null;
  const geo = new THREE.CylinderGeometry(rEnd, rStart, len, 14);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(startVec).addScaledVector(dir, 0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  parent.add(mesh);
  return mesh;
}

/**
 * Sculpted Valorant-style Armored Left Tactical Glove + Segmented Wrist + Metallic Forearm Bracer.
 * Hugs tightly beneath/along the left side of the rifle handguard with ZERO protruding cartoon fingers!
 */
function buildValorantArmoredGlove(parent, gripPos, elbowPos, mats) {
  const armGroup = new THREE.Group();
  parent.add(armGroup);

  const wristPos = gripPos.clone().add(new THREE.Vector3(-0.032, -0.056, 0.048));
  const armDir = new THREE.Vector3().subVectors(elbowPos, wristPos).normalize();
  const armQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), armDir);

  // 1. Sleek tapered dark tactical forearm sleeve (wrist -> off-screen bottom-left)
  addArmSegment(armGroup, wristPos, elbowPos, 0.036, 0.052, mats.sleeve);

  // 2. Contoured navy-charcoal cuff + bronze/copper trim + tactical forearm straps (Cypher Ion reference!)
  for (let i = 0; i < 3; i++) {
    const t0 = i * 0.025;
    const t1 = t0 + 0.02;
    const p0 = wristPos.clone().addScaledVector(armDir, t0);
    const p1 = wristPos.clone().addScaledVector(armDir, t1);
    const r = 0.038 + i * 0.0025;
    addArmSegment(armGroup, p0, p1, r, r + 0.002, i === 0 ? mats.bronzeTrim : i === 1 ? mats.gloveLeather : mats.wristBand);
  }

  // Two dark slate tactical forearm straps with bronze rectangular buckles
  for (const dist of [0.095, 0.175]) {
    const s0 = wristPos.clone().addScaledVector(armDir, dist);
    const s1 = wristPos.clone().addScaledVector(armDir, dist + 0.018);
    const rStrap = 0.043 + dist * 0.055;
    addArmSegment(armGroup, s0, s1, rStrap, rStrap + 0.001, mats.wristBand);
    const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.02, 0.024), mats.bronzeTrim);
    buckle.position.copy(s0).addScaledVector(armDir, 0.009).add(new THREE.Vector3(-rStrap * 0.85, 0, 0.012));
    buckle.quaternion.copy(armQuat);
    armGroup.add(buckle);
  }

  // 3. Beveled metallic-silver tactical forearm bracer mounted cleanly along outer-left edge of forearm!
  const bracerPivot = new THREE.Group();
  const bracerCenter = wristPos.clone().addScaledVector(armDir, 0.145);
  bracerPivot.position.copy(bracerCenter);
  bracerPivot.quaternion.copy(armQuat);
  armGroup.add(bracerPivot);

  // Main angled metallic gauntlet plate + inner dark rail trim
  const bracerMain = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.17, 0.05), mats.bracerMetal);
  bracerMain.position.set(-0.044, 0, 0.008);
  bracerMain.rotation.z = 0.08;
  bracerPivot.add(bracerMain);

  const bracerBevel = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.14, 0.026), mats.darkSteel);
  bracerBevel.position.set(-0.054, 0.006, 0.01);
  bracerBevel.rotation.z = 0.08;
  bracerPivot.add(bracerBevel);

  // 4. Sculpted matte-charcoal armored glove hand cradling tightly against the handguard!
  const hand = new THREE.Group();
  hand.position.copy(gripPos);
  armGroup.add(hand);

  // Smooth bridge connecting wrist seamlessly into lower palm heel (zero seam gap!)
  addArmSegment(armGroup, wristPos, gripPos.clone().add(new THREE.Vector3(-0.012, -0.022, 0.01)), 0.036, 0.038, mats.glove);

  // Sculpted outer palm / back-of-hand shell hugging left-bottom of handguard
  const palmShell = new THREE.Mesh(new THREE.SphereGeometry(0.044, 16, 14), mats.glove);
  palmShell.scale.set(0.82, 0.96, 1.28);
  palmShell.position.set(-0.026, -0.022, 0.01);
  palmShell.rotation.set(0.18, 0.12, -0.22);
  hand.add(palmShell);

  // Layered upper leather armor plate + segmented bronze knuckle guard across back of glove!
  const backPlate = new THREE.Mesh(new THREE.SphereGeometry(0.038, 14, 12), mats.gloveLeather);
  backPlate.scale.set(0.76, 0.85, 1.15);
  backPlate.position.set(-0.032, -0.008, -0.004);
  backPlate.rotation.set(0.24, 0.14, -0.18);
  hand.add(backPlate);

  // Flush bronze/copper armored knuckle contour tucked cleanly along outer back of glove
  const knuckleGuard = new THREE.Mesh(new THREE.CapsuleGeometry(0.009, 0.036, 6, 10), mats.knuckleArmor);
  knuckleGuard.position.set(-0.036, -0.015, -0.022);
  knuckleGuard.rotation.set(Math.PI / 2 - 0.14, 0.14, -0.1);
  hand.add(knuckleGuard);

  // Circular glowing cyan palm emitter pad (visible during reloads / open-hand rack!)
  const palmEmitter = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.004, 12), mats.ionGlow);
  palmEmitter.rotation.z = Math.PI / 2;
  palmEmitter.position.set(0.006, -0.018, 0.004);
  hand.add(palmEmitter);

  // 5. Seamless joint-connected armored thumb pressed FLUSH UP along the left flank of the gun!
  //    Connected palm root -> knuckle sphere -> fingertip dome with ZERO gap from any angle!
  const tRoot = new THREE.Vector3(-0.026, -0.004, 0.002);
  const tKnuckle = new THREE.Vector3(-0.027, 0.019, -0.019);
  const tTip = new THREE.Vector3(-0.018, 0.034, -0.046);

  addArmSegment(hand, tRoot, tKnuckle, 0.0165, 0.015, mats.gloveLeather);
  const tJointMesh = new THREE.Mesh(new THREE.SphereGeometry(0.0152, 12, 10), mats.gloveLeather);
  tJointMesh.position.copy(tKnuckle);
  hand.add(tJointMesh);

  addArmSegment(hand, tKnuckle, tTip, 0.0145, 0.0125, mats.glove);
  const tTipDome = new THREE.Mesh(new THREE.SphereGeometry(0.0125, 12, 10), mats.glove);
  tTipDome.position.copy(tTip);
  hand.add(tTipDome);

  // Subtle glowing tactical pip nestled inside thumb-knuckle seam
  const pip = new THREE.Mesh(new THREE.BoxGeometry(0.0045, 0.012, 0.005), mats.glovePip);
  pip.position.set(-0.014, 0.028, -0.032);
  pip.rotation.set(0.2, 0.2, -0.1);
  hand.add(pip);

  // 6. Gloved fingers tucked cleanly UNDERNEATH the handguard (supporting from below — never sticking out!)
  for (let i = 0; i < 4; i++) {
    const fz = -0.056 + i * 0.019;
    const finger = new THREE.Mesh(new THREE.CapsuleGeometry(0.01, 0.036, 6, 10), mats.glove);
    finger.rotation.z = Math.PI / 2 - 0.18;
    finger.position.set(0.004, -0.034, fz);
    hand.add(finger);
  }
  return armGroup;
}

/**
 * Sculpted Valorant-Ion Right Trigger Hand + Bronze Knuckles + Tactical Forearm!
 * Wraps cleanly around the pistol grip with thumb over the tang, 3 curled grip fingers,
 * and an animatable index finger seated inside the trigger guard (also lifts up to rack
 * the Ion Operator bolt lever on Sniper!).
 */
function buildValorantRightTriggerHand(parent, gripPos, elbowPos, mats) {
  const armGroup = new THREE.Group();
  parent.add(armGroup);

  const wristPos = gripPos.clone().add(new THREE.Vector3(0.042, -0.042, 0.088));
  const armDir = new THREE.Vector3().subVectors(elbowPos, wristPos).normalize();
  const armQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), armDir);

  // 1. Sleek tapered dark tactical right forearm sleeve running off-screen bottom-right
  addArmSegment(armGroup, wristPos, elbowPos, 0.035, 0.05, mats.sleeve);

  // 2. Contoured cuff + warm bronze/copper trim + tactical forearm strap
  for (let i = 0; i < 3; i++) {
    const t0 = i * 0.024;
    const t1 = t0 + 0.019;
    const p0 = wristPos.clone().addScaledVector(armDir, t0);
    const p1 = wristPos.clone().addScaledVector(armDir, t1);
    const r = 0.037 + i * 0.0022;
    addArmSegment(armGroup, p0, p1, r, r + 0.002, i === 0 ? mats.bronzeTrim : i === 1 ? mats.gloveLeather : mats.wristBand);
  }
  const strapP0 = wristPos.clone().addScaledVector(armDir, 0.1);
  const strapP1 = wristPos.clone().addScaledVector(armDir, 0.118);
  addArmSegment(armGroup, strapP0, strapP1, 0.044, 0.045, mats.wristBand);
  const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.02, 0.024), mats.bronzeTrim);
  buckle.position.copy(strapP0).addScaledVector(armDir, 0.009).add(new THREE.Vector3(0.038, 0.008, 0.005));
  buckle.quaternion.copy(armQuat);
  armGroup.add(buckle);

  // 3. Gloved hand centered on the pistol grip
  const hand = new THREE.Group();
  hand.position.copy(gripPos);
  armGroup.add(hand);

  // Smooth seamless bridge from wrist into right palm heel
  addArmSegment(armGroup, wristPos, gripPos.clone().add(new THREE.Vector3(0.02, -0.012, 0.022)), 0.035, 0.036, mats.glove);

  // Sculpted matte-charcoal outer palm hugging right-rear flank of pistol grip
  const palmShell = new THREE.Mesh(new THREE.SphereGeometry(0.041, 16, 14), mats.glove);
  palmShell.scale.set(0.76, 1.04, 1.18);
  palmShell.position.set(0.024, -0.006, 0.016);
  palmShell.rotation.set(0.22, -0.14, 0.16);
  hand.add(palmShell);

  // Layered leather back-of-hand plate + segmented bronze/copper armored knuckle plate
  const backPlate = new THREE.Mesh(new THREE.SphereGeometry(0.035, 14, 12), mats.gloveLeather);
  backPlate.scale.set(0.72, 0.92, 1.08);
  backPlate.position.set(0.031, 0.002, 0.006);
  backPlate.rotation.set(0.24, -0.14, 0.15);
  hand.add(backPlate);

  const knuckleGuard = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.056, 0.022), mats.knuckleArmor);
  knuckleGuard.position.set(0.04, -0.012, -0.014);
  knuckleGuard.rotation.set(0.22, -0.12, 0.12);
  hand.add(knuckleGuard);

  // Subtle glowing cyan emitter pad inside palm (visible when lifting hand for Sniper bolt pull!)
  const palmEmitter = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.004, 12), mats.ionGlow);
  palmEmitter.rotation.z = Math.PI / 2;
  palmEmitter.position.set(0.006, -0.006, 0.012);
  hand.add(palmEmitter);

  // 4. Armored right thumb wrapping cleanly over the rear tang onto the left side of the grip!
  const thumbWeb = new THREE.Mesh(new THREE.CapsuleGeometry(0.0145, 0.032, 8, 12), mats.gloveLeather);
  thumbWeb.position.set(0.002, 0.026, 0.018);
  thumbWeb.rotation.set(0.28, -0.15, Math.PI / 2 - 0.18);
  hand.add(thumbWeb);

  const thumbTip = new THREE.Mesh(new THREE.CapsuleGeometry(0.0125, 0.026, 8, 12), mats.glove);
  thumbTip.position.set(-0.022, 0.028, -0.004);
  thumbTip.rotation.set(1.18, -0.25, 0.14);
  hand.add(thumbTip);

  // Tiny tactical pip along right thumb knuckle
  const pip = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.006, 0.012), mats.glovePip);
  pip.position.set(-0.018, 0.035, 0.008);
  hand.add(pip);

  // 5. Index Trigger Finger — curves cleanly from right hand INTO & THROUGH the trigger guard
  //    so the gloved fingertip hooked on the trigger is clearly visible from the FPS camera!
  const triggerFinger = new THREE.Group();
  triggerFinger.position.set(0.026, 0.014, -0.012);
  hand.add(triggerFinger);

  // Proximal phalanx running forward along right side of trigger guard
  const idxProx = new THREE.Mesh(new THREE.CapsuleGeometry(0.0108, 0.034, 8, 12), mats.gloveLeather);
  idxProx.position.set(-0.004, 0.002, -0.02);
  idxProx.rotation.set(Math.PI / 2 - 0.08, 0.16, 0);
  triggerFinger.add(idxProx);

  // Middle knuckle curving inward across the trigger bow
  const idxMid = new THREE.Mesh(new THREE.CapsuleGeometry(0.0102, 0.028, 8, 12), mats.glove);
  idxMid.position.set(-0.022, -0.002, -0.042);
  idxMid.rotation.set(Math.PI / 2 - 0.04, 0.92, 0.08);
  triggerFinger.add(idxMid);

  // Distal gloved fingertip hooked visibly around the trigger face (protrudes cleanly to left side of trigger opening!)
  const idxTip = new THREE.Mesh(new THREE.CapsuleGeometry(0.0096, 0.024, 8, 12), mats.gloveLeather);
  idxTip.position.set(-0.042, -0.004, -0.046);
  idxTip.rotation.set(0.12, 0.15, Math.PI / 2 - 0.12);
  triggerFinger.add(idxTip);

  // Subtle metallic bronze knuckle cap on index finger so it reads crisply against white ceramic receiver
  const idxKnuckle = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.011, 0.014), mats.knuckleArmor);
  idxKnuckle.position.set(-0.034, 0.003, -0.044);
  triggerFinger.add(idxKnuckle);

  // 6. Three lower gloved fingers curled tightly around the front & left-front edge of the pistol grip!
  for (let i = 0; i < 3; i++) {
    const fy = -0.016 - i * 0.019;
    const fz = -0.026 + i * 0.004;
    const fSide = new THREE.Mesh(new THREE.CapsuleGeometry(0.0102, 0.028, 6, 10), mats.gloveLeather);
    fSide.position.set(0.022, fy, fz + 0.008);
    fSide.rotation.set(Math.PI / 2 + 0.15, 0.22, 0);
    hand.add(fSide);

    // Wide wrap across the front of the grip so gloved fingertips visibly hug the left edge too!
    const fFront = new THREE.Mesh(new THREE.CapsuleGeometry(0.0098, 0.048, 8, 10), mats.glove);
    fFront.position.set(-0.005, fy - 0.002, fz - 0.008);
    fFront.rotation.set(0.15, 0.08, Math.PI / 2);
    hand.add(fFront);
  }

  return { armGroup, triggerFinger };
}

function addTacticalHands(parent, weaponId, mats) {
  const hands = new THREE.Group();
  parent.add(hands);

  let leftArmGroup = null;
  let rightArmGroup = null;
  let triggerFinger = null;

  // Every weapon gets BOTH sculpted Valorant-Ion gloved hands:
  // Left armored support hand on forend/pump + Right armored trigger hand gripping the pistol grip!
  if (weaponId === 'pistol') {
    const hasCustomPistol = _loadedWeaponProtos.has('pistol');
    leftArmGroup = buildValorantArmoredGlove(
      hands,
      hasCustomPistol
        ? new THREE.Vector3(-0.016, -0.072, 0.018)
        : new THREE.Vector3(-0.014, -0.048, -0.02),
      new THREE.Vector3(-0.26, -0.28, 0.28),
      mats
    );
    const rh = buildValorantRightTriggerHand(
      hands,
      hasCustomPistol
        ? new THREE.Vector3(0.0, -0.078, 0.045)
        : new THREE.Vector3(0.0, -0.068, 0.012),
      new THREE.Vector3(0.24, -0.27, 0.28),
      mats
    );
    rightArmGroup = rh.armGroup;
    triggerFinger = rh.triggerFinger;
  } else if (weaponId === 'smg') {
    leftArmGroup = buildValorantArmoredGlove(
      hands,
      _loadedWeaponProtos.has('smg')
        ? new THREE.Vector3(-0.016, -0.036, -0.265)
        : new THREE.Vector3(-0.014, -0.046, -0.185),
      new THREE.Vector3(-0.29, -0.27, 0.04),
      mats
    );
    const rh = buildValorantRightTriggerHand(
      hands,
      _loadedWeaponProtos.has('smg')
        ? new THREE.Vector3(0.0, -0.072, 0.0)
        : new THREE.Vector3(0.0, -0.072, 0.025),
      new THREE.Vector3(0.24, -0.28, 0.28),
      mats
    );
    rightArmGroup = rh.armGroup;
    triggerFinger = rh.triggerFinger;
  } else if (weaponId === 'shotgun') {
    // Ion Bucky framing: left forearm runs diagonally forward to pump + right hand firmly on trigger grip!
    leftArmGroup = buildValorantArmoredGlove(
      hands,
      _loadedWeaponProtos.has('shotgun')
        ? new THREE.Vector3(-0.017, -0.04, -0.295)
        : new THREE.Vector3(-0.014, -0.03, -0.26),
      _loadedWeaponProtos.has('shotgun')
        ? new THREE.Vector3(-0.25, -0.24, 0.02)
        : new THREE.Vector3(-0.31, -0.28, 0.08),
      mats
    );
    const rh = buildValorantRightTriggerHand(
      hands,
      _loadedWeaponProtos.has('shotgun')
        ? new THREE.Vector3(0.0, -0.078, 0.004)
        : new THREE.Vector3(0.0, -0.066, 0.045),
      new THREE.Vector3(0.24, -0.29, 0.29),
      mats
    );
    rightArmGroup = rh.armGroup;
    triggerFinger = rh.triggerFinger;
  } else if (weaponId === 'sniper') {
    // Ion Operator framing: left hand tucked forward + right hand on pistol grip (lifts up to rack bolt!)
    leftArmGroup = buildValorantArmoredGlove(
      hands,
      _loadedWeaponProtos.has('sniper')
        ? new THREE.Vector3(-0.018, -0.036, -0.335)
        : new THREE.Vector3(-0.016, -0.032, -0.29),
      new THREE.Vector3(-0.31, -0.28, 0.0),
      mats
    );
    const rh = buildValorantRightTriggerHand(
      hands,
      _loadedWeaponProtos.has('sniper')
        ? new THREE.Vector3(0.0, -0.078, 0.078)
        : new THREE.Vector3(0.0, -0.072, 0.055),
      new THREE.Vector3(0.25, -0.29, 0.36),
      mats
    );
    rightArmGroup = rh.armGroup;
    triggerFinger = rh.triggerFinger;
  } else if (_loadedWeaponProtos.has('rifle')) {
    // Ion Phantom framing: left glove on handguard + right glove gripping pistol grip & trigger!
    leftArmGroup = buildValorantArmoredGlove(
      hands,
      new THREE.Vector3(-0.018, -0.032, -0.295),
      new THREE.Vector3(-0.32, -0.29, 0.04),
      mats
    );
    const rh = buildValorantRightTriggerHand(
      hands,
      new THREE.Vector3(0.0, -0.082, 0.002),
      new THREE.Vector3(0.25, -0.29, 0.29),
      mats
    );
    rightArmGroup = rh.armGroup;
    triggerFinger = rh.triggerFinger;
  } else {
    leftArmGroup = buildValorantArmoredGlove(
      hands,
      new THREE.Vector3(-0.014, -0.028, -0.255),
      new THREE.Vector3(-0.31, -0.28, 0.08),
      mats
    );
    const rh = buildValorantRightTriggerHand(
      hands,
      new THREE.Vector3(0.0, -0.074, 0.032),
      new THREE.Vector3(0.25, -0.29, 0.31),
      mats
    );
    rightArmGroup = rh.armGroup;
    triggerFinger = rh.triggerFinger;
  }
  return { leftArmGroup, rightArmGroup, triggerFinger };
}

/**
 * Build a realistic, multi-part 3D firearm for SHORT / MEDIUM / LONG classes.
 * Barrel faces along -Z (camera forward).
 * Returns { group, muzzleZ, restPos, adsPos, lengthClass }
 */
export function buildRealisticGun(weaponId, skinColor = 0x465264, { withHands = true } = {}) {
  const mats = createMaterials(skinColor);
  const root = new THREE.Group();
  const gun = new THREE.Group();
  root.add(gun);

  let muzzleZ = -0.38;
  let restPos = [0.22, -0.21, -0.44];
  let adsPos = [0.0, -0.125, -0.34];
  let lengthClass = 'MEDIUM';
  const animParts = {
    energyCore: null,
    pumpSlide: null,
    boltLever: null,
    leftArmGroup: null,
    rightArmGroup: null,
    triggerFinger: null
  };

  // =========================================================================
  // 1. SHORT — K-9 SILENCED (Custom Imported 3D GLB Pistol with Procedural Fallback)
  // =========================================================================
  if (weaponId === 'pistol' && _loadedWeaponProtos.has('pistol')) {
    lengthClass = 'SHORT';
    restPos = [0.21, -0.215, -0.34];
    adsPos = [0.0, -0.145, -0.36];

    const clone = cloneStyledGlb(_loadedWeaponProtos.get('pistol'), skinColor, withHands);
    clone.position.set(0, -0.02, -0.06);
    root.rotation.set(0.015, 0.12, -0.01);
    if (withHands) root.scale.setScalar(1.15);
    gun.add(clone);

    muzzleZ = -0.33;
  } else if (weaponId === 'pistol') {
    lengthClass = 'SHORT';
    restPos = [0.2, -0.21, -0.4];
    adsPos = [0.0, -0.062, -0.3];

    // Machined top slide with beveled crown
    addBox(gun, 0.04, 0.044, 0.23, 0, 0.02, -0.075, mats.receiver);
    addBox(gun, 0.032, 0.01, 0.225, 0, 0.044, -0.075, mats.receiver);
    // Slide rear cocking serrations (5 cuts on both sides)
    for (let i = 0; i < 5; i++) {
      const sz = -0.005 + i * 0.01;
      addBox(gun, 0.042, 0.03, 0.004, 0, 0.02, sz, mats.darkSteel);
    }
    // Ejection port + metallic chamber block
    addBox(gun, 0.024, 0.02, 0.046, 0.012, 0.03, -0.072, mats.chromeBolt);
    // Lower polymer frame + dust cover rail
    addBox(gun, 0.036, 0.024, 0.22, 0, -0.008, -0.072, mats.polymer);
    // Trigger guard + curved trigger
    addBox(gun, 0.016, 0.006, 0.056, 0, -0.048, -0.058, mats.polymer);
    addBox(gun, 0.016, 0.03, 0.007, 0, -0.033, -0.084, mats.polymer);
    addBox(gun, 0.007, 0.024, 0.008, 0, -0.028, -0.052, mats.darkSteel, 0.35, 0, 0);
    // Ergonomic angled stippled pistol grip + extended mag floorplate
    addBox(gun, 0.035, 0.125, 0.052, 0, -0.072, 0.012, mats.polymer, 0.24, 0, 0);
    addBox(gun, 0.038, 0.014, 0.058, 0, -0.135, 0.028, mats.darkSteel, 0.24, 0, 0);
    // Under-barrel compact laser module (LAM)
    addBox(gun, 0.03, 0.024, 0.068, 0, -0.03, -0.145, mats.darkSteel);
    addCylZ(gun, 0.006, 0.006, 0.008, 8, 0, -0.03, -0.181, mats.laserRed);
    // Threaded barrel collar + fluted cylindrical tactical suppressor
    addCylZ(gun, 0.011, 0.011, 0.024, 12, 0, 0.02, -0.2, mats.barrelSteel);
    addCylZ(gun, 0.019, 0.019, 0.165, 16, 0, 0.02, -0.292, mats.darkSteel);
    // Suppressor knurled locking collar & recessed bore
    addCylZ(gun, 0.021, 0.021, 0.024, 16, 0, 0.02, -0.222, mats.polymer);
    addCylZ(gun, 0.01, 0.01, 0.006, 12, 0, 0.02, -0.375, mats.boreBlack);
    // Luminous 3-dot Tritium iron sights
    addBox(gun, 0.008, 0.012, 0.012, -0.011, 0.052, 0.028, mats.darkSteel);
    addBox(gun, 0.008, 0.012, 0.012, 0.011, 0.052, 0.028, mats.darkSteel);
    addBox(gun, 0.004, 0.004, 0.003, -0.011, 0.054, 0.035, mats.reticleGlow);
    addBox(gun, 0.004, 0.004, 0.003, 0.011, 0.054, 0.035, mats.reticleGlow);
    addBox(gun, 0.006, 0.013, 0.012, 0, 0.053, -0.178, mats.darkSteel);
    addBox(gun, 0.0045, 0.005, 0.004, 0, 0.056, -0.172, mats.reticleGlow);

    muzzleZ = -0.39;
  }

  // =========================================================================
  // 2. SHORT — VX-9 VECTOR (Valorant Ion Close-Framing: Buttstock Hidden Off-Frame!)
  // =========================================================================
  else if (weaponId === 'smg' && _loadedWeaponProtos.has('smg')) {
    lengthClass = 'SHORT';
    restPos = [0.215, -0.225, -0.11];
    adsPos = [0.05, -0.185, -0.39];

    const clone = cloneStyledGlb(_loadedWeaponProtos.get('smg'), skinColor, withHands);
    clone.position.set(0, -0.012, -0.1);
    root.rotation.set(0.012, 0.15, -0.01);
    if (withHands) root.scale.setScalar(1.22);
    gun.add(clone);

    muzzleZ = -0.6;
  } else if (weaponId === 'smg') {
    lengthClass = 'SHORT';
    restPos = [0.22, -0.21, -0.43];
    adsPos = [0.0, -0.118, -0.32];

    // Upper monolithic receiver
    addBox(gun, 0.052, 0.054, 0.34, 0, 0.028, -0.11, mats.receiver);
    // Iconic Vector angled lower recoil-mitigation housing
    addBox(gun, 0.048, 0.072, 0.14, 0, -0.028, -0.18, mats.polymer, 0.18, 0, 0);
    addBox(gun, 0.044, 0.034, 0.15, 0, -0.008, -0.05, mats.darkSteel);
    // Side ejection port + charging handle
    addBox(gun, 0.012, 0.02, 0.052, 0.024, 0.026, -0.11, mats.chromeBolt);
    addCylY(gun, 0.006, 0.006, 0.028, 8, -0.036, 0.028, -0.2, mats.darkSteel, 0, 0, Math.PI / 2);
    // Top Picatinny rail + EOTech Holographic sight
    addPicatinnyRail(gun, 0.056, 0.04, -0.26, 9, mats.darkSteel, 0.03);
    addReflexOptic(gun, 0.062, -0.07, mats, true);
    // Compact cylindrical barrel + vented shroud + ported compensator
    addCylZ(gun, 0.014, 0.014, 0.14, 14, 0, 0.016, -0.33, mats.barrelSteel);
    addBox(gun, 0.034, 0.032, 0.062, 0, 0.016, -0.405, mats.darkSteel); // boxy vector brake
    addCylZ(gun, 0.009, 0.009, 0.006, 10, 0, 0.016, -0.437, mats.boreBlack);
    // Canted extended 30-round stick magazine
    addBox(gun, 0.028, 0.195, 0.042, 0, -0.135, -0.175, mats.darkSteel, 0.22, 0, 0);
    addBox(gun, 0.033, 0.014, 0.048, 0, -0.23, -0.152, mats.polymer, 0.22, 0, 0);
    // Front angled vertical foregrip
    addCylY(gun, 0.015, 0.013, 0.082, 10, 0, -0.088, -0.23, mats.polymer, -0.16, 0, 0);
    // Rear ergonomic pistol grip + trigger guard + folded stock bar
    addBox(gun, 0.034, 0.115, 0.046, 0, -0.072, 0.025, mats.polymer, 0.2, 0, 0);
    addBox(gun, 0.016, 0.006, 0.056, 0, -0.045, -0.045, mats.polymer);
    addBox(gun, 0.026, 0.044, 0.11, 0, 0.018, 0.11, mats.darkSteel);

    muzzleZ = -0.455;
  }

  // =========================================================================
  // 3. SHORT / BREACHER — BREACHER-12 (Dedicated Custom Shotgun GLB!)
  //    Clean sculpted Ion Shotgun + Valorant Ion Bucky close-framing & pump animation!
  // =========================================================================
  else if (weaponId === 'shotgun' && _loadedWeaponProtos.has('shotgun')) {
    lengthClass = 'SHORT';
    // Ion Bucky framing: bold & close in lower-right quadrant, trigger & buttstock cleanly hidden off-frame!
    restPos = [0.225, -0.23, -0.12];
    adsPos = [0.225, -0.23, -0.12]; // Ion Bucky has no zoom ADS (Right-Click fires Airburst!)

    const clone = cloneStyledGlb(_loadedWeaponProtos.get('shotgun'), skinColor, withHands);
    clone.position.set(0, -0.012, -0.1);
    root.rotation.set(0.01, 0.16, 0.0);
    if (withHands) root.scale.setScalar(1.26);
    gun.add(clone);

    muzzleZ = -0.65;
  } else if (weaponId === 'shotgun') {
    lengthClass = 'MEDIUM';
    restPos = [0.23, -0.22, -0.44];
    adsPos = [0.0, -0.082, -0.34];

    // Heavy machined combat receiver
    addBox(gun, 0.056, 0.074, 0.25, 0, 0.014, -0.06, mats.receiver);
    // Chrome bolt carrier & side ejection port
    addBox(gun, 0.012, 0.026, 0.082, 0.026, 0.02, -0.065, mats.chromeBolt);
    // Side shell-saddle holder with 4 realistic 12-gauge shells (red hull + brass rim!)
    addBox(gun, 0.01, 0.04, 0.125, -0.032, 0.012, -0.062, mats.polymer);
    for (let i = 0; i < 4; i++) {
      const sz = -0.105 + i * 0.028;
      addCylY(gun, 0.0085, 0.0085, 0.042, 10, -0.039, 0.012, sz, mats.shellRed);
      addCylY(gun, 0.0092, 0.0092, 0.012, 10, -0.039, 0.036, sz, mats.brass);
    }
    // Heavy cylindrical upper barrel + full-length under-barrel mag tube
    addCylZ(gun, 0.017, 0.017, 0.44, 16, 0, 0.03, -0.39, mats.barrelSteel);
    addCylZ(gun, 0.0145, 0.0145, 0.39, 14, 0, -0.008, -0.365, mats.darkSteel);
    // Twin barrel-to-tube clamps
    addBox(gun, 0.038, 0.058, 0.02, 0, 0.012, -0.48, mats.darkSteel);
    addBox(gun, 0.038, 0.058, 0.016, 0, 0.012, -0.54, mats.darkSteel);
    // Perforated steel heat shield over barrel
    addBox(gun, 0.036, 0.01, 0.24, 0, 0.048, -0.31, mats.darkSteel);
    // Ribbed tactical pump-action forend
    addCylZ(gun, 0.024, 0.024, 0.17, 14, 0, -0.01, -0.3, mats.polymer);
    for (let i = 0; i < 6; i++) {
      addCylZ(gun, 0.026, 0.026, 0.01, 14, 0, -0.01, -0.23 - i * 0.026, mats.darkSteel);
    }
    // Breacher toothed muzzle brake + dark bore
    addCylZ(gun, 0.022, 0.02, 0.048, 12, 0, 0.03, -0.62, mats.darkSteel);
    addCylZ(gun, 0.013, 0.013, 0.006, 12, 0, 0.03, -0.646, mats.boreBlack);
    // Top rail + Ghost-Ring rear aperture & luminous front bead sight
    addPicatinnyRail(gun, 0.052, 0.04, -0.16, 6, mats.darkSteel, 0.026);
    addBox(gun, 0.024, 0.02, 0.012, 0, 0.068, 0.025, mats.darkSteel);
    addBox(gun, 0.012, 0.012, 0.014, 0, 0.068, 0.025, mats.boreBlack);
    addBox(gun, 0.008, 0.016, 0.014, 0, 0.054, -0.585, mats.darkSteel);
    addBox(gun, 0.006, 0.006, 0.006, 0, 0.063, -0.585, mats.reticleGlow);
    // Pistol grip + trigger guard + tactical stock
    addBox(gun, 0.036, 0.115, 0.048, 0, -0.066, 0.045, mats.polymer, 0.28, 0, 0);
    addBox(gun, 0.016, 0.006, 0.06, 0, -0.042, -0.025, mats.polymer);
    addBox(gun, 0.042, 0.062, 0.16, 0, -0.008, 0.14, mats.polymer);

    muzzleZ = -0.665;
  }

  // =========================================================================
  // 4. LONG — VALKYRIE-50 (Valorant Ion Operator Close-Framing!)
  //    Big bold foreground hold with buttstock cleanly hidden off bottom-right!
  // =========================================================================
  else if (weaponId === 'sniper' && _loadedWeaponProtos.has('sniper')) {
    lengthClass = 'LONG';
    // Ion Operator framing: big & bold in lower-right, trigger & buttstock cleanly tucked off-frame!
    restPos = [0.245, -0.23, -0.16];
    adsPos = [0.05, -0.19, -0.45];

    const clone = cloneStyledGlb(_loadedWeaponProtos.get('sniper'), skinColor, withHands);
    clone.scale.setScalar(1.04);
    clone.position.set(0, -0.012, -0.1);
    root.rotation.set(0.015, 0.15, -0.01);
    if (withHands) root.scale.setScalar(1.24);
    gun.add(clone);

    // Animated white-metallic angled right-side bolt-action lever (pulled back by right hand after each shot!)
    const boltLever = new THREE.Group();
    boltLever.position.set(0.034, 0.022, -0.095);
    gun.add(boltLever);
    addBox(boltLever, 0.038, 0.011, 0.014, 0.02, -0.004, 0, mats.ceramicWhite, 0, 0, -0.35);
    addCylY(boltLever, 0.011, 0.009, 0.022, 12, 0.042, -0.014, 0.004, mats.ceramicWhite, 0.25, 0, -0.45);
    addCylY(boltLever, 0.0115, 0.0115, 0.004, 12, 0.042, -0.006, 0.004, mats.ionGlow, 0.25, 0, -0.45);
    animParts.boltLever = boltLever;

    muzzleZ = -0.8;
  } else if (weaponId === 'sniper') {
    lengthClass = 'LONG';
    restPos = [0.24, -0.23, -0.45];
    adsPos = [0.0, -0.13, -0.34];

    // Heavy precision machined chassis receiver
    addBox(gun, 0.058, 0.072, 0.34, 0, 0.01, -0.09, mats.receiver);
    // Sculpted side bolt-action handle & tactical sphere bolt knob
    addBox(gun, 0.012, 0.022, 0.095, 0.026, 0.02, -0.055, mats.chromeBolt);
    addCylY(gun, 0.006, 0.006, 0.044, 8, 0.048, 0.006, -0.015, mats.chromeBolt, 0, 0, -1.15);
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.014, 12, 10), mats.darkSteel);
    knob.position.set(0.068, -0.004, -0.015);
    gun.add(knob);
    // Long ventilated M-LOK sniper chassis handguard
    addBox(gun, 0.05, 0.056, 0.3, 0, 0.008, -0.38, mats.darkSteel);
    for (let i = 0; i < 4; i++) {
      const vz = -0.27 - i * 0.062;
      addBox(gun, 0.053, 0.014, 0.036, 0, 0.012, vz, mats.boreBlack);
    }
    // Folded twin tactical bipod legs under the front chassis
    addBox(gun, 0.044, 0.022, 0.034, 0, -0.03, -0.49, mats.darkSteel);
    addCylZ(gun, 0.008, 0.007, 0.21, 10, -0.024, -0.038, -0.39, mats.barrelSteel);
    addCylZ(gun, 0.008, 0.007, 0.21, 10, 0.024, -0.038, -0.39, mats.barrelSteel);
    addCylZ(gun, 0.012, 0.012, 0.024, 10, -0.024, -0.038, -0.285, mats.polymer);
    addCylZ(gun, 0.012, 0.012, 0.024, 10, 0.024, -0.038, -0.285, mats.polymer);
    // Long free-floating heavy fluted precision barrel
    addCylZ(gun, 0.0145, 0.018, 0.42, 16, 0, 0.018, -0.68, mats.barrelSteel);
    // Massive dual-chamber tank-style anti-materiel muzzle brake
    addBox(gun, 0.046, 0.038, 0.095, 0, 0.018, -0.92, mats.darkSteel);
    addBox(gun, 0.05, 0.02, 0.022, 0, 0.018, -0.895, mats.boreBlack);
    addBox(gun, 0.05, 0.02, 0.022, 0, 0.018, -0.935, mats.boreBlack);
    addCylZ(gun, 0.01, 0.01, 0.006, 12, 0, 0.018, -0.969, mats.boreBlack);
    // Full-length Picatinny scope rail
    addPicatinnyRail(gun, 0.048, 0.06, -0.48, 16, mats.darkSteel, 0.028);
    // Stepped Variable-Zoom Telescopic Scope on dual mount rings!
    addBox(gun, 0.036, 0.038, 0.022, 0, 0.072, -0.04, mats.darkSteel); // rear ring
    addBox(gun, 0.036, 0.038, 0.022, 0, 0.072, -0.19, mats.darkSteel); // front ring
    addCylZ(gun, 0.022, 0.021, 0.085, 16, 0, 0.092, 0.045, mats.darkSteel); // ocular bell
    addCylZ(gun, 0.023, 0.023, 0.016, 16, 0, 0.092, 0.092, mats.polymer); // rubber eyepiece
    addCylZ(gun, 0.017, 0.017, 0.19, 16, 0, 0.092, -0.09, mats.darkSteel); // main 34mm tube
    addCylY(gun, 0.011, 0.011, 0.022, 12, 0, 0.114, -0.11, mats.barrelSteel); // elevation turret
    addCylY(gun, 0.01, 0.01, 0.022, 12, 0.024, 0.092, -0.11, mats.barrelSteel, 0, 0, Math.PI / 2); // windage turret
    addCylZ(gun, 0.026, 0.018, 0.07, 16, 0, 0.092, -0.22, mats.darkSteel); // objective bell taper
    addCylZ(gun, 0.027, 0.027, 0.075, 16, 0, 0.092, -0.29, mats.darkSteel); // sunshade
    addCylZ(gun, 0.023, 0.023, 0.005, 16, 0, 0.092, -0.326, mats.opticGlass); // coated front lens
    // Detachable heavy box magazine
    addBox(gun, 0.036, 0.105, 0.088, 0, -0.072, -0.145, mats.darkSteel, 0.06, 0, 0);
    addBox(gun, 0.04, 0.014, 0.094, 0, -0.125, -0.142, mats.polymer, 0.06, 0, 0);
    // Vertical precision sniper grip + trigger guard + cheek-riser stock
    addBox(gun, 0.035, 0.118, 0.046, 0, -0.072, 0.055, mats.polymer, 0.14, 0, 0);
    addBox(gun, 0.018, 0.006, 0.062, 0, -0.046, -0.018, mats.polymer);
    addBox(gun, 0.044, 0.064, 0.16, 0, 0.004, 0.15, mats.receiver);
    addBox(gun, 0.038, 0.022, 0.12, 0, 0.046, 0.15, mats.polymer); // cheek riser

    muzzleZ = -0.985;
  }

  // =========================================================================
  // 5. MEDIUM — KOBRA-76 (Exact Valorant Ion Phantom Close-Framing!)
  //    Big bold foreground hold with buttstock cleanly hidden off bottom-right!
  // =========================================================================
  else if (_loadedWeaponProtos.has('rifle')) {
    lengthClass = 'MEDIUM';
    // Exact Valorant Ion Phantom framing: huge bold core in lower-right, trigger & buttstock hidden off-screen!
    restPos = [0.225, -0.225, -0.12];
    adsPos = [0.055, -0.185, -0.43];

    const clone = cloneStyledGlb(_loadedWeaponProtos.get('rifle'), skinColor, withHands);
    clone.position.set(0, -0.012, -0.1);
    root.rotation.set(0.012, 0.15, -0.01);
    if (withHands) root.scale.setScalar(1.24);
    gun.add(clone);

    muzzleZ = -0.68;
  } else {
    lengthClass = 'MEDIUM';
    restPos = [0.23, -0.215, -0.44];
    adsPos = [0.0, -0.112, -0.33];

    // Machined upper & lower receivers
    addBox(gun, 0.054, 0.05, 0.28, 0, 0.022, -0.075, mats.receiver);
    addBox(gun, 0.048, 0.036, 0.21, 0, -0.016, -0.065, mats.darkSteel);
    // Beveled magwell + brass bolt carrier in ejection port
    addBox(gun, 0.052, 0.046, 0.076, 0, -0.028, -0.145, mats.darkSteel);
    addBox(gun, 0.01, 0.022, 0.062, 0.025, 0.022, -0.085, mats.chromeBolt);
    // Octagonal free-float M-LOK tactical handguard with cooling slots
    addBox(gun, 0.048, 0.054, 0.26, 0, 0.018, -0.34, mats.darkSteel);
    for (let i = 0; i < 4; i++) {
      const sz = -0.25 - i * 0.054;
      addBox(gun, 0.051, 0.012, 0.032, 0, 0.018, sz, mats.boreBlack);
    }
    // Side-mounted PEQ-15 tactical laser unit on front right rail
    addBox(gun, 0.028, 0.024, 0.072, 0.034, 0.026, -0.39, mats.polymer);
    addCylZ(gun, 0.005, 0.005, 0.006, 8, 0.038, 0.026, -0.428, mats.laserRed);
    // Full-length top Picatinny rail + open Reflex Red-Dot Sight + folding front post
    addPicatinnyRail(gun, 0.05, 0.05, -0.45, 14, mats.darkSteel, 0.028);
    addReflexOptic(gun, 0.056, -0.06, mats, false);
    addBox(gun, 0.01, 0.022, 0.014, 0, 0.064, -0.445, mats.darkSteel);
    // Tapered cylindrical barrel + gas block + 3-prong tactical flash hider
    addCylZ(gun, 0.012, 0.014, 0.17, 14, 0, 0.02, -0.54, mats.barrelSteel);
    addCylZ(gun, 0.017, 0.015, 0.054, 10, 0, 0.02, -0.64, mats.darkSteel);
    addCylZ(gun, 0.009, 0.009, 0.006, 10, 0, 0.02, -0.668, mats.boreBlack);
    // Realistic 3-segment curved 30-round tactical PMAG!
    addBox(gun, 0.03, 0.072, 0.058, 0, -0.074, -0.148, mats.polymer, 0.08, 0, 0);
    addBox(gun, 0.03, 0.072, 0.056, 0, -0.136, -0.162, mats.polymer, 0.24, 0, 0);
    addBox(gun, 0.034, 0.016, 0.062, 0, -0.172, -0.174, mats.darkSteel, 0.28, 0, 0);
    // Angled tactical pistol grip + trigger guard + curved trigger + buffer stock tube
    addBox(gun, 0.034, 0.115, 0.046, 0, -0.074, 0.032, mats.polymer, 0.24, 0, 0);
    addBox(gun, 0.016, 0.006, 0.06, 0, -0.048, -0.038, mats.polymer);
    addBox(gun, 0.007, 0.022, 0.008, 0, -0.032, -0.032, mats.darkSteel, 0.3, 0, 0);
    addCylZ(gun, 0.019, 0.019, 0.15, 12, 0, 0.018, 0.135, mats.darkSteel);

    muzzleZ = -0.685;
  }

  if (withHands) {
    const handParts = addTacticalHands(root, weaponId, mats);
    animParts.leftArmGroup = handParts.leftArmGroup;
    animParts.rightArmGroup = handParts.rightArmGroup;
    animParts.triggerFinger = handParts.triggerFinger;
  }

  return {
    group: root,
    muzzleZ,
    restPos,
    adsPos,
    lengthClass,
    animParts
  };
}
