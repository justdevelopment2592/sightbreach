/**
 * Offline-First Profile & Ad Monetization Manager.
 * - Saves coins, rank XP, unlocked skins locally (works 100% offline).
 * - Only exposes Rewarded / Interstitial ads when online (navigator.onLine).
 * - Ready to plug directly into `@capacitor-community/admob` when wrapped for Android/iOS.
 */

const STORAGE_KEY = 'sightbreach_profile_v1';
const LEGACY_STORAGE_KEY = 'strikeops3d_profile_v1';

const RANKS = [
  { name: 'RECRUIT I', xp: 0 },
  { name: 'OPERATOR II', xp: 200 },
  { name: 'VANGUARD III', xp: 500 },
  { name: 'TACTICIAN IV', xp: 1000 },
  { name: 'COMMANDER V', xp: 1800 },
  { name: 'APEX ELITE', xp: 3000 }
];

export class AdAndProfileManager {
  constructor() {
    this.profile = this._load();
    this.online = typeof navigator !== 'undefined' ? navigator.onLine : false;
    this.matchesSinceInterstitial = 0;
    this.listeners = new Set();

    window.addEventListener('online', () => {
      this.online = true;
      this._emit();
    });
    window.addEventListener('offline', () => {
      this.online = false;
      this._emit();
    });
  }

  _load() {
    const legacyPresetMap = {
      rifler: 'rifles',
      sniper: 'long_range',
      rusher: 'short_range',
      breacher: 'short_range',
      eco: 'off'
    };
    const validPresets = new Set(['pistol', 'off', 'long_range', 'short_range', 'rifles']);
    const validRoles = new Set(['duelist', 'controller', 'initiator', 'sentinel']);

    try {
      const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        let preset = parsed.autoBuyPreset || 'pistol';
        if (legacyPresetMap[preset]) preset = legacyPresetMap[preset];
        // One-time migration from legacy default Carbine ('rifles') -> default Pistol ('pistol')
        if (!parsed.defaultWeaponV2 && preset === 'rifles') {
          preset = 'pistol';
        }
        if (!validPresets.has(preset)) preset = 'pistol';
        const agentRole = validRoles.has(parsed.agentRole) ? parsed.agentRole : 'duelist';
        return {
          coins: 150,
          xp: 0,
          wins: 0,
          kills: 0,
          unlockedSkins: ['matte'],
          activeSkin: 'matte',
          ...parsed,
          defaultWeaponV2: true,
          autoBuyPreset: preset,
          agentRole,
          sniperReleaseFire: parsed.sniperReleaseFire !== false
        };
      }
    } catch {
      // Ignore storage failures
    }
    return {
      coins: 150,
      xp: 0,
      wins: 0,
      kills: 0,
      unlockedSkins: ['matte'],
      activeSkin: 'matte',
      defaultWeaponV2: true,
      autoBuyPreset: 'pistol',
      agentRole: 'duelist',
      sniperReleaseFire: true
    };
  }

  _save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.profile));
    } catch {
      // Ignore quota errors
    }
    this._emit();
  }

  onChange(cb) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  _emit() {
    for (const cb of this.listeners) cb(this.profile, this.online);
  }

  getRankName() {
    let rank = RANKS[0].name;
    for (const r of RANKS) {
      if (this.profile.xp >= r.xp) rank = r.name;
    }
    return rank;
  }

  addMatchReward({ won, kills }) {
    const coinsEarned = (won ? 120 : 60) + kills * 15;
    const xpEarned = (won ? 110 : 45) + kills * 12;
    this.profile.coins += coinsEarned;
    this.profile.xp += xpEarned;
    this.profile.kills += kills;
    if (won) this.profile.wins += 1;
    this._save();
    return { coinsEarned, xpEarned };
  }

  addCoins(amount) {
    this.profile.coins += amount;
    this._save();
  }

  setAutoBuyPreset(presetId) {
    this.profile.autoBuyPreset = presetId || 'off';
    this._save();
  }

  setAgentRole(roleId) {
    this.profile.agentRole = roleId || 'duelist';
    this._save();
  }

  setSniperReleaseFire(enabled) {
    this.profile.sniperReleaseFire = Boolean(enabled);
    this._save();
  }

  unlockOrEquipSkin(skin) {
    if (this.profile.unlockedSkins.includes(skin.id)) {
      this.profile.activeSkin = skin.id;
      this._save();
      return { ok: true, equipped: true };
    }
    if (this.profile.coins < skin.cost) {
      return { ok: false, reason: 'Not enough coins' };
    }
    this.profile.coins -= skin.cost;
    this.profile.unlockedSkins.push(skin.id);
    this.profile.activeSkin = skin.id;
    this._save();
    return { ok: true, unlocked: true };
  }

  /**
   * Rewarded Ad hook (only available when online).
   * In a Capacitor Android/iOS build, replace the fallback simulation with:
   *   const { AdMob } = await import('@capacitor-community/admob');
   *   await AdMob.prepareRewardVideoAd({ adId: 'ca-app-pub-...' });
   *   await AdMob.showRewardVideoAd();
   */
  async showRewardedAd() {
    if (!this.online) return false;

    // Native Capacitor AdMob bridge if present
    if (window.Capacitor?.Plugins?.AdMob) {
      try {
        await window.Capacitor.Plugins.AdMob.showRewardVideoAd();
        return true;
      } catch {
        return false;
      }
    }

    // Browser dev preview: brief 1.2s simulated ad completion
    await new Promise((resolve) => setTimeout(resolve, 1200));
    return true;
  }

  /**
   * Light Interstitial hook: only triggers when online, after every 2 finished matches.
   */
  async maybeShowInterstitial() {
    this.matchesSinceInterstitial += 1;
    if (!this.online || this.matchesSinceInterstitial < 2) return false;
    this.matchesSinceInterstitial = 0;

    if (window.Capacitor?.Plugins?.AdMob) {
      try {
        await window.Capacitor.Plugins.AdMob.showInterstitial();
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}
