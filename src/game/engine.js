import {
  WEAPONS,
  UTILITY_ITEMS,
  WEAPON_SKINS,
  AUTO_BUY_PRESETS,
  TEAM_STRATEGIES
} from '../config/weapons.js';
import { AGENT_ROLES, ROLE_ORDER } from '../config/agents.js';
import {
  MAP_ROWS,
  MAP_WIDTH,
  MAP_HEIGHT,
  TILE_SIZE,
  extractMapData
} from '../config/mapData.js';
import {
  resolveWorldCollision,
  raycastMap,
  hasLineOfSight
} from './pathfinding.js';
import { botBuyGear, updateBotAI } from './botAI.js';

const ACTOR_RADIUS = 0.55;
const BASE_MOVE_SPEED = 6.6;
const JUMP_VELOCITY = 6.4;
const GRAVITY = 19.2;
const ROUNDS_TO_WIN = 5;
const BUY_PHASE_DURATION = 4.5;
const LIVE_BUY_WINDOW = 15.0;
const ROUND_DURATION = 105.0;
const BOMB_TIMER_DURATION = 30.0;
const ROUND_END_DURATION = 3.2;
const PLANT_DURATION = 2.5;
const DEFUSE_DURATION = 3.0;
const DEFUSE_RANGE = 2.6;
const GRENADE_FUSE = 1.35;
const GRENADE_RADIUS = 9.5;
const GRENADE_MAX_DMG = 145;
const MAX_GRENADES = 2;
const STARTING_CASH = 4500;
const MAX_CASH = 16000;
const VISION_FOV = (138 * Math.PI) / 180;
const VISION_RANGE = 165.0; // Full-map visual POV (independent of weapon fire range!)

const BOT_CALLSIGNS = ['VIPER', 'GHOST', 'ROOK', 'KESTREL', 'BLITZ', 'WRAITH', 'APEX'];

function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function rotateTowards(current, target, maxStep) {
  const diff = normalizeAngle(target - current);
  if (Math.abs(diff) <= maxStep) return target;
  return normalizeAngle(current + Math.sign(diff) * maxStep);
}

function formatTimer(seconds) {
  const clamped = Math.max(0, Math.ceil(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

export class StrikeOpsEngine {
  constructor({ canvas, minimapCanvas, hud, sound, adManager, world, multiplayer = null }) {
    this.canvas = canvas;
    this.minimapCanvas = minimapCanvas;
    this.minimapCtx = minimapCanvas ? minimapCanvas.getContext('2d') : null;
    this.hud = hud;
    this.sound = sound;
    this.adManager = adManager;
    this.world = world;
    this.mp = multiplayer;

    this.mapData = extractMapData();

    // Multiplayer room/sync state
    this.net = {
      enabled: false,
      isHost: false,
      roomId: null,
      teamSize: 4,
      localActorId: null,
      rosterMap: new Map(),
      remoteInputs: new Map(),
      snapshotAccum: 0,
      inputAccum: 0,
      localFiring: false
    };

    // Match & phase state
    this.phase = 'MENU';
    this.playerTeam = 'CT';
    this.scoreCT = 0;
    this.scoreT = 0;
    this.roundNumber = 0;
    this.phaseTimer = 0;
    this.roundElapsed = 0;
    this.elapsedSec = 0;
    this.roundTargetSite = 'A';
    this.teamStrategies = { CT: 'HOLD', T: 'PUSH_A' };
    this.teamIntel = { CT: null, T: null };
    this.autoBuyPreset = this.adManager?.profile?.autoBuyPreset || 'pistol';
    this.playerRole = this.adManager?.profile?.agentRole || 'duelist';
    this.sniperReleaseFire = this.adManager?.profile?.sniperReleaseFire !== false;
    this.autoAimEnabled = false;
    this.cameraMode = 'fps';
    this.fps = {
      pitch: 0,
      ads: false,
      firedDuringAds: false,
      sensitivity: 0.0023,
      touchFiring: false
    };

    // Entities
    this.actors = [];
    this.player = null;
    this.spectateTargetId = null;
    this.grenades = [];
    this.grenadeSeq = 1;
    this.tacticalZones = [];
    this.zoneSeq = 1;
    this.turrets = [];
    this.turretSeq = 1;
    this.soundPings = [];
    this.spottedEnemies = new Map();

    // Bomb (C4) state
    this.bomb = this._createFreshBombState();
    this._plantTouchedBy = null;
    this._defuseTouchedBy = null;
    this._droppedPingAccum = 0;

    // Player skin
    const initialSkinId = this.adManager?.profile?.activeSkin || 'matte';
    const initialSkin =
      WEAPON_SKINS.find((s) => s.id === initialSkinId) || WEAPON_SKINS[0];
    this.activeSkinId = initialSkin.id;
    this.activeSkinColor = initialSkin.color;

    // Input state
    this.keys = new Set();
    this.crosshairEl = document.getElementById('tactical-crosshair');
    this.fpsCrosshairEl = document.getElementById('fps-crosshair');
    this.sniperScopeEl = document.getElementById('sniper-scope');
    this.damageVignetteEl = document.getElementById('damage-vignette');
    this.detonateOverlayEl = document.getElementById('detonate-overlay');
    this._damageFlashAlpha = 0;
    this._damageHitDir = '';
    this._detonateFlashAlpha = 0;
    this._spikeDetonation = null;
    this.pointerLocked = false;
    this.mouse = {
      clientX: window.innerWidth * 0.5,
      clientY: window.innerHeight * 0.5,
      worldX: 0,
      worldZ: 0,
      down: false,
      hasMoved: false
    };
    this.touch = {
      moveX: 0,
      moveY: 0,
      aimX: 0,
      aimY: 0,
      aiming: false,
      autoFire: false,
      active: Boolean('ontouchstart' in window || navigator.maxTouchPoints > 0)
    };
    this._lastTouchTs = 0;
    this.interactHeld = false;

    // Loop control
    this._rafId = null;
    this._lastTime = 0;
    this._running = false;

    this._bindEvents();
    this._bindMultiplayer();
  }

  _bindMultiplayer() {
    if (!this.mp) return;
    this.mp.onSnapshot = (snap) => this._applyNetSnapshot(snap);
    this.mp.onWorldEvent = (ev) => this._handleNetWorldEvent(ev);
    this.mp.onRemoteInput = (msg) => this._handleRemoteInput(msg);
    this.mp.onRemoteAction = (msg) => this._handleRemoteAction(msg);
    this.mp.onPlayerLeft = (msg) => this._handleRemotePlayerLeft(msg);
    this.mp.onHostMigrated = (msg) => this._handleHostMigrated(msg);
  }

  _createFreshBombState() {
    return {
      planted: false,
      dropped: false,
      x: 0,
      z: 0,
      siteId: null,
      timer: BOMB_TIMER_DURATION,
      beepAccum: 0,
      pulsePhase: 0,
      planter: null,
      defuser: null,
      plantProgress: 0,
      defuseProgress: 0
    };
  }

  _bindEvents() {
    window.addEventListener('resize', () => {
      this.world?.resize();
    });

    window.addEventListener('keydown', (e) => {
      if (
        e.repeat &&
        (e.code === 'KeyB' ||
          e.code === 'KeyG' ||
          e.code === 'KeyR' ||
          e.code === 'KeyF' ||
          e.code === 'KeyQ' ||
          e.code === 'KeyE' ||
          e.code === 'Space' ||
          e.code === 'KeyZ' ||
          e.code === 'KeyX' ||
          e.code === 'KeyT' ||
          e.code === 'KeyC' ||
          e.code === 'KeyV' ||
          e.code === 'Escape')
      ) {
        return;
      }

      if ((e.code === 'Space' || e.code === 'Tab') && this.phase !== 'MENU') {
        e.preventDefault();
      }

      if (e.code === 'Tab' && this.phase !== 'MENU' && this.phase !== 'MATCH_END') {
        this.hud?.setScoreboardVisible?.(true, false);
        return;
      }

      this.sound?.unlock();
      this.keys.add(e.code);

      if (e.code === 'Escape') {
        if (this.hud?.isBuyMenuOpen()) {
          this.hud.closeBuyMenu();
        } else if (this.phase !== 'MENU') {
          this.stopToMenu();
        }
        return;
      }

      if (this.phase === 'MENU' || this.phase === 'MATCH_END') return;

      if (e.code === 'KeyB') {
        this.toggleBuyMenu();
        return;
      }

      if (e.code === 'KeyF') {
        this.applyAutoBuyPreset(true);
        return;
      }

      if (this.hud?.isBuyMenuOpen()) return;

      if (e.code === 'Digit1') {
        this.switchSlot('primary');
      } else if (e.code === 'Digit2') {
        this.switchSlot('secondary');
      } else if (e.code === 'KeyR') {
        this.triggerReload();
      } else if (e.code === 'KeyG') {
        this.triggerGrenade();
      } else if (e.code === 'KeyQ') {
        this.triggerPlayerSkill('q');
      } else if (e.code === 'KeyE') {
        this.triggerPlayerSkill('space');
      } else if (e.code === 'Space') {
        this.triggerJump();
      } else if (e.code === 'KeyZ') {
        this.setAlliedStrategy('PUSH_A');
      } else if (e.code === 'KeyX') {
        this.setAlliedStrategy('PUSH_B');
      } else if (e.code === 'KeyT') {
        this.setAlliedStrategy('SPLIT_MID');
      } else if (e.code === 'KeyC') {
        this.setAlliedStrategy('FOLLOW');
      } else if (e.code === 'KeyV') {
        this.setAlliedStrategy('HOLD');
      } else if (e.code === 'KeyP') {
        this.toggleCameraMode();
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      if (e.code === 'Tab') {
        this.hud?.setScoreboardVisible?.(false);
      }
    });

    const clampCursorToCanvas = (x, y) => {
      const rect = this.canvas
        ? this.canvas.getBoundingClientRect()
        : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
      const pad = 8;
      return {
        x: Math.max(rect.left + pad, Math.min(rect.right - pad, x)),
        y: Math.max(rect.top + pad, Math.min(rect.bottom - pad, y))
      };
    };

    document.addEventListener('pointerlockchange', () => {
      this.pointerLocked = Boolean(
        this.canvas && document.pointerLockElement === this.canvas
      );
      if (this.crosshairEl) {
        const showTopCrosshair = this.pointerLocked && this.cameraMode === 'topdown';
        this.crosshairEl.classList.toggle('hidden', !showTopCrosshair);
        if (showTopCrosshair) {
          this.crosshairEl.style.transform = `translate3d(${this.mouse.clientX}px, ${this.mouse.clientY}px, 0)`;
        }
      }
      if (!this.pointerLocked) {
        this.mouse.down = false;
        this.fps.ads = false;
      }
    });

    window.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') {
        this._lastTouchTs = performance.now();
        this.touch.active = true;
      }
    }, { passive: true });

    window.addEventListener('mousemove', (e) => {
      // Ignore synthetic compatibility mousemove events fired by mobile touch browsers
      if (
        e.sourceCapabilities?.firesTouchEvents ||
        performance.now() - this._lastTouchTs < 900 ||
        this.hud?.touchEnabled
      ) {
        return;
      }
      if (this.cameraMode === 'fps' && this.pointerLocked) {
        const inGameplay =
          this.phase === 'BUY_PHASE' ||
          this.phase === 'LIVE' ||
          this.phase === 'BOMB_PLANTED';
        if (inGameplay && this.player && this.player.alive && !this.hud?.isBuyMenuOpen()) {
          const adsScale = this.fps.ads ? 0.55 : 1.0;
          const sens = this.fps.sensitivity * adsScale;
          this.player.angle = normalizeAngle(this.player.angle + (e.movementX || 0) * sens);
          this.fps.pitch = Math.max(-0.68, Math.min(0.68, this.fps.pitch - (e.movementY || 0) * sens));
        }
      } else if (this.pointerLocked) {
        const clamped = clampCursorToCanvas(
          this.mouse.clientX + (e.movementX || 0),
          this.mouse.clientY + (e.movementY || 0)
        );
        this.mouse.clientX = clamped.x;
        this.mouse.clientY = clamped.y;
        if (this.crosshairEl) {
          this.crosshairEl.style.transform = `translate3d(${clamped.x}px, ${clamped.y}px, 0)`;
        }
      } else {
        const clamped = clampCursorToCanvas(e.clientX, e.clientY);
        this.mouse.clientX = clamped.x;
        this.mouse.clientY = clamped.y;
      }
      this.mouse.hasMoved = true;
      this.touch.active = false;
    });

    if (this.canvas) {
      this.canvas.addEventListener('mousedown', (e) => {
        if (
          e.sourceCapabilities?.firesTouchEvents ||
          performance.now() - this._lastTouchTs < 900 ||
          this.hud?.touchEnabled
        ) {
          return;
        }
        const inGameplay =
          this.phase === 'BUY_PHASE' ||
          this.phase === 'LIVE' ||
          this.phase === 'BOMB_PLANTED';

        // Right-click ADS / Sniper Scope — or Ion Shotgun Airburst Alt-Fire!
        if (e.button === 2) {
          if (this.cameraMode === 'fps' && inGameplay && !this.hud?.isBuyMenuOpen()) {
            const w = this.player ? this._getActiveWeapon(this.player) : null;
            if (w && w.id === 'shotgun') {
              this.sound?.unlock();
              this._tryFire(this.player, { altFire: true });
            } else {
              this.fps.ads = true;
              this.fps.firedDuringAds = false;
            }
          }
          return;
        }
        if (e.button !== 0) return;

        this.sound?.unlock();
        if (!this.pointerLocked) {
          const clamped = clampCursorToCanvas(e.clientX, e.clientY);
          this.mouse.clientX = clamped.x;
          this.mouse.clientY = clamped.y;
        }
        this.mouse.hasMoved = true;
        this.touch.active = false;

        if (inGameplay && !this.hud?.isBuyMenuOpen()) {
          this._requestCursorLock();
          this.mouse.down = true;
        }
      });

      this.canvas.addEventListener('contextmenu', (e) => {
        e.preventDefault();
      });

      // Mouse wheel quick weapon swap (Primary <-> Pistol)
      this._lastWheelSwapAt = 0;
      this.canvas.addEventListener(
        'wheel',
        (e) => {
          if (this.phase === 'MENU' || this.phase === 'MATCH_END') return;
          if (this.hud?.isBuyMenuOpen()) return;
          if (Math.abs(e.deltaY) < 4) return;
          e.preventDefault();
          const now = performance.now();
          if (now - this._lastWheelSwapAt < 130) return;
          this._lastWheelSwapAt = now;
          this.swapWeapon();
        },
        { passive: false }
      );
    }

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) {
        this.mouse.down = false;
      } else if (e.button === 2) {
        const wasAds = Boolean(this.fps.ads);
        const isDesktop = !this.touch.active && !this.hud?.touchEnabled;
        const p = this.player;
        const canReleaseShoot =
          wasAds &&
          isDesktop &&
          this.sniperReleaseFire &&
          this.cameraMode === 'fps' &&
          !this.fps.firedDuringAds &&
          !this.hud?.isBuyMenuOpen() &&
          (this.phase === 'LIVE' || this.phase === 'BOMB_PLANTED') &&
          p &&
          p.alive &&
          this._getActiveWeaponId(p) === 'sniper';

        if (canReleaseShoot) {
          // Fire BEFORE unscoping so the shot uses pinpoint SCOPED accuracy!
          if (this.net.enabled && !this.net.isHost) {
            this._pendingNetQuickScopeFire = true;
          } else {
            this._tryFire(p, { scoped: true });
          }
        }
        this.fps.ads = false;
        this.fps.firedDuringAds = false;
      }
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.hud?.setScoreboardVisible?.(false);
      this.mouse.down = false;
      this.fps.ads = false;
      this.fps.touchFiring = false;
      this.interactHeld = false;
      this.touch.moveX = 0;
      this.touch.moveY = 0;
      this.touch.aimX = 0;
      this.touch.aimY = 0;
      this.touch.aiming = false;
    });
  }

  // =========================================================================
  // Public Lifecycle & Control API
  // =========================================================================

  startLoop() {
    if (this._running) return;
    this._running = true;
    this._lastTime = performance.now();

    const tick = (now) => {
      if (!this._running) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - this._lastTime) / 1000));
      this._lastTime = now;
      this.elapsedSec += dt;

      this._update(dt);
      this._rafId = requestAnimationFrame(tick);
    };

    this._rafId = requestAnimationFrame(tick);
  }

  startMatch(playerTeam = 'CT', playerRole = null) {
    this.sound?.unlock();
    this.mp?.leaveRoom();
    this._cleanupMatchEntities();

    this.net.enabled = false;
    this.net.isHost = false;
    this.net.roomId = null;
    this.net.teamSize = 4;
    this.net.localActorId = null;
    this.net.rosterMap.clear();
    this.net.remoteInputs.clear();
    this.hud?.setTeamSize?.(4);

    this.playerTeam = playerTeam === 'T' ? 'T' : 'CT';
    if (playerRole && AGENT_ROLES[playerRole]) {
      this.playerRole = playerRole;
    }
    this.scoreCT = 0;
    this.scoreT = 0;
    this.roundNumber = 0;
    this.spectateTargetId = null;

    this._createMatchActors();

    this.hud?.closeBuyMenu();
    this.hud?.showHUD(true);
    this.setCameraMode(this.cameraMode);
    this._startNextRound();
    if (!this.touch.active) {
      this._requestCursorLock();
    }
  }

  startOnlineMatch(matchConfig) {
    this.sound?.unlock();
    this._cleanupMatchEntities();

    const teamSize = Math.max(3, Math.min(4, Number(matchConfig?.teamSize) || 4));
    this.net.enabled = true;
    this.net.isHost = Boolean(matchConfig?.isHost);
    this.net.roomId = matchConfig?.roomId || null;
    this.net.teamSize = teamSize;
    this.net.localActorId = matchConfig?.yourActorId || null;
    this.net.rosterMap.clear();
    this.net.remoteInputs.clear();
    this.net.snapshotAccum = 0;
    this.net.inputAccum = 0;
    this.net.localFiring = false;

    const roster = Array.isArray(matchConfig?.roster) ? matchConfig.roster : [];
    for (const entry of roster) {
      if (entry && entry.actorId) {
        this.net.rosterMap.set(entry.actorId, entry);
      }
    }

    const myEntry = this.net.rosterMap.get(this.net.localActorId);
    this.playerTeam = matchConfig?.yourTeam === 'T' ? 'T' : 'CT';
    if (myEntry?.role && AGENT_ROLES[myEntry.role]) {
      this.playerRole = myEntry.role;
    }

    this.scoreCT = 0;
    this.scoreT = 0;
    this.roundNumber = 1;
    this.spectateTargetId = null;
    this.hud?.setTeamSize?.(teamSize);

    this._createMatchActors();

    this.hud?.closeBuyMenu();
    this.hud?.showHUD(true);
    this.fps.ads = false;
    this.fps.pitch = 0;
    this.setCameraMode(this.cameraMode);

    if (this.net.isHost) {
      this.roundNumber = 0;
      this._startNextRound();
      this._broadcastNetSnapshot();
      // Send rapid follow-up snapshots right after simultaneous launch so all clients sync on frame 1!
      setTimeout(() => {
        if (this.net.enabled && this.net.isHost) this._broadcastNetSnapshot();
      }, 120);
      setTimeout(() => {
        if (this.net.enabled && this.net.isHost) this._broadcastNetSnapshot();
      }, 350);
    } else {
      // Immediately place all actors at deterministic team spawns so both players see each other on frame 1!
      for (const actor of this.actors) {
        const spawns = actor.team === 'CT' ? this.mapData.ctSpawns : this.mapData.tSpawns;
        const sp = spawns[actor.slotIndex % spawns.length];
        actor.x = sp.x;
        actor.z = sp.z;
        actor._netX = sp.x;
        actor._netZ = sp.z;
        actor.angle = actor.team === 'CT' ? -Math.PI * 0.5 : Math.PI * 0.5;
        actor._netAngle = actor.angle;
        actor._isEnemy = actor.team !== this.playerTeam;
        this.world?.syncActor(actor, !(this.cameraMode === 'fps' && actor.isPlayer), 0.016, true);
      }
      this.phase = 'BUY_PHASE';
      this.phaseTimer = BUY_PHASE_DURATION;
      this.hud?.showBanner(
        'ONLINE MATCH LIVE',
        `${roster.length} PLAYERS CONNECTED • ${teamSize}V${teamSize}`,
        2600
      );
    }

    if (!this.touch.active) {
      this._requestCursorLock();
    }
  }

  setPlayerRole(roleId) {
    if (!AGENT_ROLES[roleId]) return;
    this.playerRole = roleId;
    if (this.adManager?.setAgentRole) {
      this.adManager.setAgentRole(roleId);
    }
  }

  toggleAutoAim() {
    // Auto-aim permanently disabled for pure skill-based gunplay
    this.autoAimEnabled = false;
    return false;
  }

  setCameraMode(mode) {
    this.cameraMode = mode === 'topdown' ? 'topdown' : 'fps';
    this.fps.pitch = 0;
    this.fps.ads = false;
    this.world?.setCameraMode?.(this.cameraMode);
    document.body.classList.toggle('fps-mode', this.cameraMode === 'fps');
    if (this.crosshairEl) {
      this.crosshairEl.classList.toggle('hidden', !this.pointerLocked || this.cameraMode === 'fps');
    }
    return this.cameraMode;
  }

  toggleCameraMode() {
    const next = this.cameraMode === 'fps' ? 'topdown' : 'fps';
    this.setCameraMode(next);
    this.hud?.showBanner(
      next === 'fps' ? '3D FIRST-PERSON VIEW' : 'TOP-DOWN TACTICAL VIEW',
      next === 'fps' ? 'MOUSE LOOK • RIGHT-CLICK ADS • [P] TO SWITCH' : 'CLASSIC TOP-DOWN • [P] TO SWITCH',
      1500
    );
    return next;
  }

  applyTouchLook(deltaX, deltaY) {
    if (!this.player || !this.player.alive) return;
    if (this.cameraMode !== 'fps') return;
    const adsScale = this.fps.ads ? 0.52 : 1.0;
    const sens = 0.0052 * adsScale;
    this.player.angle = normalizeAngle(this.player.angle + deltaX * sens);
    this.fps.pitch = Math.max(-0.68, Math.min(0.68, this.fps.pitch - deltaY * sens));
    this._lastTouchTs = performance.now();
    this.touch.active = true;
  }

  setTouchFire(held) {
    this.fps.touchFiring = Boolean(held);
    if (held) {
      this._lastTouchTs = performance.now();
      this.touch.active = true;
      this.sound?.unlock();
    }
  }

  toggleAds() {
    if (this.cameraMode !== 'fps') return false;
    const w = this.player ? this._getActiveWeapon(this.player) : null;
    if (w && w.id === 'shotgun') {
      this.sound?.unlock();
      this._tryFire(this.player, { altFire: true });
      this.fps.ads = false;
      return false;
    }
    this.fps.ads = !this.fps.ads;
    if (this.fps.ads) this.fps.firedDuringAds = false;
    return this.fps.ads;
  }

  toggleSniperReleaseFire(silent = false) {
    this.sniperReleaseFire = !this.sniperReleaseFire;
    this.adManager?.setSniperReleaseFire?.(this.sniperReleaseFire);
    if (!silent) {
      this.hud?.showBanner(
        this.sniperReleaseFire ? 'SNIPER QUICK-SCOPE: ON' : 'SNIPER QUICK-SCOPE: OFF',
        this.sniperReleaseFire
          ? 'RELEASE RIGHT-CLICK SCOPE TO AUTO-SHOOT'
          : 'MANUAL LEFT-CLICK FIRE WHILE SCOPED',
        1800
      );
    }
    return this.sniperReleaseFire;
  }

  triggerPlayerSkill(slot) {
    if (!this.player || !this.player.alive) return false;
    if (this.phase !== 'LIVE' && this.phase !== 'BOMB_PLANTED') return false;
    if (this.hud?.isBuyMenuOpen()) return false;
    if (this.net.enabled && !this.net.isHost) {
      this.mp?.sendPlayerAction({ kind: 'skill', slot });
      return true;
    }
    return this._triggerSkill(this.player, slot);
  }

  _requestCursorLock() {
    if (!this.canvas || this.pointerLocked || this.touch.active || this.hud?.touchEnabled) return;
    if (typeof this.canvas.requestPointerLock === 'function') {
      try {
        const res = this.canvas.requestPointerLock();
        if (res && typeof res.catch === 'function') res.catch(() => { });
      } catch {
        // Ignore if browser rejects lock outside direct gesture
      }
    }
  }

  _releaseCursorLock() {
    if (document.pointerLockElement && typeof document.exitPointerLock === 'function') {
      try {
        document.exitPointerLock();
      } catch {
        // Ignore
      }
    }
    this.pointerLocked = false;
    this.crosshairEl?.classList.add('hidden');
  }

  stopToMenu() {
    this._releaseCursorLock();
    this.mp?.leaveRoom();
    this.net.enabled = false;
    this.net.isHost = false;
    this.net.roomId = null;
    this.net.teamSize = 4;
    this.net.localActorId = null;
    this.net.rosterMap.clear();
    this.net.remoteInputs.clear();
    this.hud?.setTeamSize?.(4);
    this.phase = 'MENU';
    this.mouse.down = false;
    this.fps.ads = false;
    this.fps.pitch = 0;
    this.fps.touchFiring = false;
    this.fpsCrosshairEl?.classList.add('hidden');
    this.sniperScopeEl?.classList.add('hidden');
    document.body.classList.remove('sniper-scoped');
    this.hud?.setScoreboardVisible?.(false);
    this.interactHeld = false;
    this.keys.clear();
    this.touch.moveX = 0;
    this.touch.moveY = 0;
    this.touch.aimX = 0;
    this.touch.aimY = 0;
    this.touch.aiming = false;
    this.hud?.resetTouchControls?.();
    this.hud?.closeBuyMenu();
    this.hud?.setActionPrompt(false, '', 0);
    this.hud?.showHUD(false);
    if (this.world?.visionConeGroup) {
      this.world.visionConeGroup.visible = false;
    }
    this._cleanupMatchEntities();
    document.getElementById('match-end-overlay')?.classList.add('hidden');
    document.getElementById('menu-overlay')?.classList.remove('hidden');
  }

  applyPlayerSkin(skinId) {
    const skin = WEAPON_SKINS.find((s) => s.id === skinId) || WEAPON_SKINS[0];
    this.activeSkinId = skin.id;
    this.activeSkinColor = skin.color;

    if (this.player) {
      this.player.skinColor = skin.color;
      const wid = this._getActiveWeaponId(this.player);
      this.world?.updateActorWeapon(this.player, wid, skin.color);
      this.player._renderedWeaponId = wid;
    }
  }

  getPlayerState() {
    const p = this.player;
    if (!p) {
      return {
        cash: STARTING_CASH,
        hp: 100,
        maxHp: 100,
        armor: 0,
        grenades: 0,
        grenadeCount: 0,
        primaryId: null,
        primaryWeapon: null,
        secondaryId: 'pistol',
        activeSlot: 'secondary',
        hasBomb: false,
        canBuy: false,
        team: this.playerTeam,
        alive: false,
        kills: 0,
        deaths: 0,
        autoBuyPreset: this.autoBuyPreset
      };
    }

    return {
      cash: p.cash,
      hp: p.hp,
      maxHp: p.maxHp,
      armor: p.armor,
      grenades: p.grenades,
      grenadeCount: p.grenades,
      primaryId: p.weapons.primary ? p.weapons.primary.id : null,
      primaryWeapon: p.weapons.primary ? p.weapons.primary.id : null,
      secondaryId: p.weapons.secondary ? p.weapons.secondary.id : 'pistol',
      activeSlot: p.activeSlot,
      hasBomb: p.hasBomb,
      canBuy: this._canPlayerBuy(),
      team: p.team,
      alive: p.alive,
      kills: p.kills,
      deaths: p.deaths,
      autoBuyPreset: this.autoBuyPreset
    };
  }

  setAutoBuyPreset(presetId) {
    const valid = AUTO_BUY_PRESETS.find((p) => p.id === presetId) || AUTO_BUY_PRESETS[0];
    this.autoBuyPreset = valid.id;
    if (this.adManager?.setAutoBuyPreset) {
      this.adManager.setAutoBuyPreset(valid.id);
    }
    return valid;
  }

  applyAutoBuyPreset(showFeedback = true) {
    const p = this.player;
    const preset = AUTO_BUY_PRESETS.find((item) => item.id === this.autoBuyPreset);
    if (!preset || preset.id === 'off') {
      return { ok: false, bought: [], message: 'Auto-buy is set to MANUAL' };
    }
    if (!p || !p.alive || !this._canPlayerBuy()) {
      if (showFeedback) {
        this.hud?.showBanner('BUY CLOSED', 'AUTO-BUY ONLY AT ROUND START', 1200);
      }
      return { ok: false, bought: [], message: 'Buy window closed' };
    }

    const bought = [];
    const primaryOrder = preset.primary || [];
    const currentPrimary = p.weapons.primary ? p.weapons.primary.id : null;
    const topTargetId = primaryOrder[0] || null;

    // 1. Primary weapon purchase (skip if we already hold the preferred weapon or preset is Pistol-only)
    if (preset.id === 'pistol') {
      if (p.activeSlot !== 'secondary') {
        this.switchSlot('secondary');
      }
    } else if (primaryOrder.length > 0 && currentPrimary !== topTargetId) {
      for (let i = 0; i < primaryOrder.length; i++) {
        const wid = primaryOrder[i];
        if (currentPrimary === wid) break;
        const def = WEAPONS[wid];
        if (def && p.cash >= def.price) {
          const res = this.buyWeapon(wid);
          if (res.ok) bought.push(def.name);
          break;
        }
      }
    }

    // 2. Always buy Kevlar + Helmet Armor if remaining cash is enough
    const armorPrice = UTILITY_ITEMS.find((u) => u.id === 'armor')?.price ?? 850;
    if (preset.armor && p.armor < 150 && p.cash >= armorPrice) {
      const res = this.buyUtility('armor');
      if (res.ok) bought.push('KEVLAR');
    }

    // 3. Buy HE Frag Grenade if remaining cash is enough
    const fragPrice = UTILITY_ITEMS.find((u) => u.id === 'grenade')?.price ?? 400;
    const targetNades = Math.min(MAX_GRENADES, preset.grenades || 0);
    while (p.grenades < targetNades && p.cash >= fragPrice) {
      const res = this.buyUtility('grenade');
      if (res.ok) bought.push('FRAG');
      else break;
    }

    const msg =
      bought.length > 0
        ? `AUTO-BUY [${preset.name}]: ${bought.join(' + ')}`
        : `AUTO-BUY [${preset.name}]: NOT ENOUGH CASH OR ALREADY EQUIPPED`;

    if (showFeedback && bought.length > 0) {
      this.hud?.showBanner(`AUTO-BUY: ${preset.name}`, bought.join(' + '), 1800);
    }

    return { ok: bought.length > 0, bought, message: msg };
  }

  setAlliedStrategy(strategyId, silent = false) {
    const strat = TEAM_STRATEGIES[strategyId];
    if (!strat) return;
    this.teamStrategies[this.playerTeam] = strat.id;
    if (strat.id === 'PUSH_A') this.roundTargetSite = 'A';
    if (strat.id === 'PUSH_B') this.roundTargetSite = 'B';
    if (this.net.enabled && !this.net.isHost) {
      this.mp?.sendPlayerAction({ kind: 'strat', strategyId: strat.id });
    }

    if (!silent) {
      this.sound?.playReload();
      this.hud?.showBanner(`SQUAD ORDER: ${strat.label}`, strat.desc.toUpperCase(), 1700);
    }
  }

  toggleBuyMenu() {
    if (this.phase === 'MENU' || this.phase === 'MATCH_END') return;
    if (!this.hud) return;

    if (this.hud.isBuyMenuOpen()) {
      this.hud.closeBuyMenu();
      return;
    }

    if (!this._canPlayerBuy()) {
      this.hud.showBanner('BUY CLOSED', 'ONLY NEAR SPAWN AT ROUND START', 1400);
      return;
    }

    this.mouse.down = false;
    this._releaseCursorLock();
    this.hud.openBuyMenu(
      this.getPlayerState(),
      (weaponId) => this.buyWeapon(weaponId),
      (itemId) => this.buyUtility(itemId),
      (presetId) => {
        this.setAutoBuyPreset(presetId);
        return this.getPlayerState();
      },
      () => this.applyAutoBuyPreset(false)
    );
  }

  buyWeapon(weaponId) {
    const p = this.player;
    if (!p || !p.alive) return { ok: false, message: 'Cannot buy right now' };
    if (!this._canPlayerBuy()) {
      return { ok: false, message: 'Buy window closed or too far from spawn' };
    }

    const def = WEAPONS[weaponId];
    if (!def) return { ok: false, message: 'Unknown weapon' };

    if (this.net.enabled && !this.net.isHost) {
      if (def.slot === 'primary' && p.cash < def.price) {
        return { ok: false, message: 'Not enough cash' };
      }
      this.mp?.sendPlayerAction({ kind: 'buy_weapon', weaponId });
      this.sound?.playReload();
      return { ok: true, message: `Purchased ${def.name}` };
    }

    return this._buyWeaponForActor(p, weaponId);
  }

  _buyWeaponForActor(p, weaponId) {
    if (!p || !p.alive) return { ok: false, message: 'Cannot buy right now' };
    const def = WEAPONS[weaponId];
    if (!def) return { ok: false, message: 'Unknown weapon' };

    if (def.slot === 'secondary') {
      p.weapons.secondary = {
        id: def.id,
        mag: def.magSize,
        reserve: def.reserveMax
      };
      if (p.isPlayer) this.switchSlot('secondary');
      else p.activeSlot = 'secondary';
      if (p.isPlayer) this.sound?.playReload();
      return { ok: true, message: `${def.name} ready` };
    }

    if (p.weapons.primary && p.weapons.primary.id === def.id) {
      return { ok: false, message: `${def.name} already equipped` };
    }

    if (p.cash < def.price) {
      return { ok: false, message: 'Not enough cash' };
    }

    p.cash -= def.price;
    p.weapons.primary = {
      id: def.id,
      mag: def.magSize,
      reserve: def.reserveMax
    };
    p.activeSlot = 'primary';
    p.reloading = false;
    p.reloadTimer = 0;
    p.recoilBloom = 0;

    this.world?.updateActorWeapon(p, def.id, p.skinColor);
    p._renderedWeaponId = def.id;
    if (p.isPlayer) this.sound?.playReload();

    return { ok: true, message: `Purchased ${def.name}` };
  }

  buyUtility(itemId) {
    const p = this.player;
    if (!p || !p.alive) return { ok: false, message: 'Cannot buy right now' };
    if (!this._canPlayerBuy()) {
      return { ok: false, message: 'Buy window closed or too far from spawn' };
    }

    const item = UTILITY_ITEMS.find((u) => u.id === itemId);
    if (!item) return { ok: false, message: 'Unknown utility item' };

    if (this.net.enabled && !this.net.isHost) {
      if (p.cash < item.price) return { ok: false, message: 'Not enough cash' };
      this.mp?.sendPlayerAction({ kind: 'buy_utility', itemId });
      this.sound?.playReload();
      return { ok: true, message: `Purchased ${item.name}` };
    }

    return this._buyUtilityForActor(p, itemId);
  }

  _buyUtilityForActor(p, itemId) {
    if (!p || !p.alive) return { ok: false, message: 'Cannot buy right now' };
    const item = UTILITY_ITEMS.find((u) => u.id === itemId);
    if (!item) return { ok: false, message: 'Unknown utility item' };

    if (item.id === 'armor') {
      if (p.armor >= 150) {
        return { ok: false, message: 'Armor already at 150' };
      }
      if (p.cash < item.price) {
        return { ok: false, message: 'Not enough cash' };
      }
      p.cash -= item.price;
      p.armor = 150;
      if (p.isPlayer) this.sound?.playReload();
      return { ok: true, message: 'Kevlar + Helmet equipped' };
    }

    if (item.id === 'grenade') {
      if (p.grenades >= MAX_GRENADES) {
        return { ok: false, message: `Max ${MAX_GRENADES} grenades carried` };
      }
      if (p.cash < item.price) {
        return { ok: false, message: 'Not enough cash' };
      }
      p.cash -= item.price;
      p.grenades += 1;
      if (p.isPlayer) this.sound?.playReload();
      return { ok: true, message: 'HE Frag Grenade ready' };
    }

    return { ok: false, message: 'Item unavailable' };
  }

  // Mobile Touch API
  setTouchInput({ moveX = 0, moveY = 0, aimX = 0, aimY = 0, aiming = false, autoFire = false } = {}) {
    this.touch.moveX = Number.isFinite(moveX) ? Math.max(-1, Math.min(1, moveX)) : 0;
    this.touch.moveY = Number.isFinite(moveY) ? Math.max(-1, Math.min(1, moveY)) : 0;
    this.touch.aimX = Number.isFinite(aimX) ? Math.max(-1, Math.min(1, aimX)) : 0;
    this.touch.aimY = Number.isFinite(aimY) ? Math.max(-1, Math.min(1, aimY)) : 0;
    this.touch.aiming = Boolean(aiming);
    this.touch.autoFire = Boolean(autoFire);
    if (
      Math.abs(this.touch.moveX) > 0.04 ||
      Math.abs(this.touch.moveY) > 0.04 ||
      this.touch.aiming
    ) {
      this._lastTouchTs = performance.now();
      this.touch.active = true;
      this.sound?.unlock();
    }
  }

  triggerReload() {
    if (!this.player || !this.player.alive) return;
    if (this.phase !== 'LIVE' && this.phase !== 'BOMB_PLANTED' && this.phase !== 'BUY_PHASE') {
      return;
    }
    if (this.net.enabled && !this.net.isHost) {
      this.mp?.sendPlayerAction({ kind: 'reload' });
      return;
    }
    this._tryReload(this.player);
  }

  triggerGrenade() {
    if (!this.player || !this.player.alive) return;
    if (this.phase !== 'LIVE' && this.phase !== 'BOMB_PLANTED') return;
    if (this.hud?.isBuyMenuOpen()) return;
    if (this.net.enabled && !this.net.isHost) {
      this.mp?.sendPlayerAction({ kind: 'grenade' });
      return;
    }
    this._throwGrenade(this.player);
  }

  setInteractHeld(held) {
    this.interactHeld = Boolean(held);
  }

  triggerJump() {
    const p = this.player;
    if (!p || !p.alive) return false;
    if (this.hud?.isBuyMenuOpen()) return false;
    if (
      this.phase !== 'BUY_PHASE' &&
      this.phase !== 'LIVE' &&
      this.phase !== 'BOMB_PLANTED' &&
      this.phase !== 'ROUND_END'
    ) {
      return false;
    }
    const jumped = this._tryJump(p);
    if (jumped && this.net.enabled && !this.net.isHost) {
      this._pendingNetJump = true;
    }
    return jumped;
  }

  _tryJump(actor) {
    if (!actor || !actor.alive) return false;
    if ((actor.y || 0) > 0.04 || Math.abs(actor.vy || 0) > 0.05) return false;
    actor.vy = JUMP_VELOCITY;
    actor.grounded = false;
    this.world?.spawnStepDust(actor.x, actor.z);
    if (actor.isPlayer) {
      this.sound?.playJump?.();
    }
    return true;
  }

  _updateActorJumpPhysics(actor, dt) {
    if (!actor || !actor.alive) return;
    if ((actor.y || 0) > 0 || (actor.vy || 0) > 0) {
      actor.y = (actor.y || 0) + (actor.vy || 0) * dt;
      actor.vy = (actor.vy || 0) - GRAVITY * dt;
      if (actor.y <= 0) {
        actor.y = 0;
        actor.vy = 0;
        actor.grounded = true;
        this.world?.spawnStepDust(actor.x, actor.z);
        if (actor.isPlayer) {
          this.world?.triggerFPSLandDip?.(0.11);
          this.sound?.playLand?.(0.24);
        }
      } else {
        actor.grounded = false;
      }
    } else {
      actor.y = 0;
      actor.vy = 0;
      actor.grounded = true;
    }
  }

  swapWeapon() {
    const p = this.player;
    if (!p || !p.alive) return false;
    if (!p.weapons.primary) return false;
    const nextSlot = p.activeSlot === 'primary' ? 'secondary' : 'primary';
    this.switchSlot(nextSlot);
    return true;
  }

  switchSlot(slot) {
    const p = this.player;
    if (!p || !p.alive) return;
    if (slot === 'grenade') {
      this.triggerGrenade();
      return;
    }
    if (slot === 'primary' && !p.weapons.primary) return;
    if (slot !== 'primary' && slot !== 'secondary') return;
    if (p.activeSlot === slot) return;

    p.activeSlot = slot;
    p.reloading = false;
    p.reloadTimer = 0;
    p.recoilBloom = 0;
    this.fps.ads = false;
    const wid = this._getActiveWeaponId(p);
    this.world?.updateActorWeapon(p, wid, p.skinColor);
    this.world?.triggerFPSSwap?.();
    this.sound?.playWeaponSwap?.();
    p._renderedWeaponId = wid;
    if (this.net.enabled && !this.net.isHost) {
      this.mp?.sendPlayerAction({ kind: 'switch_slot', slot });
    }
  }

  // =========================================================================
  // Match & Round Setup
  // =========================================================================

  _cleanupMatchEntities() {
    for (let i = 0; i < this.actors.length; i++) {
      const actor = this.actors[i];
      if (typeof this.world?.removeActorMesh === 'function') {
        this.world.removeActorMesh(actor);
      } else if (actor.mesh && actor.mesh.parent) {
        actor.mesh.parent.remove(actor.mesh);
      }
      actor.mesh = null;
    }

    for (let i = 0; i < this.grenades.length; i++) {
      this.world?.removeGrenadeMesh(this.grenades[i]);
    }
    for (let i = 0; i < this.tacticalZones.length; i++) {
      this.world?.removeZoneMesh(this.tacticalZones[i]);
    }
    for (let i = 0; i < this.turrets.length; i++) {
      this.world?.removeTurretMesh(this.turrets[i]);
    }

    this.actors = [];
    this.player = null;
    this.grenades = [];
    this.tacticalZones = [];
    this.turrets = [];
    this.soundPings = [];
    this.spottedEnemies.clear();
    this.bomb = this._createFreshBombState();
    this.world?.setBombPlanted(false, 0, 0, 0);
    this.world?.clearSpikeDetonations?.();
    this._spikeDetonation = null;
    this._detonateFlashAlpha = 0;
    this._updateDetonateOverlay(0);
    this._updateFlashOverlay(0);
    this._damageFlashAlpha = 0;
    this._updateDamageOverlay(0);
  }

  _createMatchActors() {
    let callsignIdx = 0;
    const teamSize = this.net.enabled ? this.net.teamSize : 4;

    const createTeam = (team) => {
      // Assign balanced operator roles (human players keep chosen roles; bots fill complementary roles)
      const otherRoles = ROLE_ORDER.filter((r) => r !== this.playerRole);
      const teamRoles =
        team === this.playerTeam
          ? [this.playerRole, otherRoles[0], otherRoles[1], otherRoles[2] || ROLE_ORDER[0]]
          : [
            ROLE_ORDER[0],
            ROLE_ORDER[1],
            ROLE_ORDER[2],
            ROLE_ORDER[3]
          ];

      for (let slotIndex = 0; slotIndex < teamSize; slotIndex++) {
        const actorId = `${team}_${slotIndex}`;
        const rosterEntry = this.net.enabled ? this.net.rosterMap.get(actorId) : null;
        const isHuman = this.net.enabled
          ? Boolean(rosterEntry)
          : team === this.playerTeam && slotIndex === 0;
        const isPlayer = this.net.enabled
          ? actorId === this.net.localActorId
          : team === this.playerTeam && slotIndex === 0;
        const isRemoteHuman = this.net.enabled && isHuman && !isPlayer;

        const agentRole =
          rosterEntry?.role && AGENT_ROLES[rosterEntry.role]
            ? rosterEntry.role
            : teamRoles[slotIndex % teamRoles.length];
        const roleDef = AGENT_ROLES[agentRole] || AGENT_ROLES.duelist;
        const name = isPlayer
          ? rosterEntry?.callsign || 'YOU'
          : rosterEntry?.callsign || BOT_CALLSIGNS[callsignIdx++ % BOT_CALLSIGNS.length];

        let skinColor = team === 'CT' ? 0x2c3645 : 0x3b3129;
        if (isPlayer) {
          skinColor = this.activeSkinColor;
        } else if (rosterEntry?.skinId) {
          const foundSkin = WEAPON_SKINS.find((s) => s.id === rosterEntry.skinId);
          if (foundSkin) skinColor = foundSkin.color;
        }

        const actor = {
          id: actorId,
          name,
          team,
          slotIndex,
          isPlayer,
          isHuman,
          isRemoteHuman,
          agentRole,
          x: 0,
          y: 0,
          z: 0,
          vx: 0,
          vy: 0,
          vz: 0,
          grounded: true,
          _netX: 0,
          _netY: 0,
          _netZ: 0,
          _netAngle: team === 'CT' ? -Math.PI * 0.5 : Math.PI * 0.5,
          _hasNetPos: false,
          angle: team === 'CT' ? -Math.PI * 0.5 : Math.PI * 0.5,
          alive: true,
          hp: 100,
          maxHp: 100,
          armor: 0,
          cash: STARTING_CASH,
          kills: 0,
          deaths: 0,
          assists: 0,
          roundKills: 0,
          _assistMap: new Map(),
          hasBomb: false,
          grenades: 0,
          activeSlot: 'secondary',
          weapons: {
            primary: null,
            secondary: {
              id: 'pistol',
              mag: WEAPONS.pistol.magSize,
              reserve: WEAPONS.pistol.reserveMax
            }
          },
          skills: {
            q: {
              charges: roleDef.skills.q.charges,
              maxCharges: roleDef.skills.q.charges,
              cooldown: 0,
              maxCooldown: roleDef.skills.q.cooldown
            },
            space: {
              charges: roleDef.skills.space.charges,
              maxCharges: roleDef.skills.space.charges,
              cooldown: 0,
              maxCooldown: roleDef.skills.space.cooldown
            }
          },
          stimTimer: 0,
          dashBoostTimer: 0,
          dashState: null,
          blindTimer: 0,
          revealedTimer: 0,
          fireCooldown: 0,
          reloadTimer: 0,
          reloading: false,
          stepTimer: 0,
          skinColor,
          _renderedWeaponId: 'pistol',
          mesh: null,
          ai: null
        };

        const mesh = this.world?.createActorMesh(actor);
        if (mesh) actor.mesh = mesh;
        this.world?.updateActorWeapon(actor, 'pistol', actor.skinColor);

        this.actors.push(actor);
        if (isPlayer) this.player = actor;
      }
    };

    createTeam('CT');
    createTeam('T');
  }

  _startNextRound() {
    this.roundNumber += 1;
    this.roundElapsed = 0;
    this.phase = 'BUY_PHASE';
    this.phaseTimer = BUY_PHASE_DURATION;
    this.roundTargetSite = Math.random() < 0.5 ? 'A' : 'B';
    this.spectateTargetId = null;
    this.teamIntel = { CT: null, T: null };

    // Auto-select smart round strategies for both factions
    const tStrats = ['PUSH_A', 'PUSH_B', 'SPLIT_MID', 'HOLD'];
    const ctStrats = ['HOLD', 'HOLD', 'SPLIT_MID', 'PUSH_A', 'PUSH_B'];
    this.teamStrategies.T = tStrats[Math.floor(Math.random() * tStrats.length)];
    this.teamStrategies.CT = ctStrats[Math.floor(Math.random() * ctStrats.length)];
    if (this.teamStrategies.T === 'PUSH_A') this.roundTargetSite = 'A';
    if (this.teamStrategies.T === 'PUSH_B') this.roundTargetSite = 'B';

    // Clear leftover grenades, tactical zones, turrets & pings
    for (let i = 0; i < this.grenades.length; i++) {
      this.world?.removeGrenadeMesh(this.grenades[i]);
    }
    for (let i = 0; i < this.tacticalZones.length; i++) {
      this.world?.removeZoneMesh(this.tacticalZones[i]);
    }
    for (let i = 0; i < this.turrets.length; i++) {
      this.world?.removeTurretMesh(this.turrets[i]);
    }
    this.grenades = [];
    this.tacticalZones = [];
    this.turrets = [];
    this.soundPings = [];
    this.spottedEnemies.clear();
    this.bomb = this._createFreshBombState();
    this._roundTotalKills = 0;
    this.world?.setBombPlanted(false, 0, 0, 0);
    this.world?.clearSpikeDetonations?.();
    this._spikeDetonation = null;
    this._detonateFlashAlpha = 0;
    this._updateDetonateOverlay(0);
    this.hud?.setActionPrompt(false, '', 0);
    this.hud?.hideKillBanner?.();
    this._updateFlashOverlay(0);
    this._damageFlashAlpha = 0;
    this._updateDamageOverlay(0);

    // Reset all actors at spawns
    for (let i = 0; i < this.actors.length; i++) {
      const actor = this.actors[i];
      const spawns = actor.team === 'CT' ? this.mapData.ctSpawns : this.mapData.tSpawns;
      const sp = spawns[actor.slotIndex % spawns.length];

      const survivedLastRound = this.roundNumber > 1 && actor.alive;

      actor.x = sp.x;
      actor.y = 0;
      actor.z = sp.z;
      actor.vx = 0;
      actor.vy = 0;
      actor.vz = 0;
      actor.grounded = true;
      actor.angle = actor.team === 'CT' ? -Math.PI * 0.5 : Math.PI * 0.5;
      actor.alive = true;
      actor.hp = actor.maxHp;
      actor.fireCooldown = 0;
      actor.reloadTimer = 0;
      actor.reloading = false;
      actor.recoilBloom = 0;
      actor.stepTimer = 0;
      actor.hasBomb = false;
      actor.roundKills = 0;
      if (actor._assistMap) actor._assistMap.clear();
      else actor._assistMap = new Map();
      actor.stimTimer = 0;
      actor.dashBoostTimer = 0;
      actor.dashState = null;
      actor.blindTimer = 0;
      actor.revealedTimer = 0;

      // Refresh role skill charges each round
      const rDef = AGENT_ROLES[actor.agentRole] || AGENT_ROLES.duelist;
      if (actor.skills) {
        actor.skills.q.charges = rDef.skills.q.charges;
        actor.skills.q.cooldown = 0;
        actor.skills.space.charges = rDef.skills.space.charges;
        actor.skills.space.cooldown = 0;
      }

      if (!survivedLastRound) {
        actor.weapons.primary = null;
        actor.armor = 0;
        actor.grenades = 0;
        actor.activeSlot = 'secondary';
      }

      // Refill magazines & reserve for owned weapons
      actor.weapons.secondary.mag = WEAPONS.pistol.magSize;
      actor.weapons.secondary.reserve = WEAPONS.pistol.reserveMax;
      if (actor.weapons.primary) {
        const pDef = WEAPONS[actor.weapons.primary.id];
        if (pDef) {
          actor.weapons.primary.mag = pDef.magSize;
          actor.weapons.primary.reserve = pDef.reserveMax;
        }
        actor.activeSlot = 'primary';
      } else {
        actor.activeSlot = 'secondary';
      }

      // Reset bot AI & purchase round gear (skip AI setup for human players)
      if (!actor.isPlayer && !actor.isRemoteHuman) {
        actor.ai = {
          path: [],
          pathIndex: 0,
          repathTimer: 0.15 + Math.random() * 0.45,
          targetId: null,
          reactionTimer: 0,
          lastKnownTarget: null,
          investigatePos: null,
          investigateTimer: 0,
          strafeDir: Math.random() < 0.5 ? 1 : -1,
          strafeTimer: 0.6 + Math.random() * 0.8,
          burstTimer: 0.45,
          burstPause: 0,
          scanAngle: actor.angle,
          scanTimer: 1.5 + Math.random() * 1.8,
          stuckTimer: 0,
          lastX: actor.x,
          lastZ: actor.z,
          roundSite: this.roundTargetSite,
          stageIndex: 0,
          lastStrategy: null,
          grenadeCooldown: 3.5 + Math.random() * 4.0
        };
        botBuyGear(actor);
      }

      const activeId = this._getActiveWeaponId(actor);
      this.world?.updateActorWeapon(actor, activeId, actor.skinColor);
      actor._renderedWeaponId = activeId;
    }

    // Assign C4 bomb to a Terrorist (player if T, else T slot 0)
    const tActors = this.actors.filter((a) => a.team === 'T');
    const bombCarrier =
      this.playerTeam === 'T'
        ? this.player
        : tActors.find((a) => a.slotIndex === 0) || tActors[0];

    if (bombCarrier) {
      bombCarrier.hasBomb = true;
    }
    for (let i = 0; i < this.actors.length; i++) {
      this.world?.setActorBombCarry(this.actors[i], this.actors[i].hasBomb);
    }

    // Execute player's Auto-Buy Preset automatically at round start (if configured)
    let autoBuyNote = '';
    if (this.autoBuyPreset && this.autoBuyPreset !== 'off') {
      const autoRes = this.applyAutoBuyPreset(false);
      if (autoRes.bought && autoRes.bought.length > 0) {
        autoBuyNote = ` • AUTO-BOUGHT: ${autoRes.bought.join(' + ')}`;
      }
    }

    const allyStrat = TEAM_STRATEGIES[this.teamStrategies[this.playerTeam]] || TEAM_STRATEGIES.HOLD;
    this.hud?.showBanner(
      `ROUND ${this.roundNumber}`,
      `STRAT: ${allyStrat.label} [Z/X/T/C/V]${autoBuyNote || ' • PRESS B FOR SHOP'}`,
      2800
    );

    if (this.net.enabled && this.net.isHost) {
      this.mp?.sendWorldEvent({
        type: 'round_start',
        roundNumber: this.roundNumber
      });
    }
  }

  // =========================================================================
  // Main Simulation Tick
  // =========================================================================

  _update(dt) {
    if (this.phase === 'MENU') {
      this.world?.updateMenuOrbit(this.elapsedSec);
      this.world?.updateEffects(dt);
      this.world?.render();
      return;
    }

    // Non-host online client runs responsive input + smooth interpolation from host snapshots
    if (this.net.enabled && !this.net.isHost) {
      this._updateClientMultiplayer(dt);
      return;
    }

    this._plantTouchedBy = null;
    this._defuseTouchedBy = null;

    // Update phase timers
    this._updatePhase(dt);

    // Decay sound pings, team intel & spotted map timers
    this._updateSoundPings(dt);
    for (const side of ['CT', 'T']) {
      if (this.teamIntel[side]) {
        this.teamIntel[side].ttl -= dt;
        if (this.teamIntel[side].ttl <= 0) this.teamIntel[side] = null;
      }
    }
    for (const [id, ttl] of this.spottedEnemies.entries()) {
      const next = ttl - dt;
      if (next <= 0) this.spottedEnemies.delete(id);
      else this.spottedEnemies.set(id, next);
    }

    // Reset per-frame velocity and update actor weapon cooldowns & reloads
    for (let i = 0; i < this.actors.length; i++) {
      this.actors[i].vx = 0;
      this.actors[i].vz = 0;
      this._updateActorTimers(this.actors[i], dt);
    }

    // Update player & bot behaviors
    if (
      this.phase === 'BUY_PHASE' ||
      this.phase === 'LIVE' ||
      this.phase === 'BOMB_PLANTED'
    ) {
      if (this.player && this.player.alive) {
        this._updatePlayerControl(dt);
      }

      for (let i = 0; i < this.actors.length; i++) {
        const actor = this.actors[i];
        if (actor.isRemoteHuman && actor.alive) {
          this._applyRemoteHumanTick(actor, dt);
        } else if (!actor.isPlayer && !actor.isRemoteHuman && actor.alive) {
          const aiCtx = {
            actors: this.actors,
            player: this.player,
            mapData: this.mapData,
            bomb: this.bomb,
            phase: this.phase,
            roundTargetSite: this.roundTargetSite,
            teamStrategy: this.teamStrategies[actor.team],
            teamIntel: this.teamIntel[actor.team],
            smokeZones: this.tacticalZones,
            soundEvents: this.soundPings,
            moveActor: (a, dx, dz, stepDt, mult) =>
              this._moveActor(a, dx, dz, stepDt, mult),
            tryFire: (a) => this._tryFire(a),
            tryReload: (a) => this._tryReload(a),
            throwGrenade: (a, tx, tz) => this._throwGrenade(a, tx, tz),
            triggerSkill: (a, slot, tx, tz) => this._triggerSkill(a, slot, tx, tz),
            reportEnemySpotted: (team, x, z) => {
              this.teamIntel[team] = { x, z, ttl: 4.5 };
            },
            startOrContinuePlant: (a, stepDt) =>
              this._startOrContinuePlant(a, stepDt),
            startOrContinueDefuse: (a, stepDt) =>
              this._startOrContinueDefuse(a, stepDt),
            emitSound: (x, z, team, type, maxRadius) =>
              this._emitSound(x, z, team, type, maxRadius)
          };
          updateBotAI(actor, aiCtx, dt);
        }
      }

      // Cancel interrupted bomb plant/defuse
      if (this.bomb.planter && this._plantTouchedBy !== this.bomb.planter.id) {
        this.bomb.planter = null;
        this.bomb.plantProgress = 0;
      }
      if (this.bomb.defuser && this._defuseTouchedBy !== this.bomb.defuser.id) {
        this.bomb.defuser = null;
        this.bomb.defuseProgress = 0;
      }

      // Dropped bomb pickup & subtle ping
      this._updateDroppedBomb(dt);

      // Update action prompt for player (plant/defuse hint or progress bar)
      this._updatePlayerActionPrompt();

      // Check elimination win conditions
      this._checkEliminationWin();
    }

    // Update flying/bouncing grenades, tactical ability zones & turrets
    this._updateGrenades(dt);
    this._updateTacticalZones(dt);
    this._updateTurrets(dt);
    this._updateFlashOverlay(this.player?.alive ? this.player.blindTimer : 0);
    this._updateDamageOverlay(dt);
    this._updateSpikeDetonation(dt);

    // Auto-close buy menu if buy window expired
    if (this.hud?.isBuyMenuOpen() && !this._canPlayerBuy()) {
      this.hud.closeBuyMenu();
    }

    // Sync weapon meshes, visibility, vision cone, camera
    this._syncWorldVisuals(dt);

    // Online Host: broadcast authoritative state snapshot at 20Hz
    if (this.net.enabled && this.net.isHost) {
      this.net.snapshotAccum += dt;
      if (this.net.snapshotAccum >= 0.05) {
        this.net.snapshotAccum = 0;
        this._broadcastNetSnapshot();
      }
    }

    // Render 3D scene & minimap & HUD
    this.world?.updateEffects(dt);
    this.world?.render();
    this._renderMinimap();
    this._pushHUDUpdate();
  }

  _updatePhase(dt) {
    if (this.phase === 'BUY_PHASE') {
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        this.phase = 'LIVE';
        this.phaseTimer = ROUND_DURATION;
        this.roundElapsed = 0;
        const sub =
          this.playerTeam === 'T'
            ? 'PLANT CORE AT SITE A OR B'
            : 'DEFEND SITES A & B';
        this.hud?.showBanner('ROUND LIVE', sub, 1800);
      }
    } else if (this.phase === 'LIVE') {
      this.roundElapsed += dt;
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        this._endRound('CT', 'TIME EXPIRED');
      }
    } else if (this.phase === 'BOMB_PLANTED') {
      this.roundElapsed += dt;
      this.bomb.timer -= dt;

      // Accelerating C4 beep
      const tNorm = Math.max(0, Math.min(1, this.bomb.timer / BOMB_TIMER_DURATION));
      const beepInterval = 0.14 + tNorm * tNorm * 0.86;
      this.bomb.beepAccum += dt;

      if (this.bomb.beepAccum >= beepInterval) {
        this.bomb.beepAccum = 0;
        const urgent = this.bomb.timer <= 7.0;
        this.sound?.playBombBeep(urgent);
        this.world?.spawnSoundRing(
          this.bomb.x,
          this.bomb.z,
          0xff3b30,
          urgent ? 5.8 : 3.6
        );
      }

      this.bomb.pulsePhase += dt * (4.5 + (1 - tNorm) * 18.0);
      this.world?.setBombPlanted(
        true,
        this.bomb.x,
        this.bomb.z,
        this.bomb.pulsePhase,
        1 - tNorm
      );

      if (this.bomb.timer <= 0) {
        this._detonateBomb();
      }
    } else if (this.phase === 'ROUND_END') {
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        if (this.scoreCT >= ROUNDS_TO_WIN || this.scoreT >= ROUNDS_TO_WIN) {
          this._finishMatch();
        } else {
          this._startNextRound();
        }
      }
    }
  }

  _updateActorTimers(actor, dt) {
    if (!actor.alive) return;

    if (actor.fireCooldown > 0) {
      actor.fireCooldown = Math.max(0, actor.fireCooldown - dt);
    }
    if (actor.recoilBloom > 0) {
      actor.recoilBloom *= Math.exp(-6.5 * dt);
      if (actor.recoilBloom < 0.001) actor.recoilBloom = 0;
    }
    this._updateActorJumpPhysics(actor, dt);
    if (actor.stimTimer > 0) actor.stimTimer = Math.max(0, actor.stimTimer - dt);
    if (actor.dashBoostTimer > 0) actor.dashBoostTimer = Math.max(0, actor.dashBoostTimer - dt);
    if (actor.blindTimer > 0) actor.blindTimer = Math.max(0, actor.blindTimer - dt);
    if (actor.revealedTimer > 0) actor.revealedTimer = Math.max(0, actor.revealedTimer - dt);

    // Active smooth animated Tailwind Dash (glides over 0.17s with pixel ghost afterimages!)
    if (actor.dashState && actor.dashState.active) {
      const ds = actor.dashState;
      const stepDist = ds.speed * dt;
      const subSteps = 3;
      let cx = actor.x;
      let cz = actor.z;
      for (let s = 0; s < subSteps; s++) {
        const res = resolveWorldCollision(
          cx + (ds.dirX * stepDist) / subSteps,
          cz + (ds.dirZ * stepDist) / subSteps,
          ACTOR_RADIUS
        );
        cx = res.x;
        cz = res.z;
      }
      actor.x = cx;
      actor.z = cz;
      actor.vx = ds.dirX * ds.speed;
      actor.vz = ds.dirZ * ds.speed;

      ds.remaining -= dt;
      ds.ghostAccum += dt;
      if (ds.ghostAccum >= 0.03) {
        ds.ghostAccum = 0;
        const viewer = this._getCameraViewer();
        const showGhost =
          actor.team === this.playerTeam ||
          this._isPointInViewerPOV(viewer, actor.x, actor.z);
        if (showGhost) {
          this.world?.spawnDashGhost(actor, ds.color);
          this.world?.spawnStepDust(actor.x, actor.z);
        }
      }

      if (ds.remaining <= 0) {
        ds.active = false;
        actor.dashState = null;
        this.world?.spawnSoundRing(actor.x, actor.z, ds.color, 3.2);
        this.world?.spawnStepDust(actor.x, actor.z);
        this._emitSound(actor.x, actor.z, actor.team, 'step', 4.5);
      }
    }

    if (actor.skills) {
      if (actor.skills.q.cooldown > 0) {
        actor.skills.q.cooldown = Math.max(0, actor.skills.q.cooldown - dt);
      }
      if (actor.skills.space.cooldown > 0) {
        actor.skills.space.cooldown = Math.max(0, actor.skills.space.cooldown - dt);
      }
    }

    if (actor.reloading) {
      actor.reloadTimer -= dt;
      if (actor.reloadTimer <= 0) {
        actor.reloading = false;
        actor.reloadTimer = 0;
        const w = this._getActiveWeapon(actor);
        const def = WEAPONS[w.id];
        if (def) {
          const needed = def.magSize - w.mag;
          const loaded = Math.min(needed, w.reserve);
          w.mag += loaded;
          w.reserve -= loaded;
        }
      }
    }

    // Keep 3D weapon mesh synced if bot switched slots
    const activeId = this._getActiveWeaponId(actor);
    if (actor._renderedWeaponId !== activeId) {
      this.world?.updateActorWeapon(actor, activeId, actor.skinColor);
      actor._renderedWeaponId = activeId;
    }
  }

  // =========================================================================
  // Player Controls (PC + Mobile)
  // =========================================================================

  _updatePlayerControl(dt) {
    const p = this.player;
    const buyOpen = Boolean(this.hud?.isBuyMenuOpen());

    // 1. Movement input
    let rawX = 0;
    let rawZ = 0;

    if (!buyOpen) {
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) rawZ -= 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) rawZ += 1;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) rawX -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) rawX += 1;

      if (Math.abs(this.touch.moveX) > 0.08 || Math.abs(this.touch.moveY) > 0.08) {
        rawX = this.touch.moveX;
        rawZ = this.touch.moveY;
      }
    }

    // In 3D First-Person mode, WASD / left joystick moves relative to camera facing!
    let moveX = rawX;
    let moveZ = rawZ;
    if (this.cameraMode === 'fps' && (Math.abs(rawX) > 0.01 || Math.abs(rawZ) > 0.01)) {
      const forward = -rawZ;
      const strafe = rawX;
      const cosA = Math.cos(p.angle);
      const sinA = Math.sin(p.angle);
      moveX = forward * cosA - strafe * sinA;
      moveZ = forward * sinA + strafe * cosA;
    }

    // 2. Plant / Defuse Hold Check
    const holdingInteract = !buyOpen && (this.keys.has('Digit4') || this.interactHeld);
    if (holdingInteract && (this.phase === 'LIVE' || this.phase === 'BOMB_PLANTED')) {
      if (
        p.team === 'T' &&
        p.hasBomb &&
        !this.bomb.planted &&
        this._getSiteAt(p.x, p.z)
      ) {
        p.vx = 0;
        p.vz = 0;
        this._startOrContinuePlant(p, dt);
        return;
      }
      if (
        p.team === 'CT' &&
        this.bomb.planted &&
        Math.hypot(p.x - this.bomb.x, p.z - this.bomb.z) < DEFUSE_RANGE
      ) {
        p.vx = 0;
        p.vz = 0;
        this._startOrContinueDefuse(p, dt);
        return;
      }
    }

    // Apply movement (authentic tactical ADS/scoped walk slowdown on Sniper & Carbine!)
    const activeWid = this._getActiveWeaponId(p);
    const adsWalkMult =
      this.cameraMode === 'fps' && this.fps.ads
        ? activeWid === 'sniper'
          ? 0.55
          : activeWid === 'rifle'
            ? 0.78
            : 0.85
        : 1.0;
    if (Math.abs(moveX) > 0.01 || Math.abs(moveZ) > 0.01) {
      this._moveActor(p, moveX, moveZ, dt, adsWalkMult);
    } else {
      p.vx = 0;
      p.vz = 0;
    }

    // 3. Aiming & Firing (100% Pure Manual Skill Aim — No Auto-Aim!)
    if (buyOpen) return;

    if (this.cameraMode === 'fps') {
      const inCombat = this.phase === 'LIVE' || this.phase === 'BOMB_PLANTED';
      if (this.touch.active) {
        if (this.touch.aiming && (Math.abs(this.touch.aimX) > 0.08 || Math.abs(this.touch.aimY) > 0.08)) {
          const turnRate = (this.fps.ads ? 1.4 : 2.5) * dt;
          p.angle = normalizeAngle(p.angle + this.touch.aimX * turnRate);
          this.fps.pitch = Math.max(-0.68, Math.min(0.68, this.fps.pitch - this.touch.aimY * turnRate * 0.55));
        }
        if (inCombat && this.fps.touchFiring) {
          this._tryFire(p);
        }
      } else if (inCombat && this.mouse.down) {
        this._tryFire(p);
      }
      return;
    }

    if (this.touch.active) {
      this._updateMobileAimAndFire(p, moveX, moveZ, dt);
    } else {
      if (this.mouse.hasMoved && this.world?.screenToWorld) {
        const hit = this.world.screenToWorld(this.mouse.clientX, this.mouse.clientY);
        if (hit && Number.isFinite(hit.x) && Number.isFinite(hit.z)) {
          this.mouse.worldX = hit.x;
          this.mouse.worldZ = hit.z;
          const dx = hit.x - p.x;
          const dz = hit.z - p.z;
          if (dx * dx + dz * dz > 0.01) {
            p.angle = Math.atan2(dz, dx);
          }
        }
      }

      if (this.mouse.down && (this.phase === 'LIVE' || this.phase === 'BOMB_PLANTED')) {
        this._tryFire(p);
      }
    }
  }

  _findAutoAimTarget(p, maxConeRad = null) {
    const def = this._getActiveWeaponDef(p);
    const maxRange = def?.range || 16.5;
    let bestTarget = null;
    let bestDist = Infinity;

    for (let i = 0; i < this.actors.length; i++) {
      const other = this.actors[i];
      if (!other.alive || other.team === p.team) continue;
      const dist = Math.hypot(other.x - p.x, other.z - p.z);
      if (dist > maxRange) continue;
      if (maxConeRad !== null) {
        const ang = Math.atan2(other.z - p.z, other.x - p.x);
        if (Math.abs(normalizeAngle(ang - p.angle)) > maxConeRad) continue;
      }
      const reconRevealed = (other.revealedTimer || 0) > 0;
      if (!reconRevealed && !this._isPointInViewerPOV(p, other.x, other.z)) continue;
      if (!hasLineOfSight(p.x, p.z, other.x, other.z, reconRevealed ? null : this.tacticalZones)) {
        continue;
      }
      if (dist < bestDist) {
        bestDist = dist;
        bestTarget = other;
      }
    }

    // Also auto-aim enemy Sentinel turrets if inside gun range & POV
    if (!bestTarget) {
      for (let i = 0; i < this.turrets.length; i++) {
        const tur = this.turrets[i];
        if (tur.hp <= 0 || tur.team === p.team) continue;
        const dist = Math.hypot(tur.x - p.x, tur.z - p.z);
        if (dist > maxRange) continue;
        if (maxConeRad !== null) {
          const ang = Math.atan2(tur.z - p.z, tur.x - p.x);
          if (Math.abs(normalizeAngle(ang - p.angle)) > maxConeRad) continue;
        }
        if (!this._isPointInViewerPOV(p, tur.x, tur.z)) continue;
        if (dist < bestDist) {
          bestDist = dist;
          bestTarget = tur;
        }
      }
    }

    return bestTarget;
  }

  _updateMobileAimAndFire(p, moveX, moveZ, dt) {
    const aimMag = Math.hypot(this.touch.aimX, this.touch.aimY);
    const desiredStickAngle =
      this.touch.aiming && aimMag > 0.12
        ? Math.atan2(this.touch.aimY, this.touch.aimX)
        : null;

    if (desiredStickAngle !== null) {
      p.angle = rotateTowards(p.angle, desiredStickAngle, 18.0 * dt);
    } else if (Math.hypot(moveX, moveZ) > 0.15) {
      const moveAngle = Math.atan2(moveZ, moveX);
      p.angle = rotateTowards(p.angle, moveAngle, 10.0 * dt);
    }

    if (this.phase !== 'LIVE' && this.phase !== 'BOMB_PLANTED') return;

    // Pure manual mobile firing when right stick is pushed past threshold
    if (this.touch.aiming && aimMag > 0.62) {
      this._tryFire(p);
    }
  }

  // =========================================================================
  // Movement, Shooting, Damage & Grenades
  // =========================================================================

  _moveActor(actor, dirX, dirZ, dt, speedMult = 1.0) {
    let len = Math.hypot(dirX, dirZ);
    if (len < 0.0001) {
      actor.vx = 0;
      actor.vz = 0;
      return;
    }
    if (len > 1) {
      dirX /= len;
      dirZ /= len;
    }

    const def = this._getActiveWeaponDef(actor);
    const stimSpeedMult = actor.stimTimer > 0 ? 1.22 : 1.0;
    const speed = BASE_MOVE_SPEED * (def.moveScale || 1.0) * speedMult * stimSpeedMult;

    actor.vx = dirX * speed;
    actor.vz = dirZ * speed;

    let nx = actor.x + actor.vx * dt;
    let nz = actor.z + actor.vz * dt;

    // During BUY_PHASE, keep actors inside their spawn perimeter
    if (this.phase === 'BUY_PHASE') {
      const spawnCenter = this._getTeamSpawnCenter(actor.team);
      const sdx = nx - spawnCenter.x;
      const sdz = nz - spawnCenter.z;
      const sDist = Math.hypot(sdx, sdz);
      const maxSpawnRadius = 6.8;
      if (sDist > maxSpawnRadius) {
        nx = spawnCenter.x + (sdx / sDist) * maxSpawnRadius;
        nz = spawnCenter.z + (sdz / sDist) * maxSpawnRadius;
      }
    }

    // Resolve wall/crate collision
    let resolved = resolveWorldCollision(nx, nz, ACTOR_RADIUS);

    // Soft actor-to-actor separation
    const minSep = ACTOR_RADIUS * 1.85;
    for (let i = 0; i < this.actors.length; i++) {
      const other = this.actors[i];
      if (!other.alive || other.id === actor.id) continue;
      const ox = resolved.x - other.x;
      const oz = resolved.z - other.z;
      const d = Math.hypot(ox, oz);
      if (d > 0.001 && d < minSep) {
        const push = (minSep - d) * 0.5;
        resolved.x += (ox / d) * push;
        resolved.z += (oz / d) * push;
      }
    }

    resolved = resolveWorldCollision(resolved.x, resolved.z, ACTOR_RADIUS);
    actor.x = resolved.x;
    actor.z = resolved.z;

    // Emit periodic footstep sound rings while moving
    const actualSpeed = Math.hypot(actor.vx, actor.vz);
    if (actualSpeed > 2.2 && this.phase !== 'BUY_PHASE') {
      actor.stepTimer += dt;
      if (actor.stepTimer >= 0.44) {
        actor.stepTimer = 0;
        this._emitSound(actor.x, actor.z, actor.team, 'step', 3.0);
      }
    }
  }

  _tryReload(actor) {
    if (!actor.alive || actor.reloading) return false;
    const w = this._getActiveWeapon(actor);
    const def = WEAPONS[w.id];
    if (!def || w.mag >= def.magSize || w.reserve <= 0) return false;

    actor.reloading = true;
    actor.reloadTimer = def.reloadTime;
    if (actor.isPlayer) {
      this.sound?.playReload(0.75, w.id);
    }
    return true;
  }

  _tryFire(actor, opts = {}) {
    if (!actor.alive) return false;
    if (this.phase !== 'LIVE' && this.phase !== 'BOMB_PLANTED') return false;
    if (actor.reloading || actor.fireCooldown > 0) return false;

    const w = this._getActiveWeapon(actor);
    const def = WEAPONS[w.id] || WEAPONS.pistol;
    const isAirburst = Boolean(opts.altFire && def.id === 'shotgun');

    if (w.mag <= 0) {
      this._tryReload(actor);
      return false;
    }

    w.mag -= 1;
    const fireRateMult =
      actor.stimTimer > 0 ? 0.72 : actor.dashBoostTimer > 0 ? 0.82 : 1.0;
    actor.fireCooldown = def.fireRate * fireRateMult;

    // Authentic Valorant / CS2 Movement & Spray Accuracy Physics:
    // - Sniper (VALKYRIE-50): pinpoint when STOPPED + SCOPED; wildly inaccurate when moving or no-scoping!
    // - Carbine (KOBRA-76): crisp when stopped; accuracy drops heavily while moving or sustained spraying!
    const moveSpeed = Math.hypot(actor.vx, actor.vz);
    const moveFactor = Math.min(1, moveSpeed / BASE_MOVE_SPEED);
    const isMoving = moveFactor > 0.08;
    const isAirborne = (actor.y || 0) > 0.08;
    const isPlayerScoped = Boolean(
      opts.scoped || (actor.isPlayer && this.cameraMode === 'fps' && this.fps.ads)
    );
    if (actor.isPlayer && this.fps.ads) {
      this.fps.firedDuringAds = true;
    }

    let baseSpread = def.spread;
    let movePenalty = 0;
    const bloom = actor.recoilBloom || 0;

    if (def.id === 'sniper') {
      // Unscoped hip-fire no-scope is very inaccurate; scoped + stopped is dead-center pinpoint!
      if (!isPlayerScoped && actor.isPlayer && this.cameraMode === 'fps') {
        baseSpread = 0.135;
      } else {
        baseSpread = 0.0018;
      }
      // Moving or jumping with a Sniper makes shots fly off wildly — player MUST stop & plant feet!
      movePenalty = isMoving ? 0.06 + moveFactor * 0.28 : 0;
      if (isAirborne) movePenalty += 0.24;
    } else if (def.id === 'rifle') {
      // Carbine: razor-sharp when stationary, heavy accuracy drop while running or jumping!
      baseSpread = isPlayerScoped ? def.spread * 0.55 : def.spread;
      movePenalty = isMoving ? 0.025 + moveFactor * 0.155 : 0;
      if (isAirborne) movePenalty += 0.16;
    } else if (def.id === 'smg') {
      baseSpread = isPlayerScoped ? def.spread * 0.72 : def.spread;
      movePenalty = isMoving ? moveFactor * 0.075 : 0;
      if (isAirborne) movePenalty += 0.09;
    } else if (def.id === 'pistol') {
      baseSpread = isPlayerScoped ? def.spread * 0.65 : def.spread;
      movePenalty = isMoving ? moveFactor * 0.085 : 0;
      if (isAirborne) movePenalty += 0.1;
    } else {
      // Shotgun
      movePenalty = isMoving ? moveFactor * 0.04 : 0;
      if (isAirborne) movePenalty += 0.06;
    }

    const blindPenalty = actor.blindTimer > 0 ? 0.35 : 0;
    const totalSpread = baseSpread + movePenalty + bloom + blindPenalty;

    // Accumulate consecutive spray bloom on automatic/rapid weapons
    const bloomStep = def.id === 'rifle' ? 0.014 : def.id === 'smg' ? 0.012 : def.id === 'pistol' ? 0.016 : 0;
    if (bloomStep > 0) {
      actor.recoilBloom = Math.min(0.085, (actor.recoilBloom || 0) + bloomStep);
    }

    const cosA = Math.cos(actor.angle);
    const sinA = Math.sin(actor.angle);
    const barrel = def.barrelLength || 0.65;
    const muzzleX = actor.x + cosA * barrel;
    const muzzleZ = actor.z + sinA * barrel;

    // Exact 3D gun barrel muzzle world position so every bullet/laser exits DIRECTLY from the 3D gun barrel!
    const isPlayerFPS = Boolean(actor.isPlayer && this.cameraMode === 'fps');
    const visMuzzle = isPlayerFPS
      ? this.world?.getFPSMuzzleWorldPos?.()
      : this.world?.getActorMuzzleWorldPos?.(actor);
    const visMuzzleX = visMuzzle ? visMuzzle.x : muzzleX;
    const visMuzzleY = visMuzzle ? visMuzzle.y : 1.22;
    const visMuzzleZ = visMuzzle ? visMuzzle.z : muzzleZ;

    // Audio attenuated by distance to viewer
    const viewer = this._getCameraViewer();
    const distToViewer = viewer
      ? Math.hypot(actor.x - viewer.x, actor.z - viewer.z)
      : 0;
    const vol = actor.isPlayer
      ? 0.42
      : Math.max(0.05, 0.36 * (1 - distToViewer / 46));
    this.sound?.playShot(def.soundType, vol);

    // Schedule mechanical pump-rack / bolt-pull audio cues when cycling next round
    if (actor.isPlayer && w.mag > 0) {
      if (def.id === 'shotgun') {
        setTimeout(() => {
          if (actor.alive && !actor.reloading) this.sound?.playShotgunPump(0.28);
        }, 250);
      } else if (def.id === 'sniper') {
        setTimeout(() => {
          if (actor.alive && !actor.reloading) this.sound?.playSniperBolt(0.26);
        }, 360);
      }
    }

    // 3rd-person world muzzle flash right at the character's 3D gun barrel (FPS player uses dedicated 3D FPS flash!)
    const shooterInPOV =
      actor.team === this.playerTeam ||
      this._isPointInViewerPOV(viewer, actor.x, actor.z);
    if (!isPlayerFPS && (shooterInPOV || this.cameraMode === 'fps')) {
      this.world?.spawnMuzzleFlash(visMuzzleX, visMuzzleZ, actor.angle, def.id, visMuzzleY);
    }

    // Subtle recoil screen shake + 3D FPS weapon viewmodel kick/pump/bolt animation for player
    if (actor.isPlayer) {
      const shake =
        def.id === 'sniper'
          ? 0.34
          : def.id === 'shotgun'
            ? 0.26
            : def.id === 'rifle'
              ? 0.08
              : 0.045;
      this.world?.addScreenShake(shake);
      if (this.cameraMode === 'fps') {
        const kickZ =
          def.id === 'sniper'
            ? 0.135
            : def.id === 'shotgun'
              ? 0.115
              : def.id === 'rifle'
                ? 0.048
                : 0.038;
        const kickP =
          def.id === 'sniper'
            ? 0.075
            : def.id === 'shotgun'
              ? 0.064
              : def.id === 'rifle'
                ? 0.02
                : 0.016;
        this.world?.triggerFPSMuzzleFlash?.(kickZ, kickP, def.id, isAirburst);
      }
    }

    // Loud gunshot sound ring (visible through fog of war!)
    this._emitSound(actor.x, actor.z, actor.team, 'shot', 7.5);

    let hitAnyEnemy = false;

    const castRay = (
      origX,
      origZ,
      shotAngle,
      maxRange,
      baseDmg,
      tracerColor,
      isCenterPellet,
      distOffset = 0,
      forceWeaponTag = def.id,
      tStartX = visMuzzleX,
      tStartY = visMuzzleY,
      tStartZ = visMuzzleZ
    ) => {
      const dirX = Math.cos(shotAngle);
      const dirZ = Math.sin(shotAngle);

      const wallHit = raycastMap(origX, origZ, dirX, dirZ, maxRange);
      let bestDist = wallHit.dist;
      let hitEnemy = null;
      let hitTurret = null;

      for (let i = 0; i < this.actors.length; i++) {
        const enemy = this.actors[i];
        if (!enemy.alive || enemy.team === actor.team) continue;

        const ox = enemy.x - origX;
        const oz = enemy.z - origZ;
        const proj = ox * dirX + oz * dirZ;
        if (proj <= 0 || proj >= bestDist) continue;

        const perpSq = ox * ox + oz * oz - proj * proj;
        const rSq = ACTOR_RADIUS * ACTOR_RADIUS;
        if (perpSq <= rSq) {
          const hitDist = Math.max(0, proj - Math.sqrt(rSq - perpSq));
          if (hitDist < bestDist) {
            bestDist = hitDist;
            hitEnemy = enemy;
            hitTurret = null;
          }
        }
      }

      for (let i = 0; i < this.turrets.length; i++) {
        const tur = this.turrets[i];
        if (tur.hp <= 0 || tur.team === actor.team) continue;
        const ox = tur.x - origX;
        const oz = tur.z - origZ;
        const proj = ox * dirX + oz * dirZ;
        if (proj <= 0 || proj >= bestDist) continue;
        const perpSq = ox * ox + oz * oz - proj * proj;
        const rSq = 0.55 * 0.55;
        if (perpSq <= rSq) {
          const hitDist = Math.max(0, proj - Math.sqrt(rSq - perpSq));
          if (hitDist < bestDist) {
            bestDist = hitDist;
            hitEnemy = null;
            hitTurret = tur;
          }
        }
      }

      const endX = origX + dirX * bestDist;
      const endZ = origZ + dirZ * bestDist;

      // Compute true 3D impact height (follows FPS aim pitch for walls, chest/head height for enemies!)
      let isHeadshot = false;
      if (hitEnemy) {
        const oxH = hitEnemy.x - origX;
        const ozH = hitEnemy.z - origZ;
        const projH = oxH * dirX + ozH * dirZ;
        const perpH = Math.sqrt(Math.max(0, oxH * oxH + ozH * ozH - projH * projH));
        const totalDistPreview = bestDist + distOffset;
        isHeadshot =
          actor.isPlayer &&
          this.cameraMode === 'fps' &&
          (def.pellets === 1 || (isCenterPellet && totalDistPreview <= 10.5)) &&
          Math.abs(this.fps.pitch) < 0.16 &&
          perpH <= ACTOR_RADIUS * 0.48;
      }
      const endY = hitEnemy
        ? isHeadshot
          ? 1.56
          : 1.22
        : hitTurret
          ? 0.88
          : isPlayerFPS
            ? Math.max(0.18, Math.min(4.6, 1.66 + Math.tan(this.fps.pitch || 0) * bestDist))
            : 1.18;

      const impactInPOV =
        this.cameraMode === 'fps' ||
        shooterInPOV ||
        this._isPointInViewerPOV(viewer, endX, endZ);
      if (impactInPOV) {
        this.world?.spawnTracer(tStartX, tStartZ, endX, endZ, tracerColor, forceWeaponTag, tStartY, endY);
      }

      const totalDist = bestDist + distOffset;
      if (hitEnemy) {
        hitAnyEnemy = true;
        // Authentic Shotgun distance damage falloff (devastating 0-7m, moderate 7-12m, weak >12m)
        let dmg = baseDmg;
        if (def.id === 'shotgun' && !isAirburst) {
          if (totalDist > 7.0) {
            const t = Math.min(1, (totalDist - 7.0) / 5.0);
            dmg = totalDist > 12.0 ? Math.max(5, Math.round(baseDmg * 0.3)) : Math.round(baseDmg * (1.0 - t * 0.45));
          }
        } else if (isAirburst) {
          if (bestDist > 5.0) {
            dmg = Math.round(baseDmg * 0.55);
          }
        }

        const hsMult = def.id === 'shotgun' ? 1.45 : 1.75;
        const finalDmg = isHeadshot ? Math.round(dmg * hsMult) : dmg;
        this._applyDamage(
          hitEnemy,
          finalDmg,
          actor,
          isHeadshot ? `${def.name} ★HS` : isAirburst ? `${def.name} BURST` : def.name,
          def.killReward,
          true
        );
        if (impactInPOV) {
          this.world?.spawnBloodSplatter(endX, endZ, endY, dirX, dirZ, isHeadshot);
          if (isHeadshot) {
            this.world?.spawnHitSparks(endX, endZ, 0xfbbf24, endY);
          }
        }
      } else if (hitTurret) {
        hitAnyEnemy = true;
        hitTurret.hp -= baseDmg;
        if (impactInPOV) {
          this.world?.spawnHitSparks(endX, endZ, 0x34d399, endY);
        }
      } else if (wallHit.hit && impactInPOV) {
        this.world?.spawnHitSparks(endX, endZ, 0x6ef7ff, endY);
      }

      if (this.net.enabled && this.net.isHost) {
        if (!this._netShotRays) this._netShotRays = [];
        this._netShotRays.push([
          Number(endX.toFixed(2)),
          Number(endZ.toFixed(2)),
          hitEnemy ? 1 : hitTurret ? 2 : wallHit.hit ? 3 : 0
        ]);
      }

      return { hitEnemy, hitTurret, wallHit, endX, endY, endZ, dist: bestDist };
    };

    if (isAirburst) {
      // Valorant Ion Bucky Right-Click Airburst: launches a cyan energy slug ~7.5m from gun barrel,
      // then detonates mid-air into a crisp 6-shard cyan cone!
      const burstRange = def.airburstDist || 7.5;
      const slugRes = castRay(
        muzzleX,
        muzzleZ,
        actor.angle,
        burstRange,
        24,
        0x74f2ff,
        true,
        0,
        'sniper'
      );
      // Only detonate mid-air burst if slug traveled cleanly without direct point-blank collision
      if (!slugRes.hitEnemy && !slugRes.hitTurret && !slugRes.wallHit.hit) {
        const bx = slugRes.endX;
        const by = slugRes.endY;
        const bz = slugRes.endZ;
        if (this.cameraMode === 'fps' || shooterInPOV || this._isPointInViewerPOV(viewer, bx, bz)) {
          this.world?.spawnIonAirburst?.(bx, bz, by);
        }
        const burstCount = def.airburstPellets || 6;
        const bSpread = def.airburstSpread || 0.165;
        const bDmg = def.airburstDamage || 18;
        for (let p = 0; p < burstCount; p++) {
          const frac = burstCount > 1 ? (p / (burstCount - 1)) * 2 - 1 : 0;
          const jitter = frac * bSpread + (Math.random() - 0.5) * bSpread * 0.25;
          castRay(
            bx,
            bz,
            actor.angle + jitter,
            10.5,
            bDmg,
            0x4ef4ff,
            Math.abs(frac) < 0.25,
            burstRange,
            'shotgun',
            bx,
            by,
            bz
          );
        }
      }
    } else if (def.id === 'shotgun') {
      // Structured 8-pellet Buckshot Pattern: 1 tight core pellet + 7 evenly fanned pellets with subtle organic variance
      const count = def.pellets || 8;
      for (let p = 0; p < count; p++) {
        let jitter = 0;
        if (p === 0) {
          jitter = (Math.random() - 0.5) * totalSpread * 0.18;
        } else {
          const frac = ((p - 1) / Math.max(1, count - 2)) * 2 - 1; // -1 .. +1
          jitter = frac * totalSpread + (Math.random() - 0.5) * totalSpread * 0.22;
        }
        castRay(
          muzzleX,
          muzzleZ,
          actor.angle + jitter,
          def.range,
          def.damage,
          def.tracerColor,
          p === 0 || Math.abs(jitter) < totalSpread * 0.28,
          0,
          'shotgun'
        );
      }
    } else {
      // Standard single-ray / multi-pellet hitscan for Pistol, SMG, Rifle, Sniper
      for (let p = 0; p < def.pellets; p++) {
        const jitter = (Math.random() - 0.5) * 2 * totalSpread;
        castRay(
          muzzleX,
          muzzleZ,
          actor.angle + jitter,
          def.range,
          def.damage,
          def.tracerColor,
          true,
          0,
          def.id
        );
      }
    }

    if (this.net.enabled && this.net.isHost && this._netShotRays?.length) {
      this.mp?.sendWorldEvent({
        type: 'shot',
        actorId: actor.id,
        weaponId: def.id,
        mx: Number(muzzleX.toFixed(2)),
        mz: Number(muzzleZ.toFixed(2)),
        ang: Number(actor.angle.toFixed(3)),
        rays: this._netShotRays
      });
      this._netShotRays = null;
    }

    if (hitAnyEnemy && actor.isPlayer) {
      this.sound?.playHitmarker();
    }

    // Auto-reload smoothly when magazine empties
    if (w.mag === 0 && w.reserve > 0) {
      this._tryReload(actor);
    }

    return true;
  }

  _applyDamage(target, rawDamage, attacker, weaponName, killReward = 300, useArmor = true) {
    if (!target.alive) return;

    let hpDamage = rawDamage;
    if (useArmor && target.armor > 0) {
      const absorbed = Math.min(target.armor, rawDamage * 0.6);
      target.armor = Math.max(0, Math.round(target.armor - absorbed));
      hpDamage = Math.max(1, rawDamage - absorbed);
    }

    target.hp = Math.max(0, Math.round(target.hp - hpDamage));

    // Record opposing-team damage contributor for Assist credit (last 12s window)
    if (attacker && attacker.id !== target.id && attacker.team !== target.team) {
      if (!target._assistMap) target._assistMap = new Map();
      target._assistMap.set(attacker.id, this.elapsedSec);
    }

    if (target.isPlayer) {
      this.world?.addScreenShake(0.18);
      this._triggerDamageIndicator(hpDamage, attacker);
    }

    if (target.hp <= 0) {
      target.alive = false;
      target.deaths += 1;
      target.vx = 0;
      target.vz = 0;
      target.reloading = false;
      target.reloadTimer = 0;

      // Award Assists to teammates who contributed recent damage to this elimination
      if (target._assistMap && target._assistMap.size > 0) {
        const killerId = attacker ? attacker.id : null;
        for (const [assisterId, dmgTime] of target._assistMap.entries()) {
          if (assisterId === killerId) continue;
          if (this.elapsedSec - dmgTime > 12.0) continue;
          const assister = this.actors.find((a) => a.id === assisterId);
          if (assister && assister.team !== target.team) {
            assister.assists = (assister.assists || 0) + 1;
          }
        }
        target._assistMap.clear();
      }

      let isAce = false;
      let isFirstBlood = false;
      let totalEnemies = 4;
      const isHeadshotKill = String(weaponName || '').includes('★HS');

      if (attacker && attacker.id !== target.id) {
        attacker.kills += 1;
        attacker.roundKills = (attacker.roundKills || 0) + 1;
        this._roundTotalKills = (this._roundTotalKills || 0) + 1;
        isFirstBlood = this._roundTotalKills === 1;
        totalEnemies = Math.max(
          1,
          this.actors.filter((a) => a.team !== attacker.team).length
        );
        isAce = attacker.roundKills >= totalEnemies && totalEnemies >= 2;
        attacker.cash = Math.min(MAX_CASH, attacker.cash + killReward);

        // Valorant-style Kill Rate & ACE Banner + ascending kill confirm chime!
        if (attacker.isPlayer) {
          this.hud?.showKillBanner?.({
            killCount: attacker.roundKills,
            totalEnemies,
            isAce,
            isFirstBlood,
            isHeadshot: isHeadshotKill,
            victimName: target.name,
            weaponName: String(weaponName || 'FIREARM').replace(' ★HS', '')
          });
          this.sound?.playKillConfirm?.(attacker.roundKills, isAce);
        }

        // Duelist passive: refresh Tailwind Dash charge every 2 kills in a round!
        if (
          attacker.agentRole === 'duelist' &&
          attacker.roundKills % 2 === 0 &&
          attacker.skills?.q
        ) {
          attacker.skills.q.charges = Math.min(
            attacker.skills.q.maxCharges,
            attacker.skills.q.charges + 1
          );
          attacker.skills.q.cooldown = 0;
          if (attacker.isPlayer && !isAce) {
            this.hud?.showBanner('DASH REFRESHED', '2-KILL STRIKER BONUS', 1200);
          }
        }
      }

      // Drop C4 if carrier eliminated
      if (target.hasBomb && !this.bomb.planted) {
        target.hasBomb = false;
        this.world?.setActorBombCarry(target, false);
        this.bomb.dropped = true;
        this.bomb.x = target.x;
        this.bomb.z = target.z;
        this._droppedPingAccum = 0;
      }

      // Cancel plant/defuse if this actor was performing it
      if (this.bomb.planter && this.bomb.planter.id === target.id) {
        this.bomb.planter = null;
        this.bomb.plantProgress = 0;
      }
      if (this.bomb.defuser && this.bomb.defuser.id === target.id) {
        this.bomb.defuser = null;
        this.bomb.defuseProgress = 0;
      }

      const kf = {
        killerId: attacker ? attacker.id : null,
        killerName: attacker ? attacker.name : 'CORE',
        killerTeam: attacker ? attacker.team : 'T',
        victimName: target.name,
        victimTeam: target.team,
        weaponName,
        roundKills: attacker ? attacker.roundKills : 0,
        totalEnemies,
        isAce,
        isFirstBlood,
        isHeadshot: isHeadshotKill
      };
      this.hud?.pushKillFeed(kf);
      if (this.net.enabled && this.net.isHost) {
        this.mp?.sendWorldEvent({ type: 'killfeed', ...kf });
      }

      if (target.isPlayer && this.hud?.isBuyMenuOpen()) {
        this.hud.closeBuyMenu();
      }
    }
  }

  _throwGrenade(actor, targetX = null, targetZ = null) {
    if (!actor.alive || actor.grenades <= 0) return false;
    actor.grenades -= 1;

    let throwDist = 11.0;
    let throwAngle = actor.angle;
    if (typeof targetX === 'number' && typeof targetZ === 'number') {
      const dx = targetX - actor.x;
      const dz = targetZ - actor.z;
      throwDist = Math.max(4.5, Math.min(16.0, Math.hypot(dx, dz)));
      throwAngle = Math.atan2(dz, dx);
    } else if (actor.isPlayer && !this.touch.active && this.mouse.hasMoved) {
      const distToMouse = Math.hypot(
        this.mouse.worldX - actor.x,
        this.mouse.worldZ - actor.z
      );
      throwDist = Math.max(4.0, Math.min(16.0, distToMouse));
    }

    const horizSpeed = Math.max(6.5, Math.min(17.5, throwDist * 1.15));
    const cosA = Math.cos(throwAngle);
    const sinA = Math.sin(throwAngle);

    const grenade = {
      id: `frag_${this.grenadeSeq++}`,
      owner: actor,
      x: actor.x + cosA * 0.7,
      y: 1.25,
      z: actor.z + sinA * 0.7,
      vx: cosA * horizSpeed,
      vy: 6.0,
      vz: sinA * horizSpeed,
      fuse: GRENADE_FUSE,
      mesh: null
    };

    const mesh = this.world?.spawnGrenadeMesh(grenade);
    if (mesh && !grenade.mesh) grenade.mesh = mesh;
    this.grenades.push(grenade);
    this.sound?.playReload();
    return true;
  }

  _updateGrenades(dt) {
    for (let i = this.grenades.length - 1; i >= 0; i--) {
      const g = this.grenades[i];
      g.fuse -= dt;

      // Parabolic vertical motion + floor bounce
      g.vy -= 16.5 * dt;
      g.y += g.vy * dt;
      if (g.y <= 0.22) {
        g.y = 0.22;
        if (Math.abs(g.vy) > 1.2) {
          g.vy = -g.vy * 0.42;
          g.vx *= 0.75;
          g.vz *= 0.75;
        } else {
          g.vy = 0;
        }
      }

      // Horizontal motion + gentle wall bounce
      const drag = Math.exp(-1.7 * dt);
      g.vx *= drag;
      g.vz *= drag;

      const tryX = g.x + g.vx * dt;
      const tryZ = g.z + g.vz * dt;
      const resolved = resolveWorldCollision(tryX, tryZ, 0.28);

      if (Math.abs(resolved.x - tryX) > 0.005) g.vx = -g.vx * 0.55;
      if (Math.abs(resolved.z - tryZ) > 0.005) g.vz = -g.vz * 0.55;

      g.x = resolved.x;
      g.z = resolved.z;

      this.world?.updateGrenadeMesh(g);

      if (g.fuse <= 0) {
        this._explodeGrenade(g);
        this.world?.removeGrenadeMesh(g);
        this.grenades.splice(i, 1);
      }
    }
  }

  _explodeGrenade(g) {
    this.world?.spawnExplosion(g.x, g.z);
    this.sound?.playExplosion(0.9);
    this._emitSound(g.x, g.z, g.owner.team, 'explosion', 14.0);
    if (this.net.enabled && this.net.isHost) {
      this.mp?.sendWorldEvent({
        type: 'explosion',
        x: Number(g.x.toFixed(2)),
        z: Number(g.z.toFixed(2))
      });
    }

    const viewer = this._getCameraViewer();
    if (viewer) {
      const d = Math.hypot(g.x - viewer.x, g.z - viewer.z);
      const shake = Math.max(0.16, 0.72 * (1 - d / 30));
      this.world?.addScreenShake(shake);
    }

    const innerCore = 2.8;
    for (let i = 0; i < this.actors.length; i++) {
      const actor = this.actors[i];
      if (!actor.alive) continue;
      // Avoid frustrating teammate friendly-fire (self still takes reduced splash)
      if (actor.team === g.owner.team && actor.id !== g.owner.id) continue;

      const dist = Math.hypot(actor.x - g.x, actor.z - g.z);
      if (dist >= GRENADE_RADIUS) continue;
      if (!hasLineOfSight(g.x, g.z, actor.x, actor.z)) continue;

      const falloff =
        dist <= innerCore
          ? 1.0
          : 0.25 + 0.75 * Math.max(0, 1 - (dist - innerCore) / (GRENADE_RADIUS - innerCore));
      let dmg = GRENADE_MAX_DMG * falloff;
      if (actor.id === g.owner.id) dmg *= 0.35;

      if (dmg >= 1) {
        this._applyDamage(actor, dmg, g.owner, 'HE FRAG', 300, true);
        if (g.owner.isPlayer && actor.id !== g.owner.id) {
          this.sound?.playHitmarker();
        }
      }
    }
  }

  // =========================================================================
  // Valorant-Style Role Abilities (Duelist, Controller, Initiator, Sentinel)
  // =========================================================================

  /**
   * Exact 3D aim point resolver for skills:
   * - In 3D FPS mode, raycasts straight from camera eye along exact (yaw, pitch) against BOTH
   *   the floor (y = 0) AND solid walls/crates/buildings — landing on whichever object your crosshair
   *   is pointing at first!
   * - In Top-Down / AI mode, uses explicit target or cursor ground world coords clamped to maxRange.
   */
  _getSkillAimPoint(actor, maxRange, targetX = null, targetZ = null) {
    if (typeof targetX === 'number' && typeof targetZ === 'number') {
      const dx = targetX - actor.x;
      const dz = targetZ - actor.z;
      const d = Math.hypot(dx, dz);
      const clamped = Math.min(maxRange, d);
      if (d < 0.1) return { x: actor.x, y: 0.2, z: actor.z, hitType: 'floor' };
      return { x: actor.x + (dx / d) * clamped, y: 0.2, z: actor.z + (dz / d) * clamped, hitType: 'floor' };
    }

    // 3D First-Person View: raycast exact crosshair 3D ray against floor (y=0) AND walls/crates!
    if (actor.isPlayer && this.cameraMode === 'fps') {
      const pitch = this.fps.pitch || 0;
      const eyeY = 1.66;
      const dirX = Math.cos(actor.angle);
      const dirZ = Math.sin(actor.angle);
      const tanP = Math.tan(pitch);

      // 1. Check solid wall / crate / house hit along horizontal look direction
      const wallHit = raycastMap(actor.x, actor.z, dirX, dirZ, maxRange);
      const wallDist = wallHit.dist;

      // 2. Check floor (y = 0) intersection when aiming below horizon
      let floorDist = Infinity;
      if (tanP < -0.015) {
        floorDist = Math.min(maxRange, eyeY / -tanP);
      }

      if (floorDist < wallDist && floorDist <= maxRange) {
        // Crosshair is pointed directly at the FLOOR!
        const dist = Math.max(1.2, floorDist);
        return {
          x: actor.x + dirX * dist,
          y: 0.12,
          z: actor.z + dirZ * dist,
          hitType: 'floor'
        };
      }

      if (wallHit.hit && wallDist <= maxRange) {
        // Crosshair is pointed directly at a WALL / CRATE / HOUSE!
        const hitDist = Math.max(0.9, wallDist - 0.35);
        const hitY = Math.max(0.2, Math.min(3.8, eyeY + tanP * hitDist));
        return {
          x: actor.x + dirX * hitDist,
          y: hitY,
          z: actor.z + dirZ * hitDist,
          hitType: 'wall'
        };
      }

      // Open corridor / horizon beyond maxRange
      const endY = Math.max(0.15, Math.min(3.4, eyeY + tanP * maxRange));
      return {
        x: actor.x + dirX * maxRange,
        y: endY,
        z: actor.z + dirZ * maxRange,
        hitType: 'air'
      };
    }

    // Top-Down mode mouse cursor world aim
    if (actor.isPlayer && !this.touch.active && this.mouse.hasMoved) {
      const dx = this.mouse.worldX - actor.x;
      const dz = this.mouse.worldZ - actor.z;
      const d = Math.hypot(dx, dz);
      const clamped = Math.min(maxRange, Math.max(2.0, d));
      if (d > 0.1) {
        const hit = raycastMap(actor.x, actor.z, dx / d, dz / d, clamped);
        const dist = hit.hit ? Math.max(0.9, hit.dist - 0.35) : clamped;
        return {
          x: actor.x + (dx / d) * dist,
          y: hit.hit ? 1.2 : 0.15,
          z: actor.z + (dz / d) * dist,
          hitType: hit.hit ? 'wall' : 'floor'
        };
      }
    }

    const dirX = Math.cos(actor.angle);
    const dirZ = Math.sin(actor.angle);
    const fallbackDist = Math.min(maxRange, 12.0);
    const hit = raycastMap(actor.x, actor.z, dirX, dirZ, fallbackDist);
    const dist = hit.hit ? Math.max(0.9, hit.dist - 0.35) : fallbackDist;
    return {
      x: actor.x + dirX * dist,
      y: hit.hit ? 1.2 : 0.15,
      z: actor.z + dirZ * dist,
      hitType: hit.hit ? 'wall' : 'floor'
    };
  }

  _triggerSkill(actor, slot, targetX = null, targetZ = null) {
    if (!actor || !actor.alive || !actor.skills) return false;
    if (this.phase !== 'LIVE' && this.phase !== 'BOMB_PLANTED') return false;

    const st = actor.skills[slot];
    const roleDef = AGENT_ROLES[actor.agentRole] || AGENT_ROLES.duelist;
    const skillDef = roleDef.skills[slot];
    if (!st || !skillDef) return false;
    if (st.charges <= 0 || st.cooldown > 0) return false;

    const skillId = skillDef.id;
    st.charges -= 1;
    st.cooldown = st.maxCooldown;

    if (skillId === 'dash') {
      // DUELIST Q: Smooth Animated Tailwind Dash (0.17s high-speed burst + pixel ghost trail!)
      let dirX = Math.cos(actor.angle);
      let dirZ = Math.sin(actor.angle);
      const vMag = Math.hypot(actor.vx, actor.vz);
      if (vMag > 0.5) {
        dirX = actor.vx / vMag;
        dirZ = actor.vz / vMag;
      }
      const dashColor = roleDef.colorHex || 0xff4655;
      actor.dashState = {
        active: true,
        dirX,
        dirZ,
        speed: 35.0,
        remaining: 0.17,
        ghostAccum: 0.03,
        color: dashColor
      };
      actor.dashBoostTimer = 2.0;
      this.world?.spawnSoundRing(actor.x, actor.z, dashColor, 2.8);
      this.world?.spawnDashGhost(actor, dashColor);
      this.world?.spawnStepDust(actor.x, actor.z);
      this.sound?.playReload();
      if (actor.isPlayer) this.world?.addScreenShake(0.16);
      return true;
    }

    if (skillId === 'stim') {
      // DUELIST SPACE: Stim Overdrive (+28% fire rate, +22% speed, +25 HP)
      actor.stimTimer = 5.0;
      actor.hp = Math.min(actor.maxHp, actor.hp + 25);
      this.world?.spawnSoundRing(actor.x, actor.z, 0xff4655, 4.6);
      this.sound?.playChime(true);
      if (actor.isPlayer) {
        this.hud?.showBanner('OVERDRIVE ACTIVE', '+28% FIRE RATE • +22% SPEED • +25 HP', 1500);
      }
      return true;
    }

    if (skillId === 'smoke') {
      // CONTROLLER Q: Dark Smoke Dome — deploys right at the exact WALL or FLOOR object your crosshair aims at!
      const pt = this._getSkillAimPoint(actor, 48.0, targetX, targetZ);
      const safe = resolveWorldCollision(pt.x, pt.z, 0.55);
      const isPlayerFPS = Boolean(actor.isPlayer && this.cameraMode === 'fps');
      const visMuzzle = isPlayerFPS
        ? this.world?.getFPSMuzzleWorldPos?.()
        : this.world?.getActorMuzzleWorldPos?.(actor);
      const sx = visMuzzle ? visMuzzle.x : actor.x;
      const sy = visMuzzle ? visMuzzle.y : 1.22;
      const sz = visMuzzle ? visMuzzle.z : actor.z;

      const zone = {
        id: `zone_${this.zoneSeq++}`,
        type: 'smoke',
        owner: actor,
        team: actor.team,
        x: safe.x,
        y: pt.y || 0,
        z: safe.z,
        radius: 4.5,
        duration: 11.5,
        ttl: 11.5,
        tickAccum: 0,
        mesh: null
      };
      this.world?.createZoneMesh(zone);
      this.tacticalZones.push(zone);
      // Visible violet smoke orb trail from gun/hand right to the aimed wall/floor object!
      this.world?.spawnTracer(sx, sz, safe.x, safe.z, 0xa78bfa, 'shotgun', sy, pt.hitType === 'wall' ? pt.y : 0.35);
      this.world?.spawnHitSparks(safe.x, safe.z, 0xa78bfa, pt.hitType === 'wall' ? pt.y : 0.35);
      this.sound?.playReload(0.55);
      this.world?.spawnSoundRing(safe.x, safe.z, 0x8b5cf6, 4.8);
      return true;
    }

    if (skillId === 'molly') {
      // CONTROLLER SPACE: Toxic Molotov Pool (24 DPS to enemies inside)
      const pt = this._getSkillAimPoint(actor, 16.0, targetX, targetZ);
      const safe = resolveWorldCollision(pt.x, pt.z, 0.6);
      const zone = {
        id: `zone_${this.zoneSeq++}`,
        type: 'molly',
        owner: actor,
        team: actor.team,
        x: safe.x,
        z: safe.z,
        radius: 3.7,
        duration: 5.5,
        ttl: 5.5,
        tickAccum: 0,
        mesh: null
      };
      this.world?.createZoneMesh(zone);
      this.tacticalZones.push(zone);
      this.sound?.playExplosion(0.45);
      this._emitSound(safe.x, safe.z, actor.team, 'explosion', 7.0);
      return true;
    }

    if (skillId === 'recon') {
      // INITIATOR Q (PULSE): Shoots a Recon Sonar Dart straight from the 3D gun barrel like firing a weapon!
      // Sticks onto the exact wall, crate, or floor point your crosshair is aimed at and pulses to detect enemies!
      const aim = this._getSkillAimPoint(actor, 65.0, targetX, targetZ);
      const safe = resolveWorldCollision(aim.x, aim.z, 0.25);
      const rx = safe.x;
      const ry = aim.hitType === 'wall' ? aim.y : 0.15;
      const rz = safe.z;

      const isPlayerFPS = Boolean(actor.isPlayer && this.cameraMode === 'fps');
      const visMuzzle = isPlayerFPS
        ? this.world?.getFPSMuzzleWorldPos?.()
        : this.world?.getActorMuzzleWorldPos?.(actor);
      const sx = visMuzzle ? visMuzzle.x : actor.x;
      const sy = visMuzzle ? visMuzzle.y : 1.22;
      const sz = visMuzzle ? visMuzzle.z : actor.z;

      const zone = {
        id: `zone_${this.zoneSeq++}`,
        type: 'recon',
        owner: actor,
        team: actor.team,
        x: rx,
        y: ry,
        z: rz,
        radius: 16.5,
        duration: 5.5,
        ttl: 5.5,
        tickAccum: 1.5, // Pulse immediately on impact!
        mesh: null
      };
      this.world?.createZoneMesh(zone);
      this.tacticalZones.push(zone);

      // Shoot dart out of the gun barrel with recoil kick, muzzle flash, 3D cyan beam & impact sparks!
      if (isPlayerFPS) {
        this.world?.triggerFPSMuzzleFlash?.(0.055, 0.026, 'rifle');
        this.world?.addScreenShake(0.09);
      } else {
        this.world?.spawnMuzzleFlash(sx, sz, actor.angle, 'rifle', sy);
      }
      this.world?.spawnTracer(sx, sz, rx, rz, 0x22f5ff, 'sniper', sy, ry);
      this.world?.spawnHitSparks(rx, rz, 0x22f5ff, ry);
      this.sound?.playShot('rifle', actor.isPlayer ? 0.34 : 0.2);
      this.sound?.playBombBeep(true);
      return true;
    }

    if (skillId === 'flash') {
      // INITIATOR SPACE: Flashbang Orb (blinds enemies in LOS within 9.5u)
      const aim = this._getSkillAimPoint(actor, 13.0, targetX, targetZ);
      const dx = aim.x - actor.x;
      const dz = aim.z - actor.z;
      const d = Math.hypot(dx, dz) || 1;
      const hit = raycastMap(actor.x, actor.z, dx / d, dz / d, Math.max(4.5, d));
      const fx = actor.x + (dx / d) * Math.max(1.2, hit.dist - 0.5);
      const fz = actor.z + (dz / d) * Math.max(1.2, hit.dist - 0.5);

      this.world?.spawnFlashPop(fx, fz);
      this.sound?.playExplosion(0.5);

      let flashedCount = 0;
      for (let i = 0; i < this.actors.length; i++) {
        const other = this.actors[i];
        if (!other.alive || other.team === actor.team) continue;
        const distToFlash = Math.hypot(other.x - fx, other.z - fz);
        if (distToFlash > 9.5) continue;
        if (!hasLineOfSight(fx, fz, other.x, other.z)) continue;
        other.blindTimer = Math.max(other.blindTimer || 0, 2.6);
        flashedCount++;
      }

      if (actor.isPlayer && flashedCount > 0) {
        this.sound?.playHitmarker();
        this.hud?.showBanner(`FLASHED ${flashedCount} HOSTILE${flashedCount > 1 ? 'S' : ''}`, 'PUSH NOW!', 1200);
      }
      return true;
    }

    if (skillId === 'turret') {
      // SENTINEL Q: Deployable 3D Auto-Turret (max 1 per Sentinel)
      for (let i = this.turrets.length - 1; i >= 0; i--) {
        if (this.turrets[i].owner.id === actor.id) {
          this.world?.removeTurretMesh(this.turrets[i]);
          this.turrets.splice(i, 1);
        }
      }
      const tx = actor.x + Math.cos(actor.angle) * 1.4;
      const tz = actor.z + Math.sin(actor.angle) * 1.4;
      const safe = resolveWorldCollision(tx, tz, 0.55);
      const turret = {
        id: `turret_${this.turretSeq++}`,
        owner: actor,
        team: actor.team,
        x: safe.x,
        z: safe.z,
        angle: actor.angle,
        hp: 90,
        maxHp: 90,
        range: 16.5,
        ttl: 24.0,
        fireCooldown: 0.4,
        mesh: null
      };
      this.world?.createTurretMesh(turret);
      this.turrets.push(turret);
      this.sound?.playReload();
      this.world?.spawnSoundRing(safe.x, safe.z, 0x10b981, 3.6);
      if (actor.isPlayer) {
        this.hud?.showBanner('SENTRY RIG DEPLOYED', 'GUARDING 16.5u SECTOR', 1400);
      }
      return true;
    }

    if (skillId === 'heal') {
      // SENTINEL SPACE: Nano-Mend Healing Field (+15 HP/s + instant +30 Armor burst)
      const zone = {
        id: `zone_${this.zoneSeq++}`,
        type: 'heal',
        owner: actor,
        team: actor.team,
        x: actor.x,
        z: actor.z,
        radius: 5.8,
        duration: 4.5,
        ttl: 4.5,
        tickAccum: 0,
        mesh: null
      };
      this.world?.createZoneMesh(zone);
      this.tacticalZones.push(zone);
      for (let i = 0; i < this.actors.length; i++) {
        const ally = this.actors[i];
        if (!ally.alive || ally.team !== actor.team) continue;
        if (Math.hypot(ally.x - actor.x, ally.z - actor.z) <= zone.radius) {
          ally.armor = Math.min(150, ally.armor + 45);
        }
      }
      this.sound?.playChime(true);
      this.world?.spawnSoundRing(actor.x, actor.z, 0x10b981, 5.8);
      if (actor.isPlayer) {
        this.hud?.showBanner('NANO FIELD ACTIVE', '+30 ARMOR • HEALING SQUAD', 1400);
      }
      return true;
    }

    return false;
  }

  _updateTacticalZones(dt) {
    for (let i = this.tacticalZones.length - 1; i >= 0; i--) {
      const z = this.tacticalZones[i];
      z.ttl -= dt;
      z.tickAccum += dt;
      this.world?.updateZoneMesh(z, dt);

      if (z.type === 'molly' && z.tickAccum >= 0.35) {
        const tickDt = z.tickAccum;
        z.tickAccum = 0;
        for (let j = 0; j < this.actors.length; j++) {
          const a = this.actors[j];
          if (!a.alive || a.team === z.team) continue;
          if (Math.hypot(a.x - z.x, a.z - z.z) <= z.radius) {
            this._applyDamage(a, 24 * tickDt, z.owner, 'EMBER POOL', 300, false);
            if (z.owner.isPlayer) this.sound?.playHitmarker();
          }
        }
      } else if (z.type === 'heal' && z.tickAccum >= 0.25) {
        const tickDt = z.tickAccum;
        z.tickAccum = 0;
        for (let j = 0; j < this.actors.length; j++) {
          const a = this.actors[j];
          if (!a.alive || a.team !== z.team) continue;
          if (Math.hypot(a.x - z.x, a.z - z.z) <= z.radius) {
            a.hp = Math.min(a.maxHp, a.hp + 15 * tickDt);
          }
        }
      } else if (z.type === 'recon' && z.tickAccum >= 1.5) {
        z.tickAccum = 0;
        this.world?.spawnSoundRing(z.x, z.z, 0x22d3ee, z.radius);
        let revealedAny = false;
        for (let j = 0; j < this.actors.length; j++) {
          const a = this.actors[j];
          if (!a.alive || a.team === z.team) continue;
          if (Math.hypot(a.x - z.x, a.z - z.z) <= z.radius) {
            a.revealedTimer = 2.1;
            revealedAny = true;
            this.teamIntel[z.team] = { x: a.x, z: a.z, ttl: 4.5 };
            if (z.team === this.playerTeam) {
              this.spottedEnemies.set(a.id, 2.1);
            }
          }
        }
        if (revealedAny && z.team === this.playerTeam) {
          this.sound?.playBombBeep(false);
        }
      }

      if (z.ttl <= 0) {
        this.world?.removeZoneMesh(z);
        this.tacticalZones.splice(i, 1);
      }
    }
  }

  _updateTurrets(dt) {
    const viewer = this._getCameraViewer();
    for (let i = this.turrets.length - 1; i >= 0; i--) {
      const tur = this.turrets[i];
      tur.ttl -= dt;
      if (tur.fireCooldown > 0) tur.fireCooldown = Math.max(0, tur.fireCooldown - dt);

      if (tur.hp <= 0 || tur.ttl <= 0 || !tur.owner.alive) {
        this.world?.spawnHitSparks(tur.x, tur.z, 0x34d399);
        this.world?.removeTurretMesh(tur);
        this.turrets.splice(i, 1);
        continue;
      }

      // Acquire closest enemy in LOS (blocked by smokes!)
      let target = null;
      let bestD = tur.range;
      for (let j = 0; j < this.actors.length; j++) {
        const enemy = this.actors[j];
        if (!enemy.alive || enemy.team === tur.team) continue;
        const d = Math.hypot(enemy.x - tur.x, enemy.z - tur.z);
        if (d >= bestD) continue;
        if (!hasLineOfSight(tur.x, tur.z, enemy.x, enemy.z, this.tacticalZones)) continue;
        bestD = d;
        target = enemy;
      }

      if (target) {
        const ang = Math.atan2(target.z - tur.z, target.x - tur.x);
        tur.angle = rotateTowards(tur.angle, ang, 10.0 * dt);
        this.teamIntel[tur.team] = { x: target.x, z: target.z, ttl: 3.5 };
        if (tur.team === this.playerTeam) {
          this.spottedEnemies.set(target.id, 0.5);
        }
        if (tur.fireCooldown <= 0 && Math.abs(normalizeAngle(ang - tur.angle)) < 0.25) {
          tur.fireCooldown = 0.52;
          const visibleShot =
            tur.team === this.playerTeam ||
            this._isPointInViewerPOV(viewer, tur.x, tur.z) ||
            this._isPointInViewerPOV(viewer, target.x, target.z);
          if (visibleShot) {
            this.world?.spawnTracer(tur.x, tur.z, target.x, target.z, 0x34d399);
            this.world?.spawnMuzzleFlash(
              tur.x + Math.cos(tur.angle) * 0.6,
              tur.z + Math.sin(tur.angle) * 0.6,
              tur.angle
            );
          }
          this.sound?.playShot('smg', 0.16);
          this._applyDamage(target, 11, tur.owner, 'SENTRY RIG', 300, true);
        }
      } else {
        tur.angle = normalizeAngle(tur.angle + 0.9 * dt);
      }

      const turVisible =
        tur.team === this.playerTeam ||
        this.phase === 'ROUND_END' ||
        this.phase === 'MATCH_END' ||
        this._isPointInViewerPOV(viewer, tur.x, tur.z);
      this.world?.syncTurret(tur, turVisible);
    }
  }

  _triggerDamageIndicator(dmgAmount = 20, attacker = null) {
    const boost = Math.min(0.45, Math.max(0.18, (Number(dmgAmount) || 20) / 55));
    this._damageFlashAlpha = Math.min(1.0, Math.max(this._damageFlashAlpha || 0, 0.58) + boost);

    let dirClass = '';
    const p = this.player;
    if (p && attacker && typeof attacker.x === 'number' && typeof attacker.z === 'number') {
      const angToAttacker = Math.atan2(attacker.z - p.z, attacker.x - p.x);
      const rel = normalizeAngle(angToAttacker - (p.angle || 0));
      if (Math.abs(rel) < Math.PI * 0.28) {
        dirClass = 'hit-front';
      } else if (Math.abs(rel) > Math.PI * 0.72) {
        dirClass = 'hit-back';
      } else if (rel < 0) {
        dirClass = 'hit-left';
      } else {
        dirClass = 'hit-right';
      }
    }
    this._damageHitDir = dirClass;
  }

  _updateDamageOverlay(dt = 0.016) {
    const el = this.damageVignetteEl || document.getElementById('damage-vignette');
    if (!el) return;

    if (this._damageFlashAlpha > 0) {
      this._damageFlashAlpha *= Math.exp(-5.0 * Math.max(0, dt || 0));
      if (this._damageFlashAlpha < 0.015) {
        this._damageFlashAlpha = 0;
        this._damageHitDir = '';
      }
    }

    // Subtle pulsing low-HP crimson warning border when critically wounded (< 30 HP)
    let lowHpAlpha = 0;
    if (
      this.player &&
      this.player.alive &&
      (this.phase === 'LIVE' || this.phase === 'BOMB_PLANTED') &&
      this.player.hp <= 30
    ) {
      const pulse = 0.5 + 0.5 * Math.sin(this.elapsedSec * 5.8);
      lowHpAlpha = 0.22 + pulse * 0.16;
    }

    const finalAlpha = Math.min(1, Math.max(this._damageFlashAlpha || 0, lowHpAlpha));
    el.classList.remove('hit-left', 'hit-right', 'hit-front', 'hit-back');
    if (finalAlpha > 0.015) {
      if (this._damageFlashAlpha > 0.08 && this._damageHitDir) {
        el.classList.add(this._damageHitDir);
      }
      el.style.opacity = finalAlpha.toFixed(3);
      el.classList.remove('hidden');
    } else {
      el.style.opacity = '0';
      el.classList.add('hidden');
    }
  }

  _updateFlashOverlay(blindTimer) {
    const el = document.getElementById('flash-overlay');
    if (!el) return;
    if (blindTimer > 0.02) {
      const alpha = Math.min(0.92, blindTimer / 1.4);
      el.style.opacity = String(alpha.toFixed(3));
      el.classList.remove('hidden');
    } else {
      el.style.opacity = '0';
      el.classList.add('hidden');
    }
  }

  // =========================================================================
  // Bomb (C4) Planting, Pickup, Defusing & Detonation
  // =========================================================================

  _getSiteAt(x, z) {
    const { siteA, siteB } = this.mapData;
    if (Math.hypot(x - siteA.center.x, z - siteA.center.z) <= siteA.radius) {
      return siteA;
    }
    if (Math.hypot(x - siteB.center.x, z - siteB.center.z) <= siteB.radius) {
      return siteB;
    }
    return null;
  }

  _updateDroppedBomb(dt) {
    if (this.bomb.planted || !this.bomb.dropped) return;

    this._droppedPingAccum += dt;
    if (this._droppedPingAccum >= 2.1) {
      this._droppedPingAccum = 0;
      this.world?.spawnSoundRing(this.bomb.x, this.bomb.z, 0xf59e0b, 2.8);
    }

    for (let i = 0; i < this.actors.length; i++) {
      const actor = this.actors[i];
      if (!actor.alive || actor.team !== 'T') continue;
      if (Math.hypot(actor.x - this.bomb.x, actor.z - this.bomb.z) <= 1.65) {
        this.bomb.dropped = false;
        actor.hasBomb = true;
        this.world?.setActorBombCarry(actor, true);
        if (actor.isPlayer) {
          this.sound?.playReload();
          this.hud?.showBanner('CORE RECOVERED', 'PLANT AT SITE A OR B', 1500);
        }
        break;
      }
    }
  }

  _startOrContinuePlant(actor, dt) {
    if (this.phase !== 'LIVE' || this.bomb.planted || !actor.hasBomb) return;
    const site = this._getSiteAt(actor.x, actor.z);
    if (!site) return;

    if (this.bomb.planter && this.bomb.planter.id !== actor.id) {
      this.bomb.plantProgress = 0;
    }

    this.bomb.planter = actor;
    this._plantTouchedBy = actor.id;
    this.bomb.plantProgress += dt;

    if (this.bomb.plantProgress >= PLANT_DURATION) {
      this.bomb.planted = true;
      this.bomb.dropped = false;
      this.bomb.x = actor.x;
      this.bomb.z = actor.z;
      this.bomb.siteId = site.id;
      this.bomb.timer = BOMB_TIMER_DURATION;
      this.bomb.beepAccum = 0;
      this.bomb.pulsePhase = 1;
      this.bomb.planter = null;
      this.bomb.plantProgress = 0;

      actor.hasBomb = false;
      actor.cash = Math.min(MAX_CASH, actor.cash + 300);
      this.world?.setActorBombCarry(actor, false);
      this.world?.setBombPlanted(true, this.bomb.x, this.bomb.z, 1);

      this.phase = 'BOMB_PLANTED';
      this.sound?.playBombBeep(false);
      this.hud?.showBanner(
        'CORE PLANTED',
        `SITE ${site.id} • 30s TO DETONATION`,
        2400
      );
    }
  }

  _startOrContinueDefuse(actor, dt) {
    if (this.phase !== 'BOMB_PLANTED' || !this.bomb.planted || actor.team !== 'CT') {
      return;
    }
    if (Math.hypot(actor.x - this.bomb.x, actor.z - this.bomb.z) >= DEFUSE_RANGE) {
      return;
    }

    if (this.bomb.defuser && this.bomb.defuser.id !== actor.id) {
      return; // Another CT is already defusing
    }

    this.bomb.defuser = actor;
    this._defuseTouchedBy = actor.id;
    this.bomb.defuseProgress += dt;

    if (this.bomb.defuseProgress >= DEFUSE_DURATION) {
      this.bomb.planted = false;
      this.bomb.defuser = null;
      this.bomb.defuseProgress = 0;
      this.world?.setBombPlanted(false, 0, 0, 0);

      actor.cash = Math.min(MAX_CASH, actor.cash + 300);
      this._endRound('CT', 'CORE DISARMED');
    }
  }

  _detonateBomb() {
    const bx = this.bomb.x;
    const bz = this.bomb.z;
    this.bomb.planted = false;
    this.world?.setBombPlanted(false, 0, 0, 0);
    this._triggerSpikeDetonationFX(bx, bz);

    if (this.net.enabled && this.net.isHost) {
      this.mp?.sendWorldEvent({
        type: 'spike_detonate',
        x: Number(bx.toFixed(2)),
        z: Number(bz.toFixed(2))
      });
    }

    this._endRound('T', 'CORE DETONATED');
    // Give extra beat so players can watch the full Valorant dark-matter dome expand
    if (this.phase === 'ROUND_END') {
      this.phaseTimer = Math.max(this.phaseTimer, 4.1);
    }
  }

  _triggerSpikeDetonationFX(bx, bz) {
    this.world?.spawnSpikeDetonation?.(bx, bz);
    if (this.sound?.playSpikeDetonation) {
      this.sound.playSpikeDetonation();
    } else {
      this.sound?.playExplosion(1.0);
    }
    this.world?.addScreenShake(0.65);

    this._spikeDetonation = {
      x: bx,
      z: bz,
      age: 0,
      duration: 3.6,
      dropTime: 0.25,
      blastKillRadius: 13.5,
      hitIds: new Set(),
      viewerFlashed: false
    };
  }

  _updateDetonateOverlay(alpha) {
    const el = this.detonateOverlayEl || document.getElementById('detonate-overlay');
    if (!el) return;
    if (alpha <= 0.01) {
      el.classList.add('hidden');
      el.style.opacity = '0';
      return;
    }
    el.classList.remove('hidden');
    el.style.opacity = String(Math.min(0.92, alpha).toFixed(3));
  }

  _updateSpikeDetonation(dt) {
    if (this._detonateFlashAlpha > 0) {
      this._detonateFlashAlpha = Math.max(0, this._detonateFlashAlpha - dt * 1.15);
      this._updateDetonateOverlay(this._detonateFlashAlpha);
    }

    const sd = this._spikeDetonation;
    if (!sd) return;

    sd.age += dt;
    if (sd.age >= sd.dropTime) {
      const bt = Math.min(1, (sd.age - sd.dropTime) / (sd.duration - sd.dropTime));
      const expandEase = 1 - Math.pow(1 - Math.min(1, bt / 0.58), 3);
      const domeR = 0.5 + expandEase * 21.5;

      // Authoritative host/offline: eliminate actors progressively as the expanding black-cyan dome hits them!
      if (!this.net.enabled || this.net.isHost) {
        const killR = Math.min(domeR, sd.blastKillRadius);
        for (let i = 0; i < this.actors.length; i++) {
          const a = this.actors[i];
          if (!a.alive || sd.hitIds.has(a.id)) continue;
          if (Math.hypot(a.x - sd.x, a.z - sd.z) <= killR) {
            sd.hitIds.add(a.id);
            this._applyDamage(a, 240, null, 'CORE DETONATION', 0, false);
          }
        }
      }

      // Dramatic cyan-white blast screen wash when the expanding wave reaches the viewer's camera
      if (!sd.viewerFlashed) {
        const viewer = this._getCameraViewer();
        const vDist = viewer ? Math.hypot(viewer.x - sd.x, viewer.z - sd.z) : 99;
        if (vDist <= domeR || bt >= 0.12) {
          sd.viewerFlashed = true;
          const prox = Math.max(0.24, 1 - vDist / 28);
          this._detonateFlashAlpha = Math.max(this._detonateFlashAlpha, prox * 0.92);
          this._updateDetonateOverlay(this._detonateFlashAlpha);
          this.world?.addScreenShake(0.45 + prox * 0.95);
        }
      }
    }

    if (sd.age >= sd.duration) {
      this._spikeDetonation = null;
    }
  }

  _updatePlayerActionPrompt() {
    const p = this.player;
    const hideMenus = Boolean(this.hud?.isBuyMenuOpen());

    // Always show top-center Ally Detonate / Disarm Indicator whenever an ally is actively arming or disarming!
    let allyActive = false;
    if (!hideMenus && (this.phase === 'LIVE' || this.phase === 'BOMB_PLANTED')) {
      const planter = this.bomb.planter;
      const defuser = this.bomb.defuser;
      if (
        planter &&
        planter.alive &&
        planter.team === this.playerTeam &&
        (!p || planter.id !== p.id) &&
        this.bomb.plantProgress > 0.02
      ) {
        const site = this._getSiteAt(planter.x, planter.z);
        this.hud?.setAllyCoreAction({
          visible: true,
          mode: 'plant',
          actorName: planter.name || 'ALLY',
          siteId: site?.id || '',
          progress01: Math.min(1, this.bomb.plantProgress / PLANT_DURATION)
        });
        allyActive = true;
      } else if (
        defuser &&
        defuser.alive &&
        defuser.team === this.playerTeam &&
        (!p || defuser.id !== p.id) &&
        this.bomb.defuseProgress > 0.02
      ) {
        this.hud?.setAllyCoreAction({
          visible: true,
          mode: 'defuse',
          actorName: defuser.name || 'ALLY',
          siteId: this.bomb.siteId || '',
          progress01: Math.min(1, this.bomb.defuseProgress / DEFUSE_DURATION)
        });
        allyActive = true;
      }
    }
    if (!allyActive) {
      this.hud?.setAllyCoreAction({ visible: false });
    }

    if (!p || !p.alive || hideMenus) {
      this.hud?.setActionPrompt(false, '', 0);
      return;
    }

    // Active planting progress
    if (this.bomb.planter && this.bomb.planter.id === p.id) {
      this.hud?.setActionPrompt(
        true,
        'PLANTING CORE...',
        Math.min(1, this.bomb.plantProgress / PLANT_DURATION)
      );
      return;
    }

    // Active defusing progress
    if (this.bomb.defuser && this.bomb.defuser.id === p.id) {
      this.hud?.setActionPrompt(
        true,
        'DISARMING CORE...',
        Math.min(1, this.bomb.defuseProgress / DEFUSE_DURATION)
      );
      return;
    }

    // Contextual hints
    if (
      this.phase === 'LIVE' &&
      p.team === 'T' &&
      p.hasBomb &&
      !this.bomb.planted &&
      this._getSiteAt(p.x, p.z)
    ) {
      this.hud?.setActionPrompt(true, 'HOLD [4] TO PLANT CORE', 0);
      return;
    }

    if (
      this.phase === 'BOMB_PLANTED' &&
      p.team === 'CT' &&
      this.bomb.planted &&
      Math.hypot(p.x - this.bomb.x, p.z - this.bomb.z) < DEFUSE_RANGE
    ) {
      this.hud?.setActionPrompt(true, 'HOLD [4] TO DISARM CORE', 0);
      return;
    }

    this.hud?.setActionPrompt(false, '', 0);
  }

  // =========================================================================
  // Round & Match Resolution
  // =========================================================================

  _checkEliminationWin() {
    if (this.phase !== 'LIVE' && this.phase !== 'BOMB_PLANTED') return;

    let aliveCT = 0;
    let aliveT = 0;
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (!a.alive) continue;
      if (a.team === 'CT') aliveCT++;
      else aliveT++;
    }

    if (this.phase === 'LIVE') {
      if (aliveT === 0) {
        this._endRound('CT', 'PHANTOM SQUAD ELIMINATED');
      } else if (aliveCT === 0) {
        this._endRound('T', 'VANGUARD SQUAD ELIMINATED');
      }
    } else if (this.phase === 'BOMB_PLANTED') {
      if (aliveCT === 0) {
        this._endRound('T', 'VANGUARD SQUAD ELIMINATED');
      }
    }
  }

  _endRound(winnerTeam, reason) {
    if (this.phase === 'ROUND_END' || this.phase === 'MATCH_END') return;

    if (winnerTeam === 'CT') this.scoreCT += 1;
    else this.scoreT += 1;

    const objectiveWin =
      reason === 'CORE DISARMED' ||
      reason === 'TARGET DESTROYED' ||
      reason === 'CORE DETONATED';
    const winReward = objectiveWin ? 2900 : 2600;
    const lossReward = 1600;

    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      const bonus = a.team === winnerTeam ? winReward : lossReward;
      a.cash = Math.min(MAX_CASH, a.cash + bonus);
    }

    this.phase = 'ROUND_END';
    const matchOver = this.scoreCT >= ROUNDS_TO_WIN || this.scoreT >= ROUNDS_TO_WIN;
    this.phaseTimer = matchOver ? 2.4 : ROUND_END_DURATION;

    this.hud?.closeBuyMenu();
    this.hud?.setActionPrompt(false, '', 0);
    this.sound?.playChime(winnerTeam === this.playerTeam);

    const title =
      winnerTeam === 'CT' ? 'VANGUARD WINS' : 'PHANTOM WINS';
    this.hud?.showBanner(title, reason, 2600);

    if (this.net.enabled && this.net.isHost) {
      this.mp?.sendWorldEvent({
        type: 'round_end',
        winnerTeam,
        reason,
        scoreCT: this.scoreCT,
        scoreT: this.scoreT
      });
    }
  }

  _finishMatch() {
    this._releaseCursorLock();
    this.phase = 'MATCH_END';
    this.mouse.down = false;
    this.hud?.closeBuyMenu();
    this.hud?.setActionPrompt(false, '', 0);

    const playerScore = this.playerTeam === 'CT' ? this.scoreCT : this.scoreT;
    const enemyScore = this.playerTeam === 'CT' ? this.scoreT : this.scoreCT;
    const won = playerScore > enemyScore;

    const kills = this.player ? this.player.kills : 0;
    const deaths = this.player ? this.player.deaths : 0;

    const reward = this.adManager
      ? this.adManager.addMatchReward({ won, kills })
      : { coinsEarned: 0 };

    if (this.adManager) {
      this.adManager.maybeShowInterstitial().catch(() => { });
    }

    let doubled = false;
    const onDoubleCoins = async () => {
      if (doubled || !this.adManager || !this.adManager.online) return false;
      const ok = await this.adManager.showRewardedAd();
      if (ok) {
        doubled = true;
        this.adManager.addCoins(reward.coinsEarned);
        return true;
      }
      return false;
    };

    if (this.net.enabled && this.net.isHost) {
      this.mp?.sendWorldEvent({
        type: 'match_end',
        scoreCT: this.scoreCT,
        scoreT: this.scoreT
      });
    }

    this.hud?.showMatchSummary({
      won,
      scoreCT: this.scoreCT,
      scoreT: this.scoreT,
      kills,
      deaths,
      coinsEarned: reward.coinsEarned,
      online: Boolean(this.adManager?.online),
      onDoubleCoins,
      onRematch: () => {
        document.getElementById('match-end-overlay')?.classList.add('hidden');
        this.startMatch(this.playerTeam);
      },
      onMenu: () => this.stopToMenu()
    });
  }

  // =========================================================================
  // Fog of War, Sound Rings, Camera & Minimap
  // =========================================================================

  _emitSound(x, z, team, type, maxRadius) {
    const color =
      type === 'explosion'
        ? 0xff5a36
        : type === 'shot'
          ? team === 'CT'
            ? 0x38bdf8
            : 0xf97316
          : 0x94a3b8;

    this.soundPings.push({
      x,
      z,
      team,
      type,
      color,
      maxRadius,
      age: 0,
      duration: type === 'step' ? 0.55 : 0.9
    });

    // Render 3D sound ring (gunshots/explosions always visible through fog; footsteps if within 20u)
    const viewer = this._getCameraViewer();
    const dist = viewer ? Math.hypot(x - viewer.x, z - viewer.z) : 0;
    if (type !== 'step' || dist <= 20) {
      this.world?.spawnSoundRing(x, z, color, maxRadius);
    }
  }

  _updateSoundPings(dt) {
    for (let i = this.soundPings.length - 1; i >= 0; i--) {
      const p = this.soundPings[i];
      p.age += dt;
      if (p.age >= p.duration) {
        this.soundPings.splice(i, 1);
      }
    }
  }

  /**
   * Strict forward POV check: target MUST be inside the viewer's forward FOV cone
   * (no 360-degree behind-the-back vision) and unblocked by walls/smokes — at ANY distance
   * across the map, completely independent of the active weapon's fire range!
   * When `checkShoulders` is true, also checks left/right shoulder edges so enemies peeking
   * around corners appear smoothly instead of popping in late.
   */
  _isPointInViewerPOV(viewer, x, z, checkShoulders = false) {
    if (!viewer || !viewer.alive) return false;
    const dx = x - viewer.x;
    const dz = z - viewer.z;
    const dist = Math.hypot(dx, dz);
    if (dist > VISION_RANGE) return false;
    if (dist > 0.45) {
      const ang = Math.atan2(dz, dx);
      const diff = Math.abs(normalizeAngle(ang - viewer.angle));
      // Allow slight angular grace for body width when enemy stands near left/right edge of screen
      const pad = checkShoulders ? Math.min(0.18, ACTOR_RADIUS / Math.max(0.8, dist)) : 0;
      if (diff > VISION_FOV * 0.5 + pad) return false;
    }
    if (hasLineOfSight(viewer.x, viewer.z, x, z, this.tacticalZones)) {
      return true;
    }
    if (checkShoulders && dist > 0.6) {
      const perpX = (-dz / dist) * (ACTOR_RADIUS * 0.85);
      const perpZ = (dx / dist) * (ACTOR_RADIUS * 0.85);
      if (
        hasLineOfSight(viewer.x, viewer.z, x + perpX, z + perpZ, this.tacticalZones) ||
        hasLineOfSight(viewer.x, viewer.z, x - perpX, z - perpZ, this.tacticalZones)
      ) {
        return true;
      }
    }
    return false;
  }

  _canObserverSeeTarget(observer, target) {
    return this._isPointInViewerPOV(observer, target.x, target.z);
  }

  _isActorSpottedByAnyAlly(actor) {
    if (!actor.alive || actor.team === this.playerTeam) return false;
    for (let i = 0; i < this.actors.length; i++) {
      const ally = this.actors[i];
      if (!ally.alive || ally.team !== this.playerTeam) continue;
      if (this._isPointInViewerPOV(ally, actor.x, actor.z)) {
        return true;
      }
    }
    return false;
  }

  _getCameraViewer() {
    if (this.player && this.player.alive) return this.player;

    // Spectate a surviving teammate smoothly
    let target = this.actors.find(
      (a) => a.id === this.spectateTargetId && a.alive && a.team === this.playerTeam
    );
    if (!target) {
      target = this.actors.find((a) => a.alive && a.team === this.playerTeam);
      if (!target) {
        target = this.actors.find((a) => a.alive) || this.player;
      }
      this.spectateTargetId = target ? target.id : null;
    }
    return target;
  }

  _syncWorldVisuals(dt) {
    const viewer = this._getCameraViewer();

    // Update actor visibility & meshes:
    // Enemies are rendered identically to teammates (always visible in 3D space, naturally occluded
    // by real 3D walls, buildings, crates, and smoke domes — never artificially turning invisible!).
    for (let i = 0; i < this.actors.length; i++) {
      const actor = this.actors[i];
      let visible = true;
      let showHpBar = true;

      if (actor.team !== this.playerTeam && this.phase !== 'ROUND_END' && this.phase !== 'MATCH_END') {
        const reconRevealed = actor.alive && (actor.revealedTimer || 0) > 0;
        const inViewerPOV = this._isPointInViewerPOV(viewer, actor.x, actor.z, true);
        if (inViewerPOV || reconRevealed) {
          if (actor.alive) {
            this.spottedEnemies.set(actor.id, 0.35);
          }
        } else if (actor.alive && this._isActorSpottedByAnyAlly(actor)) {
          this.spottedEnemies.set(actor.id, 0.35);
        }
        // In FPS mode, keep enemy HP bar hidden behind solid walls so it only appears when in direct sight/recon
        if (this.cameraMode === 'fps') {
          showHpBar = Boolean(inViewerPOV || reconRevealed);
        }
      }

      // In 3D First-Person mode, hide the active viewer's own 3D mesh so camera never clips inside helmet
      if (this.cameraMode === 'fps' && viewer && actor.id === viewer.id) {
        visible = false;
      }

      // Mark team-relative hostile flag so enemies get Red HP bar + Valorant Red Highlight Aura!
      actor._isEnemy = actor.team !== this.playerTeam;

      // Tag active core arming/disarming state so 3D overhead nameplate displays it cleanly!
      actor._coreAction =
        this.bomb.planter && this.bomb.planter.id === actor.id
          ? 'ARMING'
          : this.bomb.defuser && this.bomb.defuser.id === actor.id
            ? 'DISARM'
            : '';

      this.world?.syncActor(actor, visible, dt, showHpBar);
    }

    // Vision cone, Range Indicator & Camera for active viewer (player or spectated teammate)
    if (viewer && viewer.alive) {
      // Compute active weapon effective range + check if an enemy is directly on the aim sightline
      const wDef = this._getActiveWeaponDef(viewer);
      const wRange = wDef?.range || 30;
      const aimDirX = Math.cos(viewer.angle);
      const aimDirZ = Math.sin(viewer.angle);
      const wallRes = raycastMap(viewer.x, viewer.z, aimDirX, aimDirZ, wRange);
      let aimDist = wallRes.dist;
      let targetLocked = false;

      for (let i = 0; i < this.actors.length; i++) {
        const enemy = this.actors[i];
        if (!enemy.alive || enemy.team === viewer.team) continue;
        if (!this._isPointInViewerPOV(viewer, enemy.x, enemy.z)) continue;
        const ox = enemy.x - viewer.x;
        const oz = enemy.z - viewer.z;
        const proj = ox * aimDirX + oz * aimDirZ;
        if (proj <= 0 || proj >= aimDist) continue;
        const perpSq = ox * ox + oz * oz - proj * proj;
        const hitR = ACTOR_RADIUS * 1.25;
        if (perpSq <= hitR * hitR) {
          aimDist = Math.max(0.7, proj - hitR);
          targetLocked = true;
        }
      }

      if (this.cameraMode === 'fps') {
        const wid = this._getActiveWeaponId(viewer);
        const isScoped = Boolean(this.fps.ads && wid === 'sniper' && !this.hud?.isBuyMenuOpen());
        const viewerSpeed = Math.hypot(viewer.vx || 0, viewer.vz || 0);
        const viewerMoveFactor = Math.min(1, viewerSpeed / BASE_MOVE_SPEED);
        // Smooth recoil bloom recovery on non-host client (host/offline decays in _updateActorTimers)
        if (this.net.enabled && !this.net.isHost && viewer.recoilBloom > 0) {
          viewer.recoilBloom *= Math.exp(-6.5 * dt);
          if (viewer.recoilBloom < 0.001) viewer.recoilBloom = 0;
        }

        this.world?.updateFPSCamera(
          viewer,
          {
            pitch: viewer.isPlayer ? this.fps.pitch : 0,
            ads: viewer.isPlayer ? this.fps.ads : false,
            weaponId: wid,
            skinColor: viewer.skinColor,
            reloading: viewer.reloading
          },
          dt
        );
        if (this.fpsCrosshairEl) {
          const showFpsCh =
            !isScoped &&
            !this.hud?.isBuyMenuOpen() &&
            this.phase !== 'MENU' &&
            this.phase !== 'MATCH_END';
          this.fpsCrosshairEl.classList.toggle('hidden', !showFpsCh);
          this.fpsCrosshairEl.classList.toggle('locked', targetLocked);
          this.fpsCrosshairEl.classList.toggle('ads', Boolean(this.fps.ads));

          // Dynamic Valorant/CS2 Crosshair Gap: expands wide while moving, jumping, or spraying!
          const viewerAirborne = (viewer.y || 0) > 0.08;
          const airExpand = viewerAirborne ? 18 : 0;
          const moveExpand =
            wid === 'sniper'
              ? 18 + viewerMoveFactor * 26
              : wid === 'rifle'
                ? viewerMoveFactor * 20
                : wid === 'shotgun'
                  ? 12 + viewerMoveFactor * 6
                  : wid === 'smg'
                    ? 5 + viewerMoveFactor * 12
                    : 3 + viewerMoveFactor * 11;
          const bloomExpand = (viewer.recoilBloom || 0) * 160;
          const adsTighten = this.fps.ads && wid !== 'shotgun' ? 0.65 : 1.0;
          const gapPx = Math.max(4, Math.min(36, (5 + moveExpand + airExpand + bloomExpand) * adsTighten));
          this.fpsCrosshairEl.style.setProperty('--ch-gap', `${gapPx.toFixed(1)}px`);
          this.fpsCrosshairEl.classList.toggle(
            'inaccurate',
            viewerAirborne || viewerMoveFactor > 0.12 || (viewer.recoilBloom || 0) > 0.03
          );
        }
        if (this.sniperScopeEl) {
          this.sniperScopeEl.classList.toggle('hidden', !isScoped);
          document.body.classList.toggle('sniper-scoped', isScoped);
          if (isScoped) {
            const viewerAirborne = (viewer.y || 0) > 0.08;
            const sniperMoving = viewerAirborne || viewerMoveFactor > 0.09;
            this.sniperScopeEl.classList.toggle('moving', sniperMoving);
            if (sniperMoving) {
              // Authentic Sniper scope sway while moving or airborne — must STOP & land to steady red dot!
              const swayAmp = viewerAirborne ? 1.25 : viewerMoveFactor;
              const swayX = Math.sin(this.elapsedSec * 9.5) * 18 * swayAmp;
              const swayY = Math.cos(this.elapsedSec * 14.0) * 12 * swayAmp;
              this.sniperScopeEl.style.transform = `translate(${swayX.toFixed(1)}px, ${swayY.toFixed(1)}px)`;
            } else {
              this.sniperScopeEl.style.transform = 'translate(0px, 0px)';
            }
          }
        }
      } else {
        this.fpsCrosshairEl?.classList.add('hidden');
        this.sniperScopeEl?.classList.add('hidden');
        document.body.classList.remove('sniper-scoped');

        this.world?.updateVisionCone(
          viewer.x,
          viewer.z,
          viewer.angle,
          VISION_FOV,
          VISION_RANGE,
          this.tacticalZones
        );

        this.world?.updateRangeIndicator(
          viewer.x,
          viewer.z,
          viewer.angle,
          wRange,
          VISION_FOV,
          aimDist,
          targetLocked,
          wDef?.tracerColor || 0xfbbf24
        );
        if (this.crosshairEl) {
          this.crosshairEl.classList.toggle('locked', targetLocked);
        }

        // Camera with tactical look-ahead offset
        let lookX = Math.cos(viewer.angle) * 2.4;
        let lookZ = Math.sin(viewer.angle) * 2.4;

        if (viewer.isPlayer && !this.touch.active && this.mouse.hasMoved) {
          const dx = this.mouse.worldX - viewer.x;
          const dz = this.mouse.worldZ - viewer.z;
          const dist = Math.hypot(dx, dz);
          if (dist > 0.1) {
            const clamped = Math.min(3.4, dist * 0.28);
            lookX = (dx / dist) * clamped;
            lookZ = (dz / dist) * clamped;
          }
        }

        this.world?.updateCamera(viewer.x, viewer.z, lookX, lookZ, dt);
      }
    } else {
      if (this.world?.visionConeGroup) {
        this.world.visionConeGroup.visible = false;
      }
      this.fpsCrosshairEl?.classList.add('hidden');
      this.sniperScopeEl?.classList.add('hidden');
      document.body.classList.remove('sniper-scoped');
    }
  }

  _renderMinimap() {
    const ctx = this.minimapCtx;
    const canvas = this.minimapCanvas;
    if (!ctx || !canvas) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Background
    ctx.fillStyle = '#0b1118';
    ctx.fillRect(0, 0, w, h);

    const cell = Math.min(w / MAP_WIDTH, h / MAP_HEIGHT);
    const offsetX = (w - MAP_WIDTH * cell) * 0.5;
    const offsetY = (h - MAP_HEIGHT * cell) * 0.5;

    const toMini = (wx, wz) => ({
      x: offsetX + (wx / TILE_SIZE + MAP_WIDTH * 0.5) * cell,
      y: offsetY + (wz / TILE_SIZE + MAP_HEIGHT * 0.5) * cell
    });

    // Draw map grid tiles (skip ' ' void tiles so minimap silhouette matches Dust layout!)
    for (let gz = 0; gz < MAP_HEIGHT; gz++) {
      const row = MAP_ROWS[gz];
      for (let gx = 0; gx < MAP_WIDTH; gx++) {
        const ch = row[gx];
        if (ch === ' ') continue;
        if (ch === '#') ctx.fillStyle = '#334155';
        else if (ch === 'C') ctx.fillStyle = '#64748b';
        else if (ch === 'A' || ch === 'B') ctx.fillStyle = 'rgba(16, 185, 129, 0.45)';
        else if (ch === '1') ctx.fillStyle = 'rgba(59, 130, 246, 0.38)';
        else if (ch === '2') ctx.fillStyle = 'rgba(239, 68, 68, 0.38)';
        else ctx.fillStyle = '#25313e';

        ctx.fillRect(
          offsetX + gx * cell,
          offsetY + gz * cell,
          cell + 0.4,
          cell + 0.4
        );
      }
    }

    // Site A / B labels
    ctx.font = `bold ${Math.max(9, Math.floor(cell * 1.9))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fbbf24';

    const pA = toMini(this.mapData.siteA.center.x, this.mapData.siteA.center.z);
    const pB = toMini(this.mapData.siteB.center.x, this.mapData.siteB.center.z);
    ctx.fillText('A', pA.x, pA.y);
    ctx.fillText('B', pB.x, pB.y);

    // Active smoke / molly / heal / recon zones on minimap
    for (let i = 0; i < this.tacticalZones.length; i++) {
      const z = this.tacticalZones[i];
      const pos = toMini(z.x, z.z);
      const r = (z.radius / TILE_SIZE) * cell;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
      if (z.type === 'smoke') {
        ctx.fillStyle = 'rgba(139, 92, 246, 0.42)';
        ctx.fill();
      } else if (z.type === 'molly') {
        ctx.fillStyle = 'rgba(249, 115, 22, 0.4)';
        ctx.fill();
      } else if (z.type === 'heal') {
        ctx.fillStyle = 'rgba(16, 185, 129, 0.32)';
        ctx.fill();
      } else if (z.type === 'recon') {
        ctx.strokeStyle = 'rgba(34, 211, 238, 0.55)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    // Sound ping rings
    for (let i = 0; i < this.soundPings.length; i++) {
      const ping = this.soundPings[i];
      const t = ping.age / ping.duration;
      const pos = toMini(ping.x, ping.z);
      const r = (ping.maxRadius / TILE_SIZE) * cell * (0.25 + 0.75 * t);
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
      ctx.strokeStyle =
        ping.type === 'step'
          ? `rgba(148, 163, 184, ${(1 - t) * 0.45})`
          : `rgba(251, 146, 60, ${(1 - t) * 0.85})`;
      ctx.lineWidth = ping.type === 'step' ? 1 : 1.6;
      ctx.stroke();
    }

    // Planted or dropped bomb icon
    if (this.bomb.planted) {
      const bp = toMini(this.bomb.x, this.bomb.z);
      const pulse01 = 0.5 + 0.5 * Math.sin(this.bomb.pulsePhase);
      ctx.beginPath();
      ctx.arc(bp.x, bp.y, cell * (0.7 + pulse01 * 0.9), 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.9)';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(bp.x, bp.y, Math.max(2.5, cell * 0.5), 0, Math.PI * 2);
      ctx.fillStyle = '#ef4444';
      ctx.fill();
    } else if (this.bomb.dropped && this.playerTeam === 'T') {
      const bp = toMini(this.bomb.x, this.bomb.z);
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(bp.x - 2.5, bp.y - 2.5, 5, 5);
    }

    // Spotted enemies (red dots)
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (!a.alive || a.team === this.playerTeam) continue;
      if (!this.spottedEnemies.has(a.id)) continue;

      const pos = toMini(a.x, a.z);
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, Math.max(2.6, cell * 0.52), 0, Math.PI * 2);
      ctx.fillStyle = '#ef4444';
      ctx.fill();
    }

    // Teammates & Player
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (!a.alive || a.team !== this.playerTeam) continue;

      const pos = toMini(a.x, a.z);

      // Pulsing minimap beacon ring whenever an ally is actively arming or disarming the Core!
      const isAllyPlanting = Boolean(this.bomb.planter && this.bomb.planter.id === a.id);
      const isAllyDefusing = Boolean(this.bomb.defuser && this.bomb.defuser.id === a.id);
      if (isAllyPlanting || isAllyDefusing) {
        const pulseR = cell * (1.2 + Math.abs(Math.sin(this.elapsedSec * 7.5)) * 1.15);
        ctx.beginPath();
        ctx.arc(pos.x, pos.y, pulseR, 0, Math.PI * 2);
        ctx.strokeStyle = isAllyDefusing ? 'rgba(34, 211, 238, 0.95)' : 'rgba(251, 146, 60, 0.95)';
        ctx.lineWidth = 2.0;
        ctx.stroke();
      }

      if (a.isPlayer) {
        // Player mini FOV wedge
        ctx.beginPath();
        ctx.moveTo(pos.x, pos.y);
        ctx.arc(
          pos.x,
          pos.y,
          cell * 3.4,
          a.angle - VISION_FOV * 0.5,
          a.angle + VISION_FOV * 0.5
        );
        ctx.closePath();
        ctx.fillStyle = 'rgba(56, 189, 248, 0.18)';
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(pos.x, pos.y, Math.max(2.8, cell * 0.56), 0, Math.PI * 2);
      ctx.fillStyle = a.isPlayer
        ? '#22d3ee'
        : a.team === 'CT'
          ? '#3b82f6'
          : '#f59e0b';
      ctx.fill();

      if (a.isPlayer) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }
  }

  _pushHUDUpdate() {
    if (!this.hud) return;

    let aliveCT = 0;
    let aliveT = 0;
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (!a.alive) continue;
      if (a.team === 'CT') aliveCT++;
      else aliveT++;
    }

    const p = this.player;
    const activeW = p ? this._getActiveWeapon(p) : { id: 'pistol', mag: 0, reserve: 0 };
    const activeDef = WEAPONS[activeW.id] || WEAPONS.pistol;
    const primaryDef = p?.weapons.primary ? WEAPONS[p.weapons.primary.id] : null;
    const secondaryDef = WEAPONS[p?.weapons.secondary?.id || 'pistol'];

    let timerVal = this.phaseTimer;
    let phaseLabel = 'LIVE';
    if (this.phase === 'BUY_PHASE') {
      phaseLabel = 'BUY PHASE';
    } else if (this.phase === 'BOMB_PLANTED') {
      timerVal = this.bomb.timer;
      phaseLabel = `CORE SITE ${this.bomb.siteId || ''}`.trim();
    } else if (this.phase === 'ROUND_END') {
      phaseLabel = 'ROUND OVER';
    } else if (this.phase === 'MATCH_END') {
      phaseLabel = 'MATCH OVER';
    }

    const canPlantSpike = Boolean(
      p &&
      p.alive &&
      this.phase === 'LIVE' &&
      p.team === 'T' &&
      p.hasBomb &&
      !this.bomb.planted &&
      this._getSiteAt(p.x, p.z)
    );
    const canDisarmSpike = Boolean(
      p &&
      p.alive &&
      this.phase === 'BOMB_PLANTED' &&
      p.team === 'CT' &&
      this.bomb.planted &&
      Math.hypot(p.x - this.bomb.x, p.z - this.bomb.z) < DEFUSE_RANGE
    );

    this.hud.updateHUD({
      scoreCT: this.scoreCT,
      scoreT: this.scoreT,
      roundNumber: this.roundNumber,
      playerTeam: this.playerTeam,
      scoreboardPlayers: this.actors.map((a) => {
        const w = this._getActiveWeapon(a);
        const wDef = WEAPONS[w?.id || 'pistol'] || WEAPONS.pistol;
        return {
          id: a.id,
          name: a.name,
          team: a.team,
          agentRole: a.agentRole || 'duelist',
          kills: a.kills || 0,
          deaths: a.deaths || 0,
          assists: a.assists || 0,
          alive: Boolean(a.alive),
          cash: a.cash || 0,
          weaponName: wDef.name,
          isPlayer: Boolean(a.isPlayer),
          isHuman: Boolean(a.isHuman)
        };
      }),
      aliveCT,
      aliveT,
      timerText: formatTimer(timerVal),
      timeLeft: timerVal,
      phaseLabel,
      phaseText: phaseLabel,
      phase: phaseLabel,
      bombPlanted: this.bomb.planted,
      canPlantSpike,
      canDisarmSpike,
      cash: p ? p.cash : 0,
      hp: p ? p.hp : 0,
      armor: p ? p.armor : 0,
      hasBomb: Boolean(p?.hasBomb),
      primaryName: primaryDef ? primaryDef.name : 'NONE',
      primaryId: primaryDef ? primaryDef.id : null,
      secondaryName: secondaryDef ? secondaryDef.name : 'K-9 SILENCED',
      grenadeCount: p ? p.grenades : 0,
      activeSlot: p ? p.activeSlot : 'secondary',
      weaponName: activeDef.name,
      mag: activeW.mag,
      reserve: activeW.reserve,
      reloading: Boolean(p?.reloading),
      canBuy: this._canPlayerBuy(),
      allyStrategy: this.teamStrategies[this.playerTeam],
      autoBuyPreset: this.autoBuyPreset,
      agentRole: p ? p.agentRole : this.playerRole,
      skills: p?.skills
        ? {
          q: { ...p.skills.q },
          space: { ...p.skills.space }
        }
        : null,
      stimActive: Boolean(p && p.stimTimer > 0),
      autoAimEnabled: this.autoAimEnabled,
      sniperReleaseFire: Boolean(this.sniperReleaseFire),
      cameraMode: this.cameraMode,
      fpsAds: this.fps.ads
    });
  }

  // =========================================================================
  // Helpers
  // =========================================================================

  _getActiveWeapon(actor) {
    if (actor.activeSlot === 'primary' && actor.weapons.primary) {
      return actor.weapons.primary;
    }
    return actor.weapons.secondary;
  }

  _getActiveWeaponId(actor) {
    return this._getActiveWeapon(actor).id;
  }

  _getActiveWeaponDef(actor) {
    return WEAPONS[this._getActiveWeaponId(actor)] || WEAPONS.pistol;
  }

  _getTeamSpawnCenter(team) {
    const list = team === 'CT' ? this.mapData.ctSpawns : this.mapData.tSpawns;
    const mid = list[Math.floor(list.length / 2)] || list[0];
    return mid || { x: 0, z: 0 };
  }

  _canPlayerBuy() {
    const p = this.player;
    if (!p || !p.alive) return false;
    if (this.phase === 'BUY_PHASE') return true;
    if (this.phase === 'LIVE' && this.roundElapsed <= LIVE_BUY_WINDOW) {
      const center = this._getTeamSpawnCenter(p.team);
      return Math.hypot(p.x - center.x, p.z - center.z) <= 10.5;
    }
    return false;
  }

  // =========================================================================
  // WebSocket Multiplayer Sync (Host Authoritative + Smooth Client Interpolation)
  // =========================================================================

  _handleRemoteInput(msg) {
    if (!msg || !msg.actorId || !msg.input) return;
    this.net.remoteInputs.set(msg.actorId, {
      ...msg.input,
      ts: performance.now()
    });
  }

  _handleRemoteAction(msg) {
    if (!msg || !msg.actorId || !msg.action) return;
    const actor = this.actors.find((a) => a.id === msg.actorId);
    if (!actor) return;
    const act = msg.action;

    switch (act.kind) {
      case 'reload':
        if (actor.alive) this._tryReload(actor);
        break;
      case 'grenade':
        if (actor.alive && (this.phase === 'LIVE' || this.phase === 'BOMB_PLANTED')) {
          this._throwGrenade(actor);
        }
        break;
      case 'skill':
        if (actor.alive && (this.phase === 'LIVE' || this.phase === 'BOMB_PLANTED')) {
          this._triggerSkill(actor, act.slot === 'space' ? 'space' : 'q');
        }
        break;
      case 'buy_weapon':
        if (this.phase === 'BUY_PHASE' || (this.phase === 'LIVE' && this.roundElapsed <= LIVE_BUY_WINDOW)) {
          this._buyWeaponForActor(actor, act.weaponId);
        }
        break;
      case 'buy_utility':
        if (this.phase === 'BUY_PHASE' || (this.phase === 'LIVE' && this.roundElapsed <= LIVE_BUY_WINDOW)) {
          this._buyUtilityForActor(actor, act.itemId);
        }
        break;
      case 'switch_slot':
        if (actor.alive && (act.slot === 'primary' || act.slot === 'secondary')) {
          if (act.slot === 'primary' && !actor.weapons.primary) break;
          actor.activeSlot = act.slot;
          actor.reloading = false;
          actor.reloadTimer = 0;
          actor.recoilBloom = 0;
          const wid = this._getActiveWeaponId(actor);
          this.world?.updateActorWeapon(actor, wid, actor.skinColor);
          actor._renderedWeaponId = wid;
        }
        break;
      case 'strat':
        if (TEAM_STRATEGIES[act.strategyId]) {
          this.teamStrategies[actor.team] = act.strategyId;
        }
        break;
      default:
        break;
    }
  }

  _handleRemotePlayerLeft(msg) {
    if (!msg || !msg.actorId) return;
    const actor = this.actors.find((a) => a.id === msg.actorId);
    this.net.remoteInputs.delete(msg.actorId);
    if (actor) {
      actor.isRemoteHuman = false;
      actor.isHuman = false;
      actor.name = `AI ${actor.name}`.slice(0, 14);
      if (!actor.ai) {
        actor.ai = {
          path: [],
          pathIndex: 0,
          repathTimer: 0.2,
          targetId: null,
          reactionTimer: 0,
          lastKnownTarget: null,
          investigatePos: null,
          investigateTimer: 0,
          strafeDir: 1,
          strafeTimer: 0.7,
          burstTimer: 0.45,
          burstPause: 0,
          scanAngle: actor.angle,
          scanTimer: 1.5,
          stuckTimer: 0,
          lastX: actor.x,
          lastZ: actor.z,
          roundSite: this.roundTargetSite,
          stageIndex: 0,
          lastStrategy: null,
          grenadeCooldown: 4.0
        };
      }
      this.hud?.showBanner('PLAYER DISCONNECTED', `${msg.callsign || actor.name} REPLACED BY AI`, 1800);
    }
  }

  _handleHostMigrated(msg) {
    this.net.isHost = Boolean(msg?.isHost);
    if (this.net.isHost) {
      this.hud?.showBanner('HOST MIGRATED', 'YOU ARE NOW MATCH HOST', 2000);
      this._broadcastNetSnapshot();
    }
  }

  _applyRemoteHumanTick(actor, dt) {
    const inp = this.net.remoteInputs.get(actor.id);
    if (!inp || performance.now() - inp.ts > 2500) {
      actor.vx = 0;
      actor.vz = 0;
      return;
    }

    const moveX = Number.isFinite(inp.moveX) ? Math.max(-1, Math.min(1, inp.moveX)) : 0;
    const moveZ = Number.isFinite(inp.moveZ) ? Math.max(-1, Math.min(1, inp.moveZ)) : 0;
    if (Number.isFinite(inp.angle)) {
      actor.angle = normalizeAngle(inp.angle);
    }

    // Plant / Defuse check
    if (inp.interactHeld && (this.phase === 'LIVE' || this.phase === 'BOMB_PLANTED')) {
      if (
        actor.team === 'T' &&
        actor.hasBomb &&
        !this.bomb.planted &&
        this._getSiteAt(actor.x, actor.z)
      ) {
        actor.vx = 0;
        actor.vz = 0;
        this._startOrContinuePlant(actor, dt);
        return;
      }
      if (
        actor.team === 'CT' &&
        this.bomb.planted &&
        Math.hypot(actor.x - this.bomb.x, actor.z - this.bomb.z) < DEFUSE_RANGE
      ) {
        actor.vx = 0;
        actor.vz = 0;
        this._startOrContinueDefuse(actor, dt);
        return;
      }
    }

    if (Math.abs(moveX) > 0.02 || Math.abs(moveZ) > 0.02) {
      this._moveActor(actor, moveX, moveZ, dt, 1.0);
    } else {
      actor.vx = 0;
      actor.vz = 0;
    }

    if (inp.jump) {
      this._tryJump(actor);
      inp.jump = false;
    }

    if (inp.firing && (this.phase === 'LIVE' || this.phase === 'BOMB_PLANTED')) {
      this._tryFire(actor, { scoped: Boolean(inp.scoped) });
    }
  }

  _broadcastNetSnapshot() {
    if (!this.mp) return;
    const snapshot = {
      p: this.phase,
      pt: Number(this.phaseTimer.toFixed(2)),
      re: Number(this.roundElapsed.toFixed(2)),
      rn: this.roundNumber,
      sc: this.scoreCT,
      st: this.scoreT,
      b: {
        pl: this.bomb.planted,
        dr: this.bomb.dropped,
        x: Number(this.bomb.x.toFixed(2)),
        z: Number(this.bomb.z.toFixed(2)),
        t: Number(this.bomb.timer.toFixed(2)),
        pp: Number(this.bomb.plantProgress.toFixed(2)),
        dp: Number(this.bomb.defuseProgress.toFixed(2)),
        pid: this.bomb.planter ? this.bomb.planter.id : null,
        did: this.bomb.defuser ? this.bomb.defuser.id : null
      },
      a: this.actors.map((a) => {
        const w = this._getActiveWeapon(a);
        return {
          id: a.id,
          x: Number(a.x.toFixed(2)),
          y: Number((a.y || 0).toFixed(2)),
          z: Number(a.z.toFixed(2)),
          ang: Number(a.angle.toFixed(3)),
          hp: a.hp,
          ar: a.armor,
          al: a.alive ? 1 : 0,
          ca: a.cash,
          k: a.kills,
          d: a.deaths,
          as: a.assists || 0,
          hb: a.hasBomb ? 1 : 0,
          sl: a.activeSlot,
          pr: a.weapons.primary ? a.weapons.primary.id : null,
          mg: w.mag,
          rs: w.reserve,
          rl: a.reloading ? 1 : 0,
          gr: a.grenades,
          st: Number((a.stimTimer || 0).toFixed(2)),
          bl: Number((a.blindTimer || 0).toFixed(2)),
          rv: Number((a.revealedTimer || 0).toFixed(2)),
          sq: a.skills?.q ? [a.skills.q.charges, Number(a.skills.q.cooldown.toFixed(1))] : [0, 0],
          ss: a.skills?.space ? [a.skills.space.charges, Number(a.skills.space.cooldown.toFixed(1))] : [0, 0]
        };
      }),
      zn: this.tacticalZones.map((z) => ({
        id: z.id,
        type: z.type,
        team: z.team,
        x: Number(z.x.toFixed(2)),
        z: Number(z.z.toFixed(2)),
        r: z.radius,
        ttl: Number(z.ttl.toFixed(2))
      })),
      tr: this.turrets.map((t) => ({
        id: t.id,
        team: t.team,
        x: Number(t.x.toFixed(2)),
        z: Number(t.z.toFixed(2)),
        ang: Number(t.angle.toFixed(2)),
        hp: Math.round(t.hp),
        maxHp: t.maxHp
      }))
    };
    this.mp.sendStateSnapshot(snapshot);
  }

  _applyNetSnapshot(snap) {
    if (!snap || !this.net.enabled || this.net.isHost) return;

    this.phase = snap.p || this.phase;
    this.phaseTimer = typeof snap.pt === 'number' ? snap.pt : this.phaseTimer;
    this.roundElapsed = typeof snap.re === 'number' ? snap.re : this.roundElapsed;
    this.roundNumber = typeof snap.rn === 'number' ? snap.rn : this.roundNumber;
    this.scoreCT = typeof snap.sc === 'number' ? snap.sc : this.scoreCT;
    this.scoreT = typeof snap.st === 'number' ? snap.st : this.scoreT;

    if (snap.b) {
      this.bomb.planted = Boolean(snap.b.pl);
      this.bomb.dropped = Boolean(snap.b.dr);
      this.bomb.x = snap.b.x || 0;
      this.bomb.z = snap.b.z || 0;
      this.bomb.timer = typeof snap.b.t === 'number' ? snap.b.t : this.bomb.timer;
      this.bomb.plantProgress = snap.b.pp || 0;
      this.bomb.defuseProgress = snap.b.dp || 0;
      this.bomb.planter = snap.b.pid ? this.actors.find((a) => a.id === snap.b.pid) || null : null;
      this.bomb.defuser = snap.b.did ? this.actors.find((a) => a.id === snap.b.did) || null : null;
      const clientUrgency = this.bomb.planted
        ? Math.max(0, Math.min(1, 1 - this.bomb.timer / BOMB_TIMER_DURATION))
        : 0;
      this.world?.setBombPlanted(
        this.bomb.planted,
        this.bomb.x,
        this.bomb.z,
        this.elapsedSec * (5 + clientUrgency * 16),
        clientUrgency
      );
    }

    if (Array.isArray(snap.a)) {
      for (const sa of snap.a) {
        const actor = this.actors.find((a) => a.id === sa.id);
        if (!actor) continue;

        const wasAlive = actor.alive;
        actor.alive = Boolean(sa.al);
        const prevHp = actor.hp;
        actor.hp = sa.hp;
        if (actor.isPlayer && typeof prevHp === 'number' && sa.hp < prevHp) {
          this._triggerDamageIndicator(prevHp - sa.hp, null);
        }
        actor.armor = sa.ar;
        actor.cash = sa.ca;
        actor.kills = sa.k;
        actor.deaths = sa.d;
        actor.assists = sa.as || 0;
        actor.hasBomb = Boolean(sa.hb);
        actor.activeSlot = sa.sl || 'secondary';
        actor.reloading = Boolean(sa.rl);
        actor.grenades = sa.gr || 0;
        actor.stimTimer = sa.st || 0;
        actor.blindTimer = sa.bl || 0;
        actor.revealedTimer = sa.rv || 0;

        if (sa.pr) {
          if (!actor.weapons.primary || actor.weapons.primary.id !== sa.pr) {
            const def = WEAPONS[sa.pr];
            actor.weapons.primary = {
              id: sa.pr,
              mag: def ? def.magSize : 30,
              reserve: def ? def.reserveMax : 90
            };
          }
        } else {
          actor.weapons.primary = null;
        }

        const activeW = this._getActiveWeapon(actor);
        if (activeW) {
          activeW.mag = sa.mg;
          activeW.reserve = sa.rs;
        }

        if (actor.skills?.q && Array.isArray(sa.sq)) {
          actor.skills.q.charges = sa.sq[0];
          actor.skills.q.cooldown = sa.sq[1];
        }
        if (actor.skills?.space && Array.isArray(sa.ss)) {
          actor.skills.space.charges = sa.ss[0];
          actor.skills.space.cooldown = sa.ss[1];
        }

        actor._netX = sa.x;
        actor._netY = typeof sa.y === 'number' ? sa.y : 0;
        actor._netZ = sa.z;
        actor._netAngle = sa.ang;

        // Snap immediately on first packet, round respawn, or large teleport/dash
        const distErr = Math.hypot(sa.x - actor.x, sa.z - actor.z);
        if (!actor._hasNetPos || (!wasAlive && actor.alive) || distErr > 4.2) {
          actor.x = sa.x;
          actor.y = actor._netY;
          actor.z = sa.z;
          if (!actor.isPlayer) actor.angle = sa.ang;
          actor._hasNetPos = true;
        }

        this.world?.setActorBombCarry(actor, actor.hasBomb);
        const wid = this._getActiveWeaponId(actor);
        if (actor._renderedWeaponId !== wid) {
          this.world?.updateActorWeapon(actor, wid, actor.skinColor);
          actor._renderedWeaponId = wid;
        }
      }
    }

    // Sync tactical zones (smoke / heal / recon)
    if (Array.isArray(snap.zn)) {
      const incomingIds = new Set(snap.zn.map((z) => z.id));
      for (let i = this.tacticalZones.length - 1; i >= 0; i--) {
        if (!incomingIds.has(this.tacticalZones[i].id)) {
          this.world?.removeZoneMesh(this.tacticalZones[i]);
          this.tacticalZones.splice(i, 1);
        }
      }
      for (const sz of snap.zn) {
        let existing = this.tacticalZones.find((z) => z.id === sz.id);
        if (!existing) {
          existing = {
            id: sz.id,
            type: sz.type,
            team: sz.team,
            x: sz.x,
            z: sz.z,
            radius: sz.r,
            ttl: sz.ttl,
            maxTtl: Math.max(sz.ttl, 1),
            mesh: null
          };
          existing.mesh = this.world?.createZoneMesh?.(existing) || null;
          this.tacticalZones.push(existing);
        } else {
          existing.ttl = sz.ttl;
        }
      }
    }

    // Sync turrets
    if (Array.isArray(snap.tr)) {
      const incomingIds = new Set(snap.tr.map((t) => t.id));
      for (let i = this.turrets.length - 1; i >= 0; i--) {
        if (!incomingIds.has(this.turrets[i].id)) {
          this.world?.removeTurretMesh(this.turrets[i]);
          this.turrets.splice(i, 1);
        }
      }
      for (const st of snap.tr) {
        let existing = this.turrets.find((t) => t.id === st.id);
        if (!existing) {
          existing = {
            id: st.id,
            team: st.team,
            x: st.x,
            z: st.z,
            angle: st.ang,
            hp: st.hp,
            maxHp: st.maxHp,
            mesh: null
          };
          existing.mesh = this.world?.createTurretMesh?.(existing) || null;
          this.turrets.push(existing);
        } else {
          existing.angle = st.ang;
          existing.hp = st.hp;
        }
      }
    }
  }

  _handleNetWorldEvent(ev) {
    if (!ev || !ev.type) return;
    const viewer = this._getCameraViewer();

    switch (ev.type) {
      case 'shot': {
        const def = WEAPONS[ev.weaponId] || WEAPONS.pistol;
        const shooter = this.actors.find((a) => a.id === ev.actorId);
        const isLocalFPS = Boolean(shooter && shooter.isPlayer && this.cameraMode === 'fps');
        const visMuzzle = isLocalFPS
          ? this.world?.getFPSMuzzleWorldPos?.()
          : shooter
            ? this.world?.getActorMuzzleWorldPos?.(shooter)
            : null;
        const mx = visMuzzle ? visMuzzle.x : ev.mx;
        const my = visMuzzle ? visMuzzle.y : 1.22;
        const mz = visMuzzle ? visMuzzle.z : ev.mz;
        const shooterInPOV =
          this.cameraMode === 'fps' ||
          !shooter ||
          shooter.isPlayer ||
          (viewer && this._canObserverSeeTarget(viewer, shooter));
        if (!isLocalFPS && shooterInPOV) {
          this.world?.spawnMuzzleFlash(mx, mz, ev.ang || 0, def.id, my);
        }
        const distToViewer = viewer ? Math.hypot(ev.mx - viewer.x, ev.mz - viewer.z) : 0;
        const vol = Math.max(0.14, 1 - distToViewer / 36);
        this.sound?.playGunshot(def.id, vol);
        if (Array.isArray(ev.rays)) {
          for (const [ex, ez, hitType] of ev.rays) {
            if (shooterInPOV || (viewer && this._isPointInViewerPOV(viewer, ex, ez))) {
              this.world?.spawnTracer(mx, mz, ex, ez, def.tracerColor, def.id, my, 1.18);
              if (hitType === 1) {
                const ang = ev.ang || 0;
                this.world?.spawnBloodSplatter(ex, ez, 1.22, Math.cos(ang), Math.sin(ang), false);
              }
              else if (hitType === 2) this.world?.spawnHitSparks(ex, ez, 0x34d399, 0.9);
              else if (hitType === 3) this.world?.spawnHitSparks(ex, ez, 0x6ef7ff, 1.18);
            }
          }
        }
        break;
      }
      case 'killfeed': {
        this.hud?.pushKillFeed(ev);
        if (ev.killerId && this.player && ev.killerId === this.player.id) {
          this.hud?.showKillBanner?.({
            killCount: ev.roundKills || 1,
            totalEnemies: ev.totalEnemies || 4,
            isAce: Boolean(ev.isAce),
            isFirstBlood: Boolean(ev.isFirstBlood),
            isHeadshot: Boolean(ev.isHeadshot),
            victimName: ev.victimName,
            weaponName: String(ev.weaponName || 'FIREARM').replace(' ★HS', '')
          });
          this.sound?.playKillConfirm?.(ev.roundKills || 1, Boolean(ev.isAce));
        }
        break;
      }
      case 'explosion': {
        this.world?.spawnExplosion(ev.x, ev.z);
        this.sound?.playExplosion(0.75);
        break;
      }
      case 'spike_detonate': {
        this.bomb.planted = false;
        this.world?.setBombPlanted(false, 0, 0, 0);
        this._triggerSpikeDetonationFX(ev.x || this.bomb.x, ev.z || this.bomb.z);
        break;
      }
      case 'round_start': {
        this.world?.clearSpikeDetonations?.();
        this._spikeDetonation = null;
        this._detonateFlashAlpha = 0;
        this._updateDetonateOverlay(0);
        this.hud?.showBanner(`ROUND ${ev.roundNumber}`, 'ONLINE MULTIPLAYER • PRESS B FOR SHOP', 2400);
        break;
      }
      case 'round_end': {
        this.scoreCT = ev.scoreCT ?? this.scoreCT;
        this.scoreT = ev.scoreT ?? this.scoreT;
        this.sound?.playChime(ev.winnerTeam === this.playerTeam);
        const title = ev.winnerTeam === 'CT' ? 'VANGUARD WINS' : 'PHANTOM WINS';
        this.hud?.showBanner(title, ev.reason || '', 2600);
        break;
      }
      case 'match_end': {
        this.scoreCT = ev.scoreCT ?? this.scoreCT;
        this.scoreT = ev.scoreT ?? this.scoreT;
        this._finishMatch();
        break;
      }
      default:
        break;
    }
  }

  _updateClientMultiplayer(dt) {
    const p = this.player;
    const buyOpen = Boolean(this.hud?.isBuyMenuOpen());

    let moveX = 0;
    let moveZ = 0;
    let firing = false;
    const holdingInteract = !buyOpen && (this.keys.has('Digit4') || this.interactHeld);

    if (
      p &&
      p.alive &&
      !buyOpen &&
      (this.phase === 'BUY_PHASE' || this.phase === 'LIVE' || this.phase === 'BOMB_PLANTED')
    ) {
      let rawX = 0;
      let rawZ = 0;
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) rawZ -= 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) rawZ += 1;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) rawX -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) rawX += 1;
      if (Math.abs(this.touch.moveX) > 0.08 || Math.abs(this.touch.moveY) > 0.08) {
        rawX = this.touch.moveX;
        rawZ = this.touch.moveY;
      }

      if (this.cameraMode === 'fps' && (Math.abs(rawX) > 0.01 || Math.abs(rawZ) > 0.01)) {
        const forward = -rawZ;
        const strafe = rawX;
        const cosA = Math.cos(p.angle);
        const sinA = Math.sin(p.angle);
        moveX = forward * cosA - strafe * sinA;
        moveZ = forward * sinA + strafe * cosA;
      } else {
        moveX = rawX;
        moveZ = rawZ;
      }

      // Responsive local client prediction (with Sniper/Carbine ADS walk slowdown)
      const cWid = this._getActiveWeaponId(p);
      const cAdsMult =
        this.cameraMode === 'fps' && this.fps.ads
          ? cWid === 'sniper'
            ? 0.55
            : cWid === 'rifle'
              ? 0.78
              : 0.85
          : 1.0;
      if (Math.abs(moveX) > 0.01 || Math.abs(moveZ) > 0.01) {
        this._moveActor(p, moveX, moveZ, dt, cAdsMult);
      } else {
        p.vx = 0;
        p.vz = 0;
      }

      if (this.cameraMode === 'fps') {
        if (this.touch.active) {
          if (this.touch.aiming && (Math.abs(this.touch.aimX) > 0.08 || Math.abs(this.touch.aimY) > 0.08)) {
            const turnRate = (this.fps.ads ? 1.4 : 2.5) * dt;
            p.angle = normalizeAngle(p.angle + this.touch.aimX * turnRate);
            this.fps.pitch = Math.max(-0.68, Math.min(0.68, this.fps.pitch - this.touch.aimY * turnRate * 0.55));
          }
          if ((this.phase === 'LIVE' || this.phase === 'BOMB_PLANTED') && this.fps.touchFiring) {
            firing = true;
          }
        } else if ((this.phase === 'LIVE' || this.phase === 'BOMB_PLANTED') && this.mouse.down) {
          firing = true;
          if (this.fps.ads) this.fps.firedDuringAds = true;
        }
      } else {
        // Classic Top-Down pure manual aiming (no auto-aim)
        if (this.touch.active) {
          const aimMag = Math.hypot(this.touch.aimX, this.touch.aimY);
          if (this.touch.aiming && aimMag > 0.12) {
            p.angle = rotateTowards(p.angle, Math.atan2(this.touch.aimY, this.touch.aimX), 18.0 * dt);
            if (aimMag > 0.62) firing = true;
          } else if (Math.hypot(moveX, moveZ) > 0.15) {
            p.angle = rotateTowards(p.angle, Math.atan2(moveZ, moveX), 10.0 * dt);
          }
        } else {
          if (this.mouse.hasMoved && this.world?.screenToWorld) {
            const hit = this.world.screenToWorld(this.mouse.clientX, this.mouse.clientY);
            if (hit && Number.isFinite(hit.x) && Number.isFinite(hit.z)) {
              this.mouse.worldX = hit.x;
              this.mouse.worldZ = hit.z;
              const dx = hit.x - p.x;
              const dz = hit.z - p.z;
              if (dx * dx + dz * dz > 0.01) p.angle = Math.atan2(dz, dx);
            }
          }
          if (this.mouse.down && (this.phase === 'LIVE' || this.phase === 'BOMB_PLANTED')) {
            firing = true;
          }
        }
      }
    }

    // Smoothly reconcile local player & interpolate all remote actors toward host snapshot
    const lerpAlpha = 1 - Math.exp(-14 * dt);
    const localReconcileAlpha = 1 - Math.exp(-6 * dt);
    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (!a._hasNetPos) continue;

      if (a.isPlayer) {
        this._updateActorJumpPhysics(a, dt);
        const err = Math.hypot(a._netX - a.x, a._netZ - a.z);
        if (err > 0.35) {
          a.x += (a._netX - a.x) * localReconcileAlpha;
          a.z += (a._netZ - a.z) * localReconcileAlpha;
        }
      } else {
        const prevX = a.x;
        const prevZ = a.z;
        a.x += (a._netX - a.x) * lerpAlpha;
        a.y = (a.y || 0) + ((a._netY || 0) - (a.y || 0)) * lerpAlpha;
        a.z += (a._netZ - a.z) * lerpAlpha;
        a.vx = (a.x - prevX) / Math.max(0.008, dt);
        a.vz = (a.z - prevZ) / Math.max(0.008, dt);
        a.angle = rotateTowards(a.angle, a._netAngle, 22 * dt);
      }
    }

    // Send player input to Host at 20Hz (or immediately when firing toggles / jump / quick-scope release)
    this.net.inputAccum += dt;
    const sendJump = Boolean(this._pendingNetJump);
    const sendQsFire = Boolean(this._pendingNetQuickScopeFire);
    const effectiveFiring = firing || sendQsFire;
    const effectiveScoped = sendQsFire || Boolean(this.cameraMode === 'fps' && this.fps.ads);
    if (this.net.inputAccum >= 0.05 || effectiveFiring !== this.net.localFiring || sendJump || sendQsFire) {
      this.net.inputAccum = 0;
      this.net.localFiring = firing;
      this._pendingNetJump = false;
      this._pendingNetQuickScopeFire = false;
      this.mp?.sendPlayerInput({
        moveX: Number(moveX.toFixed(2)),
        moveZ: Number(moveZ.toFixed(2)),
        angle: Number((p?.angle || 0).toFixed(3)),
        firing: effectiveFiring,
        scoped: effectiveScoped,
        interactHeld: holdingInteract,
        jump: sendJump
      });
    }

    this._updateSoundPings(dt);
    this._updatePlayerActionPrompt();
    this._updateFlashOverlay(p?.alive ? p.blindTimer : 0);
    this._updateDamageOverlay(dt);
    this._updateSpikeDetonation(dt);
    if (this.hud?.isBuyMenuOpen() && !this._canPlayerBuy()) {
      this.hud.closeBuyMenu();
    }

    this._syncWorldVisuals(dt);
    this.world?.updateEffects(dt);
    this.world?.render();
    this._renderMinimap();
    this._pushHUDUpdate();
  }
}
