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
const GRENADE_RADIUS = 6.0;
const GRENADE_MAX_DMG = 85;
const MAX_GRENADES = 2;
const STARTING_CASH = 1250;
const MAX_CASH = 16000;
const VISION_FOV = (122 * Math.PI) / 180;
const VISION_RANGE = 32.0;

const BOT_CALLSIGNS = ['VIPER', 'GHOST', 'ROOK', 'KESTREL', 'BLITZ'];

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
  constructor({ canvas, minimapCanvas, hud, sound, adManager, world }) {
    this.canvas = canvas;
    this.minimapCanvas = minimapCanvas;
    this.minimapCtx = minimapCanvas ? minimapCanvas.getContext('2d') : null;
    this.hud = hud;
    this.sound = sound;
    this.adManager = adManager;
    this.world = world;

    this.mapData = extractMapData();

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
    this.autoBuyPreset = this.adManager?.profile?.autoBuyPreset || 'rifles';
    this.playerRole = this.adManager?.profile?.agentRole || 'duelist';
    this.autoAimEnabled = true;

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
      autoFire: true,
      active: Boolean('ontouchstart' in window || navigator.maxTouchPoints > 0)
    };
    this._lastTouchTs = 0;
    this.interactHeld = false;

    // Loop control
    this._rafId = null;
    this._lastTime = 0;
    this._running = false;

    this._bindEvents();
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

      if (e.code === 'Space' && this.phase !== 'MENU') {
        e.preventDefault();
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
      } else if (e.code === 'Space') {
        this.triggerPlayerSkill('space');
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
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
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
        this.crosshairEl.classList.toggle('hidden', !this.pointerLocked);
        if (this.pointerLocked) {
          this.crosshairEl.style.transform = `translate3d(${this.mouse.clientX}px, ${this.mouse.clientY}px, 0)`;
        }
      }
      if (!this.pointerLocked) {
        this.mouse.down = false;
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
      if (this.pointerLocked) {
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
        if (e.button !== 0) return;
        if (
          e.sourceCapabilities?.firesTouchEvents ||
          performance.now() - this._lastTouchTs < 900 ||
          this.hud?.touchEnabled
        ) {
          return;
        }
        this.sound?.unlock();
        if (!this.pointerLocked) {
          const clamped = clampCursorToCanvas(e.clientX, e.clientY);
          this.mouse.clientX = clamped.x;
          this.mouse.clientY = clamped.y;
        }
        this.mouse.hasMoved = true;
        this.touch.active = false;

        const inGameplay =
          this.phase === 'BUY_PHASE' ||
          this.phase === 'LIVE' ||
          this.phase === 'BOMB_PLANTED';
        if (inGameplay && !this.hud?.isBuyMenuOpen()) {
          this._requestCursorLock();
          this.mouse.down = true;
        }
      });

      this.canvas.addEventListener('contextmenu', (e) => {
        e.preventDefault();
      });
    }

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) {
        this.mouse.down = false;
      }
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouse.down = false;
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
    this._cleanupMatchEntities();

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
    this._startNextRound();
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
    this.autoAimEnabled = !this.autoAimEnabled;
    this.hud?.showBanner(
      this.autoAimEnabled ? 'AUTO-AIM ON' : 'AUTO-AIM OFF',
      this.autoAimEnabled ? 'LOCKS & FIRES ON ENEMIES IN GUN RANGE' : 'MANUAL MOUSE AIM MODE',
      1300
    );
    return this.autoAimEnabled;
  }

  triggerPlayerSkill(slot) {
    if (!this.player || !this.player.alive) return false;
    if (this.phase !== 'LIVE' && this.phase !== 'BOMB_PLANTED') return false;
    if (this.hud?.isBuyMenuOpen()) return false;
    return this._triggerSkill(this.player, slot);
  }

  _requestCursorLock() {
    if (!this.canvas || this.pointerLocked || this.touch.active || this.hud?.touchEnabled) return;
    if (typeof this.canvas.requestPointerLock === 'function') {
      try {
        const res = this.canvas.requestPointerLock();
        if (res && typeof res.catch === 'function') res.catch(() => {});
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
    this.phase = 'MENU';
    this.mouse.down = false;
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

    // 1. Primary weapon purchase (skip if we already hold the preferred weapon)
    if (primaryOrder.length > 0 && currentPrimary !== topTargetId) {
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
    if (preset.armor && p.armor < 100 && p.cash >= armorPrice) {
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

    if (def.slot === 'secondary') {
      p.weapons.secondary = {
        id: def.id,
        mag: def.magSize,
        reserve: def.reserveMax
      };
      this.switchSlot('secondary');
      this.sound?.playReload();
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

    this.world?.updateActorWeapon(p, def.id, p.skinColor);
    p._renderedWeaponId = def.id;
    this.sound?.playReload();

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

    if (item.id === 'armor') {
      if (p.armor >= 100) {
        return { ok: false, message: 'Armor already at 100%' };
      }
      if (p.cash < item.price) {
        return { ok: false, message: 'Not enough cash' };
      }
      p.cash -= item.price;
      p.armor = 100;
      this.sound?.playReload();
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
      this.sound?.playReload();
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
    this._tryReload(this.player);
  }

  triggerGrenade() {
    if (!this.player || !this.player.alive) return;
    if (this.phase !== 'LIVE' && this.phase !== 'BOMB_PLANTED') return;
    if (this.hud?.isBuyMenuOpen()) return;
    this._throwGrenade(this.player);
  }

  setInteractHeld(held) {
    this.interactHeld = Boolean(held);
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
    const wid = this._getActiveWeaponId(p);
    this.world?.updateActorWeapon(p, wid, p.skinColor);
    p._renderedWeaponId = wid;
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
    this._updateFlashOverlay(0);
  }

  _createMatchActors() {
    let callsignIdx = 0;

    const createTeam = (team) => {
      // Assign balanced Valorant team roles (player keeps chosen role; bots fill complementary roles)
      const otherRoles = ROLE_ORDER.filter((r) => r !== this.playerRole);
      const teamRoles =
        team === this.playerTeam
          ? [this.playerRole, otherRoles[0], otherRoles[1]]
          : [
              ROLE_ORDER[0],
              ROLE_ORDER[1],
              ROLE_ORDER[2 + (Math.random() < 0.5 ? 0 : 1)]
            ];

      for (let slotIndex = 0; slotIndex < 3; slotIndex++) {
        const isPlayer = team === this.playerTeam && slotIndex === 0;
        const agentRole = teamRoles[slotIndex % teamRoles.length];
        const roleDef = AGENT_ROLES[agentRole] || AGENT_ROLES.duelist;
        const name = isPlayer ? 'YOU' : BOT_CALLSIGNS[callsignIdx++ % BOT_CALLSIGNS.length];
        const skinColor = isPlayer
          ? this.activeSkinColor
          : team === 'CT'
            ? 0x2c3645
            : 0x3b3129;

        const actor = {
          id: `${team}_${slotIndex}`,
          name,
          team,
          slotIndex,
          isPlayer,
          agentRole,
          x: 0,
          z: 0,
          vx: 0,
          vz: 0,
          angle: team === 'CT' ? -Math.PI * 0.5 : Math.PI * 0.5,
          alive: true,
          hp: 100,
          maxHp: 100,
          armor: 0,
          cash: STARTING_CASH,
          kills: 0,
          deaths: 0,
          roundKills: 0,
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
    this.world?.setBombPlanted(false, 0, 0, 0);
    this.hud?.setActionPrompt(false, '', 0);
    this._updateFlashOverlay(0);

    // Reset all actors at spawns
    for (let i = 0; i < this.actors.length; i++) {
      const actor = this.actors[i];
      const spawns = actor.team === 'CT' ? this.mapData.ctSpawns : this.mapData.tSpawns;
      const sp = spawns[actor.slotIndex % spawns.length];

      const survivedLastRound = this.roundNumber > 1 && actor.alive;

      actor.x = sp.x;
      actor.z = sp.z;
      actor.vx = 0;
      actor.vz = 0;
      actor.angle = actor.team === 'CT' ? -Math.PI * 0.5 : Math.PI * 0.5;
      actor.alive = true;
      actor.hp = actor.maxHp;
      actor.fireCooldown = 0;
      actor.reloadTimer = 0;
      actor.reloading = false;
      actor.stepTimer = 0;
      actor.hasBomb = false;
      actor.roundKills = 0;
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

      // Reset bot AI & purchase round gear
      if (!actor.isPlayer) {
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
        if (!actor.isPlayer && actor.alive) {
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

    // Auto-close buy menu if buy window expired
    if (this.hud?.isBuyMenuOpen() && !this._canPlayerBuy()) {
      this.hud.closeBuyMenu();
    }

    // Sync weapon meshes, visibility, vision cone, camera
    this._syncWorldVisuals(dt);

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
        this.bomb.pulsePhase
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
    let moveX = 0;
    let moveZ = 0;

    if (!buyOpen) {
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveZ -= 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveZ += 1;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) moveX -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) moveX += 1;

      if (Math.abs(this.touch.moveX) > 0.08 || Math.abs(this.touch.moveY) > 0.08) {
        moveX = this.touch.moveX;
        moveZ = this.touch.moveY;
      }
    }

    // 2. Plant / Defuse Hold Check
    const holdingInteract = !buyOpen && (this.keys.has('KeyE') || this.interactHeld);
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

    // Apply movement
    if (Math.abs(moveX) > 0.01 || Math.abs(moveZ) > 0.01) {
      this._moveActor(p, moveX, moveZ, dt, 1.0);
    } else {
      p.vx = 0;
      p.vz = 0;
    }

    // 3. Aiming & Firing
    if (buyOpen) return;

    if (this.touch.active) {
      this._updateMobileAimAndFire(p, moveX, moveZ, dt);
    } else {
      // PC Mouse aim + Auto-Aim within equipped weapon's range circle
      let lockedTarget = null;
      if (
        this.autoAimEnabled &&
        (this.phase === 'LIVE' || this.phase === 'BOMB_PLANTED')
      ) {
        lockedTarget = this._findAutoAimTarget(p);
      }

      if (lockedTarget) {
        const targetAng = Math.atan2(lockedTarget.z - p.z, lockedTarget.x - p.x);
        p.angle = rotateTowards(p.angle, targetAng, 20.0 * dt);
        if (Math.abs(normalizeAngle(targetAng - p.angle)) <= 0.24) {
          this._tryFire(p);
        }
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
  }

  _findAutoAimTarget(p) {
    const def = this._getActiveWeaponDef(p);
    const maxRange = def?.range || 16.5;
    let bestTarget = null;
    let bestDist = Infinity;

    for (let i = 0; i < this.actors.length; i++) {
      const other = this.actors[i];
      if (!other.alive || other.team === p.team) continue;
      const dist = Math.hypot(other.x - p.x, other.z - p.z);
      if (dist > maxRange) continue;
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

    if (this.touch.autoFire || this.autoAimEnabled) {
      const bestTarget = this._findAutoAimTarget(p);

      if (bestTarget) {
        const targetAng = Math.atan2(bestTarget.z - p.z, bestTarget.x - p.x);
        p.angle = rotateTowards(p.angle, targetAng, 18.0 * dt);
        if (Math.abs(normalizeAngle(targetAng - p.angle)) <= 0.24) {
          this._tryFire(p);
        }
      }
    } else if (this.touch.aiming && aimMag > 0.62) {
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
      this.sound?.playReload();
    }
    return true;
  }

  _tryFire(actor) {
    if (!actor.alive) return false;
    if (this.phase !== 'LIVE' && this.phase !== 'BOMB_PLANTED') return false;
    if (actor.reloading || actor.fireCooldown > 0) return false;

    const w = this._getActiveWeapon(actor);
    const def = WEAPONS[w.id] || WEAPONS.pistol;

    if (w.mag <= 0) {
      this._tryReload(actor);
      return false;
    }

    w.mag -= 1;
    const fireRateMult =
      actor.stimTimer > 0 ? 0.72 : actor.dashBoostTimer > 0 ? 0.82 : 1.0;
    actor.fireCooldown = def.fireRate * fireRateMult;

    // Movement & blind accuracy penalty (Counter-Strike + Valorant tactical feel)
    const moveSpeed = Math.hypot(actor.vx, actor.vz);
    const moveFactor = Math.min(1, moveSpeed / BASE_MOVE_SPEED);
    const movePenalty = moveFactor * (def.id === 'sniper' ? 0.14 : 0.05);
    const blindPenalty = actor.blindTimer > 0 ? 0.35 : 0;
    const totalSpread = def.spread + movePenalty + blindPenalty;

    const cosA = Math.cos(actor.angle);
    const sinA = Math.sin(actor.angle);
    const barrel = def.barrelLength || 0.65;
    const muzzleX = actor.x + cosA * barrel;
    const muzzleZ = actor.z + sinA * barrel;

    // Audio attenuated by distance to viewer
    const viewer = this._getCameraViewer();
    const distToViewer = viewer
      ? Math.hypot(actor.x - viewer.x, actor.z - viewer.z)
      : 0;
    const vol = actor.isPlayer
      ? 0.42
      : Math.max(0.05, 0.36 * (1 - distToViewer / 46));
    this.sound?.playShot(def.soundType, vol);

    // Muzzle flash ONLY if shooter is on player team OR strictly inside viewer POV
    const shooterInPOV =
      actor.team === this.playerTeam ||
      this._isPointInViewerPOV(viewer, actor.x, actor.z);
    if (shooterInPOV) {
      this.world?.spawnMuzzleFlash(muzzleX, muzzleZ, actor.angle);
    }

    // Subtle recoil screen shake for player
    if (actor.isPlayer) {
      const shake =
        def.id === 'sniper'
          ? 0.28
          : def.id === 'shotgun'
            ? 0.22
            : def.id === 'rifle'
              ? 0.085
              : 0.045;
      this.world?.addScreenShake(shake);
    }

    // Loud gunshot sound ring (visible through fog of war!)
    this._emitSound(actor.x, actor.z, actor.team, 'shot', 7.5);

    let hitAnyEnemy = false;

    // Hitscan pellets
    for (let p = 0; p < def.pellets; p++) {
      const jitter = (Math.random() - 0.5) * 2 * totalSpread;
      const shotAngle = actor.angle + jitter;
      const dirX = Math.cos(shotAngle);
      const dirZ = Math.sin(shotAngle);

      const wallHit = raycastMap(actor.x, actor.z, dirX, dirZ, def.range);
      let bestDist = wallHit.dist;
      let hitEnemy = null;

      // Analytic ray-circle intersection against enemy actors & enemy turrets
      let hitTurret = null;
      for (let i = 0; i < this.actors.length; i++) {
        const enemy = this.actors[i];
        if (!enemy.alive || enemy.team === actor.team) continue;

        const ox = enemy.x - actor.x;
        const oz = enemy.z - actor.z;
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
        const ox = tur.x - actor.x;
        const oz = tur.z - actor.z;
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

      const endX = actor.x + dirX * bestDist;
      const endZ = actor.z + dirZ * bestDist;

      const impactInPOV =
        shooterInPOV || this._isPointInViewerPOV(viewer, endX, endZ);
      if (impactInPOV) {
        this.world?.spawnTracer(muzzleX, muzzleZ, endX, endZ, def.tracerColor);
      }

      if (hitEnemy) {
        hitAnyEnemy = true;
        this._applyDamage(
          hitEnemy,
          def.damage,
          actor,
          def.name,
          def.killReward,
          true
        );
        if (impactInPOV) {
          this.world?.spawnHitSparks(endX, endZ, 0xff4d4f);
        }
      } else if (hitTurret) {
        hitAnyEnemy = true;
        hitTurret.hp -= def.damage;
        if (impactInPOV) {
          this.world?.spawnHitSparks(endX, endZ, 0x34d399);
        }
      } else if (wallHit.hit && impactInPOV) {
        this.world?.spawnHitSparks(endX, endZ, 0xffd166);
      }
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
      const absorbed = Math.min(target.armor, rawDamage * 0.45);
      target.armor = Math.max(0, Math.round(target.armor - absorbed));
      hpDamage = Math.max(1, rawDamage - absorbed);
    }

    target.hp = Math.max(0, Math.round(target.hp - hpDamage));

    if (target.isPlayer) {
      this.world?.addScreenShake(0.18);
    }

    if (target.hp <= 0) {
      target.alive = false;
      target.deaths += 1;
      target.vx = 0;
      target.vz = 0;
      target.reloading = false;
      target.reloadTimer = 0;

      if (attacker && attacker.id !== target.id) {
        attacker.kills += 1;
        attacker.roundKills = (attacker.roundKills || 0) + 1;
        attacker.cash = Math.min(MAX_CASH, attacker.cash + killReward);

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
          if (attacker.isPlayer) {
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

      this.hud?.pushKillFeed({
        killerName: attacker ? attacker.name : 'CORE',
        killerTeam: attacker ? attacker.team : 'T',
        victimName: target.name,
        victimTeam: target.team,
        weaponName
      });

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
    this.sound?.playExplosion(0.75);
    this._emitSound(g.x, g.z, g.owner.team, 'explosion', 11.0);

    const viewer = this._getCameraViewer();
    if (viewer) {
      const d = Math.hypot(g.x - viewer.x, g.z - viewer.z);
      const shake = Math.max(0.12, 0.55 * (1 - d / 26));
      this.world?.addScreenShake(shake);
    }

    for (let i = 0; i < this.actors.length; i++) {
      const actor = this.actors[i];
      if (!actor.alive) continue;
      // Avoid frustrating teammate friendly-fire (self still takes reduced splash)
      if (actor.team === g.owner.team && actor.id !== g.owner.id) continue;

      const dist = Math.hypot(actor.x - g.x, actor.z - g.z);
      if (dist >= GRENADE_RADIUS) continue;
      if (!hasLineOfSight(g.x, g.z, actor.x, actor.z)) continue;

      const falloff = 1 - dist / GRENADE_RADIUS;
      let dmg = GRENADE_MAX_DMG * falloff;
      if (actor.id === g.owner.id) dmg *= 0.4;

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

  _getSkillAimPoint(actor, maxRange, targetX = null, targetZ = null) {
    if (typeof targetX === 'number' && typeof targetZ === 'number') {
      const dx = targetX - actor.x;
      const dz = targetZ - actor.z;
      const d = Math.hypot(dx, dz);
      const clamped = Math.min(maxRange, d);
      if (d < 0.1) return { x: actor.x, z: actor.z };
      return { x: actor.x + (dx / d) * clamped, z: actor.z + (dz / d) * clamped };
    }
    if (actor.isPlayer && !this.touch.active && this.mouse.hasMoved) {
      const dx = this.mouse.worldX - actor.x;
      const dz = this.mouse.worldZ - actor.z;
      const d = Math.hypot(dx, dz);
      const clamped = Math.min(maxRange, Math.max(2.0, d));
      if (d > 0.1) {
        return { x: actor.x + (dx / d) * clamped, z: actor.z + (dz / d) * clamped };
      }
    }
    const dist = Math.min(maxRange, 10.5);
    return {
      x: actor.x + Math.cos(actor.angle) * dist,
      z: actor.z + Math.sin(actor.angle) * dist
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
      // CONTROLLER Q: Dark Smoke Dome (blocks LOS & vision cone!)
      const pt = this._getSkillAimPoint(actor, 18.0, targetX, targetZ);
      const safe = resolveWorldCollision(pt.x, pt.z, 0.6);
      const zone = {
        id: `zone_${this.zoneSeq++}`,
        type: 'smoke',
        owner: actor,
        team: actor.team,
        x: safe.x,
        z: safe.z,
        radius: 4.5,
        duration: 11.5,
        ttl: 11.5,
        tickAccum: 0,
        mesh: null
      };
      this.world?.createZoneMesh(zone);
      this.tacticalZones.push(zone);
      this.sound?.playReload();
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
      // INITIATOR Q: Recon Sonar Dart (reveals enemies through walls & smoke!)
      const aim = this._getSkillAimPoint(actor, 20.0, targetX, targetZ);
      const dx = aim.x - actor.x;
      const dz = aim.z - actor.z;
      const d = Math.hypot(dx, dz) || 1;
      const hit = raycastMap(actor.x, actor.z, dx / d, dz / d, d);
      const rx = actor.x + (dx / d) * Math.max(0.8, hit.dist - 0.35);
      const rz = actor.z + (dz / d) * Math.max(0.8, hit.dist - 0.35);

      const zone = {
        id: `zone_${this.zoneSeq++}`,
        type: 'recon',
        owner: actor,
        team: actor.team,
        x: rx,
        z: rz,
        radius: 15.5,
        duration: 5.5,
        ttl: 5.5,
        tickAccum: 1.5, // Pulse immediately on landing!
        mesh: null
      };
      this.world?.createZoneMesh(zone);
      this.tacticalZones.push(zone);
      this.world?.spawnTracer(actor.x, actor.z, rx, rz, 0x22d3ee);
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
          ally.armor = Math.min(100, ally.armor + 30);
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
    this.world?.spawnExplosion(bx, bz);
    this.sound?.playExplosion(1.0);
    this.world?.addScreenShake(0.9);

    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (!a.alive) continue;
      if (Math.hypot(a.x - bx, a.z - bz) < 10.5) {
        this._applyDamage(a, 200, null, 'CORE BLAST', 0, false);
      }
    }

    this._endRound('T', 'TARGET DESTROYED');
  }

  _updatePlayerActionPrompt() {
    const p = this.player;
    if (!p || !p.alive || this.hud?.isBuyMenuOpen()) {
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
      this.hud?.setActionPrompt(true, 'HOLD [E] TO PLANT CORE', 0);
      return;
    }

    if (
      this.phase === 'BOMB_PLANTED' &&
      p.team === 'CT' &&
      this.bomb.planted &&
      Math.hypot(p.x - this.bomb.x, p.z - this.bomb.z) < DEFUSE_RANGE
    ) {
      this.hud?.setActionPrompt(true, 'HOLD [E] TO DISARM CORE', 0);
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

    const objectiveWin = reason === 'CORE DISARMED' || reason === 'TARGET DESTROYED';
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
      this.adManager.maybeShowInterstitial().catch(() => {});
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
   * Strict forward POV check: target MUST be within range, inside the viewer's
   * forward FOV cone (no 360-degree behind-the-back vision), and unblocked by walls/smokes.
   */
  _isPointInViewerPOV(viewer, x, z) {
    if (!viewer || !viewer.alive) return false;
    const dx = x - viewer.x;
    const dz = z - viewer.z;
    const dist = Math.hypot(dx, dz);
    if (dist > VISION_RANGE) return false;
    if (dist > 0.45) {
      const ang = Math.atan2(dz, dx);
      const diff = Math.abs(normalizeAngle(ang - viewer.angle));
      if (diff > VISION_FOV * 0.5) return false;
    }
    return hasLineOfSight(viewer.x, viewer.z, x, z, this.tacticalZones);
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

    // Update actor visibility & meshes
    // STRICT POV: Enemies (alive or dead) are ONLY visible in 3D when inside the active viewer's POV cone + LOS!
    // Teammates still call out spotted hostiles on the minimap radar without revealing 3D models through fog.
    for (let i = 0; i < this.actors.length; i++) {
      const actor = this.actors[i];
      let visible = false;

      if (actor.team === this.playerTeam) {
        visible = true;
      } else if (this.phase === 'ROUND_END' || this.phase === 'MATCH_END') {
        visible = true;
      } else {
        const reconRevealed = actor.alive && (actor.revealedTimer || 0) > 0;
        const inViewerPOV = this._isPointInViewerPOV(viewer, actor.x, actor.z);
        if (inViewerPOV || reconRevealed) {
          visible = true;
          if (actor.alive) {
            this.spottedEnemies.set(actor.id, 0.35);
          }
        } else if (actor.alive && this._isActorSpottedByAnyAlly(actor)) {
          // Radar-only teammate callout (3D model stays hidden outside your POV!)
          this.spottedEnemies.set(actor.id, 0.35);
        }
      }

      this.world?.syncActor(actor, visible, dt);
    }

    // Vision cone & Weapon Range Indicator for active viewer (player or spectated teammate)
    if (viewer && viewer.alive) {
      this.world?.updateVisionCone(
        viewer.x,
        viewer.z,
        viewer.angle,
        VISION_FOV,
        VISION_RANGE,
        this.tacticalZones
      );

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
    } else if (this.world?.visionConeGroup) {
      this.world.visionConeGroup.visible = false;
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

    this.hud.updateHUD({
      scoreCT: this.scoreCT,
      scoreT: this.scoreT,
      aliveCT,
      aliveT,
      timerText: formatTimer(timerVal),
      timeLeft: timerVal,
      phaseLabel,
      phaseText: phaseLabel,
      phase: phaseLabel,
      bombPlanted: this.bomb.planted,
      cash: p ? p.cash : 0,
      hp: p ? p.hp : 0,
      armor: p ? p.armor : 0,
      hasBomb: Boolean(p?.hasBomb),
      primaryName: primaryDef ? primaryDef.name : 'NONE',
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
      autoAimEnabled: this.autoAimEnabled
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
}
