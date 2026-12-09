import * as THREE from 'three';
import {
  MAP_ROWS,
  MAP_WIDTH,
  MAP_HEIGHT,
  TILE_SIZE,
  getTile,
  isSolidTile,
  gridToWorld,
  extractMapData
} from '../config/mapData.js';
import { WEAPONS } from '../config/weapons.js';
import { AGENT_ROLES } from '../config/agents.js';
import { raycastMap, raycastVision, getWallShape } from './pathfinding.js';
import { buildRealisticGun, preloadCustomWeaponModels, isCustomWeaponReady } from './weaponModels.js';

const CONE_RAYS = 48;
const CIRCLE_RAYS = 24;
const CLOSE_AWARENESS_RADIUS = 3.2;

const CAMERA_OFFSET_Y = 26;
const CAMERA_OFFSET_Z = 15;

/**
 * Facing Convention:
 * - Operator local forward is +X, local up is +Y, local right is +Z.
 * - Rotating actor.mesh around +Y by `rotation.y = -actor.angle` maps
 *   local +X (1, 0, 0) -> world (cos(actor.angle), 0, sin(actor.angle)).
 */
export class WorldRenderer {
  constructor(canvas) {
    this.canvas = canvas;

    // Renderer
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance'
    });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth || 1, window.innerHeight || 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    // Scene — Bright Winter Venice Afternoon (warm peach sun + cool lavender-snow tone)
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x283042);
    this.scene.fog = new THREE.FogExp2(0x283042, 0.0042);

    // Camera (supports both True 3D First-Person Shooter & Top-Down Tactical views)
    const aspect = (window.innerWidth || 1) / Math.max(1, window.innerHeight || 1);
    this.cameraMode = 'fps';
    this.camera = new THREE.PerspectiveCamera(78, aspect, 0.02, 240);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);
    this.camScale = 1.0;
    this.camFocus = new THREE.Vector3(0, 0, 0);
    this.camera.position.set(0, CAMERA_OFFSET_Y, CAMERA_OFFSET_Z);
    this.camera.lookAt(this.camFocus);
    this._fpsTargetFov = 78;
    this._fpsCurrentFov = 78;
    this._fpsAdsBlend = 0;
    this._fpsReloadBlend = 0;
    this._fpsMuzzleTimer = 0;
    this._fpsWeaponKey = '';
    this._fpsRecoilZ = 0;
    this._fpsRecoilPitch = 0;
    this._fpsBobPhase = 0;
    this._fpsBobAmp = 0;
    this._fpsLandDip = 0;
    this._fpsSwapTime = 0;
    this._fpsPumpTime = 0;
    this._fpsBoltTime = 0;
    this._fpsCoreFlare = 0;
    this._fpsTime = 0;
    this._fpsAnimParts = null;
    this._fpsCurrentWeaponId = 'pistol';

    // Camera shake & raycasting helpers (reused to avoid GC churn)
    this.shakeIntensity = 0;
    this.raycaster = new THREE.Raycaster();
    this.ndc = new THREE.Vector2();
    this.aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -1.0);
    this.aimHitPoint = new THREE.Vector3();

    // Effects & disposable tracking
    this.effects = [];
    this._sharedGeometries = [];
    this._sharedMaterials = [];
    this._sharedTextures = [];
    this.textureLoader = new THREE.TextureLoader();
    this._pixelTexCache = new Map();

    // Build core world systems
    this._setupLighting();
    this._initSharedAssets();
    this._buildSkyDome();
    this._buildMap();
    this._buildVisionCone();
    this._buildPlantedBomb();
    this._buildSnowfall();
    this._buildFPSViewModel();

    // Track spawned actors so async custom GLB gun models (smg, rifle, sniper) auto-swap in seamlessly
    this._trackedActors = new Set();
    preloadCustomWeaponModels((loadedId) => {
      this._fpsWeaponKey = '';
      for (const actor of this._trackedActors) {
        if (actor && actor.visuals && actor._renderedWeaponId === loadedId) {
          actor.visuals._worldGunKey = '';
          this.updateActorWeapon(actor, loadedId, actor.skinColor);
        }
      }
    });
  }

  _buildSkyDome() {
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0.0, '#3a4b78'); // deep crisp alpine zenith
    grad.addColorStop(0.36, '#7a92c4'); // cool winter lavender sky
    grad.addColorStop(0.54, '#d9d8ea'); // frosted cloud haze
    grad.addColorStop(0.66, '#f4cfb3'); // warm Venetian afternoon horizon glow
    grad.addColorStop(0.82, '#505a74');
    grad.addColorStop(1.0, '#1e2433');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 32, 256);

    const skyTex = new THREE.CanvasTexture(canvas);
    skyTex.colorSpace = THREE.SRGBColorSpace;
    this._trackTex(skyTex);

    const skyGeo = this._trackGeo(new THREE.SphereGeometry(185, 24, 16));
    const skyMat = this._trackMat(
      new THREE.MeshBasicMaterial({
        map: skyTex,
        side: THREE.BackSide,
        depthWrite: false,
        fog: false
      })
    );
    this.skyDome = new THREE.Mesh(skyGeo, skyMat);
    this.skyDome.visible = false;
    this.scene.add(this.skyDome);
  }

  _buildFPSViewModel() {
    this.fpsViewRoot = new THREE.Group();
    this.fpsViewRoot.visible = false;
    this.camera.add(this.fpsViewRoot);

    this.fpsGunPivot = new THREE.Group();
    this.fpsGunPivot.position.set(0.24, -0.23, -0.45);
    this.fpsViewRoot.add(this.fpsGunPivot);

    // Dedicated tri-light studio rig on the weapon viewmodel (warm key + cool rim + Ion cyan core bounce!)
    const vmLight = new THREE.PointLight(0xfff4e2, 2.5, 4.6);
    vmLight.position.set(-0.22, 0.44, 0.36);
    this.fpsViewRoot.add(vmLight);

    const vmRim = new THREE.PointLight(0xaad8ff, 1.45, 3.8);
    vmRim.position.set(0.38, 0.16, -0.35);
    this.fpsViewRoot.add(vmRim);

    this.vmCyanLight = new THREE.PointLight(0x3cf4ff, 0.5, 2.4);
    this.vmCyanLight.position.set(0.08, -0.06, -0.28);
    this.fpsViewRoot.add(this.vmCyanLight);

    // Dynamic 3D gun + sculpted gloved hands container (rebuilt when weapon or skin changes)
    this.fpsWeaponMeshGroup = new THREE.Group();
    this.fpsGunPivot.add(this.fpsWeaponMeshGroup);
    this._fpsRestPos = [0.22, -0.21, -0.44];
    this._fpsAdsPos = [0.0, -0.115, -0.33];

    // First-person Valorant-Ion hard-light geometric cyan-white triangular shard muzzle flash!
    const flashGroup = new THREE.Group();
    const coreFlashMat = this._trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xd8fdff,
        transparent: true,
        opacity: 0.96,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    const shardFlashMat = this._trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x3ef4ff,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    const coreGeo = this._trackGeo(new THREE.OctahedronGeometry(0.036, 0));
    const coreMesh = new THREE.Mesh(coreGeo, coreFlashMat);
    coreMesh.scale.set(1.0, 1.0, 2.0);
    flashGroup.add(coreMesh);

    const shardGeo = this._trackGeo(new THREE.ConeGeometry(0.022, 0.12, 3));
    for (let i = 0; i < 4; i++) {
      const ang = (i * Math.PI) / 2 + Math.PI / 4;
      const shard = new THREE.Mesh(shardGeo, shardFlashMat);
      shard.position.set(Math.cos(ang) * 0.045, Math.sin(ang) * 0.045, -0.035);
      shard.rotation.z = ang - Math.PI / 2;
      shard.rotation.x = -0.38;
      flashGroup.add(shard);
    }
    flashGroup.visible = false;
    this.fpsMuzzleFlash = flashGroup;
    this.fpsGunPivot.add(this.fpsMuzzleFlash);

    this._rebuildFPSWeaponMesh('pistol', 0x465264);
  }

  _rebuildFPSWeaponMesh(weaponId, skinColor = 0x465264) {
    const key = `${weaponId}:${skinColor}:${isCustomWeaponReady(weaponId) ? 1 : 0}`;
    if (this._fpsWeaponKey === key) return;
    this._fpsWeaponKey = key;
    this._fpsCurrentWeaponId = weaponId;
    this._fpsPumpTime = 0;
    this._fpsBoltTime = 0;

    while (this.fpsWeaponMeshGroup.children.length > 0) {
      this.fpsWeaponMeshGroup.remove(this.fpsWeaponMeshGroup.children[0]);
    }

    const built = buildRealisticGun(weaponId, skinColor, { withHands: true });
    this.fpsWeaponMeshGroup.add(built.group);
    this._fpsRestPos = built.restPos;
    this._fpsAdsPos = built.adsPos;
    this._fpsAnimParts = built.animParts || null;

    if (this.fpsMuzzleFlash) {
      this.fpsMuzzleFlash.position.set(0, 0.024, built.muzzleZ);
    }
  }

  setCameraMode(mode) {
    this.cameraMode = mode === 'topdown' ? 'topdown' : 'fps';
    if (this.cameraMode === 'fps') {
      this.camera.near = 0.02;
      this.camera.far = 240;
      if (this.visionConeGroup) this.visionConeGroup.visible = false;
      if (this.rangeIndicatorGroup) this.rangeIndicatorGroup.visible = false;
    } else {
      this.camera.near = 0.5;
      this.camera.far = 220;
      if (this.fpsViewRoot) this.fpsViewRoot.visible = false;
      if (this.skyDome) this.skyDome.visible = false;
    }
    this.resize();
  }

  getFPSMuzzleWorldPos() {
    if (!this.camera) return null;
    this.camera.updateMatrixWorld(true);
    const out = new THREE.Vector3();
    if (this.fpsViewRoot && this.fpsViewRoot.visible && this.fpsMuzzleFlash) {
      this.fpsMuzzleFlash.getWorldPosition(out);
      return { x: out.x, y: out.y, z: out.z };
    }
    // Scoped sniper fallback: slightly below camera eye directly down the scope axis
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
    out.copy(this.camera.position).addScaledVector(fwd, 0.72);
    out.y -= 0.1;
    return { x: out.x, y: out.y, z: out.z };
  }

  getActorMuzzleWorldPos(actor) {
    if (!actor || !actor.visuals) return null;
    const anchor = actor.visuals._worldMuzzleAnchor;
    if (anchor && actor.mesh) {
      actor.mesh.updateMatrixWorld(true);
      const out = new THREE.Vector3();
      anchor.getWorldPosition(out);
      return { x: out.x, y: out.y, z: out.z };
    }
    const cosA = Math.cos(actor.angle || 0);
    const sinA = Math.sin(actor.angle || 0);
    return {
      x: (actor.x || 0) + cosA * 0.75 - sinA * 0.18,
      y: 1.22,
      z: (actor.z || 0) + sinA * 0.75 + cosA * 0.18
    };
  }

  triggerFPSMuzzleFlash(recoilKick = 0.055, recoilPitch = 0.024, weaponId = null, isAirburst = false) {
    const wid = weaponId || this._fpsCurrentWeaponId;
    this._fpsMuzzleTimer = wid === 'sniper' ? 0.085 : wid === 'shotgun' ? 0.072 : 0.05;
    this._fpsRecoilZ = Math.min(0.055, this._fpsRecoilZ + recoilKick * 0.52);
    this._fpsRecoilPitch = Math.min(0.085, this._fpsRecoilPitch + recoilPitch);
    this._fpsCoreFlare = 1.0;

    if (this.fpsMuzzleFlash) {
      const fScale = wid === 'sniper' ? 1.65 : wid === 'shotgun' ? (isAirburst ? 1.55 : 1.38) : 0.95;
      this.fpsMuzzleFlash.scale.set(fScale, fScale, fScale);
    }

    // Trigger signature Valorant Ion mechanical cycling animations!
    if (wid === 'shotgun') {
      this._fpsPumpTime = 0.62;
    } else if (wid === 'sniper') {
      this._fpsBoltTime = 0.84;
    }
  }

  /**
   * Load an Aseprite-exported map/VFX PNG texture (with cache-busting so theme updates show immediately).
   */
  _loadPixelTexture(filename, repeatX = 1, repeatY = 1, cloneForAnim = false, smooth = false) {
    const url = `./assets/pixel/${filename}?v=winter4`;
    const configure = (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.magFilter = smooth ? THREE.LinearFilter : THREE.NearestFilter;
      tex.minFilter = smooth ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter;
      tex.generateMipmaps = smooth;
      tex.wrapS = repeatX > 1 || cloneForAnim ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      tex.wrapT = repeatY > 1 || cloneForAnim ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      tex.repeat.set(repeatX, repeatY);
      tex.needsUpdate = true;
      return tex;
    };

    const cacheKey = `${filename}:${repeatX}:${repeatY}:${smooth ? 1 : 0}`;
    if (!cloneForAnim && this._pixelTexCache.has(cacheKey)) {
      return this._pixelTexCache.get(cacheKey);
    }

    const tex = configure(this.textureLoader.load(url));
    this._trackTex(tex);
    if (!cloneForAnim) {
      this._pixelTexCache.set(cacheKey, tex);
    }
    return tex;
  }

  _trackGeo(geo) {
    this._sharedGeometries.push(geo);
    return geo;
  }

  _trackMat(mat) {
    this._sharedMaterials.push(mat);
    return mat;
  }

  _trackTex(tex) {
    this._sharedTextures.push(tex);
    return tex;
  }

  _setupLighting() {
    // Bright cool lavender-snow sky + soft warm-stone bounce matching the Winter Venice screenshot
    const hemi = new THREE.HemisphereLight(0xd4e2fa, 0x8a8294, 1.18);
    this.scene.add(hemi);

    // Warm golden-peach Italian afternoon sun casting cool lavender shadows
    const sun = new THREE.DirectionalLight(0xffe6cc, 1.52);
    sun.position.set(42, 66, 34);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -78;
    sun.shadow.camera.right = 78;
    sun.shadow.camera.top = 78;
    sun.shadow.camera.bottom = -78;
    sun.shadow.camera.near = 10;
    sun.shadow.camera.far = 190;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    this.scene.add(sun);

    // Soft periwinkle-lavender fill for clean shadow readability
    const fill = new THREE.DirectionalLight(0xb2c5f0, 0.48);
    fill.position.set(-28, 22, -24);
    this.scene.add(fill);

    // Reusable dynamic effect lights (avoids runtime shader recompilation)
    this.muzzleLight = new THREE.PointLight(0xffd27a, 0, 8, 2);
    this.scene.add(this.muzzleLight);

    this.explosionLight = new THREE.PointLight(0xff6b24, 0, 20, 1.6);
    this.scene.add(this.explosionLight);
  }

  _initSharedAssets() {
    // Tracer unit cylinder aligned along +X
    const tracerGeo = new THREE.CylinderGeometry(0.028, 0.018, 1, 5);
    tracerGeo.rotateZ(-Math.PI / 2);
    this.tracerGeo = this._trackGeo(tracerGeo);

    // Muzzle flash star/cone aligned along +X
    const flashGeo = new THREE.ConeGeometry(0.14, 0.42, 6);
    flashGeo.rotateZ(-Math.PI / 2);
    flashGeo.translate(0.2, 0, 0);
    this.flashGeo = this._trackGeo(flashGeo);

    // Spark particle (elongated along +X travel direction)
    this.sparkGeo = this._trackGeo(new THREE.BoxGeometry(0.15, 0.065, 0.065));

    // Shared 3D Blood droplet sphere + flat organic splatter decal texture
    this.bloodDropGeo = this._trackGeo(new THREE.SphereGeometry(0.068, 7, 6));
    const bloodDecalGeo = new THREE.PlaneGeometry(1.15, 1.15);
    bloodDecalGeo.rotateX(-Math.PI / 2);
    this.bloodDecalGeo = this._trackGeo(bloodDecalGeo);

    const bCanvas = document.createElement('canvas');
    bCanvas.width = 128;
    bCanvas.height = 128;
    const bctx = bCanvas.getContext('2d');
    bctx.clearRect(0, 0, 128, 128);
    // Organic jagged crimson blood splatter core + satellite drops
    const blobs = [
      [64, 64, 30, 'rgba(138, 12, 22, 0.92)'],
      [54, 58, 22, 'rgba(165, 16, 28, 0.88)'],
      [76, 70, 18, 'rgba(120, 10, 18, 0.9)'],
      [42, 74, 12, 'rgba(148, 14, 24, 0.85)'],
      [88, 52, 10, 'rgba(155, 16, 26, 0.82)'],
      [62, 34, 9, 'rgba(140, 12, 22, 0.8)'],
      [96, 82, 7, 'rgba(160, 18, 30, 0.78)'],
      [34, 46, 6, 'rgba(150, 14, 24, 0.78)'],
      [78, 98, 6, 'rgba(135, 12, 22, 0.75)'],
      [26, 82, 4, 'rgba(155, 16, 26, 0.7)'],
      [104, 64, 5, 'rgba(145, 12, 22, 0.72)']
    ];
    for (const [bx, by, br, col] of blobs) {
      bctx.fillStyle = col;
      bctx.beginPath();
      bctx.arc(bx, by, br, 0, Math.PI * 2);
      bctx.fill();
    }
    this.bloodDecalTex = this._trackTex(new THREE.CanvasTexture(bCanvas));
    this.bloodDecalTex.colorSpace = THREE.SRGBColorSpace;

    // Sound / shockwave ground ring (lies flat in XZ)
    const ringGeo = new THREE.RingGeometry(0.78, 1.0, 32);
    ringGeo.rotateX(-Math.PI / 2);
    this.effectRingGeo = this._trackGeo(ringGeo);

    // Explosion sphere
    this.blastSphereGeo = this._trackGeo(new THREE.SphereGeometry(1, 14, 12));

    // Grenade shared geometries & materials
    this.grenadeBodyGeo = this._trackGeo(new THREE.SphereGeometry(0.15, 10, 8));
    this.grenadeFuseGeo = this._trackGeo(new THREE.CylinderGeometry(0.045, 0.055, 0.1, 8));
    this.grenadeRingGeo = this._trackGeo(new THREE.TorusGeometry(0.16, 0.018, 6, 14));
    this.grenadeBodyMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x4b5f3c,
        roughness: 0.65,
        metalness: 0.2
      })
    );
    this.grenadeFuseMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x252b32,
        roughness: 0.45,
        metalness: 0.65
      })
    );
    this.grenadeBeaconMat = this._trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xff6238
      })
    );

    // Actor shared geometries
    const actorRingGeo = new THREE.RingGeometry(0.56, 0.72, 28);
    actorRingGeo.rotateX(-Math.PI / 2);
    this.actorRingGeo = this._trackGeo(actorRingGeo);

    const pointerShape = new THREE.Shape();
    pointerShape.moveTo(0.24, 0);
    pointerShape.lineTo(-0.08, 0.13);
    pointerShape.lineTo(-0.02, 0);
    pointerShape.lineTo(-0.08, -0.13);
    pointerShape.closePath();
    const pointerGeo = new THREE.ShapeGeometry(pointerShape);
    pointerGeo.rotateX(-Math.PI / 2);
    this.actorPointerGeo = this._trackGeo(pointerGeo);

    this.legGeo = this._trackGeo(new THREE.BoxGeometry(0.17, 0.44, 0.17));
    this.torsoGeo = this._trackGeo(new THREE.BoxGeometry(0.4, 0.54, 0.5));
    this.vestGeo = this._trackGeo(new THREE.BoxGeometry(0.46, 0.42, 0.54));
    this.pouchGeo = this._trackGeo(new THREE.BoxGeometry(0.08, 0.16, 0.34));
    this.shoulderGeo = this._trackGeo(new THREE.BoxGeometry(0.22, 0.2, 0.16));
    this.armGeo = this._trackGeo(new THREE.BoxGeometry(0.32, 0.14, 0.13));
    this.helmetGeo = this._trackGeo(new THREE.SphereGeometry(0.22, 12, 10));
    this.visorGeo = this._trackGeo(new THREE.BoxGeometry(0.12, 0.1, 0.28));

    this.gunBodyGeo = this._trackGeo(new THREE.BoxGeometry(0.42, 0.12, 0.09));
    // Unit barrel extending from x=0 to x=1 so scaling X adjusts length cleanly from receiver
    const barrelGeo = new THREE.BoxGeometry(1, 0.065, 0.065);
    barrelGeo.translate(0.5, 0, 0);
    this.gunBarrelGeo = this._trackGeo(barrelGeo);
    this.gunScopeGeo = this._trackGeo(new THREE.CylinderGeometry(0.036, 0.036, 0.3, 8));
    this.gunScopeGeo.rotateZ(Math.PI / 2);

    this.c4PackGeo = this._trackGeo(new THREE.BoxGeometry(0.18, 0.32, 0.24));
    this.c4LedGeo = this._trackGeo(new THREE.SphereGeometry(0.04, 8, 8));

    this.hpBgGeo = this._trackGeo(new THREE.PlaneGeometry(0.94, 0.13));
    const hpFillGeo = new THREE.PlaneGeometry(0.88, 0.085);
    hpFillGeo.translate(0.44, 0, 0);
    this.hpFillGeo = this._trackGeo(hpFillGeo);

    this.hpBgMat = this._trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x0b1016,
        transparent: true,
        opacity: 0.85,
        depthWrite: false
      })
    );
    this.c4PackMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x5c6648,
        roughness: 0.75,
        metalness: 0.15
      })
    );
    this.c4LedMat = this._trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xff2b2b
      })
    );
  }

  _createSandstoneFloorTexture() {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    // Warm sandstone base
    ctx.fillStyle = '#bda47d';
    ctx.fillRect(0, 0, size, size);

    // 2x2 tile quadrants with subtle tonal variation
    const tones = ['#c3aa83', '#b89f79', '#baa17b', '#c1a880'];
    const half = size / 2;
    for (let ty = 0; ty < 2; ty++) {
      for (let tx = 0; tx < 2; tx++) {
        ctx.fillStyle = tones[ty * 2 + tx];
        ctx.fillRect(tx * half + 3, ty * half + 3, half - 6, half - 6);

        // Subtle inner stone bevel highlight
        ctx.strokeStyle = 'rgba(255, 246, 224, 0.16)';
        ctx.lineWidth = 2;
        ctx.strokeRect(tx * half + 6, ty * half + 6, half - 12, half - 12);
      }
    }

    // Fine deterministic sandstone grain speckles
    let seed = 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < 3200; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const w = 1 + rand() * 3.2;
      const dark = rand() > 0.45;
      ctx.fillStyle = dark ? 'rgba(92, 74, 52, 0.12)' : 'rgba(255, 244, 220, 0.13)';
      ctx.fillRect(x, y, w, w);
    }

    // Crisp tactical tile seams
    ctx.strokeStyle = 'rgba(72, 58, 42, 0.46)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(size, 0);
    ctx.moveTo(0, half);
    ctx.lineTo(size, half);
    ctx.moveTo(0, 0);
    ctx.lineTo(0, size);
    ctx.moveTo(half, 0);
    ctx.lineTo(half, size);
    ctx.stroke();

    // Subtle tactical corner crosshairs on tile intersections
    ctx.strokeStyle = 'rgba(56, 46, 36, 0.35)';
    ctx.lineWidth = 2;
    for (const cx of [0, half]) {
      for (const cy of [0, half]) {
        ctx.beginPath();
        ctx.moveTo(cx - 8, cy);
        ctx.lineTo(cx + 8, cy);
        ctx.moveTo(cx, cy - 8);
        ctx.lineTo(cx, cy + 8);
        ctx.stroke();
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(MAP_WIDTH * 0.5, MAP_HEIGHT * 0.5);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    return this._trackTex(tex);
  }

  _createWallTexture() {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    const grad = ctx.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0, '#c8b28d');
    grad.addColorStop(0.7, '#b49c78');
    grad.addColorStop(1, '#8c7758');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    // Horizontal stone block seams
    ctx.strokeStyle = 'rgba(74, 60, 44, 0.34)';
    ctx.lineWidth = 2;
    for (let y = 32; y < size; y += 44) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(size, y);
      ctx.stroke();
    }

    // Subtle stone texture speckles
    let seed = 4201;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < 900; i++) {
      ctx.fillStyle = rand() > 0.5 ? 'rgba(65, 52, 38, 0.11)' : 'rgba(255, 244, 224, 0.1)';
      ctx.fillRect(rand() * size, rand() * size, 2 + rand() * 3, 2);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
    return this._trackTex(tex);
  }

  _createCrateTexture() {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    // Warm tactical wood planks
    ctx.fillStyle = '#9b6f41';
    ctx.fillRect(0, 0, size, size);

    for (let i = 0; i < 6; i++) {
      const y = (i / 6) * size;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 226, 180, 0.06)' : 'rgba(55, 34, 15, 0.08)';
      ctx.fillRect(0, y, size, size / 6);
      ctx.strokeStyle = 'rgba(52, 32, 16, 0.45)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(size, y);
      ctx.stroke();
    }

    // Diagonal bracing slat
    ctx.strokeStyle = '#7e562e';
    ctx.lineWidth = 22;
    ctx.beginPath();
    ctx.moveTo(22, size - 22);
    ctx.lineTo(size - 22, 22);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(42, 26, 14, 0.45)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(11, size - 33);
    ctx.lineTo(size - 33, 11);
    ctx.moveTo(33, size - 11);
    ctx.lineTo(size - 11, 33);
    ctx.stroke();

    // Dark iron outer trim border
    ctx.strokeStyle = '#2d323a';
    ctx.lineWidth = 26;
    ctx.strokeRect(13, 13, size - 26, size - 26);

    // Inner bolt rivets
    ctx.fillStyle = '#5b6370';
    for (const bx of [16, size - 16]) {
      for (const by of [16, size - 16]) {
        ctx.beginPath();
        ctx.arc(bx, by, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
    return this._trackTex(tex);
  }

  _createSiteDecalTexture(letter, primaryColor, glowColor) {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    ctx.clearRect(0, 0, size, size);

    // Translucent tactical zone fill
    ctx.fillStyle = glowColor;
    ctx.fillRect(26, 26, size - 52, size - 52);

    // Hazard stripe top & bottom strips
    ctx.save();
    ctx.beginPath();
    ctx.rect(26, 26, size - 52, 24);
    ctx.rect(26, size - 50, size - 52, 24);
    ctx.clip();
    ctx.fillStyle = primaryColor;
    for (let x = -size; x < size * 2; x += 34) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + 17, 0);
      ctx.lineTo(x - 10, size);
      ctx.lineTo(x - 27, size);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // Crisp corner tactical brackets
    ctx.strokeStyle = primaryColor;
    ctx.lineWidth = 10;
    const b = 68;
    const m = 18;
    const corners = [
      [m, m, 1, 1],
      [size - m, m, -1, 1],
      [m, size - m, 1, -1],
      [size - m, size - m, -1, -1]
    ];
    for (const [cx, cy, dx, dy] of corners) {
      ctx.beginPath();
      ctx.moveTo(cx + dx * b, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + dy * b);
      ctx.stroke();
    }

    // Bold stencil site letter
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 265px "Arial Black", Impact, sans-serif';
    ctx.fillStyle = 'rgba(15, 18, 24, 0.55)';
    ctx.fillText(letter, size / 2 + 5, size / 2 - 10);
    ctx.fillStyle = primaryColor;
    ctx.fillText(letter, size / 2, size / 2 - 14);

    // Micro tactical label
    ctx.font = '700 34px monospace';
    ctx.fillStyle = 'rgba(255, 245, 232, 0.9)';
    ctx.fillText(`BOMB SITE ${letter}`, size / 2, size - 82);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    return this._trackTex(tex);
  }

  _createSpawnDecalTexture(label, colorStr, bgStr) {
    const w = 512;
    const h = 256;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = bgStr;
    ctx.fillRect(14, 14, w - 28, h - 28);

    ctx.strokeStyle = colorStr;
    ctx.lineWidth = 6;
    ctx.setLineDash([20, 12]);
    ctx.strokeRect(18, 18, w - 36, h - 36);
    ctx.setLineDash([]);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 48px monospace';
    ctx.fillStyle = colorStr;
    ctx.fillText(label, w / 2, h / 2);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return this._trackTex(tex);
  }

  _buildMap() {
    const worldW = MAP_WIDTH * TILE_SIZE;
    const worldH = MAP_HEIGHT * TILE_SIZE;

    // Outer dark twilight-indigo void apron outside map silhouette
    const apronGeo = this._trackGeo(new THREE.PlaneGeometry(worldW + 96, worldH + 96));
    apronGeo.rotateX(-Math.PI / 2);
    const apronMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x151b29,
        roughness: 0.96,
        metalness: 0.03
      })
    );
    const apronMesh = new THREE.Mesh(apronGeo, apronMat);
    apronMesh.position.y = -0.06;
    this.scene.add(apronMesh);

    // Collect tile coordinates (include floor under slim divider walls so cobblestone meets walls cleanly!)
    const floorCoords = [];
    const wallCells = [];
    const crateCoords = [];
    const siteATiles = [];
    const siteBTiles = [];
    const ctSpawnTiles = [];
    const tSpawnTiles = [];

    for (let gz = 0; gz < MAP_HEIGHT; gz++) {
      for (let gx = 0; gx < MAP_WIDTH; gx++) {
        const ch = MAP_ROWS[gz][gx];
        if (ch === ' ') continue;
        const pos = gridToWorld(gx, gz);
        const shape = ch === '#' ? getWallShape(gx, gz) : 'none';
        if (ch !== '#' || shape === 'thin-h' || shape === 'thin-v') {
          floorCoords.push(pos);
        }
        if (ch === '#') wallCells.push({ gx, gz, x: pos.x, z: pos.z, shape });
        else if (ch === 'C') crateCoords.push(pos);
        else if (ch === 'A') siteATiles.push(pos);
        else if (ch === 'B') siteBTiles.push(pos);
        else if (ch === '1') ctSpawnTiles.push(pos);
        else if (ch === '2') tSpawnTiles.push(pos);
      }
    }

    const dummy = new THREE.Object3D();

    // Instanced Venetian cobblestone & snow floor strictly on playable map tiles
    if (floorCoords.length > 0) {
      const floorTex = this._loadPixelTexture('tile-floor.png', 1, 1, false, true);
      const floorTileGeo = this._trackGeo(new THREE.PlaneGeometry(TILE_SIZE + 0.04, TILE_SIZE + 0.04));
      floorTileGeo.rotateX(-Math.PI / 2);
      const floorMat = this._trackMat(
        new THREE.MeshStandardMaterial({
          map: floorTex,
          roughness: 0.92,
          metalness: 0.02
        })
      );
      const floorInst = new THREE.InstancedMesh(floorTileGeo, floorMat, floorCoords.length);
      floorInst.receiveShadow = true;
      for (let i = 0; i < floorCoords.length; i++) {
        dummy.position.set(floorCoords[i].x, 0, floorCoords[i].z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        floorInst.setMatrixAt(i, dummy.matrix);
      }
      floorInst.instanceMatrix.needsUpdate = true;
      this.scene.add(floorInst);
    }

    // Build Architectural Slim Courtyard Walls (Hollow-Style Parapet) + Varied-Size 3D Pitched-Roof Houses!
    const wallTex = this._loadPixelTexture('tile-wall.png', 1, 1, false, true);
    const roofTex = this._loadPixelTexture('tile-wall-top.png', 0.24, 0.24, true, true);
    roofTex.wrapS = THREE.RepeatWrapping;
    roofTex.wrapT = THREE.RepeatWrapping;
    const redRoofTex = this._loadPixelTexture('tile-roof-red.png', 0.24, 0.24, true, true);
    redRoofTex.wrapS = THREE.RepeatWrapping;
    redRoofTex.wrapT = THREE.RepeatWrapping;

    const wallBodyMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        map: wallTex,
        roughness: 0.86,
        metalness: 0.02
      })
    );
    const roofMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        map: roofTex,
        roughness: 0.76,
        metalness: 0.06
      })
    );
    const redRoofMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        map: redRoofTex,
        roughness: 0.78,
        metalness: 0.05
      })
    );
    const dormerWallMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xdecbb0,
        roughness: 0.85,
        metalness: 0.02
      })
    );
    const dormerWinMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x2c2832,
        roughness: 0.5,
        metalness: 0.2
      })
    );
    const copingMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x9c8b82,
        roughness: 0.82,
        metalness: 0.04
      })
    );
    const ridgeSnowMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe4eaf6,
        roughness: 0.85,
        metalness: 0.02
      })
    );
    const chimneyMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x875442,
        roughness: 0.88,
        metalness: 0.04
      })
    );
    const crysMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xb975ff,
        emissive: 0x7c3aed,
        emissiveIntensity: 0.72,
        roughness: 0.22,
        metalness: 0.25
      })
    );
    const bushMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd48d2a,
        roughness: 0.88,
        metalness: 0.02
      })
    );

    // 1. Pack varied-size 3D Pitched-Roof Houses onto interior solid building blocks & outer perimeter!
    const occupiedByHouse = this._buildPitchedRoofHouses({
      wallBodyMat,
      roofMat,
      redRoofMat,
      dormerWallMat,
      dormerWinMat,
      ridgeSnowMat,
      chimneyMat,
      crysMat,
      bushMat
    });

    // 2. Render remaining '#' wall cells as SLEEK SLIM HOLLOW-COPING COURTYARD WALLS (zero Minecraft cubes!)
    const slimWalls = [];
    const cornerPillars = [];
    const foliageWallSpots = [];

    for (let i = 0; i < wallCells.length; i++) {
      const cell = wallCells[i];
      if (occupiedByHouse.has(`${cell.gx},${cell.gz}`)) continue;

      const hasN = getTile(cell.gx, cell.gz - 1) === '#';
      const hasS = getTile(cell.gx, cell.gz + 1) === '#';
      const hasW = getTile(cell.gx - 1, cell.gz) === '#';
      const hasE = getTile(cell.gx + 1, cell.gz) === '#';
      const deg = (hasN ? 1 : 0) + (hasS ? 1 : 0) + (hasW ? 1 : 0) + (hasE ? 1 : 0);

      if (cell.shape === 'thin-h') {
        slimWalls.push({ x: cell.x, z: cell.z, w: TILE_SIZE + 0.06, d: 0.96, h: 2.75 });
      } else if (cell.shape === 'thin-v') {
        slimWalls.push({ x: cell.x, z: cell.z, w: 0.96, d: TILE_SIZE + 0.06, h: 2.75 });
      } else {
        // Slim connected L-corners / T-junctions / perimeter fence segments instead of chunky 2.6x2.6 cubes!
        const thick = 1.05;
        const halfTile = TILE_SIZE * 0.5;
        cornerPillars.push({ x: cell.x, z: cell.z, w: 1.24, h: 2.98 });

        if (hasE) {
          slimWalls.push({ x: cell.x + halfTile * 0.5, z: cell.z, w: halfTile + 0.1, d: thick, h: 2.75 });
        }
        if (hasW) {
          slimWalls.push({ x: cell.x - halfTile * 0.5, z: cell.z, w: halfTile + 0.1, d: thick, h: 2.75 });
        }
        if (hasS) {
          slimWalls.push({ x: cell.x, z: cell.z + halfTile * 0.5, w: thick, d: halfTile + 0.1, h: 2.75 });
        }
        if (hasN) {
          slimWalls.push({ x: cell.x, z: cell.z - halfTile * 0.5, w: thick, d: halfTile + 0.1, h: 2.75 });
        }
        if (deg === 0) {
          slimWalls.push({ x: cell.x, z: cell.z, w: 1.35, d: 1.35, h: 2.75 });
        }
      }

      if (i % 14 === 5) foliageWallSpots.push(cell);
    }

    // Render slim terracotta walls with hollow recessed parapet coping rails!
    if (slimWalls.length > 0) {
      const unitBox = this._trackGeo(new THREE.BoxGeometry(1, 1, 1));
      const wallInst = new THREE.InstancedMesh(unitBox, wallBodyMat, slimWalls.length);
      wallInst.castShadow = true;
      wallInst.receiveShadow = true;

      // Dual raised hollow-parapet coping rails along each wall top (gives crisp hollow wall profile!)
      const rimInst = new THREE.InstancedMesh(unitBox, copingMat, slimWalls.length * 2);
      rimInst.castShadow = true;
      rimInst.receiveShadow = true;

      let rIdx = 0;
      for (let i = 0; i < slimWalls.length; i++) {
        const seg = slimWalls[i];
        dummy.position.set(seg.x, seg.h * 0.5, seg.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(seg.w, seg.h, seg.d);
        dummy.updateMatrix();
        wallInst.setMatrixAt(i, dummy.matrix);

        // Raised outer stone lips with hollow recessed center channel on top of wall!
        const isHoriz = seg.w >= seg.d;
        const lipH = 0.24;
        const lipThick = 0.22;
        if (isHoriz) {
          const offset = seg.d * 0.5 - lipThick * 0.5;
          dummy.position.set(seg.x, seg.h + lipH * 0.5, seg.z - offset);
          dummy.scale.set(seg.w + 0.04, lipH, lipThick);
          dummy.updateMatrix();
          rimInst.setMatrixAt(rIdx++, dummy.matrix);

          dummy.position.set(seg.x, seg.h + lipH * 0.5, seg.z + offset);
          dummy.updateMatrix();
          rimInst.setMatrixAt(rIdx++, dummy.matrix);
        } else {
          const offset = seg.w * 0.5 - lipThick * 0.5;
          dummy.position.set(seg.x - offset, seg.h + lipH * 0.5, seg.z);
          dummy.scale.set(lipThick, lipH, seg.d + 0.04);
          dummy.updateMatrix();
          rimInst.setMatrixAt(rIdx++, dummy.matrix);

          dummy.position.set(seg.x + offset, seg.h + lipH * 0.5, seg.z);
          dummy.updateMatrix();
          rimInst.setMatrixAt(rIdx++, dummy.matrix);
        }
      }
      wallInst.instanceMatrix.needsUpdate = true;
      rimInst.instanceMatrix.needsUpdate = true;
      this.scene.add(wallInst);
      this.scene.add(rimInst);
    }

    // Render crisp stone corner pilasters joining slim courtyard walls
    if (cornerPillars.length > 0) {
      const pGeo = this._trackGeo(new THREE.BoxGeometry(1, 1, 1));
      const pInst = new THREE.InstancedMesh(pGeo, wallBodyMat, cornerPillars.length);
      pInst.castShadow = true;
      pInst.receiveShadow = true;

      const capInst = new THREE.InstancedMesh(pGeo, copingMat, cornerPillars.length);
      capInst.castShadow = true;
      capInst.receiveShadow = true;

      for (let i = 0; i < cornerPillars.length; i++) {
        const p = cornerPillars[i];
        dummy.position.set(p.x, p.h * 0.5, p.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(p.w, p.h, p.w);
        dummy.updateMatrix();
        pInst.setMatrixAt(i, dummy.matrix);

        dummy.position.set(p.x, p.h + 0.14, p.z);
        dummy.scale.set(p.w + 0.14, 0.24, p.w + 0.14);
        dummy.updateMatrix();
        capInst.setMatrixAt(i, dummy.matrix);
      }
      pInst.instanceMatrix.needsUpdate = true;
      capInst.instanceMatrix.needsUpdate = true;
      this.scene.add(pInst);
      this.scene.add(capInst);
    }

    // Warm autumn-gold foliage clusters resting naturally along courtyard wall ledges
    if (foliageWallSpots.length > 0) {
      const bushGeo = this._trackGeo(new THREE.DodecahedronGeometry(0.56, 0));
      const bushInst = new THREE.InstancedMesh(bushGeo, bushMat, foliageWallSpots.length);
      bushInst.castShadow = true;
      for (let i = 0; i < foliageWallSpots.length; i++) {
        const p = foliageWallSpots[i];
        dummy.position.set(p.x, 3.02, p.z);
        dummy.rotation.set(i * 0.4, i * 0.8, 0);
        dummy.scale.set(1.15, 0.62, 1.05);
        dummy.updateMatrix();
        bushInst.setMatrixAt(i, dummy.matrix);
      }
      bushInst.instanceMatrix.needsUpdate = true;
      this.scene.add(bushInst);
    }

    // Instanced Pale Weathered Sand-Wood Crates + Patina Teal-Green Site Skylight Cover (EXACT match to photo!)
    if (crateCoords.length > 0) {
      const sideTex = this._loadPixelTexture('tile-crate.png', 1, 1, false, true);
      const topTex = this._loadPixelTexture('tile-crate-top.png', 1, 1, false, true);
      const patinaTex = this._loadPixelTexture('tile-crate-patina.png', 1, 1, false, true);
      const sideMat = this._trackMat(
        new THREE.MeshStandardMaterial({
          map: sideTex,
          roughness: 0.84,
          metalness: 0.04
        })
      );
      const topMat = this._trackMat(
        new THREE.MeshStandardMaterial({
          map: topTex,
          roughness: 0.86,
          metalness: 0.03
        })
      );
      const patinaMat = this._trackMat(
        new THREE.MeshStandardMaterial({
          map: patinaTex,
          roughness: 0.68,
          metalness: 0.16
        })
      );
      const woodCrateMats = [sideMat, sideMat, topMat, topMat, sideMat, sideMat];
      const patinaBoxMats = [sideMat, sideMat, patinaMat, topMat, sideMat, sideMat];

      const crateW = TILE_SIZE * 0.86;
      const crateH = 1.68;
      const crateGeo = this._trackGeo(new THREE.BoxGeometry(crateW, crateH, crateW));

      // Split crates: crates near Bomb Site A/B get the signature teal-green oxidized skylight roof!
      const mapInfo = extractMapData();
      const woodList = [];
      const patinaList = [];
      for (const p of crateCoords) {
        const nearA = Math.hypot(p.x - mapInfo.siteA.center.x, p.z - mapInfo.siteA.center.z) < TILE_SIZE * 3.5;
        const nearB = Math.hypot(p.x - mapInfo.siteB.center.x, p.z - mapInfo.siteB.center.z) < TILE_SIZE * 3.5;
        if (nearA || nearB) patinaList.push(p);
        else woodList.push(p);
      }

      if (woodList.length > 0) {
        const woodInst = new THREE.InstancedMesh(crateGeo, woodCrateMats, woodList.length);
        woodInst.castShadow = true;
        woodInst.receiveShadow = true;
        for (let i = 0; i < woodList.length; i++) {
          const p = woodList[i];
          dummy.position.set(p.x, crateH * 0.5, p.z);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          woodInst.setMatrixAt(i, dummy.matrix);
        }
        woodInst.instanceMatrix.needsUpdate = true;
        this.scene.add(woodInst);
      }

      if (patinaList.length > 0) {
        const patInst = new THREE.InstancedMesh(crateGeo, patinaBoxMats, patinaList.length);
        patInst.castShadow = true;
        patInst.receiveShadow = true;
        for (let i = 0; i < patinaList.length; i++) {
          const p = patinaList[i];
          dummy.position.set(p.x, crateH * 0.52, p.z);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(1.04, 1.04, 1.04);
          dummy.updateMatrix();
          patInst.setMatrixAt(i, dummy.matrix);
        }
        patInst.instanceMatrix.needsUpdate = true;
        this.scene.add(patInst);
      }
    }

    // Subtle per-tile floor overlays for Bomb Sites and Spawn Zones
    const tileOverlayGeo = this._trackGeo(new THREE.PlaneGeometry(TILE_SIZE * 0.98, TILE_SIZE * 0.98));
    tileOverlayGeo.rotateX(-Math.PI / 2);

    const addTileOverlays = (coords, color, opacity, yPos) => {
      if (coords.length === 0) return;
      const mat = this._trackMat(
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity,
          depthWrite: false
        })
      );
      const inst = new THREE.InstancedMesh(tileOverlayGeo, mat, coords.length);
      for (let i = 0; i < coords.length; i++) {
        dummy.position.set(coords[i].x, yPos, coords[i].z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      this.scene.add(inst);
    };

    addTileOverlays(siteATiles, 0xff7b29, 0.16, 0.015);
    addTileOverlays(siteBTiles, 0xff4b3a, 0.16, 0.015);
    addTileOverlays(ctSpawnTiles, 0x3888ff, 0.14, 0.014);
    addTileOverlays(tSpawnTiles, 0xf59e0b, 0.14, 0.014);

    // Bomb Site A & B crisp pixel-art decals + warm amber/red site glow
    const mapMeta = extractMapData();
    const buildBombSiteMarker = (site, letter, _primaryCss, _glowCss, lightHex) => {
      const decalTex = this._loadPixelTexture(`decal-site-${letter.toLowerCase()}.png`, 1, 1);
      const decalGeo = this._trackGeo(new THREE.PlaneGeometry(TILE_SIZE * 2.5, TILE_SIZE * 2.5));
      decalGeo.rotateX(-Math.PI / 2);
      const decalMat = this._trackMat(
        new THREE.MeshBasicMaterial({
          map: decalTex,
          transparent: true,
          opacity: 0.96,
          depthWrite: false
        })
      );
      const decalMesh = new THREE.Mesh(decalGeo, decalMat);
      decalMesh.position.set(site.center.x, 0.028, site.center.z);
      this.scene.add(decalMesh);

      const siteLight = new THREE.PointLight(lightHex, 2.2, 13, 1.8);
      siteLight.position.set(site.center.x, 2.4, site.center.z);
      this.scene.add(siteLight);
    };

    buildBombSiteMarker(
      mapMeta.siteA,
      'A',
      'rgba(255, 166, 56, 0.95)',
      'rgba(255, 132, 36, 0.12)',
      0xff8a2b
    );
    buildBombSiteMarker(
      mapMeta.siteB,
      'B',
      'rgba(255, 92, 68, 0.95)',
      'rgba(255, 68, 48, 0.12)',
      0xff5238
    );

    // Spawn zone subtle floor decals
    const addSpawnDecal = (tiles, label, colorCss, bgCss) => {
      if (tiles.length === 0) return;
      const cx = tiles.reduce((s, p) => s + p.x, 0) / tiles.length;
      const cz = tiles.reduce((s, p) => s + p.z, 0) / tiles.length;
      const tex = this._createSpawnDecalTexture(label, colorCss, bgCss);
      const geo = this._trackGeo(new THREE.PlaneGeometry(TILE_SIZE * 4.4, TILE_SIZE * 1.7));
      geo.rotateX(-Math.PI / 2);
      const mat = this._trackMat(
        new THREE.MeshBasicMaterial({
          map: tex,
          transparent: true,
          opacity: 0.72,
          depthWrite: false
        })
      );
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(cx, 0.022, cz);
      this.scene.add(mesh);
    };

    addSpawnDecal(ctSpawnTiles, 'VANGUARD BASE', 'rgba(92, 174, 255, 0.85)', 'rgba(38, 118, 240, 0.08)');
    addSpawnDecal(tSpawnTiles, 'PHANTOM BASE', 'rgba(255, 184, 72, 0.85)', 'rgba(245, 152, 24, 0.08)');
  }

  /**
   * Automatically packs varied-size 3D pitched-roof Venetian houses (cottages, townhouses,
   * villas, and corner towers) onto interior solid building blocks & the outer perimeter of the map!
   * Returns a Set of "gx,gz" wall cells already covered by house facades.
   */
  _buildPitchedRoofHouses({
    wallBodyMat,
    roofMat,
    redRoofMat,
    dormerWallMat,
    dormerWinMat,
    ridgeSnowMat,
    chimneyMat,
    crysMat,
    bushMat
  }) {
    const occupied = new Set();
    const houseGroup = new THREE.Group();

    // Deterministic pseudo-random helper for varied architectural roof sizes & heights
    let seed = 4242;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    // Eligible cell for a house footprint: any solid void (' ') or thick '#' (not a thin corridor divider!)
    // within 4 tiles of playable floor so we frame the entire town cleanly without wasted off-screen meshes.
    const isNearPlayable = (gx, gz) => {
      for (let dz = -4; dz <= 4; dz++) {
        for (let dx = -4; dx <= 4; dx++) {
          const nx = gx + dx;
          const nz = gz + dz;
          if (nx < 0 || nx >= MAP_WIDTH || nz < 0 || nz >= MAP_HEIGHT) continue;
          const t = getTile(nx, nz);
          if (t !== '#' && t !== ' ') return true;
        }
      }
      return false;
    };

    const canPlaceHouseCell = (gx, gz) => {
      if (occupied.has(`${gx},${gz}`)) return false;
      if (gx < -2 || gx >= MAP_WIDTH + 2 || gz < -2 || gz >= MAP_HEIGHT + 2) return false;
      if (!isNearPlayable(gx, gz)) return false;
      if (gx < 0 || gx >= MAP_WIDTH || gz < 0 || gz >= MAP_HEIGHT) return true; // outer town border
      const t = getTile(gx, gz);
      if (t === ' ') return true;
      if (t === '#') {
        const shape = getWallShape(gx, gz);
        return shape === 'solid';
      }
      return false;
    };

    // Varied house footprint templates (width x depth in tiles) — ordered from villas to cozy cottages
    const sizePool = [
      [4, 3],
      [3, 4],
      [5, 3],
      [3, 5],
      [3, 3],
      [4, 2],
      [2, 4],
      [3, 2],
      [2, 3],
      [2, 2]
    ];

    const houses = [];
    for (let gz = -2; gz < MAP_HEIGHT + 2; gz++) {
      for (let gx = -2; gx < MAP_WIDTH + 2; gx++) {
        if (!canPlaceHouseCell(gx, gz)) continue;

        // Shuffle starting preference per position so adjacent houses have genuinely different sizes!
        const startIdx = Math.floor(rand() * sizePool.length);
        let chosen = null;

        for (let attempt = 0; attempt < sizePool.length; attempt++) {
          const [w, d] = sizePool[(startIdx + attempt) % sizePool.length];
          let fits = true;
          for (let dz = 0; dz < d && fits; dz++) {
            for (let dx = 0; dx < w && fits; dx++) {
              if (!canPlaceHouseCell(gx + dx, gz + dz)) fits = false;
            }
          }
          if (fits) {
            chosen = { gx, gz, w, d };
            break;
          }
        }

        if (!chosen) continue;

        for (let dz = 0; dz < chosen.d; dz++) {
          for (let dx = 0; dx < chosen.w; dx++) {
            occupied.add(`${chosen.gx + dx},${chosen.gz + dz}`);
          }
        }
        houses.push(chosen);
      }
    }

    // Helper: create a pitched triangular gable roof geometry spanning (spanW x spanD) with height roofH
    const createPitchedRoofGeo = (spanW, spanD, roofH, ridgeAlongX) => {
      const shape = new THREE.Shape();
      if (ridgeAlongX) {
        // Cross section in ZY extruded along X
        shape.moveTo(-spanD * 0.5, 0);
        shape.lineTo(spanD * 0.5, 0);
        shape.lineTo(0, roofH);
        shape.closePath();
        const geo = new THREE.ExtrudeGeometry(shape, {
          depth: spanW,
          bevelEnabled: false,
          steps: 1
        });
        // Rotate so extrusion depth runs along X centered at 0, triangle spans Z, peak points +Y
        geo.translate(0, 0, -spanW * 0.5);
        geo.rotateY(Math.PI * 0.5);
        return this._trackGeo(geo);
      } else {
        // Cross section in XY extruded along Z
        shape.moveTo(-spanW * 0.5, 0);
        shape.lineTo(spanW * 0.5, 0);
        shape.lineTo(0, roofH);
        shape.closePath();
        const geo = new THREE.ExtrudeGeometry(shape, {
          depth: spanD,
          bevelEnabled: false,
          steps: 1
        });
        geo.translate(0, 0, -spanD * 0.5);
        return this._trackGeo(geo);
      }
    };

    const crysGeo = this._trackGeo(new THREE.ConeGeometry(0.48, 2.2, 5));
    const bushGeo = this._trackGeo(new THREE.DodecahedronGeometry(0.66, 0));

    for (let i = 0; i < houses.length; i++) {
      const h = houses[i];
      const worldW = h.w * TILE_SIZE - 0.14;
      const worldD = h.d * TILE_SIZE - 0.14;
      const p0 = gridToWorld(h.gx, h.gz);
      const p1 = gridToWorld(h.gx + h.w - 1, h.gz + h.d - 1);
      const cx = (p0.x + p1.x) * 0.5;
      const cz = (p0.z + p1.z) * 0.5;

      // Varied building wall height & roof pitch for rich European skyline!
      const isTower = h.w === 2 && h.d === 2 && rand() < 0.35;
      const wallH = isTower ? 4.8 + rand() * 1.1 : 3.1 + rand() * 1.45;
      const roofH = isTower ? 2.5 : Math.min(2.6, Math.min(worldW, worldD) * 0.34 + 0.55);

      // 1. Terracotta Stucco Building Facade
      const bodyGeo = this._trackGeo(new THREE.BoxGeometry(worldW, wallH, worldD));
      const bodyMesh = new THREE.Mesh(bodyGeo, wallBodyMat);
      bodyMesh.position.set(cx, wallH * 0.5, cz);
      bodyMesh.castShadow = true;
      bodyMesh.receiveShadow = true;
      houseGroup.add(bodyMesh);

      // 2. Pitched Teal-Blue or Warm Terracotta-Red Roof + Cute 3D Dormer Windows!
      const eavePad = 0.36;
      const useRedRoof = !isTower && rand() < 0.28;
      const chosenRoofMat = useRedRoof ? redRoofMat : roofMat;

      if (isTower) {
        const coneGeo = this._trackGeo(
          new THREE.ConeGeometry(Math.max(worldW, worldD) * 0.64, roofH, 6)
        );
        const coneMesh = new THREE.Mesh(coneGeo, chosenRoofMat);
        coneMesh.position.set(cx, wallH + roofH * 0.5 - 0.05, cz);
        coneMesh.castShadow = true;
        coneMesh.receiveShadow = true;
        houseGroup.add(coneMesh);
      } else {
        const ridgeAlongX = worldW >= worldD;
        const rW = worldW + eavePad;
        const rD = worldD + eavePad;
        const roofGeo = createPitchedRoofGeo(rW, rD, roofH, ridgeAlongX);
        const roofMesh = new THREE.Mesh(roofGeo, chosenRoofMat);
        roofMesh.position.set(cx, wallH - 0.04, cz);
        roofMesh.castShadow = true;
        roofMesh.receiveShadow = true;
        houseGroup.add(roofMesh);

        // Snow-capped roof ridge beam along the peak
        const ridgeLen = ridgeAlongX ? rW + 0.08 : rD + 0.08;
        const ridgeGeo = this._trackGeo(
          new THREE.BoxGeometry(ridgeAlongX ? ridgeLen : 0.28, 0.2, ridgeAlongX ? 0.28 : ridgeLen)
        );
        const ridgeMesh = new THREE.Mesh(ridgeGeo, ridgeSnowMat);
        ridgeMesh.position.set(cx, wallH + roofH + 0.02, cz);
        houseGroup.add(ridgeMesh);

        // Add 1-2 signature European 3D Dormer Windows projecting out of the roof slope!
        const longSpan = ridgeAlongX ? worldW : worldD;
        const shortSpan = ridgeAlongX ? worldD : worldW;
        if (longSpan >= 6.5 && shortSpan >= 4.5) {
          const dormerCount = longSpan >= 9.5 ? 2 : 1;
          for (let dIdx = 0; dIdx < dormerCount; dIdx++) {
            const along =
              dormerCount === 1
                ? 0
                : (dIdx === 0 ? -0.26 : 0.26) * longSpan;
            const sideSign = dIdx % 2 === 0 ? 1 : -1;
            const dormerGroup = new THREE.Group();

            const dBody = new THREE.Mesh(
              this._trackGeo(new THREE.BoxGeometry(1.15, 0.95, 1.05)),
              dormerWallMat
            );
            const dWin = new THREE.Mesh(
              this._trackGeo(new THREE.BoxGeometry(0.62, 0.56, 1.08)),
              dormerWinMat
            );
            const dCap = new THREE.Mesh(
              createPitchedRoofGeo(1.38, 1.32, 0.52, false),
              chosenRoofMat
            );
            dCap.position.set(0, 0.44, 0);
            dormerGroup.add(dBody, dWin, dCap);

            if (ridgeAlongX) {
              dormerGroup.position.set(cx + along, wallH + roofH * 0.42, cz + sideSign * (shortSpan * 0.28));
            } else {
              dormerGroup.rotation.y = Math.PI * 0.5;
              dormerGroup.position.set(cx + sideSign * (shortSpan * 0.28), wallH + roofH * 0.42, cz + along);
            }
            houseGroup.add(dormerGroup);
          }
        }
      }

      // 3. Stone Chimney on ~55% of houses
      if (!isTower && rand() < 0.55) {
        const chGeo = this._trackGeo(new THREE.BoxGeometry(0.58, 1.35, 0.58));
        const ch = new THREE.Mesh(chGeo, chimneyMat);
        ch.position.set(
          cx + (rand() - 0.5) * worldW * 0.45,
          wallH + roofH * 0.65,
          cz + (rand() - 0.5) * worldD * 0.45
        );
        ch.castShadow = true;
        houseGroup.add(ch);
      }

      // 4. Glowing Purple Crystal Spire clusters on ~22% of rooftops (iconic Winter Venice skyline!)
      if (rand() < 0.22) {
        const c1 = new THREE.Mesh(crysGeo, crysMat);
        c1.position.set(cx + (rand() - 0.5) * worldW * 0.3, wallH + roofH + 0.65, cz);
        c1.rotation.set(0.18, rand() * 3, -0.2);
        const c2 = new THREE.Mesh(crysGeo, crysMat);
        c2.position.set(c1.position.x + 0.4, wallH + roofH + 0.35, cz - 0.25);
        c2.scale.set(0.68, 0.72, 0.68);
        c2.rotation.set(-0.25, rand() * 3, 0.26);
        houseGroup.add(c1, c2);
      }

      // 5. Occasional Autumn-Gold Foliage cluster near lower roof eaves
      if (rand() < 0.26) {
        const bush = new THREE.Mesh(bushGeo, bushMat);
        bush.position.set(
          cx + (rand() < 0.5 ? -1 : 1) * (worldW * 0.45),
          wallH + 0.12,
          cz + (rand() - 0.5) * worldD * 0.4
        );
        bush.scale.set(1.2, 0.65, 1.1);
        houseGroup.add(bush);
      }
    }

    this.scene.add(houseGroup);
    return occupied;
  }

  _buildVisionCone() {
    this.visionConeGroup = new THREE.Group();
    this.visionConeGroup.visible = false;

    // 1. Forward Vision Cone (CONE_RAYS rays -> CONE_RAYS + 2 vertices)
    const coneVertCount = CONE_RAYS + 2;
    const conePositions = new Float32Array(coneVertCount * 3);
    const coneColors = new Float32Array(coneVertCount * 3);
    const coneIndices = [];
    for (let i = 0; i < CONE_RAYS; i++) {
      // Winding (0, i+2, i+1) faces +Y
      coneIndices.push(0, i + 2, i + 1);
    }

    const coneGeo = this._trackGeo(new THREE.BufferGeometry());
    coneGeo.setAttribute('position', new THREE.BufferAttribute(conePositions, 3));
    coneGeo.setAttribute('color', new THREE.BufferAttribute(coneColors, 3));
    coneGeo.setIndex(coneIndices);

    const coneMat = this._trackMat(
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.19,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide
      })
    );

    this.visionConeMesh = new THREE.Mesh(coneGeo, coneMat);
    this.visionConeMesh.frustumCulled = false;
    this.visionConeMesh.renderOrder = 4;
    this.visionConeGroup.add(this.visionConeMesh);

    // 2. Close 360° Tactical Awareness Circle (CIRCLE_RAYS rays)
    const circleVertCount = CIRCLE_RAYS + 2;
    const circlePositions = new Float32Array(circleVertCount * 3);
    const circleColors = new Float32Array(circleVertCount * 3);
    const circleIndices = [];
    for (let i = 0; i < CIRCLE_RAYS; i++) {
      circleIndices.push(0, i + 2, i + 1);
    }

    const circleGeo = this._trackGeo(new THREE.BufferGeometry());
    circleGeo.setAttribute('position', new THREE.BufferAttribute(circlePositions, 3));
    circleGeo.setAttribute('color', new THREE.BufferAttribute(circleColors, 3));
    circleGeo.setIndex(circleIndices);

    const circleMat = this._trackMat(
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.14,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide
      })
    );

    this.awarenessCircleMesh = new THREE.Mesh(circleGeo, circleMat);
    this.awarenessCircleMesh.frustumCulled = false;
    this.awarenessCircleMesh.renderOrder = 3;
    this.visionConeGroup.add(this.awarenessCircleMesh);

    // 3. Weapon Range Indicator (crisp thick 3D circle around character scaled to equipped gun + aim laser)
    this.rangeIndicatorGroup = new THREE.Group();
    this._currentDisplayRange = 16.5;

    // Thick visible range ring ribbon (built as a 96-segment flat ring updated in-place for crisp constant width!)
    const RING_SEGS = 96;
    const bandVertCount = (RING_SEGS + 1) * 2;
    const bandPositions = new Float32Array(bandVertCount * 3);
    const bandIndices = [];
    for (let i = 0; i < RING_SEGS; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      bandIndices.push(a, c, b, b, c, d);
    }
    const bandGeo = this._trackGeo(new THREE.BufferGeometry());
    bandGeo.setAttribute('position', new THREE.BufferAttribute(bandPositions, 3));
    bandGeo.setIndex(bandIndices);
    this.rangeRingMat = this._trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xfbbf24,
        transparent: true,
        opacity: 0.68,
        depthWrite: false,
        side: THREE.DoubleSide
      })
    );
    this.rangeRingMesh = new THREE.Mesh(bandGeo, this.rangeRingMat);
    this.rangeRingMesh.frustumCulled = false;
    this.rangeRingMesh.renderOrder = 6;
    this._rangeRingSegs = RING_SEGS;
    this.rangeIndicatorGroup.add(this.rangeRingMesh);

    // Subtle soft circular area fill inside the gun's effective range
    const fillGeo = this._trackGeo(new THREE.CircleGeometry(1, 64));
    fillGeo.rotateX(-Math.PI / 2);
    this.rangeFillMat = this._trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xfbbf24,
        transparent: true,
        opacity: 0.055,
        depthWrite: false,
        side: THREE.DoubleSide
      })
    );
    this.rangeFillMesh = new THREE.Mesh(fillGeo, this.rangeFillMat);
    this.rangeFillMesh.renderOrder = 3;
    this.rangeIndicatorGroup.add(this.rangeFillMesh);

    const aimPos = new Float32Array(2 * 3);
    const aimGeo = this._trackGeo(new THREE.BufferGeometry());
    aimGeo.setAttribute('position', new THREE.BufferAttribute(aimPos, 3));
    this.aimLineMat = this._trackMat(
      new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.58,
        depthWrite: false
      })
    );
    this.aimLine = new THREE.Line(aimGeo, this.aimLineMat);
    this.aimLine.frustumCulled = false;
    this.aimLine.renderOrder = 7;
    this.rangeIndicatorGroup.add(this.aimLine);

    const dotGeo = this._trackGeo(new THREE.RingGeometry(0.16, 0.32, 20));
    dotGeo.rotateX(-Math.PI / 2);
    this.aimDotMat = this._trackMat(
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.9,
        depthWrite: false
      })
    );
    this.aimDotMesh = new THREE.Mesh(dotGeo, this.aimDotMat);
    this.aimDotMesh.renderOrder = 8;
    this.rangeIndicatorGroup.add(this.aimDotMesh);

    this.visionConeGroup.add(this.rangeIndicatorGroup);
    this.scene.add(this.visionConeGroup);
  }

  _buildPlantedBomb() {
    const group = new THREE.Group();
    group.visible = false;

    const chargeGeo = this._trackGeo(new THREE.BoxGeometry(0.42, 0.16, 0.28));
    const chargeMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x4c5440,
        roughness: 0.72,
        metalness: 0.22
      })
    );
    const chargeMesh = new THREE.Mesh(chargeGeo, chargeMat);
    chargeMesh.castShadow = true;
    chargeMesh.receiveShadow = true;
    group.add(chargeMesh);

    const keypadGeo = this._trackGeo(new THREE.BoxGeometry(0.18, 0.03, 0.16));
    const keypadMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1a261f,
        roughness: 0.4,
        metalness: 0.4
      })
    );
    const keypad = new THREE.Mesh(keypadGeo, keypadMat);
    keypad.position.set(0.06, 0.085, 0);
    group.add(keypad);

    // Pulsing red LED sphere
    const ledGeo = this._trackGeo(new THREE.SphereGeometry(0.065, 10, 10));
    this.bombLedMat = this._trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xff2222
      })
    );
    this.bombLedMesh = new THREE.Mesh(ledGeo, this.bombLedMat);
    this.bombLedMesh.position.set(-0.1, 0.12, 0);
    group.add(this.bombLedMesh);

    // Subtle pulsing ground alert ring
    this.bombAlertRingMat = this._trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xff2e2e,
        transparent: true,
        opacity: 0.35,
        depthWrite: false
      })
    );
    this.bombAlertRing = new THREE.Mesh(this.effectRingGeo, this.bombAlertRingMat);
    this.bombAlertRing.position.set(0, -0.06, 0);
    group.add(this.bombAlertRing);

    // PointLight beacon
    this.bombPointLight = new THREE.PointLight(0xff2222, 0, 10, 1.8);
    this.bombPointLight.position.set(0, 0.42, 0);
    group.add(this.bombPointLight);

    this.plantedBombGroup = group;
    this.scene.add(group);
  }

  createActorMesh(actor) {
    const group = new THREE.Group();
    const isPlayer = Boolean(actor.isPlayer);
    const isCT = (actor.team || '').toUpperCase() === 'CT';

    // Ground tactical ring
    const ringHex = isPlayer ? 0x22f5c8 : isCT ? 0x3b82f6 : 0xf95b3c;
    const ringMat = this._trackMat(
      new THREE.MeshBasicMaterial({
        color: ringHex,
        transparent: true,
        opacity: isPlayer ? 0.92 : 0.76,
        depthWrite: false
      })
    );
    const ringMesh = new THREE.Mesh(this.actorRingGeo, ringMat);
    ringMesh.position.y = 0.04;
    group.add(ringMesh);

    // Forward direction chevron on player ring
    if (isPlayer) {
      const pointerMat = this._trackMat(
        new THREE.MeshBasicMaterial({
          color: 0x6dffdf,
          transparent: true,
          opacity: 0.95,
          depthWrite: false,
          side: THREE.DoubleSide
        })
      );
      const pointer = new THREE.Mesh(this.actorPointerGeo, pointerMat);
      pointer.position.set(0.78, 0.005, 0);
      ringMesh.add(pointer);
    }

    // Valorant-style Red Enemy Highlight Aura (shown dynamically ONLY on live enemies!)
    const enemyAuraGroup = new THREE.Group();
    enemyAuraGroup.visible = false;
    group.add(enemyAuraGroup);

    // 1. Soft crimson radial silhouette aura sprite hugging the character torso & head
    if (!this._enemyAuraTex) {
      const ac = document.createElement('canvas');
      ac.width = 128;
      ac.height = 192;
      const actx = ac.getContext('2d');
      const g = actx.createRadialGradient(64, 96, 14, 64, 96, 62);
      g.addColorStop(0.0, 'rgba(255, 36, 64, 0.34)');
      g.addColorStop(0.45, 'rgba(255, 32, 58, 0.42)');
      g.addColorStop(0.74, 'rgba(239, 28, 52, 0.24)');
      g.addColorStop(1.0, 'rgba(220, 20, 44, 0.0)');
      actx.fillStyle = g;
      actx.fillRect(0, 0, 128, 192);
      this._enemyAuraTex = this._trackTex(new THREE.CanvasTexture(ac));
      this._enemyAuraTex.colorSpace = THREE.SRGBColorSpace;
    }
    const auraSpriteMat = this._trackMat(
      new THREE.SpriteMaterial({
        map: this._enemyAuraTex,
        color: 0xff2a46,
        transparent: true,
        opacity: 0.88,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    const auraSprite = new THREE.Sprite(auraSpriteMat);
    auraSprite.position.set(0, 1.15, 0);
    auraSprite.scale.set(1.75, 2.5, 1);
    enemyAuraGroup.add(auraSprite);

    // 2. Crisp BackSide red rim-outline capsule shell around operator silhouette (Valorant outline feel!)
    const auraShellMat = this._trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xff2442,
        transparent: true,
        opacity: 0.34,
        side: THREE.BackSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    const auraShell = new THREE.Mesh(
      this._trackGeo(new THREE.CapsuleGeometry(0.58, 0.92, 6, 12)),
      auraShellMat
    );
    auraShell.position.set(0, 1.06, 0);
    enemyAuraGroup.add(auraShell);

    // 3. Outer glowing crimson ground halo ring under feet
    const auraHaloMat = this._trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xff2644,
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    const auraHalo = new THREE.Mesh(this.effectRingGeo, auraHaloMat);
    auraHalo.position.y = 0.055;
    auraHalo.scale.set(0.92, 1, 0.92);
    enemyAuraGroup.add(auraHalo);

    // Operator body group (local forward = +X, up = +Y, right = +Z)
    // Sculpted 3D articulated miniature tactical soldier matching angled top-down combat stance
    const bodyGroup = new THREE.Group();
    bodyGroup.scale.set(1.18, 1.18, 1.18);
    group.add(bodyGroup);

    const roleId = actor.agentRole || 'duelist';
    const roleDef = AGENT_ROLES[roleId] || AGENT_ROLES.duelist;
    const roleHex = roleDef.colorHex || 0xff4655;

    // Distinct role-driven color palettes + subtle CT/T team tinting so BOTH role and team read instantly!
    const roleStyles = {
      duelist: {
        uniform: isCT ? 0x262b36 : 0x382628,
        pants: isCT ? 0x1d232e : 0x2a1d1f,
        vest: 0x171a22,
        helm: 0xe6edf5, // White/silver swept hair!
        boot: 0x241d22,
        scaleX: 1.12,
        scaleY: 1.16,
        scaleZ: 1.06 // Lean agile striker build
      },
      controller: {
        uniform: isCT ? 0x241f38 : 0x331f36,
        pants: isCT ? 0x181526 : 0x241526,
        vest: 0x1a132b,
        helm: 0x2e1c52, // Deep violet tactical hood/cowl!
        boot: 0x1e1829,
        scaleX: 1.16,
        scaleY: 1.18,
        scaleZ: 1.16
      },
      initiator: {
        uniform: isCT ? 0x264154 : 0x453b2e,
        pants: isCT ? 0x1e303d : 0x332c22,
        vest: 0x182630,
        helm: isCT ? 0x2a4559 : 0x4f4335, // Tactical recon cap/fast-helm
        boot: 0x3d2a1f,
        scaleX: 1.18,
        scaleY: 1.18,
        scaleZ: 1.18
      },
      sentinel: {
        uniform: isCT ? 0x2c423b : 0x423e2e,
        pants: isCT ? 0x22302d : 0x332f23,
        vest: 0x1e2629,
        helm: 0x2f3b3a, // Heavy juggernaut ballistic helm
        boot: 0x292d30,
        scaleX: 1.24,
        scaleY: 1.22,
        scaleZ: 1.32 // Broad heavy-armored guardian build!
      }
    };
    const rs = roleStyles[roleId] || roleStyles.duelist;
    bodyGroup.scale.set(rs.scaleX, rs.scaleY, rs.scaleZ);

    const uniformHex = rs.uniform;
    const pantsHex = rs.pants;
    const vestHex = rs.vest;
    const helmHex = rs.helm;
    const bootHex = rs.boot;
    const skinHex = 0xdba984;

    const makeStdMat = (hex, roughness = 0.78, metalness = 0.08) => {
      const m = this._trackMat(new THREE.MeshStandardMaterial({ color: hex, roughness, metalness }));
      m.userData.baseColor = new THREE.Color(hex);
      return m;
    };

    const uniformMat = makeStdMat(uniformHex, 0.8, 0.06);
    const pantsMat = makeStdMat(pantsHex, 0.84, 0.05);
    const vestMat = makeStdMat(vestHex, 0.68, 0.16);
    const helmMat = makeStdMat(helmHex, roleId === 'sentinel' ? 0.42 : 0.62, roleId === 'sentinel' ? 0.34 : 0.12);
    const bootMat = makeStdMat(bootHex, 0.65, 0.1);
    const skinMat = makeStdMat(skinHex, 0.75, 0.02);
    const roleAccentMat = makeStdMat(roleHex, 0.42, 0.22);
    const darkVoidMat = makeStdMat(0x0c0914, 0.9, 0.05);
    const visorMat = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: roleHex,
        emissive: roleHex,
        emissiveIntensity: 0.75,
        roughness: 0.22,
        metalness: 0.3
      })
    );
    visorMat.userData.baseColor = new THREE.Color(roleHex);

    const bodyMaterials = [
      uniformMat,
      pantsMat,
      vestMat,
      helmMat,
      bootMat,
      skinMat,
      roleAccentMat,
      darkVoidMat,
      visorMat
    ];

    // Helper to build articulated leg (hip -> thigh -> knee -> shin -> combat boot)
    const buildLeg = (sideZ) => {
      const hipPivot = new THREE.Group();
      hipPivot.position.set(-0.04, 0.72, sideZ);

      const thighGeo = this._trackGeo(new THREE.CapsuleGeometry(0.115, 0.24, 5, 8));
      const thigh = new THREE.Mesh(thighGeo, pantsMat);
      thigh.position.set(0.03, -0.18, 0);
      thigh.rotation.z = 0.18;
      thigh.castShadow = true;
      hipPivot.add(thigh);

      const kneePivot = new THREE.Group();
      kneePivot.position.set(0.06, -0.34, 0);
      hipPivot.add(kneePivot);

      const shinGeo = this._trackGeo(new THREE.CapsuleGeometry(0.095, 0.24, 5, 8));
      const shin = new THREE.Mesh(shinGeo, pantsMat);
      shin.position.set(-0.02, -0.16, 0);
      shin.rotation.z = -0.12;
      shin.castShadow = true;
      kneePivot.add(shin);

      // Chunky brown leather combat boot extending forward (+X)
      const bootGeo = this._trackGeo(new THREE.BoxGeometry(0.32, 0.13, 0.16));
      const boot = new THREE.Mesh(bootGeo, bootMat);
      boot.position.set(0.06, -0.33, 0);
      boot.castShadow = true;
      kneePivot.add(boot);

      return { hipPivot, kneePivot };
    };

    const leftLegRig = buildLeg(-0.21);
    const rightLegRig = buildLeg(0.21);
    // Athletic wide combat stance (splayed outward slightly like miniature soldiers)
    leftLegRig.hipPivot.rotation.x = 0.16;
    rightLegRig.hipPivot.rotation.x = -0.16;
    bodyGroup.add(leftLegRig.hipPivot, rightLegRig.hipPivot);

    // Pelvis / Belt
    const pelvisGeo = this._trackGeo(new THREE.CylinderGeometry(0.24, 0.22, 0.2, 10));
    const pelvis = new THREE.Mesh(pelvisGeo, pantsMat);
    pelvis.position.set(-0.04, 0.76, 0);
    pelvis.castShadow = true;
    bodyGroup.add(pelvis);

    // Upper body group (leans slightly forward into tactical firing stance)
    const upperBodyGroup = new THREE.Group();
    upperBodyGroup.position.set(-0.03, 0.82, 0);
    upperBodyGroup.rotation.z = -0.18; // Forward combat lean along +X
    bodyGroup.add(upperBodyGroup);

    // Sculpted Torso + Broad Rounded Shoulders
    const chestGeo = this._trackGeo(new THREE.CapsuleGeometry(0.24, 0.28, 6, 10));
    const chest = new THREE.Mesh(chestGeo, uniformMat);
    chest.position.set(0.02, 0.26, 0);
    chest.scale.set(0.86, 1.0, 1.28); // Broad military shoulders across Z
    chest.castShadow = true;
    chest.receiveShadow = true;
    upperBodyGroup.add(chest);

    // Tactical Rig / Webbing Vest
    const rigGeo = this._trackGeo(new THREE.BoxGeometry(0.36, 0.36, 0.44));
    const rig = new THREE.Mesh(rigGeo, vestMat);
    rig.position.set(0.04, 0.25, 0);
    rig.castShadow = true;
    upperBodyGroup.add(rig);

    // Role-Distinct Shoulders, Back Gear, Cloak/Scarf & Armor!
    let flutterMesh = null;

    if (roleId === 'duelist') {
      // DUELIST (BLAZE): Sleek crimson collar, swept shoulder blades & twin fluttering speed-scarf tails!
      const collarGeo = this._trackGeo(new THREE.TorusGeometry(0.24, 0.055, 6, 14));
      collarGeo.rotateX(Math.PI / 2);
      const collar = new THREE.Mesh(collarGeo, roleAccentMat);
      collar.position.set(0.02, 0.44, 0);
      upperBodyGroup.add(collar);

      const stripeGeo = this._trackGeo(new THREE.BoxGeometry(0.24, 0.08, 0.08));
      const stL = new THREE.Mesh(stripeGeo, roleAccentMat);
      stL.position.set(0.03, 0.4, -0.32);
      const stR = new THREE.Mesh(stripeGeo, roleAccentMat);
      stR.position.set(0.03, 0.4, 0.32);
      upperBodyGroup.add(stL, stR);

      // Twin animated speed-scarf tails trailing back (-X)
      const scarfGroup = new THREE.Group();
      scarfGroup.position.set(-0.2, 0.42, 0);
      const tailGeo = this._trackGeo(new THREE.BoxGeometry(0.54, 0.05, 0.13));
      const tail1 = new THREE.Mesh(tailGeo, roleAccentMat);
      tail1.position.set(-0.26, -0.04, -0.08);
      tail1.rotation.set(0, 0.16, 0.28);
      const tail2 = new THREE.Mesh(tailGeo, visorMat);
      tail2.position.set(-0.22, -0.06, 0.09);
      tail2.rotation.set(0, -0.18, 0.22);
      scarfGroup.add(tail1, tail2);
      upperBodyGroup.add(scarfGroup);
      flutterMesh = scarfGroup;
    } else if (roleId === 'controller') {
      // CONTROLLER (VAPOR): Draped mystic shoulder cowl, flared shadow cape & twin glowing violet smoke canisters!
      const mantleGeo = this._trackGeo(new THREE.CylinderGeometry(0.26, 0.42, 0.22, 12));
      const mantle = new THREE.Mesh(mantleGeo, helmMat);
      mantle.position.set(-0.02, 0.38, 0);
      mantle.castShadow = true;
      upperBodyGroup.add(mantle);

      const capeGroup = new THREE.Group();
      capeGroup.position.set(-0.2, 0.38, 0);
      const capeGeo = this._trackGeo(new THREE.BoxGeometry(0.08, 0.62, 0.56));
      const cape = new THREE.Mesh(capeGeo, helmMat);
      cape.position.set(-0.14, -0.26, 0);
      cape.rotation.z = -0.34;
      cape.castShadow = true;
      const capeTrimGeo = this._trackGeo(new THREE.BoxGeometry(0.09, 0.08, 0.57));
      const capeTrim = new THREE.Mesh(capeTrimGeo, visorMat);
      capeTrim.position.set(-0.24, -0.54, 0);
      capeTrim.rotation.z = -0.34;
      capeGroup.add(cape, capeTrim);
      upperBodyGroup.add(capeGroup);
      flutterMesh = capeGroup;

      // Twin glowing smoke orb canisters on back
      const orbGeo = this._trackGeo(new THREE.SphereGeometry(0.11, 10, 8));
      const orbL = new THREE.Mesh(orbGeo, visorMat);
      orbL.position.set(-0.32, 0.32, -0.16);
      const orbR = new THREE.Mesh(orbGeo, visorMat);
      orbR.position.set(-0.32, 0.32, 0.16);
      upperBodyGroup.add(orbL, orbR);
    } else if (roleId === 'initiator') {
      // INITIATOR (PULSE): Asymmetric glowing cyan scout pauldron, tactical recon pack + radar dish & whip antenna!
      const pauldronGeo = this._trackGeo(new THREE.SphereGeometry(0.16, 10, 8));
      const leftPad = new THREE.Mesh(pauldronGeo, roleAccentMat);
      leftPad.position.set(0.03, 0.38, -0.34);
      leftPad.scale.set(1.15, 0.72, 0.9);
      upperBodyGroup.add(leftPad);

      const chestCoreGeo = this._trackGeo(new THREE.BoxGeometry(0.08, 0.12, 0.16));
      const chestCore = new THREE.Mesh(chestCoreGeo, visorMat);
      chestCore.position.set(0.22, 0.3, 0);
      upperBodyGroup.add(chestCore);

      const packGeo = this._trackGeo(new THREE.BoxGeometry(0.24, 0.38, 0.34));
      const backpack = new THREE.Mesh(packGeo, vestMat);
      backpack.position.set(-0.25, 0.27, 0);
      backpack.castShadow = true;
      upperBodyGroup.add(backpack);

      const dishGeo = this._trackGeo(new THREE.CylinderGeometry(0.14, 0.06, 0.08, 10));
      dishGeo.rotateZ(Math.PI / 2);
      const dish = new THREE.Mesh(dishGeo, visorMat);
      dish.position.set(-0.38, 0.34, 0.06);
      const antGeo = this._trackGeo(new THREE.CylinderGeometry(0.016, 0.022, 0.68, 6));
      const ant = new THREE.Mesh(antGeo, visorMat);
      ant.position.set(-0.32, 0.66, -0.13);
      ant.rotation.z = 0.2;
      upperBodyGroup.add(dish, ant);
    } else {
      // SENTINEL (AEGIS): Heavy oversized emerald armored shoulder pauldrons + glowing hexagonal shield generator pack!
      const heavyPadGeo = this._trackGeo(new THREE.BoxGeometry(0.32, 0.24, 0.22));
      const hPadL = new THREE.Mesh(heavyPadGeo, helmMat);
      hPadL.position.set(0.02, 0.39, -0.37);
      hPadL.castShadow = true;
      const hPadR = new THREE.Mesh(heavyPadGeo, helmMat);
      hPadR.position.set(0.02, 0.39, 0.37);
      hPadR.castShadow = true;

      const padTrimGeo = this._trackGeo(new THREE.BoxGeometry(0.34, 0.07, 0.24));
      const trimL = new THREE.Mesh(padTrimGeo, visorMat);
      trimL.position.set(0.02, 0.49, -0.37);
      const trimR = new THREE.Mesh(padTrimGeo, visorMat);
      trimR.position.set(0.02, 0.49, 0.37);
      upperBodyGroup.add(hPadL, hPadR, trimL, trimR);

      // Heavy armored gorget collar
      const gorgetGeo = this._trackGeo(new THREE.CylinderGeometry(0.28, 0.32, 0.14, 10));
      const gorget = new THREE.Mesh(gorgetGeo, vestMat);
      gorget.position.set(0.02, 0.46, 0);
      upperBodyGroup.add(gorget);

      // Wide glowing emerald shield generator backpack
      const genGeo = this._trackGeo(new THREE.CylinderGeometry(0.24, 0.24, 0.16, 6));
      genGeo.rotateZ(Math.PI / 2);
      const genBase = new THREE.Mesh(genGeo, vestMat);
      genBase.position.set(-0.28, 0.28, 0);
      genBase.castShadow = true;
      const genCoreGeo = this._trackGeo(new THREE.CylinderGeometry(0.15, 0.15, 0.19, 6));
      genCoreGeo.rotateZ(Math.PI / 2);
      const genCore = new THREE.Mesh(genCoreGeo, visorMat);
      genCore.position.set(-0.29, 0.28, 0);
      upperBodyGroup.add(genBase, genCore);
    }

    // Articulated Bent Arms in authentic 2-Handed Bladed Rifle Stance (like the reference photo!)
    const armSegGeo = this._trackGeo(new THREE.CapsuleGeometry(0.082, 0.26, 5, 8));
    const handGeo = this._trackGeo(new THREE.SphereGeometry(0.078, 8, 8));

    // Left Arm: shoulder (-Z) angled forward-inward across chest to cradle rifle foregrip!
    const leftArmGroup = new THREE.Group();
    leftArmGroup.position.set(0.08, 0.36, -0.32);
    const lUpper = new THREE.Mesh(armSegGeo, uniformMat);
    lUpper.position.set(0.14, -0.06, 0.08);
    lUpper.rotation.set(0.5, 0, Math.PI * 0.42);
    lUpper.castShadow = true;
    const lForearm = new THREE.Mesh(armSegGeo, uniformMat);
    lForearm.position.set(0.36, -0.09, 0.26);
    lForearm.rotation.set(-0.62, 0, Math.PI * 0.48);
    lForearm.castShadow = true;
    const lHand = new THREE.Mesh(handGeo, skinMat);
    lHand.position.set(0.52, -0.09, 0.37);
    leftArmGroup.add(lUpper, lForearm, lHand);
    upperBodyGroup.add(leftArmGroup);

    // Right Arm: tucked elbow bracing rifle buttstock + skin-toned trigger hand!
    const rightArmGroup = new THREE.Group();
    rightArmGroup.position.set(-0.02, 0.35, 0.32);
    const rUpper = new THREE.Mesh(armSegGeo, uniformMat);
    rUpper.position.set(0.08, -0.1, 0.04);
    rUpper.rotation.set(-0.35, 0, Math.PI * 0.32);
    rUpper.castShadow = true;
    const rForearm = new THREE.Mesh(armSegGeo, uniformMat);
    rForearm.position.set(0.24, -0.1, -0.07);
    rForearm.rotation.set(0.55, 0, Math.PI * 0.48);
    rForearm.castShadow = true;
    const rHand = new THREE.Mesh(handGeo, skinMat);
    rHand.position.set(0.34, -0.09, -0.15);
    rightArmGroup.add(rUpper, rForearm, rHand);
    upperBodyGroup.add(rightArmGroup);

    // Role-Distinct Headgear (Spiky Hair, Mystic Hood, Recon AR Helmet, Heavy Juggernaut Visor!)
    const headGroup = new THREE.Group();
    headGroup.position.set(0.1, 0.62, 0.02);
    headGroup.rotation.z = 0.14;

    if (roleId === 'duelist') {
      // DUELIST: Bare head + spiky swept-back silver/white hair + glowing crimson speed-shades!
      const headGeo = this._trackGeo(new THREE.SphereGeometry(0.19, 12, 10));
      const headMesh = new THREE.Mesh(headGeo, skinMat);
      headMesh.castShadow = true;
      headGroup.add(headMesh);

      const hairCapGeo = this._trackGeo(new THREE.SphereGeometry(0.215, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.55));
      const hairCap = new THREE.Mesh(hairCapGeo, helmMat);
      hairCap.position.set(-0.02, 0.02, 0);
      hairCap.castShadow = true;
      headGroup.add(hairCap);

      // Swept-back white hair spikes (iconic Duelist silhouette from top-down!)
      const spikeGeo = this._trackGeo(new THREE.ConeGeometry(0.08, 0.28, 6));
      spikeGeo.rotateZ(Math.PI * 0.62);
      for (const [sz, sy, rotY] of [[-0.08, 0.12, 0.25], [0, 0.16, 0], [0.08, 0.12, -0.25]]) {
        const spike = new THREE.Mesh(spikeGeo, helmMat);
        spike.position.set(-0.14, sy, sz);
        spike.rotation.y = rotY;
        headGroup.add(spike);
      }

      // Glowing crimson combat headband + sleek shades
      const shadesGeo = this._trackGeo(new THREE.BoxGeometry(0.08, 0.07, 0.28));
      const shades = new THREE.Mesh(shadesGeo, visorMat);
      shades.position.set(0.17, 0.02, 0);
      headGroup.add(shades);
    } else if (roleId === 'controller') {
      // CONTROLLER: Shadowy dark void face inside a pointed deep-violet hooded cowl + 3 glowing eyes!
      const voidFaceGeo = this._trackGeo(new THREE.SphereGeometry(0.175, 10, 8));
      const voidFace = new THREE.Mesh(voidFaceGeo, darkVoidMat);
      headGroup.add(voidFace);

      // Pointed hooded cowl
      const hoodGeo = this._trackGeo(new THREE.ConeGeometry(0.27, 0.42, 10));
      hoodGeo.rotateZ(Math.PI * 0.14);
      const hood = new THREE.Mesh(hoodGeo, helmMat);
      hood.position.set(-0.05, 0.1, 0);
      hood.castShadow = true;
      headGroup.add(hood);

      const cowlRimGeo = this._trackGeo(new THREE.TorusGeometry(0.21, 0.055, 6, 12));
      cowlRimGeo.rotateY(Math.PI / 2);
      const cowlRim = new THREE.Mesh(cowlRimGeo, helmMat);
      cowlRim.position.set(0.11, 0.0, 0);
      headGroup.add(cowlRim);

      // 3 glowing violet spectral slits on front of dark face
      const slitGeo = this._trackGeo(new THREE.BoxGeometry(0.04, 0.1, 0.03));
      for (const sz of [-0.07, 0, 0.07]) {
        const slit = new THREE.Mesh(slitGeo, visorMat);
        slit.position.set(0.17, 0.01, sz);
        headGroup.add(slit);
      }
    } else if (roleId === 'initiator') {
      // INITIATOR: Tactical Recon Cap/Half-Helm + Oversized Headset Earcups + Glowing Cyan AR Visor!
      const headGeo = this._trackGeo(new THREE.SphereGeometry(0.185, 12, 10));
      const headMesh = new THREE.Mesh(headGeo, skinMat);
      headMesh.castShadow = true;
      headGroup.add(headMesh);

      const domeGeo = this._trackGeo(new THREE.SphereGeometry(0.23, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.54));
      const helmetDome = new THREE.Mesh(domeGeo, helmMat);
      helmetDome.position.set(-0.01, 0.01, 0);
      helmetDome.castShadow = true;
      headGroup.add(helmetDome);

      // Forward tactical cap brim (+X)
      const capBrimGeo = this._trackGeo(new THREE.BoxGeometry(0.18, 0.04, 0.28));
      const capBrim = new THREE.Mesh(capBrimGeo, helmMat);
      capBrim.position.set(0.18, 0.06, 0);
      headGroup.add(capBrim);

      // Prominent glowing cyan AR visor lens + twin headset earcups
      const arVisorGeo = this._trackGeo(new THREE.BoxGeometry(0.1, 0.09, 0.3));
      const arVisor = new THREE.Mesh(arVisorGeo, visorMat);
      arVisor.position.set(0.17, 0.0, 0);
      headGroup.add(arVisor);

      const earGeo = this._trackGeo(new THREE.CylinderGeometry(0.08, 0.08, 0.07, 8));
      earGeo.rotateX(Math.PI / 2);
      const earL = new THREE.Mesh(earGeo, vestMat);
      earL.position.set(0, 0, -0.22);
      const earR = new THREE.Mesh(earGeo, vestMat);
      earR.position.set(0, 0, 0.22);
      headGroup.add(earL, earR);
    } else {
      // SENTINEL: Full Heavy Ballistic Juggernaut Helmet + Wide Glowing Emerald T-Visor!
      const juggGeo = this._trackGeo(new THREE.CylinderGeometry(0.24, 0.26, 0.34, 12));
      const juggHelm = new THREE.Mesh(juggGeo, helmMat);
      juggHelm.position.set(0, 0.02, 0);
      juggHelm.castShadow = true;
      headGroup.add(juggHelm);

      const crownGeo = this._trackGeo(new THREE.SphereGeometry(0.245, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.5));
      const crown = new THREE.Mesh(crownGeo, helmMat);
      crown.position.set(0, 0.17, 0);
      headGroup.add(crown);

      // Armored crest ridge on top of helmet
      const ridgeGeo = this._trackGeo(new THREE.BoxGeometry(0.38, 0.07, 0.1));
      const ridge = new THREE.Mesh(ridgeGeo, roleAccentMat);
      ridge.position.set(-0.02, 0.32, 0);
      headGroup.add(ridge);

      // Wide glowing emerald T-visor faceplate (+X)
      const visorH = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.07, 0.09, 0.34)), visorMat);
      visorH.position.set(0.22, 0.05, 0);
      const visorV = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.07, 0.16, 0.09)), visorMat);
      visorV.position.set(0.22, -0.02, 0);
      headGroup.add(visorH, visorV);
    }

    upperBodyGroup.add(headGroup);

    // Held Tactical Weapon braced cleanly in both hands (+X straight ahead!)
    const gunGroup = new THREE.Group();
    gunGroup.position.set(0.32, 0.27, 0.12);
    gunGroup.rotation.z = 0.18; // Level horizontally with ground!

    const gunMaterial = this._trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x3b2a1e,
        roughness: 0.48,
        metalness: 0.42
      })
    );
    gunMaterial.userData.baseColor = new THREE.Color(0x3b2a1e);
    bodyMaterials.push(gunMaterial);

    const gunBody = new THREE.Mesh(this.gunBodyGeo, gunMaterial);
    gunBody.position.set(0.08, 0, 0);
    gunBody.castShadow = true;
    gunGroup.add(gunBody);

    const gunBarrel = new THREE.Mesh(this.gunBarrelGeo, gunMaterial);
    gunBarrel.position.set(0.34, 0.015, 0);
    gunBarrel.castShadow = true;
    gunGroup.add(gunBarrel);

    const gunScope = new THREE.Mesh(this.gunScopeGeo, gunMaterial);
    gunScope.position.set(0.16, 0.1, 0);
    gunScope.visible = false;
    gunGroup.add(gunScope);

    upperBodyGroup.add(gunGroup);

    // C4 Backpack indicator on back (-X), initially hidden
    const bombPackMesh = new THREE.Group();
    bombPackMesh.position.set(-0.36, 0.27, 0);
    bombPackMesh.visible = false;

    const c4Box = new THREE.Mesh(this.c4PackGeo, this.c4PackMat);
    c4Box.castShadow = true;
    bombPackMesh.add(c4Box);

    const c4Led = new THREE.Mesh(this.c4LedGeo, this.c4LedMat);
    c4Led.position.set(-0.1, 0.08, 0);
    bombPackMesh.add(c4Led);

    upperBodyGroup.add(bombPackMesh);

    // Floating overhead HP + Armor + Nameplate gauge for EVERY character (player, allies, spotted enemies)
    const hpCanvas = document.createElement('canvas');
    hpCanvas.width = 256;
    hpCanvas.height = 76;
    const hpCtx = hpCanvas.getContext('2d');
    const hpTex = this._trackTex(new THREE.CanvasTexture(hpCanvas));
    hpTex.colorSpace = THREE.SRGBColorSpace;
    hpTex.minFilter = THREE.LinearFilter;

    const hpSpriteMat = this._trackMat(
      new THREE.SpriteMaterial({
        map: hpTex,
        transparent: true,
        depthTest: false,
        depthWrite: false
      })
    );
    const hpSprite = new THREE.Sprite(hpSpriteMat);
    hpSprite.position.set(0, 2.35, 0);
    hpSprite.scale.set(2.35, 0.7, 1);
    hpSprite.renderOrder = 20;
    hpSprite.visible = true;
    group.add(hpSprite);

    // Attach to scene & store references on actor
    this.scene.add(group);
    this._trackedActors?.add(actor);

    actor.mesh = group;
    actor.visuals = {
      bodyGroup,
      ringMesh,
      ringMat,
      enemyAuraGroup,
      auraSpriteMat,
      auraHalo,
      gunMesh: gunGroup,
      gunGroup,
      gunBody,
      gunBarrel,
      gunScope,
      gunMaterial,
      bombPackMesh,
      hpGroup: hpSprite,
      hpSprite,
      hpCanvas,
      hpCtx,
      hpTex,
      lastGaugeKey: '',
      bodyMaterials,
      visorMat,
      upperBodyGroup,
      leftLegRig,
      rightLegRig,
      leftArmGroup,
      rightArmGroup,
      headGroup,
      flutterMesh,
      baseScale: { x: rs.scaleX, y: rs.scaleY, z: rs.scaleZ },
      animPhase: 0,
      lastStepSign: 0,
      hpRatio: 1,
      isDeadVisual: false
    };

    // Apply initial weapon styling & transform if available
    const initialWeapon = actor.weaponId || actor.weapon || 'pistol';
    this.updateActorWeapon(actor, initialWeapon, actor.skinColor);
    if (typeof actor.x === 'number' && typeof actor.z === 'number') {
      this.syncActor(actor, true);
    }

    return group;
  }

  updateActorWeapon(actor, weaponId, skinColor) {
    if (!actor || !actor.visuals) return;
    const v = actor.visuals;
    const weapon = WEAPONS[weaponId] || WEAPONS.pistol;

    // Color weapon with skinColor if provided, else dark gunmetal
    const targetHex = skinColor !== undefined && skinColor !== null ? skinColor : 0x3b4554;
    v.gunMaterial.color.set(targetHex);
    v.gunMaterial.userData.baseColor.copy(v.gunMaterial.color);

    // Replace primitive placeholder meshes with our realistic Short / Medium / Long 3D firearm!
    if (v.gunBody) v.gunBody.visible = false;
    if (v.gunBarrel) v.gunBarrel.visible = false;
    if (v.gunScope) v.gunScope.visible = false;

    const key = `${weapon.id}:${targetHex}:${isCustomWeaponReady(weapon.id) ? 1 : 0}`;
    if (v._worldGunKey !== key && v.gunGroup) {
      v._worldGunKey = key;
      if (v._worldGunModel) {
        v.gunGroup.remove(v._worldGunModel);
      }
      const built = buildRealisticGun(weapon.id, targetHex, { withHands: false });
      // Rotate -Z barrel forward to +X operator forward and tune 3rd-person stance per weapon class!
      built.group.rotation.y = -Math.PI * 0.5;
      if (weapon.id === 'shotgun') {
        built.group.scale.set(1.24, 1.24, 1.24);
        built.group.position.set(0.06, 0.0, 0.03);
        built.group.rotation.z = -0.05;
      } else if (weapon.id === 'sniper') {
        built.group.scale.set(1.18, 1.18, 1.18);
        built.group.position.set(0.08, 0.06, -0.01);
        built.group.rotation.z = 0.04;
      } else if (weapon.id === 'pistol') {
        built.group.scale.set(1.32, 1.32, 1.32);
        built.group.position.set(0.04, 0.02, 0);
      } else {
        built.group.scale.set(1.18, 1.18, 1.18);
        built.group.position.set(0.04, 0.03, 0);
      }
      // Exact 3D muzzle tip anchor attached directly to the character's held gun barrel!
      const muzzleAnchor = new THREE.Object3D();
      muzzleAnchor.position.set(0, 0.02, built.muzzleZ);
      built.group.add(muzzleAnchor);
      v._worldMuzzleAnchor = muzzleAnchor;

      v.gunGroup.add(built.group);
      v._worldGunModel = built.group;
    }
  }

  setActorBombCarry(actor, hasBomb) {
    if (!actor || !actor.visuals || !actor.visuals.bombPackMesh) return;
    actor.visuals.bombPackMesh.visible = Boolean(hasBomb);
  }

  syncActor(actor, visible, dt = 0.016, showHpBar = visible) {
    if (!actor || !actor.mesh || !actor.visuals) return;
    const v = actor.visuals;
    const angle = actor.angle || 0;
    const stepDt = Math.min(0.05, Math.max(0.001, dt || 0.016));

    // World position (including vertical jump height) & yaw facing strictly along (cos(angle), sin(angle))
    const jumpY = Math.max(0, actor.y || 0);
    actor.mesh.position.set(actor.x || 0, jumpY, actor.z || 0);
    actor.mesh.rotation.y = -angle;
    actor.mesh.visible = Boolean(visible);

    const alive = actor.alive !== false && (actor.hp === undefined || actor.hp > 0);
    const isEnemy = Boolean(actor._isEnemy);

    if (alive) {
      v.bodyGroup.rotation.set(0, 0, 0);
      v.ringMesh.visible = true;
      v.ringMesh.position.y = 0.05 - jumpY;

      // Dynamic team-relative ring & Valorant Red Enemy Highlight Aura!
      if (v.ringMat) {
        const targetRingHex = actor.isPlayer ? 0x22f5c8 : isEnemy ? 0xff2442 : 0x38bdf8;
        if (v._lastRingHex !== targetRingHex) {
          v._lastRingHex = targetRingHex;
          v.ringMat.color.setHex(targetRingHex);
          v.ringMat.opacity = isEnemy ? 0.94 : actor.isPlayer ? 0.92 : 0.78;
        }
      }
      if (v.enemyAuraGroup) {
        v.enemyAuraGroup.visible = isEnemy;
        if (isEnemy) {
          const pulse = 0.84 + 0.16 * Math.sin(performance.now() * 0.0065 + (actor.slotIndex || 0));
          if (v.auraSpriteMat) v.auraSpriteMat.opacity = 0.78 * pulse;
          if (v.auraHalo) {
            const hs = 0.88 + pulse * 0.12;
            v.auraHalo.scale.set(hs, 1, hs);
          }
        }
      }
      if (v._lastEnemyRim !== isEnemy) {
        v._lastEnemyRim = isEnemy;
        for (const mat of v.bodyMaterials) {
          if (isEnemy) {
            mat.emissive = new THREE.Color(0x7a0d1c);
            mat.emissiveIntensity = 0.48;
          } else {
            mat.emissive = new THREE.Color(0x000000);
            mat.emissiveIntensity = 0;
          }
        }
      }

      const bs = v.baseScale || { x: 1.18, y: 1.18, z: 1.18 };
      const isDashing = Boolean(actor.dashState && actor.dashState.active);
      if (isDashing) {
        // Explosive 3D forward dash lunge pose!
        v.bodyGroup.position.y = 0.14;
        v.bodyGroup.scale.set(bs.x * 1.14, bs.y * 0.95, bs.z * 0.9);
        if (v.upperBodyGroup) {
          v.upperBodyGroup.rotation.z = -0.52;
          v.upperBodyGroup.rotation.y = 0;
        }
        if (v.flutterMesh) {
          v.flutterMesh.rotation.z = -0.55;
        }
        if (v.leftLegRig && v.rightLegRig) {
          v.leftLegRig.hipPivot.rotation.z = -0.85;
          v.leftLegRig.kneePivot.rotation.z = -0.65;
          v.rightLegRig.hipPivot.rotation.z = 0.65;
          v.rightLegRig.kneePivot.rotation.z = -0.45;
        }
      } else if (jumpY > 0.06) {
        // Athletic mid-air jump tuck pose!
        v.bodyGroup.position.y = 0.04;
        v.bodyGroup.scale.set(bs.x, bs.y, bs.z);
        if (v.upperBodyGroup) {
          v.upperBodyGroup.rotation.z = -0.18;
          v.upperBodyGroup.rotation.y = 0;
        }
        if (v.leftLegRig && v.rightLegRig) {
          v.leftLegRig.hipPivot.rotation.z = 0.52;
          v.leftLegRig.kneePivot.rotation.z = -0.95;
          v.rightLegRig.hipPivot.rotation.z = -0.22;
          v.rightLegRig.kneePivot.rotation.z = -0.78;
        }
      } else {
        v.bodyGroup.scale.set(bs.x, bs.y, bs.z);

        const spd = Math.hypot(actor.vx || 0, actor.vz || 0);
        if (spd > 0.45) {
          // Real 3D athletic leg-stride step animation (legs swing forward/back + knee bend + torso bob & twist!)
          v.animPhase = (v.animPhase || 0) + spd * stepDt * 1.95;
          const stride = Math.sin(v.animPhase);
          const absStride = Math.abs(stride);

          // Hip bounce on each step
          v.bodyGroup.position.y = absStride * 0.085;

          if (v.leftLegRig && v.rightLegRig) {
            // Forward/back thigh swing (bold & super visible from top-down!)
            v.leftLegRig.hipPivot.rotation.z = stride * 0.78;
            v.rightLegRig.hipPivot.rotation.z = -stride * 0.78;
            // Natural knee bend on trailing/lifted leg
            v.leftLegRig.kneePivot.rotation.z = -Math.max(0, -stride) * 0.72 - 0.12;
            v.rightLegRig.kneePivot.rotation.z = -Math.max(0, stride) * 0.72 - 0.12;
          }

          if (v.upperBodyGroup) {
            v.upperBodyGroup.rotation.z = -0.22 - absStride * 0.05;
            v.upperBodyGroup.rotation.y = stride * 0.11;
          }
          if (v.flutterMesh) {
            v.flutterMesh.rotation.z = -0.22 + Math.sin(v.animPhase * 1.6) * 0.18;
          }

          // Sandstone boot dust puff on alternating step plants
          const stepSign = stride > 0.65 ? 1 : stride < -0.65 ? -1 : 0;
          if (visible && stepSign !== 0 && stepSign !== v.lastStepSign) {
            v.lastStepSign = stepSign;
            const side = stepSign > 0 ? -0.26 : 0.26;
            const cosA = Math.cos(angle);
            const sinA = Math.sin(angle);
            this.spawnStepDust(
              actor.x - sinA * side - cosA * 0.1,
              actor.z + cosA * side - sinA * 0.1
            );
          }
        } else {
          // Grounded tactical firing stance (wide bent legs ready to shoot, just like reference!)
          v.animPhase = 0;
          v.lastStepSign = 0;
          v.bodyGroup.position.y = 0;
          if (v.leftLegRig && v.rightLegRig) {
            v.leftLegRig.hipPivot.rotation.z = 0.24;
            v.leftLegRig.kneePivot.rotation.z = -0.32;
            v.rightLegRig.hipPivot.rotation.z = -0.22;
            v.rightLegRig.kneePivot.rotation.z = -0.22;
          }
          if (v.upperBodyGroup) {
            v.upperBodyGroup.rotation.z = -0.18;
            v.upperBodyGroup.rotation.y = 0;
          }
          if (v.flutterMesh) {
            v.flutterMesh.rotation.z = 0;
          }
        }
      }

      if (v.isDeadVisual) {
        for (const mat of v.bodyMaterials) {
          if (mat.userData.baseColor) {
            mat.color.copy(mat.userData.baseColor);
          }
        }
        v.visorMat.emissiveIntensity = 0.55;
        v.isDeadVisual = false;
      }

      const showHp = Boolean(visible && showHpBar);
      v.hpGroup.visible = showHp;
      if (showHp) {
        const maxHp = actor.maxHp || 100;
        const hpVal = Math.max(0, Math.min(maxHp, Math.round(actor.hp ?? maxHp)));
        const armorVal = Math.max(0, Math.min(150, Math.round(actor.armor ?? 0)));
        const reloading = Boolean(actor.reloading);
        const statusTag =
          actor._coreAction
            ? actor._coreAction
            : (actor.blindTimer || 0) > 0
              ? 'BLIND'
              : (actor.stimTimer || 0) > 0
                ? 'BOOST'
                : (actor.revealedTimer || 0) > 0
                  ? 'RECON'
                  : reloading
                    ? 'RLD'
                    : '';
        const roleTag = AGENT_ROLES[actor.agentRole]?.shortTag || '';
        const gaugeKey = `${hpVal}|${armorVal}|${statusTag}|${roleTag}|${actor.name || ''}|${isEnemy ? 1 : 0}`;
        if (v.lastGaugeKey !== gaugeKey) {
          v.lastGaugeKey = gaugeKey;
          this._drawActorGauge(v, actor, hpVal, maxHp, armorVal, statusTag, roleTag, isEnemy);
        }
      }
    } else {
      // Fallen 3D soldier lying flat on the ground, dimmed, ring, aura & HP bar hidden
      if (v.enemyAuraGroup) v.enemyAuraGroup.visible = false;
      v.bodyGroup.scale.set(1.18, 1.18, 1.18);
      v.bodyGroup.rotation.set(0, 0, Math.PI * 0.48);
      v.bodyGroup.position.y = 0.24;
      if (v.upperBodyGroup) {
        v.upperBodyGroup.rotation.set(0, 0, 0);
      }
      if (v.leftLegRig && v.rightLegRig) {
        v.leftLegRig.hipPivot.rotation.z = 0.1;
        v.rightLegRig.hipPivot.rotation.z = -0.15;
      }
      v.ringMesh.visible = false;
      v.hpGroup.visible = false;

      if (!v.isDeadVisual) {
        for (const mat of v.bodyMaterials) {
          if (mat.userData.baseColor) {
            mat.color.copy(mat.userData.baseColor).multiplyScalar(0.45);
          }
        }
        v.visorMat.emissiveIntensity = 0.05;
        v.isDeadVisual = true;
      }
    }
  }

  _drawActorGauge(v, actor, hpVal, maxHp, armorVal, statusTag, roleTag, isEnemy = false) {
    const ctx = v.hpCtx;
    const w = v.hpCanvas.width;
    const h = v.hpCanvas.height;
    ctx.clearRect(0, 0, w, h);

    const isPlayer = Boolean(actor.isPlayer);
    const isCT = (actor.team || '').toUpperCase() === 'CT';
    const roleDef = AGENT_ROLES[actor.agentRole];
    const nameColor = isPlayer ? '#22d3ee' : isEnemy ? '#ff4d5e' : '#60a5fa';
    const ratio = Math.max(0, Math.min(1, hpVal / maxHp));
    // Enemy HP bar is ALWAYS vibrant crimson-red; allies use friendly emerald/gold/critical red!
    const hpColor = isEnemy
      ? ratio > 0.35
        ? '#ff2e44'
        : '#ff5266'
      : ratio > 0.6
        ? '#2ee68a'
        : ratio > 0.3
          ? '#f5b82e'
          : '#ff4757';

    // Nameplate + Role Tag + Status + numeric HP header
    const baseName = actor.name || (isPlayer ? 'YOU' : isCT ? 'VG' : 'PH');
    const prefix = roleTag ? `[${roleTag}] ` : '';
    const suffix = statusTag ? ` • ${statusTag}` : '';
    const label = `${prefix}${baseName}${suffix}`;

    ctx.font = '800 18px ui-sans-serif, system-ui, -apple-system, sans-serif';
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(7, 10, 15, 0.92)';
    ctx.strokeText(label, 14, 5);
    ctx.fillStyle = statusTag === 'RECON' ? '#22d3ee' : statusTag === 'BLIND' ? '#fde047' : roleDef && isPlayer ? roleDef.colorCss : nameColor;
    ctx.fillText(label, 14, 5);

    ctx.textAlign = 'right';
    ctx.font = '800 20px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.strokeText(String(hpVal), w - 14, 4);
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(String(hpVal), w - 14, 4);

    // HP Bar Container
    const barX = 14;
    const barY = 30;
    const barW = w - 28;
    const barH = 20;

    ctx.fillStyle = 'rgba(10, 14, 20, 0.88)';
    ctx.fillRect(barX - 2, barY - 2, barW + 4, barH + 4);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
    ctx.fillRect(barX, barY, barW, barH);

    // HP Fill
    const fillW = Math.round(barW * ratio);
    if (fillW > 0) {
      ctx.fillStyle = hpColor;
      ctx.fillRect(barX, barY, fillW, barH);
    }

    // Tactical 25% tick notches
    ctx.fillStyle = 'rgba(10, 14, 20, 0.45)';
    for (let t = 1; t <= 3; t++) {
      ctx.fillRect(barX + Math.round((barW * t) / 4), barY, 2, barH);
    }

    // Crisp outer border (glowing red for enemies!)
    ctx.strokeStyle = isPlayer
      ? 'rgba(34, 211, 238, 0.85)'
      : isEnemy
        ? 'rgba(255, 56, 76, 0.92)'
        : 'rgba(96, 165, 250, 0.65)';
    ctx.lineWidth = isEnemy ? 2.5 : 2;
    ctx.strokeRect(barX - 1, barY - 1, barW + 2, barH + 2);

    // Thin Armor gauge directly beneath HP bar when armor > 0
    if (armorVal > 0) {
      const arY = barY + barH + 5;
      const arH = 8;
      ctx.fillStyle = 'rgba(10, 14, 20, 0.85)';
      ctx.fillRect(barX - 1, arY - 1, barW + 2, arH + 2);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(barX, arY, Math.round(barW * (armorVal / 150)), arH);
    }

    v.hpTex.needsUpdate = true;
  }

  updateVisionCone(originX, originZ, angle, fovRad = Math.PI * 0.68, maxDist = 28, smokeZones = null) {
    this.visionConeGroup.visible = true;

    // 1. Update forward cone vertices in-place (occluded by both walls and active smoke domes!)
    const conePos = this.visionConeMesh.geometry.attributes.position;
    const coneCol = this.visionConeMesh.geometry.attributes.color;
    const coneY = 0.08;

    conePos.setXYZ(0, originX, coneY, originZ);
    coneCol.setXYZ(0, 0.72, 0.94, 1.0);

    const halfFov = fovRad * 0.5;
    for (let i = 0; i <= CONE_RAYS; i++) {
      const t = i / CONE_RAYS;
      const rayAngle = angle - halfFov + fovRad * t;
      const dx = Math.cos(rayAngle);
      const dz = Math.sin(rayAngle);
      const res = raycastVision(originX, originZ, dx, dz, maxDist, smokeZones);

      const px = originX + dx * res.dist;
      const pz = originZ + dz * res.dist;
      conePos.setXYZ(i + 1, px, coneY, pz);

      const falloff = Math.max(0.18, 1 - (res.dist / maxDist) * 0.78);
      coneCol.setXYZ(i + 1, 0.45 * falloff, 0.85 * falloff, 1.0 * falloff);
    }

    conePos.needsUpdate = true;
    coneCol.needsUpdate = true;

    // Strict forward POV cone only (disable 360° behind-player circle so visual cone matches enemy visibility 1:1)
    if (this.awarenessCircleMesh) {
      this.awarenessCircleMesh.visible = false;
    }
  }

  /**
   * Updates the gun-based 3D range indicator circle around the character + center aim laser.
   */
  updateRangeIndicator(
    originX,
    originZ,
    angle,
    weaponRange = 16.5,
    fovRad = Math.PI * 0.68,
    aimDist = null,
    targetLocked = false,
    accentHex = 0xfbbf24
  ) {
    if (!this.rangeIndicatorGroup) return;
    this.rangeIndicatorGroup.visible = true;

    // Smoothly animate radius when switching weapons
    const targetRange = Math.max(4, weaponRange);
    this._currentDisplayRange += (targetRange - this._currentDisplayRange) * 0.22;
    if (Math.abs(targetRange - this._currentDisplayRange) < 0.04) {
      this._currentDisplayRange = targetRange;
    }

    const rOuter = this._currentDisplayRange;
    const bandWidth = 0.22;
    const rInner = Math.max(0.5, rOuter - bandWidth);
    const y = 0.11;

    // 1. Crisp 360° thick ring band around the character based on equipped gun range
    const posAttr = this.rangeRingMesh.geometry.attributes.position;
    const segs = this._rangeRingSegs;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      posAttr.setXYZ(i * 2, originX + ca * rInner, y, originZ + sa * rInner);
      posAttr.setXYZ(i * 2 + 1, originX + ca * rOuter, y, originZ + sa * rOuter);
    }
    posAttr.needsUpdate = true;

    const ringColor = targetLocked ? 0xff4d4f : accentHex;
    this.rangeRingMat.color.setHex(ringColor);
    this.rangeRingMat.opacity = targetLocked ? 0.85 : 0.65;

    // 2. Soft circular fill inside range
    this.rangeFillMesh.position.set(originX, y - 0.025, originZ);
    this.rangeFillMesh.scale.set(rInner, 1, rInner);
    this.rangeFillMat.color.setHex(ringColor);
    this.rangeFillMat.opacity = targetLocked ? 0.08 : 0.045;

    // 3. Center aim sightline & reticle dot
    const dx = Math.cos(angle);
    const dz = Math.sin(angle);
    const wallHit = raycastMap(originX, originZ, dx, dz, targetRange);
    const finalDist =
      typeof aimDist === 'number' ? Math.min(wallHit.dist, aimDist, targetRange) : wallHit.dist;
    const startOffset = 0.65;
    const sx = originX + dx * startOffset;
    const sz = originZ + dz * startOffset;
    const ex = originX + dx * Math.max(startOffset, finalDist);
    const ez = originZ + dz * Math.max(startOffset, finalDist);

    const aimAttr = this.aimLine.geometry.attributes.position;
    aimAttr.setXYZ(0, sx, 0.92, sz);
    aimAttr.setXYZ(1, ex, 0.92, ez);
    aimAttr.needsUpdate = true;

    const sightColor = targetLocked ? 0xff3b30 : accentHex;
    this.aimLineMat.color.setHex(sightColor);
    this.aimLineMat.opacity = targetLocked ? 0.9 : 0.5;

    this.aimDotMesh.position.set(ex, y + 0.025, ez);
    this.aimDotMat.color.setHex(sightColor);
    const dotScale = targetLocked ? 1.35 : 1.0;
    this.aimDotMesh.scale.set(dotScale, 1, dotScale);
  }

  setBombPlanted(active, x, z, pulsePhase = 0, urgency01 = 0) {
    if (!active) {
      this.plantedBombGroup.visible = false;
      this.bombPointLight.intensity = 0;
      return;
    }

    this.plantedBombGroup.visible = true;
    this.plantedBombGroup.position.set(x, 0.16, z);

    const pulse = 0.5 + 0.5 * Math.sin(pulsePhase);
    const crit = Math.max(0, Math.min(1, (urgency01 - 0.72) / 0.28)); // ramps up in last ~10s

    if (crit > 0.05 && pulse > 0.62) {
      // Final countdown Valorant radianite cyan-white overload flicker
      this.bombLedMat.color.setRGB(0.25 + pulse * 0.75, 0.88 + pulse * 0.12, 1.0);
      this.bombPointLight.color.setHex(0x38f2ff);
      this.bombAlertRingMat.color.setHex(0x38f2ff);
    } else {
      this.bombLedMat.color.setRGB(0.45 + pulse * 0.55, 0.06 + pulse * 0.12, 0.06);
      this.bombPointLight.color.setHex(0xff2222);
      this.bombAlertRingMat.color.setHex(0xff2e2e);
    }
    const ledScale = 0.9 + pulse * (0.55 + crit * 0.65);
    this.bombLedMesh.scale.set(ledScale, ledScale, ledScale);

    this.bombPointLight.intensity = 0.8 + pulse * (4.5 + crit * 6.5);

    const ringScale = 0.75 + pulse * (0.65 + crit * 1.15);
    this.bombAlertRing.scale.set(ringScale, 1, ringScale);
    this.bombAlertRingMat.opacity = 0.18 + pulse * (0.48 + crit * 0.3);
  }

  spawnTracer(x0, z0, x1, z1, color = 0x4ef4ff, weaponId = 'rifle', y0 = 1.18, y1 = 1.18) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dy, dz);
    if (len < 0.05) return;

    const isSniper = weaponId === 'sniper';
    const isShotgun = weaponId === 'shotgun';
    const thick = isSniper ? 2.6 : isShotgun ? 1.35 : 1.05;

    const mat = new THREE.MeshBasicMaterial({
      color: isSniper ? 0x8ef9ff : color,
      transparent: true,
      opacity: isSniper ? 0.98 : 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });

    const mesh = new THREE.Mesh(this.tracerGeo, mat);
    mesh.position.set((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5);
    const dir3 = new THREE.Vector3(dx / len, dy / len, dz / len);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir3);
    mesh.scale.set(len, thick, thick);
    this.scene.add(mesh);

    this.effects.push({
      type: 'tracer',
      mesh,
      material: mat,
      age: 0,
      duration: isSniper ? 0.24 : isShotgun ? 0.115 : 0.095,
      baseLen: len,
      baseThick: thick
    });

    // Ion Operator lingering electric-cyan plasma sparks crackling along true 3D railgun beam path!
    if (isSniper && len > 2.5) {
      const steps = Math.min(6, Math.floor(len / 4.0));
      for (let i = 1; i <= steps; i++) {
        const frac = i / (steps + 1);
        const sx = x0 + dx * frac + (Math.random() - 0.5) * 0.22;
        const sy = y0 + dy * frac + (Math.random() - 0.5) * 0.18;
        const sz = z0 + dz * frac + (Math.random() - 0.5) * 0.22;
        const sMat = new THREE.MeshBasicMaterial({
          color: 0x4ef4ff,
          transparent: true,
          opacity: 0.95,
          blending: THREE.AdditiveBlending,
          depthWrite: false
        });
        const sMesh = new THREE.Mesh(this.sparkGeo, sMat);
        sMesh.position.set(sx, sy, sz);
        sMesh.rotation.set(Math.random(), Math.random() * Math.PI, Math.random());
        this.scene.add(sMesh);
        this.effects.push({
          type: 'spark',
          mesh: sMesh,
          material: sMat,
          vx: (Math.random() - 0.5) * 1.4,
          vy: 0.4 + Math.random() * 1.1,
          vz: (Math.random() - 0.5) * 1.4,
          age: 0,
          duration: 0.26 + Math.random() * 0.14
        });
      }
    }
  }

  spawnIonAirburst(x, z, y = 1.18) {
    // Valorant Ion Bucky Right-Click Airburst detonation: crisp cyan shockwave ring + triangular energy shards!
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x56f6ff,
      transparent: true,
      opacity: 0.94,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const ringMesh = new THREE.Mesh(this.effectRingGeo, ringMat);
    ringMesh.position.set(x, y, z);
    ringMesh.scale.set(0.25, 1, 0.25);
    this.scene.add(ringMesh);
    this.effects.push({
      type: 'ring',
      mesh: ringMesh,
      material: ringMat,
      age: 0,
      duration: 0.26,
      maxRadius: 1.85
    });

    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.random() * 0.25;
      const mat = new THREE.MeshBasicMaterial({
        color: i % 2 === 0 ? 0xb8fcff : 0x22e8ff,
        transparent: true,
        opacity: 0.96,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const mesh = new THREE.Mesh(this.sparkGeo, mat);
      mesh.position.set(x, y, z);
      mesh.rotation.y = -a;
      this.scene.add(mesh);
      const spd = 4.6 + Math.random() * 3.2;
      this.effects.push({
        type: 'spark',
        mesh,
        material: mat,
        vx: Math.cos(a) * spd,
        vy: 0.8 + Math.random() * 1.6,
        vz: Math.sin(a) * spd,
        age: 0,
        duration: 0.24
      });
    }
  }

  spawnMuzzleFlash(x, z, angle, weaponId = 'rifle', y = 1.18) {
    const isIon = weaponId !== 'pistol';
    const mat = new THREE.MeshBasicMaterial({
      color: isIon ? 0x74f2ff : 0xfff0a6,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });

    const mesh = new THREE.Mesh(this.flashGeo, mat);
    mesh.position.set(x, y, z);
    mesh.rotation.y = -(angle || 0);
    const s = (weaponId === 'sniper' ? 1.55 : weaponId === 'shotgun' ? 1.3 : 0.9) + Math.random() * 0.35;
    mesh.scale.set(s, s, s);
    this.scene.add(mesh);

    // Pulse reusable muzzle point light in crisp Ion cyan!
    this.muzzleLight.color.setHex(isIon ? 0x4ef4ff : 0xffd27a);
    this.muzzleLight.position.set(x, y + 0.18, z);
    this.muzzleLight.intensity = weaponId === 'sniper' ? 6.2 : 4.4;

    this.effects.push({
      type: 'flash',
      mesh,
      material: mat,
      age: 0,
      duration: weaponId === 'sniper' ? 0.08 : 0.055,
      baseScale: s
    });
  }

  spawnBloodSplatter(x, z, y = 1.22, dirX = 0, dirZ = 0, isHeadshot = false) {
    // 1. Instant dark-crimson blood mist cloud right at the wound (clearly readable in 3D FPS!)
    const mistMat = new THREE.MeshBasicMaterial({
      color: isHeadshot ? 0xdc1428 : 0x9e1120,
      transparent: true,
      opacity: isHeadshot ? 0.88 : 0.78,
      depthWrite: false
    });
    const mistMesh = new THREE.Mesh(this.blastSphereGeo, mistMat);
    mistMesh.position.set(x, y, z);
    const mistBase = isHeadshot ? 0.34 : 0.24;
    mistMesh.scale.set(mistBase, mistBase, mistBase);
    this.scene.add(mistMesh);
    this.effects.push({
      type: 'bloodMist',
      mesh: mistMesh,
      material: mistMat,
      age: 0,
      duration: 0.24,
      baseScale: mistBase
    });

    // 2. Directional 3D crimson blood droplets bursting outward & falling with gravity
    const dropCount = isHeadshot ? 14 : 9;
    const baseAngle = dirX || dirZ ? Math.atan2(dirZ, dirX) : Math.random() * Math.PI * 2;
    for (let i = 0; i < dropCount; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: i % 3 === 0 ? 0xdc142c : i % 2 === 0 ? 0x9b0d1b : 0x6f0812,
        transparent: true,
        opacity: 0.96,
        depthWrite: false
      });
      const mesh = new THREE.Mesh(this.bloodDropGeo, mat);
      const s = (isHeadshot ? 1.05 : 0.82) * (0.55 + Math.random() * 0.85);
      mesh.scale.set(s * 1.25, s * 0.85, s * 0.85);
      mesh.position.set(
        x + (Math.random() - 0.5) * 0.14,
        y + (Math.random() - 0.5) * 0.14,
        z + (Math.random() - 0.5) * 0.14
      );
      this.scene.add(mesh);

      const spread = (Math.random() - 0.5) * 1.55;
      const a = baseAngle + spread;
      const spd = (isHeadshot ? 3.2 : 2.3) + Math.random() * 3.8;
      this.effects.push({
        type: 'bloodDrop',
        mesh,
        material: mat,
        vx: Math.cos(a) * spd,
        vy: (isHeadshot ? 1.8 : 0.9) + Math.random() * 2.4,
        vz: Math.sin(a) * spd,
        baseScale: s,
        age: 0,
        duration: 0.36 + Math.random() * 0.22
      });
    }

    // 3. Organic crimson splatter decal on the ground beneath/behind the hit enemy
    const decalMat = new THREE.MeshBasicMaterial({
      map: this.bloodDecalTex,
      transparent: true,
      opacity: 0.86,
      depthWrite: false
    });
    const decal = new THREE.Mesh(this.bloodDecalGeo, decalMat);
    const push = 0.28 + Math.random() * 0.45;
    decal.position.set(
      x + (dirX || 0) * push + (Math.random() - 0.5) * 0.25,
      0.042 + Math.random() * 0.006,
      z + (dirZ || 0) * push + (Math.random() - 0.5) * 0.25
    );
    decal.rotation.y = Math.random() * Math.PI * 2;
    const dScale = (isHeadshot ? 1.15 : 0.78) + Math.random() * 0.42;
    decal.scale.set(dScale, 1, dScale);
    this.scene.add(decal);
    this.effects.push({
      type: 'bloodDecal',
      mesh: decal,
      material: decalMat,
      age: 0,
      duration: 8.5
    });
  }

  spawnHitSparks(x, z, color = 0xffaa44, y = 1.12) {
    const count = 7;
    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const mesh = new THREE.Mesh(this.sparkGeo, mat);
      mesh.position.set(x, y, z);

      const a = Math.random() * Math.PI * 2;
      const spd = 2.8 + Math.random() * 5.2;
      const vx = Math.cos(a) * spd;
      const vz = Math.sin(a) * spd;
      const vy = 1.6 + Math.random() * 3.0;
      mesh.rotation.y = -a;
      this.scene.add(mesh);

      this.effects.push({
        type: 'spark',
        mesh,
        material: mat,
        vx,
        vy,
        vz,
        age: 0,
        duration: 0.2 + Math.random() * 0.14
      });
    }
  }

  spawnSoundRing(x, z, color = 0xff6b4a, maxRadius = 3.2) {
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.86,
      depthWrite: false,
      fog: false
    });
    const mesh = new THREE.Mesh(this.effectRingGeo, mat);
    mesh.position.set(x, 0.12, z);
    mesh.scale.set(0.25, 1, 0.25);
    mesh.renderOrder = 15;
    this.scene.add(mesh);

    this.effects.push({
      type: 'ring',
      mesh,
      material: mat,
      age: 0,
      duration: 0.56,
      maxRadius
    });
  }

  spawnGrenadeMesh(grenade) {
    const group = new THREE.Group();

    const body = new THREE.Mesh(this.grenadeBodyGeo, this.grenadeBodyMat);
    body.castShadow = true;
    group.add(body);

    const fuse = new THREE.Mesh(this.grenadeFuseGeo, this.grenadeFuseMat);
    fuse.position.y = 0.15;
    group.add(fuse);

    const beacon = new THREE.Mesh(this.grenadeRingGeo, this.grenadeBeaconMat);
    beacon.rotation.x = Math.PI / 2;
    group.add(beacon);

    group.position.set(grenade.x || 0, Math.max(0.16, grenade.y ?? 0.5), grenade.z || 0);
    this.scene.add(group);
    grenade.mesh = group;
    return group;
  }

  updateGrenadeMesh(grenade) {
    if (!grenade || !grenade.mesh) return;
    const y = Math.max(0.16, grenade.y ?? 0.16);
    grenade.mesh.position.set(grenade.x || 0, y, grenade.z || 0);
    if (y > 0.22) {
      grenade.mesh.rotation.x += 0.18;
      grenade.mesh.rotation.z += 0.12;
    }
  }

  removeGrenadeMesh(grenade) {
    if (!grenade || !grenade.mesh) return;
    this.scene.remove(grenade.mesh);
    grenade.mesh = null;
  }

  spawnExplosion(x, z) {
    // Inner bright core sphere
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xffe08a,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const coreMesh = new THREE.Mesh(this.blastSphereGeo, coreMat);
    coreMesh.position.set(x, 0.75, z);
    coreMesh.scale.set(0.35, 0.35, 0.35);
    this.scene.add(coreMesh);

    this.effects.push({
      type: 'blast',
      mesh: coreMesh,
      material: coreMat,
      age: 0,
      duration: 0.42,
      maxScale: 5.2
    });

    // Outer fiery blast sphere
    const fireMat = new THREE.MeshBasicMaterial({
      color: 0xff5a1f,
      transparent: true,
      opacity: 0.86,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const fireMesh = new THREE.Mesh(this.blastSphereGeo, fireMat);
    fireMesh.position.set(x, 0.72, z);
    fireMesh.scale.set(0.65, 0.65, 0.65);
    this.scene.add(fireMesh);

    this.effects.push({
      type: 'blast',
      mesh: fireMesh,
      material: fireMat,
      age: 0,
      duration: 0.58,
      maxScale: 7.6
    });

    // Dual expanding ground shockwave rings matching full 9.5m AOE
    this.spawnSoundRing(x, z, 0xff8433, 9.5);
    this.spawnSoundRing(x, z, 0xffd066, 6.2);

    // Fiery spark burst
    for (let i = 0; i < 24; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: i % 2 === 0 ? 0xffbb44 : 0xff5522,
        transparent: true,
        opacity: 1,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const mesh = new THREE.Mesh(this.sparkGeo, mat);
      mesh.position.set(x, 0.65, z);
      const a = Math.random() * Math.PI * 2;
      const spd = 6.5 + Math.random() * 11.5;
      mesh.rotation.y = -a;
      mesh.scale.set(1.8, 1.8, 2.2);
      this.scene.add(mesh);

      this.effects.push({
        type: 'spark',
        mesh,
        material: mat,
        vx: Math.cos(a) * spd,
        vy: 3.8 + Math.random() * 6.5,
        vz: Math.sin(a) * spd,
        age: 0,
        duration: 0.42 + Math.random() * 0.28
      });
    }

    // Pulse reusable explosion point light
    this.explosionLight.color.setHex(0xff6b24);
    this.explosionLight.position.set(x, 2.4, z);
    this.explosionLight.intensity = 22;
  }

  /**
   * Iconic Valorant Spike-style 3D Detonation Animation:
   *  - Phase 1 (0.00s - 0.25s): High-energy white-cyan implosion & inward suction streaks
   *  - Phase 2 (0.24s - 3.60s): Expanding obsidian dark-matter dome + crackling cyan geodesic energy shell
   *                             + sky-piercing radianite pillar + dual ground shockwaves + floating shards
   */
  spawnSpikeDetonation(x, z) {
    const group = new THREE.Group();
    group.position.set(x, 0, z);
    const geos = [];
    const mats = [];

    // 1. Singularity implosion orb (compresses tightly before erupting)
    const implosionGeo = new THREE.SphereGeometry(1, 20, 14);
    const implosionMat = new THREE.MeshBasicMaterial({
      color: 0xe6ffff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const implosionMesh = new THREE.Mesh(implosionGeo, implosionMat);
    implosionMesh.position.y = 0.85;
    implosionMesh.scale.set(2.4, 2.4, 2.4);
    implosionMesh.renderOrder = 22;
    group.add(implosionMesh);
    geos.push(implosionGeo);
    mats.push(implosionMat);

    // 2. Inward suction energy streaks (pulled into Core during implosion phase)
    const streakGeo = new THREE.BoxGeometry(0.065, 0.065, 1.5);
    const streakMat = new THREE.MeshBasicMaterial({
      color: 0x7ef9ff,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    geos.push(streakGeo);
    mats.push(streakMat);
    const streaks = [];
    for (let i = 0; i < 18; i++) {
      const m = new THREE.Mesh(streakGeo, streakMat);
      const theta = (i / 18) * Math.PI * 2 + Math.random() * 0.25;
      const phi = 0.25 + Math.random() * 1.05;
      const startR = 3.8 + Math.random() * 3.2;
      const dx = Math.cos(theta) * Math.sin(phi);
      const dy = Math.cos(phi);
      const dz = Math.sin(theta) * Math.sin(phi);
      m.position.set(dx * startR, 0.85 + dy * startR, dz * startR);
      m.lookAt(0, 0.85, 0);
      group.add(m);
      streaks.push({ mesh: m, dx, dy, dz, startR });
    }

    // 3. Iconic Valorant Dark-Matter / Obsidian Void Sphere (DoubleSide so engulfing FPS camera looks dramatic!)
    const voidGeo = new THREE.SphereGeometry(1, 36, 24);
    const voidMat = new THREE.MeshBasicMaterial({
      color: 0x050918,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const voidDome = new THREE.Mesh(voidGeo, voidMat);
    voidDome.position.y = 0.55;
    voidDome.scale.set(0.01, 0.01, 0.01);
    voidDome.renderOrder = 18;
    group.add(voidDome);
    geos.push(voidGeo);
    mats.push(voidMat);

    // 4. Outer Radiant Electric-Cyan Plasma Shell
    const plasmaGeo = new THREE.SphereGeometry(1.012, 32, 20);
    const plasmaMat = new THREE.MeshBasicMaterial({
      color: 0x22e8ff,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const plasmaShell = new THREE.Mesh(plasmaGeo, plasmaMat);
    plasmaShell.position.y = 0.55;
    plasmaShell.scale.set(0.01, 0.01, 0.01);
    plasmaShell.renderOrder = 19;
    group.add(plasmaShell);
    geos.push(plasmaGeo);
    mats.push(plasmaMat);

    // 5. Crisp Geodesic Energy Lattice Wireframe Sphere (Valorant radiant fracture grid!)
    const gridGeo = new THREE.SphereGeometry(1.022, 16, 12);
    const gridMat = new THREE.MeshBasicMaterial({
      color: 0xa6fcff,
      wireframe: true,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const gridShell = new THREE.Mesh(gridGeo, gridMat);
    gridShell.position.y = 0.55;
    gridShell.scale.set(0.01, 0.01, 0.01);
    gridShell.renderOrder = 20;
    group.add(gridShell);
    geos.push(gridGeo);
    mats.push(gridMat);

    // 6. Inner Blinding White-Cyan Core Flash
    const flashGeo = new THREE.SphereGeometry(0.72, 22, 14);
    const flashMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const coreFlash = new THREE.Mesh(flashGeo, flashMat);
    coreFlash.position.y = 0.85;
    coreFlash.scale.set(0.01, 0.01, 0.01);
    coreFlash.renderOrder = 21;
    group.add(coreFlash);
    geos.push(flashGeo);
    mats.push(flashMat);

    // 7. Towering Sky-Piercing Radianite Beam (visible from anywhere on the map)
    const pillarOuterGeo = new THREE.CylinderGeometry(0.7, 2.35, 34, 18, 1, true);
    const pillarOuterMat = new THREE.MeshBasicMaterial({
      color: 0x16c8ff,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const pillarOuter = new THREE.Mesh(pillarOuterGeo, pillarOuterMat);
    pillarOuter.position.y = 17.0;
    pillarOuter.renderOrder = 19;
    group.add(pillarOuter);
    geos.push(pillarOuterGeo);
    mats.push(pillarOuterMat);

    const pillarInnerGeo = new THREE.CylinderGeometry(0.18, 0.78, 36, 12, 1, true);
    const pillarInnerMat = new THREE.MeshBasicMaterial({
      color: 0xeaffff,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const pillarInner = new THREE.Mesh(pillarInnerGeo, pillarInnerMat);
    pillarInner.position.y = 18.0;
    pillarInner.renderOrder = 20;
    group.add(pillarInner);
    geos.push(pillarInnerGeo);
    mats.push(pillarInnerMat);

    // 8. Dual Razor-Sharp Ground Shockwave Rings (white leading edge + electric cyan secondary wave)
    const ring1Geo = new THREE.RingGeometry(0.86, 1.0, 48);
    ring1Geo.rotateX(-Math.PI / 2);
    const ring1Mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const shockRing1 = new THREE.Mesh(ring1Geo, ring1Mat);
    shockRing1.position.y = 0.16;
    shockRing1.renderOrder = 21;
    group.add(shockRing1);
    geos.push(ring1Geo);
    mats.push(ring1Mat);

    const ring2Geo = new THREE.RingGeometry(0.72, 1.0, 48);
    ring2Geo.rotateX(-Math.PI / 2);
    const ring2Mat = new THREE.MeshBasicMaterial({
      color: 0x22e8ff,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const shockRing2 = new THREE.Mesh(ring2Geo, ring2Mat);
    shockRing2.position.y = 0.13;
    shockRing2.renderOrder = 20;
    group.add(shockRing2);
    geos.push(ring2Geo);
    mats.push(ring2Mat);

    // 9. Scorched Obsidian + Radianite Crater Disc on site floor
    const craterGeo = new THREE.CircleGeometry(1, 32);
    craterGeo.rotateX(-Math.PI / 2);
    const craterMat = new THREE.MeshBasicMaterial({
      color: 0x061224,
      transparent: true,
      opacity: 0,
      depthWrite: false
    });
    const craterMesh = new THREE.Mesh(craterGeo, craterMat);
    craterMesh.position.y = 0.06;
    craterMesh.renderOrder = 7;
    group.add(craterMesh);
    geos.push(craterGeo);
    mats.push(craterMat);

    // 10. Floating Low-Gravity Dark-Radianite & Cyan Energy Shards erupting outward
    const shardGeo = new THREE.OctahedronGeometry(0.24, 0);
    const shardDarkMat = new THREE.MeshBasicMaterial({
      color: 0x0d1b36,
      transparent: true,
      opacity: 0
    });
    const shardGlowMat = new THREE.MeshBasicMaterial({
      color: 0x5ef6ff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    geos.push(shardGeo);
    mats.push(shardDarkMat, shardGlowMat);

    const shards = [];
    for (let i = 0; i < 28; i++) {
      const isGlow = i % 2 === 0;
      const m = new THREE.Mesh(shardGeo, isGlow ? shardGlowMat : shardDarkMat);
      const ang = Math.random() * Math.PI * 2;
      const spd = 6.0 + Math.random() * 14.5;
      const vy = 2.8 + Math.random() * 8.5;
      m.position.set(0, 0.65, 0);
      m.scale.set(
        0.55 + Math.random() * 1.15,
        0.85 + Math.random() * 1.6,
        0.45 + Math.random() * 0.9
      );
      m.visible = false;
      group.add(m);
      shards.push({
        mesh: m,
        vx: Math.cos(ang) * spd,
        vy,
        vz: Math.sin(ang) * spd,
        rx: (Math.random() - 0.5) * 9,
        ry: (Math.random() - 0.5) * 9
      });
    }

    this.scene.add(group);

    // Flash reusable explosion light in electric radianite cyan
    this.explosionLight.color.setHex(0x38f2ff);
    this.explosionLight.position.set(x, 4.5, z);
    this.explosionLight.intensity = 18;

    this.effects.push({
      type: 'spikeDetonation',
      mesh: group,
      geos,
      mats,
      age: 0,
      duration: 3.6,
      x,
      z,
      implosionMesh,
      implosionMat,
      streaks,
      streakMat,
      voidDome,
      voidMat,
      plasmaShell,
      plasmaMat,
      gridShell,
      gridMat,
      coreFlash,
      flashMat,
      pillarOuter,
      pillarOuterMat,
      pillarInner,
      pillarInnerMat,
      shockRing1,
      ring1Mat,
      shockRing2,
      ring2Mat,
      craterMesh,
      craterMat,
      shards,
      shardDarkMat,
      shardGlowMat,
      blastTriggered: false
    });
  }

  clearSpikeDetonations() {
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const fx = this.effects[i];
      if (fx.type !== 'spikeDetonation') continue;
      this.scene.remove(fx.mesh);
      if (fx.geos) fx.geos.forEach((g) => g.dispose());
      if (fx.mats) fx.mats.forEach((m) => m.dispose());
      this.effects.splice(i, 1);
    }
  }

  // =========================================================================
  // Valorant-Style Agent Ability Visuals (Smokes, Mollies, Recon, Heal, Turrets, Dash, Flash)
  // =========================================================================

  createZoneMesh(zone) {
    const group = new THREE.Group();
    group.position.set(zone.x, 0, zone.z);
    const r = zone.radius || 4.0;
    const mats = [];
    const geos = [];

    if (zone.type === 'smoke') {
      // Volumetric pixel-art dark-violet smoke dome
      const smokeTex = this._loadPixelTexture('fx-smoke.png', 3, 2);
      const outerGeo = new THREE.SphereGeometry(r, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.55);
      const outerMat = new THREE.MeshStandardMaterial({
        map: smokeTex,
        color: 0xc4b5fd,
        emissive: 0x241645,
        emissiveIntensity: 0.45,
        roughness: 0.95,
        transparent: true,
        opacity: 0.9,
        depthWrite: false
      });
      const outerMesh = new THREE.Mesh(outerGeo, outerMat);
      outerMesh.scale.set(1, 0.72, 1);
      outerMesh.renderOrder = 12;
      group.add(outerMesh);

      const coreGeo = new THREE.SphereGeometry(r * 0.82, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.52);
      const coreMat = new THREE.MeshBasicMaterial({
        color: 0x1b1530,
        transparent: true,
        opacity: 0.72,
        depthWrite: false
      });
      const coreMesh = new THREE.Mesh(coreGeo, coreMat);
      coreMesh.scale.set(1, 0.62, 1);
      coreMesh.renderOrder = 11;
      group.add(coreMesh);

      const rimMat = new THREE.MeshBasicMaterial({
        color: 0x8b5cf6,
        transparent: true,
        opacity: 0.5,
        depthWrite: false
      });
      const rim = new THREE.Mesh(this.effectRingGeo, rimMat);
      rim.position.y = 0.09;
      rim.scale.set(r, 1, r);
      group.add(rim);

      geos.push(outerGeo, coreGeo);
      mats.push(outerMat, coreMat, rimMat);
      zone._visuals = { outerMesh, coreMesh, rim, mats, geos };
    } else if (zone.type === 'molly') {
      // Pixel-art incendiary molotov floor pool
      const mollyTex = this._loadPixelTexture('fx-molly.png', 1, 1);
      const poolGeo = new THREE.PlaneGeometry(r * 2.1, r * 2.1);
      poolGeo.rotateX(-Math.PI / 2);
      const poolMat = new THREE.MeshBasicMaterial({
        map: mollyTex,
        transparent: true,
        opacity: 0.9,
        depthWrite: false
      });
      const pool = new THREE.Mesh(poolGeo, poolMat);
      pool.position.y = 0.08;
      pool.renderOrder = 9;
      group.add(pool);

      const rimMat = new THREE.MeshBasicMaterial({
        color: 0xffa62b,
        transparent: true,
        opacity: 0.82,
        depthWrite: false
      });
      const rim = new THREE.Mesh(this.effectRingGeo, rimMat);
      rim.position.y = 0.11;
      rim.scale.set(r, 1, r);
      group.add(rim);

      geos.push(poolGeo);
      mats.push(poolMat, rimMat);
      zone._visuals = { pool, rim, mats, geos };
    } else if (zone.type === 'heal') {
      // Pixel-art emerald nano-mend healing aura
      const healTex = this._loadPixelTexture('fx-heal.png', 1, 1);
      const fieldGeo = new THREE.PlaneGeometry(r * 2.05, r * 2.05);
      fieldGeo.rotateX(-Math.PI / 2);
      const fieldMat = new THREE.MeshBasicMaterial({
        map: healTex,
        transparent: true,
        opacity: 0.72,
        depthWrite: false
      });
      const field = new THREE.Mesh(fieldGeo, fieldMat);
      field.position.y = 0.08;
      field.renderOrder = 8;
      group.add(field);

      const rimMat = new THREE.MeshBasicMaterial({
        color: 0x34d399,
        transparent: true,
        opacity: 0.78,
        depthWrite: false
      });
      const rim = new THREE.Mesh(this.effectRingGeo, rimMat);
      rim.position.y = 0.11;
      rim.scale.set(r, 1, r);
      group.add(rim);

      geos.push(fieldGeo);
      mats.push(fieldMat, rimMat);
      zone._visuals = { field, rim, mats, geos };
    } else if (zone.type === 'recon') {
      // Cyan sonar beacon dart — sticks right on the aimed WALL height or FLOOR!
      const mountY = Math.max(0.38, zone.y || 0.38);
      const dartGeo = new THREE.ConeGeometry(0.18, 0.75, 8);
      const dartMat = new THREE.MeshStandardMaterial({
        color: 0x06b6d4,
        emissive: 0x22d3ee,
        emissiveIntensity: 1.15
      });
      const dart = new THREE.Mesh(dartGeo, dartMat);
      dart.position.y = mountY;
      group.add(dart);

      const rimMat = new THREE.MeshBasicMaterial({
        color: 0x22d3ee,
        transparent: true,
        opacity: 0.72,
        depthWrite: false
      });
      const rim = new THREE.Mesh(this.effectRingGeo, rimMat);
      rim.position.y = Math.max(0.12, (zone.y || 0.12));
      rim.scale.set(1.2, 1, 1.2);
      group.add(rim);

      geos.push(dartGeo);
      mats.push(dartMat, rimMat);
      zone._visuals = { dart, rim, mats, geos };
    }

    this.scene.add(group);
    zone.mesh = group;
    return group;
  }

  updateZoneMesh(zone, dt) {
    if (!zone || !zone.mesh || !zone._visuals) return;
    const v = zone._visuals;
    const remainRatio = Math.max(0, Math.min(1, zone.ttl / Math.max(0.1, zone.duration)));
    const fade = zone.ttl < 1.2 ? zone.ttl / 1.2 : 1;

    if (zone.type === 'smoke') {
      v.outerMesh.rotation.y += dt * 0.22;
      v.outerMesh.material.opacity = 0.86 * fade;
      v.coreMesh.material.opacity = 0.72 * fade;
      v.rim.material.opacity = 0.5 * fade;
    } else if (zone.type === 'molly') {
      const flicker = 0.82 + 0.18 * Math.sin(performance.now() * 0.018);
      v.pool.material.opacity = 0.44 * flicker * fade;
      v.rim.material.opacity = 0.8 * fade;
    } else if (zone.type === 'heal') {
      const pulse = 0.8 + 0.2 * Math.sin(performance.now() * 0.008);
      v.field.material.opacity = 0.22 * pulse * fade;
      v.rim.material.opacity = 0.78 * fade;
    } else if (zone.type === 'recon') {
      v.dart.rotation.y += dt * 3.5;
      const sweep = 1 + ((1 - remainRatio) * 3 % 1) * (zone.radius || 14);
      v.rim.scale.set(sweep, 1, sweep);
      v.rim.material.opacity = 0.55 * fade;
    }
  }

  removeZoneMesh(zone) {
    if (!zone || !zone.mesh) return;
    this.scene.remove(zone.mesh);
    if (zone._visuals) {
      for (const m of zone._visuals.mats || []) m.dispose();
      for (const g of zone._visuals.geos || []) g.dispose();
    }
    zone.mesh = null;
    zone._visuals = null;
  }

  createTurretMesh(turret) {
    const group = new THREE.Group();
    const isCT = turret.team === 'CT';
    const accentHex = isCT ? 0x10b981 : 0xf97316;

    const baseMat = new THREE.MeshStandardMaterial({
      color: 0x26303d,
      roughness: 0.55,
      metalness: 0.45
    });
    const headMat = new THREE.MeshStandardMaterial({
      color: 0x3b4858,
      roughness: 0.42,
      metalness: 0.55
    });
    const eyeMat = new THREE.MeshBasicMaterial({ color: accentHex });

    const baseGeo = new THREE.CylinderGeometry(0.32, 0.52, 0.55, 8);
    const base = new THREE.Mesh(baseGeo, baseMat);
    base.position.y = 0.28;
    base.castShadow = true;
    group.add(base);

    const headGroup = new THREE.Group();
    headGroup.position.y = 0.74;

    const bodyGeo = new THREE.BoxGeometry(0.56, 0.34, 0.44);
    const body = new THREE.Mesh(bodyGeo, headMat);
    body.castShadow = true;
    headGroup.add(body);

    const barrelGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.65, 6);
    barrelGeo.rotateZ(-Math.PI / 2);
    const barrelL = new THREE.Mesh(barrelGeo, baseMat);
    barrelL.position.set(0.45, 0.04, -0.11);
    const barrelR = new THREE.Mesh(barrelGeo, baseMat);
    barrelR.position.set(0.45, 0.04, 0.11);
    headGroup.add(barrelL, barrelR);

    const eyeGeo = new THREE.SphereGeometry(0.09, 8, 8);
    const eye = new THREE.Mesh(eyeGeo, eyeMat);
    eye.position.set(0.28, 0.12, 0);
    headGroup.add(eye);

    group.add(headGroup);

    // Subtle ground ring
    const ringMat = new THREE.MeshBasicMaterial({
      color: accentHex,
      transparent: true,
      opacity: 0.55,
      depthWrite: false
    });
    const ring = new THREE.Mesh(this.actorRingGeo, ringMat);
    ring.position.y = 0.06;
    ring.scale.set(1.1, 1, 1.1);
    group.add(ring);

    group.position.set(turret.x, 0, turret.z);
    this.scene.add(group);

    turret.mesh = group;
    turret._visuals = {
      headGroup,
      mats: [baseMat, headMat, eyeMat, ringMat],
      geos: [baseGeo, bodyGeo, barrelGeo, eyeGeo]
    };
    return group;
  }

  syncTurret(turret, visible) {
    if (!turret || !turret.mesh) return;
    turret.mesh.visible = Boolean(visible);
    turret.mesh.position.set(turret.x, 0, turret.z);
    if (turret._visuals?.headGroup) {
      turret._visuals.headGroup.rotation.y = -(turret.angle || 0);
    }
  }

  removeTurretMesh(turret) {
    if (!turret || !turret.mesh) return;
    this.scene.remove(turret.mesh);
    if (turret._visuals) {
      for (const m of turret._visuals.mats || []) m.dispose();
      for (const g of turret._visuals.geos || []) g.dispose();
    }
    turret.mesh = null;
    turret._visuals = null;
  }

  spawnDashTrail(x0, z0, x1, z1, color = 0xff4655) {
    this.spawnTracer(x0, z0, x1, z1, color);
    this.spawnSoundRing(x0, z0, color, 2.6);
    this.spawnSoundRing(x1, z1, color, 3.2);
  }

  /**
   * Spawns a glowing translucent 3D silhouette ghost afterimage along the operator's Dash path!
   */
  spawnDashGhost(actor, tintHex = 0xff4655) {
    if (!actor) return;
    const mat = new THREE.MeshBasicMaterial({
      color: tintHex,
      transparent: true,
      opacity: 0.56,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const ghostGroup = new THREE.Group();
    const torso = new THREE.Mesh(this.torsoGeo, mat);
    torso.position.set(0.08, 1.05, 0);
    torso.rotation.z = -0.5;
    torso.scale.set(1.25, 1.25, 1.35);
    ghostGroup.add(torso);

    const head = new THREE.Mesh(this.helmetGeo, mat);
    head.position.set(0.36, 1.48, 0);
    head.scale.set(1.2, 1.1, 1.2);
    ghostGroup.add(head);

    const trailLeg = new THREE.Mesh(this.legGeo, mat);
    trailLeg.position.set(-0.22, 0.55, 0);
    trailLeg.rotation.z = -0.8;
    trailLeg.scale.set(1.2, 1.3, 1.4);
    ghostGroup.add(trailLeg);

    ghostGroup.position.set(actor.x, 0.08, actor.z);
    ghostGroup.rotation.y = -(actor.angle || 0);
    this.scene.add(ghostGroup);

    this.effects.push({
      type: 'ghost',
      mesh: ghostGroup,
      material: mat,
      age: 0,
      duration: 0.28
    });
  }

  /**
   * Gentle falling 3D winter snowflakes drifting around the active camera focus.
   */
  _buildSnowfall() {
    const count = 240;
    const positions = new Float32Array(count * 3);
    const speeds = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 64;
      positions[i * 3 + 1] = Math.random() * 18 + 1.5;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 54;
      speeds[i] = 1.6 + Math.random() * 2.0;
    }
    const geo = this._trackGeo(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = this._trackMat(
      new THREE.PointsMaterial({
        color: 0xf1f7ff,
        size: 0.24,
        transparent: true,
        opacity: 0.72,
        depthWrite: false
      })
    );
    this.snowPoints = new THREE.Points(geo, mat);
    this.snowPoints.frustumCulled = false;
    this.snowSpeeds = speeds;
    this.scene.add(this.snowPoints);
  }

  /**
   * Crisp winter snow-powder puff under operator boots during step animation.
   */
  spawnStepDust(x, z) {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xe6f0fc,
      transparent: true,
      opacity: 0.54,
      depthWrite: false
    });
    const mesh = new THREE.Mesh(this.blastSphereGeo, mat);
    mesh.position.set(x, 0.08, z);
    mesh.scale.set(0.16, 0.06, 0.16);
    this.scene.add(mesh);

    this.effects.push({
      type: 'dust',
      mesh,
      material: mat,
      age: 0,
      duration: 0.26
    });
  }

  spawnFlashPop(x, z) {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xe0faff,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const mesh = new THREE.Mesh(this.blastSphereGeo, mat);
    mesh.position.set(x, 1.15, z);
    mesh.scale.set(0.4, 0.4, 0.4);
    this.scene.add(mesh);

    this.effects.push({
      type: 'blast',
      mesh,
      material: mat,
      age: 0,
      duration: 0.28,
      maxScale: 3.6
    });
    this.spawnSoundRing(x, z, 0x7dd3fc, 6.5);
  }

  updateEffects(dt) {
    const step = Math.min(Math.max(dt || 0, 0), 0.1);

    // Drift falling winter snowflakes around camera focus
    if (this.snowPoints && this.snowSpeeds) {
      const posAttr = this.snowPoints.geometry.attributes.position;
      const cx = this.camFocus.x;
      const cz = this.camFocus.z;
      const tNow = performance.now() * 0.0012;
      for (let i = 0; i < this.snowSpeeds.length; i++) {
        let sx = posAttr.getX(i) + Math.sin(tNow + i) * 0.55 * step;
        let sy = posAttr.getY(i) - this.snowSpeeds[i] * step;
        let sz = posAttr.getZ(i) + 0.45 * step;
        if (sy < 0.2) {
          sy = 16 + Math.random() * 5;
          sx = cx + (Math.random() - 0.5) * 62;
          sz = cz + (Math.random() - 0.5) * 52;
        }
        if (sx < cx - 34) sx += 68;
        else if (sx > cx + 34) sx -= 68;
        if (sz < cz - 28) sz += 56;
        else if (sz > cz + 28) sz -= 56;
        posAttr.setXYZ(i, sx, sy, sz);
      }
      posAttr.needsUpdate = true;
    }

    // Decay dynamic lights
    if (this.muzzleLight.intensity > 0.01) {
      this.muzzleLight.intensity *= Math.exp(-36 * step);
      if (this.muzzleLight.intensity < 0.05) this.muzzleLight.intensity = 0;
    }
    if (this.explosionLight.intensity > 0.01) {
      this.explosionLight.intensity *= Math.exp(-7.5 * step);
      if (this.explosionLight.intensity < 0.05) this.explosionLight.intensity = 0;
    }

    for (let i = this.effects.length - 1; i >= 0; i--) {
      const fx = this.effects[i];
      fx.age += step;
      const t = Math.min(1, fx.age / fx.duration);

      if (fx.type === 'tracer') {
        fx.material.opacity = (1 - t) * 0.94;
        const thickness = (fx.baseThick || 1) * (1 - t * 0.62);
        fx.mesh.scale.set(fx.baseLen, thickness, thickness);
      } else if (fx.type === 'flash') {
        fx.material.opacity = (1 - t) * 0.95;
        const s = fx.baseScale * (1 + t * 0.6);
        fx.mesh.scale.set(s, s, s);
      } else if (fx.type === 'spark') {
        fx.vy -= 14 * step;
        fx.mesh.position.x += fx.vx * step;
        fx.mesh.position.y = Math.max(0.06, fx.mesh.position.y + fx.vy * step);
        fx.mesh.position.z += fx.vz * step;
        fx.material.opacity = 1 - t;
        const s = Math.max(0.1, 1 - t * 0.75);
        fx.mesh.scale.set(s, s, s);
      } else if (fx.type === 'ring') {
        const ease = 1 - Math.pow(1 - t, 3);
        const r = 0.25 + (fx.maxRadius - 0.25) * ease;
        fx.mesh.scale.set(r, 1, r);
        fx.material.opacity = (1 - t) * 0.86;
      } else if (fx.type === 'blast') {
        const ease = 1 - Math.pow(1 - t, 3);
        const s = 0.35 + (fx.maxScale - 0.35) * ease;
        fx.mesh.scale.set(s, s * 0.72, s);
        fx.material.opacity = (1 - t) * 0.9;
      } else if (fx.type === 'ghost') {
        fx.material.opacity = (1 - t) * 0.72;
        const s = 1 + t * 0.15;
        fx.mesh.scale.set(1.22 * s, 1, 0.88 * s);
      } else if (fx.type === 'dust') {
        const s = 0.16 + t * 0.34;
        fx.mesh.scale.set(s, 0.05, s);
        fx.mesh.position.y += step * 0.45;
        fx.material.opacity = (1 - t) * 0.46;
      } else if (fx.type === 'bloodMist') {
        const s = (fx.baseScale || 0.24) * (1 + t * 1.9);
        fx.mesh.scale.set(s, s, s);
        fx.material.opacity = (1 - t) * 0.78;
      } else if (fx.type === 'bloodDrop') {
        fx.vy -= 15 * step;
        fx.mesh.position.x += fx.vx * step;
        fx.mesh.position.y = Math.max(0.05, fx.mesh.position.y + fx.vy * step);
        fx.mesh.position.z += fx.vz * step;
        if (fx.mesh.position.y <= 0.055) {
          fx.vx *= 0.6;
          fx.vz *= 0.6;
          fx.vy = 0;
        }
        fx.material.opacity = Math.max(0, 1 - t * 0.9);
        const s = (fx.baseScale || 0.85) * Math.max(0.25, 1 - t * 0.55);
        fx.mesh.scale.set(s * 1.2, s * 0.8, s * 0.8);
      } else if (fx.type === 'bloodDecal') {
        // Stay crisp for most of lifetime, then fade smoothly over final 2 seconds
        fx.material.opacity = t > 0.75 ? ((1 - t) / 0.25) * 0.86 : 0.86;
      } else if (fx.type === 'spikeDetonation') {
        const dropTime = 0.25;
        if (fx.age < dropTime) {
          // PHASE 1: Implosion — energy compresses tightly into the Core
          const p = fx.age / dropTime;
          const inv = 1 - p;
          const orbScale = 0.22 + inv * inv * 2.25;
          fx.implosionMesh.scale.set(orbScale, orbScale, orbScale);
          fx.implosionMat.opacity = 0.4 + p * 0.6;
          fx.streakMat.opacity = 0.95 * (1 - p * 0.25);
          for (let s = 0; s < fx.streaks.length; s++) {
            const st = fx.streaks[s];
            const r = st.startR * (1 - p * 0.92);
            st.mesh.position.set(st.dx * r, 0.85 + st.dy * r, st.dz * r);
          }
          this.explosionLight.color.setHex(0x6ef7ff);
          this.explosionLight.position.set(fx.x, 2.2, fx.z);
          this.explosionLight.intensity = 12 + p * 26;
        } else {
          // PHASE 2: Iconic Valorant Dark-Matter Dome Expansion!
          if (!fx.blastTriggered) {
            fx.blastTriggered = true;
            fx.implosionMesh.visible = false;
            for (let s = 0; s < fx.streaks.length; s++) fx.streaks[s].mesh.visible = false;
            for (let s = 0; s < fx.shards.length; s++) fx.shards[s].mesh.visible = true;
            this.explosionLight.color.setHex(0x38f2ff);
            this.explosionLight.position.set(fx.x, 6.0, fx.z);
            this.explosionLight.intensity = 42;
            this.addScreenShake(1.15);
          }

          const bt = Math.min(1, (fx.age - dropTime) / (fx.duration - dropTime));
          // Sharp Valorant expansion curve: blasts outward fast, then hovers ominously and dissolves
          const expandEase = 1 - Math.pow(1 - Math.min(1, bt / 0.58), 3);
          const domeR = 0.5 + expandEase * 21.5;

          // Fade out cleanly over the last 28%
          const tailFade = bt > 0.72 ? Math.max(0, (1 - bt) / 0.28) : 1;

          // Dark obsidian void sphere
          fx.voidDome.scale.set(domeR, domeR * 0.92, domeR);
          fx.voidMat.opacity = 0.86 * tailFade;

          // Outer electric cyan plasma shell
          fx.plasmaShell.scale.set(domeR * 1.015, domeR * 0.935, domeR * 1.015);
          fx.plasmaMat.opacity = (0.34 + 0.12 * Math.sin(fx.age * 28)) * tailFade;

          // Crackling geodesic wireframe lattice
          fx.gridShell.scale.set(domeR * 1.028, domeR * 0.95, domeR * 1.028);
          fx.gridShell.rotation.y += step * 0.55;
          fx.gridShell.rotation.x += step * 0.22;
          fx.gridMat.opacity = Math.max(0, (1 - bt * 0.85) * 0.72 * tailFade);

          // Inner white flash burst (fast intense flash at the drop)
          const flashP = Math.min(1, bt / 0.16);
          const flashScale = 0.8 + flashP * 11.5;
          fx.coreFlash.scale.set(flashScale, flashScale, flashScale);
          fx.flashMat.opacity = Math.max(0, (1 - flashP) * 0.96);

          // Sky-piercing vertical radianite beam
          const beamFade = Math.max(0, 1 - Math.pow(bt, 1.35));
          const beamWidth = 0.65 + (1 - beamFade) * 2.4;
          fx.pillarOuter.scale.set(beamWidth, 1, beamWidth);
          fx.pillarOuterMat.opacity = beamFade * 0.65;
          fx.pillarInner.scale.set(0.45 + beamFade * 0.9, 1, 0.45 + beamFade * 0.9);
          fx.pillarInnerMat.opacity = Math.max(0, (1 - Math.min(1, bt * 1.6)) * 0.92);

          // Dual razor-sharp ground shockwave rings racing ahead of dome
          const r1P = Math.min(1, bt / 0.42);
          const r1Rad = 0.8 + (1 - Math.pow(1 - r1P, 3)) * 27.5;
          fx.shockRing1.scale.set(r1Rad, 1, r1Rad);
          fx.ring1Mat.opacity = Math.max(0, (1 - r1P) * 0.95);

          const r2P = Math.min(1, bt / 0.65);
          const r2Rad = 0.5 + (1 - Math.pow(1 - r2P, 2.6)) * 24.5;
          fx.shockRing2.scale.set(r2Rad, 1, r2Rad);
          fx.ring2Mat.opacity = Math.max(0, (1 - r2P) * 0.78);

          // Scorched crater disc expanding beneath Core
          const craterR = 0.8 + expandEase * 10.5;
          fx.craterMesh.scale.set(craterR, 1, craterR);
          fx.craterMat.opacity = 0.68 * tailFade;

          // Low-gravity floating obsidian & glowing cyan shards
          fx.shardDarkMat.opacity = 0.92 * tailFade;
          fx.shardGlowMat.opacity = 0.95 * tailFade;
          const drag = Math.exp(-1.55 * step);
          for (let s = 0; s < fx.shards.length; s++) {
            const sh = fx.shards[s];
            sh.vx *= drag;
            sh.vz *= drag;
            sh.vy = sh.vy * drag - 1.6 * step; // eerie low-gravity Valorant float!
            sh.mesh.position.x += sh.vx * step;
            sh.mesh.position.y = Math.max(0.22, sh.mesh.position.y + sh.vy * step);
            sh.mesh.position.z += sh.vz * step;
            sh.mesh.rotation.x += sh.rx * step;
            sh.mesh.rotation.y += sh.ry * step;
          }
        }
      }

      if (fx.age >= fx.duration) {
        this.scene.remove(fx.mesh);
        if (fx.material) fx.material.dispose();
        if (fx.geos) fx.geos.forEach((g) => g.dispose());
        if (fx.mats) fx.mats.forEach((m) => m.dispose());
        this.effects.splice(i, 1);
      }
    }
  }

  updateCamera(targetX, targetZ, lookOffsetX = 0, lookOffsetZ = 0, dt = 0.016) {
    if (this.fpsViewRoot) this.fpsViewRoot.visible = false;
    if (this.skyDome) this.skyDome.visible = false;
    const step = Math.min(Math.max(dt || 0, 0), 0.1);
    const alpha = 1 - Math.exp(-8.5 * step);

    const desiredX = targetX + (lookOffsetX || 0);
    const desiredZ = targetZ + (lookOffsetZ || 0);

    this.camFocus.x += (desiredX - this.camFocus.x) * alpha;
    this.camFocus.z += (desiredZ - this.camFocus.z) * alpha;

    let sx = 0;
    let sy = 0;
    let sz = 0;
    if (this.shakeIntensity > 0.002) {
      sx = (Math.random() * 2 - 1) * this.shakeIntensity;
      sy = (Math.random() * 2 - 1) * this.shakeIntensity * 0.45;
      sz = (Math.random() * 2 - 1) * this.shakeIntensity;
      this.shakeIntensity *= Math.exp(-9.5 * step);
      if (this.shakeIntensity < 0.003) this.shakeIntensity = 0;
    }

    const scale = this.camScale || 1.0;
    this.camera.position.set(
      this.camFocus.x + sx,
      CAMERA_OFFSET_Y * scale + sy,
      this.camFocus.z + CAMERA_OFFSET_Z * scale + sz
    );
    this.camera.lookAt(this.camFocus.x + sx * 0.35, 0, this.camFocus.z + sz * 0.35);
  }

  triggerFPSLandDip(strength = 0.12) {
    this._fpsLandDip = Math.min(0.22, Math.max(this._fpsLandDip || 0, strength));
  }

  triggerFPSSwap() {
    this._fpsSwapTime = 0.24;
  }

  updateFPSCamera(viewer, opts = {}, dt = 0.016) {
    if (!viewer) return;
    const step = Math.min(Math.max(dt || 0, 0), 0.1);

    if (this.visionConeGroup) this.visionConeGroup.visible = false;
    if (this.skyDome) {
      this.skyDome.visible = true;
      this.skyDome.position.set(viewer.x, 0, viewer.z);
    }

    const weaponId = opts.weaponId || 'pistol';
    const skinColor = opts.skinColor || 0x3a4354;
    // Ion Bucky Shotgun uses Right-Click for Airburst, never FOV zoom ADS
    const isAds = Boolean(opts.ads) && weaponId !== 'shotgun';
    const isSniperScoped = isAds && weaponId === 'sniper';
    const isReloading = Boolean(opts.reloading);
    const speed = Math.hypot(viewer.vx || 0, viewer.vz || 0);
    this._fpsTime += step;

    // Smooth walk head-bob & weapon sway (pauses while airborne)
    const jumpY = Math.max(0, viewer.y || 0);
    const isAirborne = jumpY > 0.05;
    const targetBob = !isAirborne && speed > 0.6 && viewer.alive ? Math.min(1, speed / 6.6) : 0;
    this._fpsBobAmp += (targetBob - this._fpsBobAmp) * Math.min(1, step * 10);
    if (this._fpsBobAmp > 0.01) {
      this._fpsBobPhase += step * (8.5 + this._fpsBobAmp * 2.5);
    }
    if (this._fpsLandDip > 0.0005) {
      this._fpsLandDip *= Math.exp(-15 * step);
    } else {
      this._fpsLandDip = 0;
    }

    // Weapon-tuned recoil recovery (snappy for Rifle, heavy dramatic recovery for Shotgun/Sniper)
    const decayZ = weaponId === 'rifle' ? 18 : weaponId === 'sniper' ? 9.5 : 13;
    const decayP = weaponId === 'rifle' ? 16 : weaponId === 'sniper' ? 8.5 : 11.5;
    this._fpsRecoilZ *= Math.exp(-decayZ * step);
    this._fpsRecoilPitch *= Math.exp(-decayP * step);
    if (this._fpsRecoilZ < 0.0005) this._fpsRecoilZ = 0;
    if (this._fpsRecoilPitch < 0.0005) this._fpsRecoilPitch = 0;

    // Decay Ion core flare + pump/bolt/swap mechanical timers
    this._fpsCoreFlare *= Math.exp(-9.5 * step);
    if (this._fpsPumpTime > 0) this._fpsPumpTime = Math.max(0, this._fpsPumpTime - step);
    if (this._fpsBoltTime > 0) this._fpsBoltTime = Math.max(0, this._fpsBoltTime - step);
    if (this._fpsSwapTime > 0) this._fpsSwapTime = Math.max(0, this._fpsSwapTime - step);

    // Camera shake decay
    let shakePitch = 0;
    let shakeYaw = 0;
    if (this.shakeIntensity > 0.002) {
      shakePitch = (Math.random() * 2 - 1) * this.shakeIntensity * 0.035;
      shakeYaw = (Math.random() * 2 - 1) * this.shakeIntensity * 0.035;
      this.shakeIntensity *= Math.exp(-10 * step);
      if (this.shakeIntensity < 0.003) this.shakeIntensity = 0;
    }

    // Smooth ADS FOV zoom
    const aspect = this.camera.aspect || 1.7;
    const baseFov = aspect < 0.85 ? 86 : 78;
    const targetFov = isSniperScoped ? 32 : isAds ? baseFov - 16 : baseFov;
    this._fpsCurrentFov += (targetFov - this._fpsCurrentFov) * Math.min(1, step * 14);
    if (Math.abs(this.camera.fov - this._fpsCurrentFov) > 0.05) {
      this.camera.fov = this._fpsCurrentFov;
      this.camera.updateProjectionMatrix();
    }

    // Eye position (slightly forward so body/helmet never blocks view; includes jump elevation & land dip!)
    const eyeY =
      1.66 +
      jumpY -
      (this._fpsLandDip || 0) +
      Math.sin(this._fpsBobPhase * 2) * 0.035 * this._fpsBobAmp * (isAds ? 0.25 : 1);
    const fwdX = Math.cos(viewer.angle);
    const fwdZ = Math.sin(viewer.angle);
    this.camera.position.set(viewer.x + fwdX * 0.14, eyeY, viewer.z + fwdZ * 0.14);

    // Map SIGHTBREACH world angle (+X = 0, +Z = +PI/2) to Three.js camera YXZ Euler
    const pitch = Number.isFinite(opts.pitch) ? opts.pitch : 0;
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.y = -Math.PI * 0.5 - viewer.angle + shakeYaw;
    this.camera.rotation.x = Math.max(-0.72, Math.min(0.72, pitch + this._fpsRecoilPitch + shakePitch));
    this.camera.rotation.z = Math.cos(this._fpsBobPhase) * 0.007 * this._fpsBobAmp * (isAds ? 0.2 : 1);

    // Update 3D first-person weapon viewmodel
    if (this.fpsViewRoot) {
      this.fpsViewRoot.visible = Boolean(viewer.alive && !isSniperScoped);
      this._rebuildFPSWeaponMesh(weaponId, skinColor);

      const adsTarget = isAds ? 1 : 0;
      this._fpsAdsBlend += (adsTarget - this._fpsAdsBlend) * Math.min(1, step * 14);

      const reloadTarget = isReloading ? 1 : 0;
      this._fpsReloadBlend += (reloadTarget - this._fpsReloadBlend) * Math.min(1, step * 10);

      const bobX = Math.cos(this._fpsBobPhase) * 0.015 * this._fpsBobAmp * (1 - this._fpsAdsBlend * 0.72);
      const bobY = Math.abs(Math.sin(this._fpsBobPhase)) * -0.014 * this._fpsBobAmp * (1 - this._fpsAdsBlend * 0.72);

      const [restX, restY, restZ] = this._fpsRestPos || [0.22, -0.21, -0.44];
      const [adsX, adsY, adsZ] = this._fpsAdsPos || [0.0, -0.115, -0.33];

      const jumpWeaponOffset =
        Math.max(-0.026, Math.min(0.022, -(viewer.vy || 0) * 0.0036)) - (this._fpsLandDip || 0) * 0.18;
      const swapT = this._fpsSwapTime > 0 ? this._fpsSwapTime / 0.24 : 0;
      const swapDip = Math.sin(swapT * Math.PI);
      let gx = restX + (adsX - restX) * this._fpsAdsBlend + bobX;
      let gy = restY + (adsY - restY) * this._fpsAdsBlend + bobY + jumpWeaponOffset - swapDip * 0.14;
      let gz = restZ + (adsZ - restZ) * this._fpsAdsBlend + this._fpsRecoilZ;

      let rotX =
        this._fpsRecoilPitch * (weaponId === 'sniper' ? 2.6 : weaponId === 'shotgun' ? 2.35 : 1.75) -
        swapDip * 0.42;
      let rotY = 0;
      let rotZ = 0;

      // 1. ION BUCKY SHOTGUN: ~42 deg counter-clockwise pump-rack roll + left-hand forend rack!
      let pumpSlideOffset = 0;
      if (weaponId === 'shotgun' && this._fpsPumpTime > 0 && !isReloading) {
        const pNorm = 1 - this._fpsPumpTime / 0.62; // 0 -> 1
        // Starts rolling right after initial kick (0.12 -> 0.95)
        const rollEnv = pNorm < 0.14 ? 0 : Math.sin(Math.min(1, (pNorm - 0.14) / 0.86) * Math.PI);
        rotZ += rollEnv * 0.72; // ~41 deg counter-clockwise roll revealing 3 cyan shell pods!
        rotX += rollEnv * 0.12;
        gx -= rollEnv * 0.032;
        gy += rollEnv * 0.018;
        // Left hand + pump slide rack back then forward along rail
        if (pNorm > 0.24 && pNorm < 0.84) {
          const slidePhase = (pNorm - 0.24) / 0.6;
          pumpSlideOffset = Math.sin(slidePhase * Math.PI) * 0.088;
        }
      }

      // 2. ION OPERATOR SNIPER: heavy counter-clockwise flash kick + right-hand bolt-action pull!
      let boltPull = 0;
      let showBoltHand = false;
      if (weaponId === 'sniper' && this._fpsBoltTime > 0 && !isReloading) {
        const bNorm = 1 - this._fpsBoltTime / 0.84; // 0 -> 1
        // Initial kick flashes core counter-clockwise
        const kickRoll = bNorm < 0.28 ? Math.sin((bNorm / 0.28) * Math.PI) * 0.24 : 0;
        rotZ += kickRoll;
        // Bolt cycle phase (0.28 -> 0.94): rifle dips slightly forward-left while right hand racks bolt!
        if (bNorm >= 0.26 && bNorm <= 0.96) {
          showBoltHand = true;
          const bPhase = (bNorm - 0.26) / 0.7;
          const dipEnv = Math.sin(bPhase * Math.PI);
          rotX -= dipEnv * 0.14;
          rotY += dipEnv * 0.16;
          rotZ -= dipEnv * 0.14;
          gx -= dipEnv * 0.035;
          gy -= dipEnv * 0.015;
          boltPull = Math.sin(bPhase * Math.PI);
        }
      }

      // 3. WEAPON-SPECIFIC ION RELOAD MOTIONS!
      const rl = this._fpsReloadBlend;
      if (rl > 0.005) {
        if (weaponId === 'shotgun') {
          // Steep diagonal shell-loading tilt (barrel high left, stock low right, revealing flank pods!)
          gx -= rl * 0.08;
          gy += rl * 0.02;
          rotX += rl * 0.34;
          rotY += rl * 0.42;
          rotZ += rl * 0.64;
        } else if (weaponId === 'sniper') {
          // Ion Operator upward pitch (~28 deg) exposing triangular energy chamber
          gy -= rl * 0.03;
          rotX += rl * 0.48;
          rotY += rl * 0.22;
          rotZ += rl * 0.26;
        } else {
          // Ion Phantom sleek right/up tilt while left hand sweeps across top energy core
          gy -= rl * 0.05;
          rotX += rl * 0.24;
          rotY -= rl * 0.24;
          rotZ -= rl * 0.32;
        }
      }

      this.fpsGunPivot.position.set(gx, gy, gz);
      this.fpsGunPivot.rotation.set(rotX, rotY, rotZ);

      // Animate internal 3D Ion weapon parts (spinning geodesic core, shotgun pump slide, sniper bolt & hand!)
      const parts = this._fpsAnimParts;
      if (parts) {
        if (parts.energyCore) {
          const spinSpeed = 1.6 + this._fpsCoreFlare * 10 + rl * 7.5;
          parts.energyCore.rotation.y += step * spinSpeed;
          parts.energyCore.rotation.x += step * spinSpeed * 0.65;
          const coreScale = 1 + this._fpsCoreFlare * 0.45 + rl * (0.28 + Math.sin(this._fpsTime * 16) * 0.12);
          parts.energyCore.scale.setScalar(coreScale);
        }
        if (parts.pumpSlide) {
          parts.pumpSlide.position.z = pumpSlideOffset;
        }
        if (parts.leftArmGroup) {
          if (weaponId === 'shotgun') {
            parts.leftArmGroup.position.set(0, 0, pumpSlideOffset);
          } else if (weaponId === 'rifle' && rl > 0.01) {
            // Left hand sweeps up across top energy chamber during Ion Phantom reload!
            parts.leftArmGroup.position.set(rl * 0.05, rl * 0.085, rl * 0.06);
          } else if (weaponId === 'sniper' && rl > 0.01) {
            // Left hand detaches downward beneath core window during Ion Operator reload!
            parts.leftArmGroup.position.set(-rl * 0.04, -rl * 0.09, rl * 0.03);
          } else {
            parts.leftArmGroup.position.set(0, 0, 0);
          }
        }
        if (parts.boltLever) {
          parts.boltLever.position.z = -0.095 + boltPull * 0.082;
          parts.boltLever.rotation.z = boltPull * 0.55;
        }
        if (parts.rightArmGroup) {
          if (weaponId === 'sniper' && showBoltHand) {
            // Smoothly lift the ACTUAL right trigger hand off the pistol grip up to the bolt lever, pull back, and return!
            const reachEnv = Math.sin(Math.min(1, boltPull * 1.35) * Math.PI * 0.5);
            parts.rightArmGroup.position.set(
              reachEnv * 0.058,
              reachEnv * 0.092,
              -reachEnv * 0.14 + boltPull * 0.082
            );
            parts.rightArmGroup.rotation.set(reachEnv * 0.24, -reachEnv * 0.18, -reachEnv * 0.22);
          } else if (weaponId === 'shotgun' && rl > 0.01) {
            // Right hand feeds shells cleanly into the underside loading channel during Ion Bucky reload!
            const feedOsc = Math.sin(this._fpsTime * 10) * 0.5 + 0.5;
            parts.rightArmGroup.position.set(
              -rl * 0.015,
              rl * (0.025 + feedOsc * 0.03),
              -rl * (0.04 + feedOsc * 0.04)
            );
            parts.rightArmGroup.rotation.set(rl * 0.18, 0, rl * 0.14);
          } else {
            parts.rightArmGroup.position.set(0, 0, 0);
            parts.rightArmGroup.rotation.set(0, 0, 0);
          }
        }
        if (parts.triggerFinger) {
          // Crisp index finger squeeze onto trigger on every shot!
          const pullAmt = Math.min(1, this._fpsCoreFlare * 1.4);
          parts.triggerFinger.position.z = -0.012 + pullAmt * 0.014;
          parts.triggerFinger.rotation.y = pullAmt * 0.28;
        }
      }

      // Dynamic Ion cyan bounce light washing over the white ceramic gun on every shot!
      if (this.vmCyanLight) {
        this.vmCyanLight.intensity = 0.48 + this._fpsCoreFlare * 3.8 + rl * 1.1;
      }

      if (this._fpsMuzzleTimer > 0) {
        this._fpsMuzzleTimer -= step;
        if (this.fpsMuzzleFlash) {
          this.fpsMuzzleFlash.visible = true;
          this.fpsMuzzleFlash.rotation.z = Math.random() * Math.PI * 2;
        }
      } else if (this.fpsMuzzleFlash) {
        this.fpsMuzzleFlash.visible = false;
      }
    }
  }

  updateMenuOrbit(elapsedSec = 0) {
    this.visionConeGroup.visible = false;
    if (this.fpsViewRoot) this.fpsViewRoot.visible = false;
    if (this.skyDome) this.skyDome.visible = false;
    if (Math.abs(this.camera.fov - 44) > 0.5) {
      this.camera.fov = 44;
      this.camera.updateProjectionMatrix();
    }
    const angle = elapsedSec * 0.16;
    const radiusX = 27;
    const radiusZ = 21;
    const y = 26.5 + Math.sin(elapsedSec * 0.35) * 2.0;

    this.camera.position.set(
      Math.cos(angle) * radiusX,
      y,
      Math.sin(angle) * radiusZ + 4
    );
    this.camera.lookAt(0, 0, 0);
  }

  addScreenShake(amount) {
    if (!amount || amount <= 0) return;
    this.shakeIntensity = Math.min(1.6, this.shakeIntensity + amount);
  }

  screenToWorld(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);

    this.ndc.x = ((clientX - rect.left) / w) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / h) * 2 + 1;

    this.raycaster.setFromCamera(this.ndc, this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.aimPlane, this.aimHitPoint);
    if (hit) {
      return { x: this.aimHitPoint.x, z: this.aimHitPoint.z };
    }
    return { x: this.camFocus.x, z: this.camFocus.z };
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  resize() {
    const vv = window.visualViewport;
    const width = Math.max(1, Math.round(vv?.width || window.innerWidth || 1));
    const height = Math.max(1, Math.round(vv?.height || window.innerHeight || 1));
    const aspect = width / height;

    if (this.cameraMode === 'fps') {
      const baseFov = aspect < 0.85 ? 86 : 78;
      this._fpsTargetFov = baseFov;
      this._fpsCurrentFov = baseFov;
      this.camera.fov = baseFov;
      this.camScale = 1.0;
    } else if (aspect < 0.85) {
      // Adaptive framing for portrait phones (e.g. S24 Ultra 412x915) & ultra-wide mobile landscape
      const t = Math.max(0, Math.min(1, (0.85 - aspect) / 0.42));
      this.camera.fov = 44 + t * 14; // up to 58 deg on 20:9 portrait so horizontal view stays wide
      this.camScale = 1.04 + t * 0.22;
    } else if (height <= 540 && aspect > 1.75) {
      this.camera.fov = 44;
      this.camScale = 0.94;
    } else {
      this.camera.fov = 42;
      this.camScale = 1.0;
    }

    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
  }

  dispose() {
    for (const fx of this.effects) {
      this.scene.remove(fx.mesh);
      if (fx.material) fx.material.dispose();
    }
    this.effects.length = 0;

    for (const geo of this._sharedGeometries) geo.dispose();
    for (const mat of this._sharedMaterials) mat.dispose();
    for (const tex of this._sharedTextures) tex.dispose();
    this._sharedGeometries.length = 0;
    this._sharedMaterials.length = 0;
    this._sharedTextures.length = 0;

    this.renderer.dispose();
  }
}
