import { WEAPONS, UTILITY_ITEMS, AUTO_BUY_PRESETS } from '../config/weapons.js';
import { AGENT_ROLES } from '../config/agents.js';

function formatTimer(seconds) {
  const clamped = Math.max(0, Math.ceil(Number(seconds) || 0));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export class HUDController {
  constructor() {
    this.hudEl = document.getElementById('hud');

    // Scoreboard
    this.scoreCTEl = document.getElementById('score-ct');
    this.scoreTEl = document.getElementById('score-t');
    this.aliveCTEl = document.getElementById('alive-ct');
    this.aliveTEl = document.getElementById('alive-t');
    this.timerEl = document.getElementById('round-timer');
    this.phaseEl = document.getElementById('round-phase');

    // Top-right quick actions & killfeed
    this.btnCamHud = document.getElementById('btn-cam-hud');
    this.btnSniperReleaseHud = document.getElementById('btn-sniper-release-hud');
    this.btnCtrlSniperRelease = document.getElementById('btn-ctrl-sniper-release');
    this.btnAutoAimHud = document.getElementById('btn-autoaim-hud');
    this.btnAutoBuyHud = document.getElementById('btn-autobuy-hud');
    this.btnBuyHud = document.getElementById('btn-buy-hud');
    this.btnTouchToggle = document.getElementById('btn-touch-toggle');
    this.killfeedEl = document.getElementById('killfeed');

    // Squad strategy radio buttons
    this.stratBtns = Array.from(document.querySelectorAll('#squad-strat-bar .strat-btn'));

    // Valorant Agent Ability Dock
    this.hudAgentBadgeEl = document.getElementById('hud-agent-badge');
    this.btnSkillQ = document.getElementById('btn-skill-q');
    this.btnSkillSpace = document.getElementById('btn-skill-space');
    this.skillQIconEl = document.getElementById('skill-q-icon');
    this.skillQNameEl = document.getElementById('skill-q-name');
    this.skillQPipsEl = document.getElementById('skill-q-pips');
    this.skillQCdEl = document.getElementById('skill-q-cd');
    this.skillSpaceIconEl = document.getElementById('skill-space-icon');
    this.skillSpaceNameEl = document.getElementById('skill-space-name');
    this.skillSpacePipsEl = document.getElementById('skill-space-pips');
    this.skillSpaceCdEl = document.getElementById('skill-space-cd');

    // Center banner & action prompt
    this.scoreboardEl = document.querySelector('.scoreboard');
    this.kdaOverlayEl = document.getElementById('kda-scoreboard');
    this.kdaScoreCTEl = document.getElementById('kda-score-ct');
    this.kdaScoreTEl = document.getElementById('kda-score-t');
    this.kdaRoundLabelEl = document.getElementById('kda-round-label');
    this.kdaRowsCTEl = document.getElementById('kda-rows-ct');
    this.kdaRowsTEl = document.getElementById('kda-rows-t');
    this._kdaOpen = false;
    this._kdaLastSnapshot = null;

    this.bannerEl = document.getElementById('center-banner');
    this.bannerTitleEl = document.getElementById('banner-title');
    this.bannerSubEl = document.getElementById('banner-sub');
    this.actionPromptEl = document.getElementById('action-prompt');
    this.actionPromptTextEl = document.getElementById('action-prompt-text');
    this.actionProgressBarEl = document.getElementById('action-progress-bar');
    this.allyDetonateEl = document.getElementById('ally-detonate-indicator');
    this.allyDetonateTitleEl = document.getElementById('ally-det-title');
    this.allyDetonatePctEl = document.getElementById('ally-det-pct');
    this.allyDetonateBarEl = document.getElementById('ally-det-bar');
    this.killBannerEl = document.getElementById('kill-banner');
    this.killBannerIconEl = document.getElementById('kb-icon');
    this.killBannerCountEl = document.getElementById('kb-count');
    this.killBannerTitleEl = document.getElementById('kb-title');
    this.killBannerSubEl = document.getElementById('kb-sub');
    this.killBannerPipsEl = document.getElementById('kb-pips');
    this.killBannerTimer = null;

    // Vitals & cash
    this.cashEl = document.getElementById('hud-cash');
    this.bombBadgeEl = document.getElementById('hud-bomb-badge');
    this.hpBarEl = document.getElementById('hp-bar');
    this.hpNumEl = document.getElementById('hud-hp');
    this.armorBarEl = document.getElementById('armor-bar');
    this.armorNumEl = document.getElementById('hud-armor');

    // Weapons & ammo
    this.slotBtns = Array.from(document.querySelectorAll('.slot-btn'));
    this.slotPrimaryEl = document.getElementById('slot-primary');
    this.slotSecondaryEl = document.getElementById('slot-secondary');
    this.slotGrenadeEl = document.getElementById('slot-grenade');
    this.weaponNameEl = document.getElementById('hud-weapon-name');
    this.ammoMagEl = document.getElementById('hud-ammo-mag');
    this.ammoReserveEl = document.getElementById('hud-ammo-reserve');

    // Touch controls
    this.touchControlsEl = document.getElementById('touch-controls');
    this.fpsLookPadEl = document.getElementById('fps-look-pad');
    this.touchFireBtn = document.getElementById('touch-fire');
    this.touchAdsBtn = document.getElementById('touch-ads');
    this.stickMoveEl = document.getElementById('stick-move');
    this.knobMoveEl = document.getElementById('knob-move');
    this.stickAimEl = document.getElementById('stick-aim');
    this.knobAimEl = document.getElementById('knob-aim');
    this.touchAutoFireBtn = document.getElementById('touch-autofire');
    this.touchSwapBtn = document.getElementById('touch-swap');
    this.touchSwapSubEl = document.getElementById('touch-swap-sub');
    this.touchJumpBtn = document.getElementById('touch-jump');
    this.touchReloadBtn = document.getElementById('touch-reload');
    this.touchGrenadeBtn = document.getElementById('touch-grenade');
    this.touchGrenadeSubEl = document.getElementById('touch-grenade-sub');
    this.touchInteractBtn = document.getElementById('touch-interact');
    this.touchInteractSubEl = document.getElementById('touch-interact-sub');

    // Buy modal
    this.buyOverlayEl = document.getElementById('buy-overlay');
    this.buyPresetBarEl = document.getElementById('buy-preset-bar');
    this.buyGridEl = document.getElementById('buy-grid');
    this.buyCashEl = document.getElementById('buy-cash');
    this.buyStatusNoteEl = document.getElementById('buy-status-note');
    this.btnCloseBuy = document.getElementById('btn-close-buy');

    // Match summary modal
    this.matchEndOverlayEl = document.getElementById('match-end-overlay');
    this.summaryResultEl = document.getElementById('summary-result');
    this.summaryScoreEl = document.getElementById('summary-score');
    this.sumKillsEl = document.getElementById('sum-kills');
    this.sumDeathsEl = document.getElementById('sum-deaths');
    this.sumCoinsEl = document.getElementById('sum-coins');
    this.summaryAdRowEl = document.getElementById('summary-ad-row');
    this.btnDoubleCoins = document.getElementById('btn-double-coins');
    this.btnRematch = document.getElementById('btn-rematch');
    this.btnReturnMenu = document.getElementById('btn-return-menu');

    // Internal state
    this.engine = null;
    this.touchBound = false;
    this.touchEnabled = false;
    this._stickResetters = [];
    this.bannerTimer = null;
    this.lastAliveCT = -1;
    this.lastAliveT = -1;

    this.touchState = {
      moveX: 0,
      moveY: 0,
      aimX: 0,
      aimY: 0,
      aiming: false,
      autoFire: false
    };

    // Pre-create alive indicator dots per team (4v4 = 8 total players)
    this.teamSize = 4;
    this.ctDots = this._initAliveDots(this.aliveCTEl, 4);
    this.tDots = this._initAliveDots(this.aliveTEl, 4);

    // Close buy menu handlers
    this.btnCloseBuy?.addEventListener('click', () => this.closeBuyMenu());
    this.buyOverlayEl?.addEventListener('click', (e) => {
      if (e.target === this.buyOverlayEl) this.closeBuyMenu();
    });
  }

  setTeamSize(size = 3) {
    const clamped = Math.max(1, Math.min(5, Number(size) || 3));
    if (clamped === this.teamSize && this.ctDots.length === clamped) return;
    this.teamSize = clamped;
    this.lastAliveCT = -1;
    this.lastAliveT = -1;
    this.ctDots = this._initAliveDots(this.aliveCTEl, clamped);
    this.tDots = this._initAliveDots(this.aliveTEl, clamped);
  }

  _initAliveDots(container, count) {
    if (!container) return [];
    container.innerHTML = '';
    const dots = [];
    for (let i = 0; i < count; i++) {
      const dot = document.createElement('span');
      dot.className = 'alive-dot alive';
      container.appendChild(dot);
      dots.push(dot);
    }
    return dots;
  }

  _renderAliveDots(dots, aliveCount) {
    const count = Math.max(0, Math.min(dots.length, Number(aliveCount) || 0));
    for (let i = 0; i < dots.length; i++) {
      dots[i].classList.toggle('alive', i < count);
    }
  }

  showHUD(visible) {
    if (!this.hudEl) return;
    this.hudEl.classList.toggle('hidden', !visible);
    if (!visible) {
      this.resetTouchControls();
      this.closeBuyMenu();
      this.setActionPrompt(false);
      if (this.bannerTimer) {
        clearTimeout(this.bannerTimer);
        this.bannerTimer = null;
      }
      this.bannerEl?.classList.add('hidden');
      if (this.killfeedEl) this.killfeedEl.innerHTML = '';
    }
  }

  updateHUD(snapshot = {}) {
    // Scoreboard
    if (this.scoreCTEl && snapshot.scoreCT !== undefined) {
      this.scoreCTEl.textContent = String(snapshot.scoreCT);
    }
    if (this.scoreTEl && snapshot.scoreT !== undefined) {
      this.scoreTEl.textContent = String(snapshot.scoreT);
    }

    if (snapshot.aliveCT !== undefined && snapshot.aliveCT !== this.lastAliveCT) {
      this.lastAliveCT = snapshot.aliveCT;
      this._renderAliveDots(this.ctDots, snapshot.aliveCT);
    }
    if (snapshot.aliveT !== undefined && snapshot.aliveT !== this.lastAliveT) {
      this.lastAliveT = snapshot.aliveT;
      this._renderAliveDots(this.tDots, snapshot.aliveT);
    }

    // Timer & Phase
    const rawTime = snapshot.timeLeft ?? snapshot.roundTime ?? snapshot.timer;
    if (this.timerEl) {
      if (typeof snapshot.timerText === 'string') {
        this.timerEl.textContent = snapshot.timerText;
      } else if (typeof rawTime === 'string') {
        this.timerEl.textContent = rawTime;
      } else if (typeof rawTime === 'number') {
        this.timerEl.textContent = formatTimer(rawTime);
      }
      const isUrgent =
        Boolean(snapshot.bombPlanted) ||
        (typeof rawTime === 'number' && rawTime <= 10 && rawTime > 0);
      this.timerEl.classList.toggle('urgent', isUrgent);
    }

    if (this.phaseEl) {
      const phaseLabel = String(snapshot.phaseText ?? snapshot.phase ?? 'LIVE').toUpperCase();
      this.phaseEl.textContent = phaseLabel;
      const isPlanted = Boolean(snapshot.bombPlanted) || phaseLabel.includes('PLANT');
      const isBuy = phaseLabel.includes('BUY') || phaseLabel.includes('FREEZE');
      this.phaseEl.classList.toggle('planted', isPlanted);
      this.phaseEl.classList.toggle('buy', !isPlanted && isBuy);
    }

    // Buy & Auto-Buy chip highlights
    if (this.btnBuyHud && snapshot.canBuy !== undefined) {
      this.btnBuyHud.classList.toggle('available', Boolean(snapshot.canBuy));
    }
    if (this.btnAutoBuyHud) {
      const preset = AUTO_BUY_PRESETS.find((p) => p.id === snapshot.autoBuyPreset);
      const label = preset && preset.id !== 'off' ? `AUTO:${preset.shortLabel}` : 'AUTO:OFF';
      this.btnAutoBuyHud.textContent = label;
      this.btnAutoBuyHud.classList.toggle(
        'available',
        Boolean(snapshot.canBuy) && Boolean(preset && preset.id !== 'off')
      );
    }

    // Active Squad Strategy highlight
    if (snapshot.allyStrategy && this.stratBtns.length > 0) {
      for (const btn of this.stratBtns) {
        btn.classList.toggle('active', btn.dataset.strat === snapshot.allyStrategy);
      }
    }

    // Auto-Aim & Camera Mode chip states
    if (this.btnCamHud && snapshot.cameraMode) {
      const isFps = snapshot.cameraMode === 'fps';
      this.btnCamHud.textContent = isFps ? 'CAM:FPS' : 'CAM:TOP';
      this.btnCamHud.classList.toggle('active', isFps);
    }
    if (snapshot.sniperReleaseFire !== undefined) {
      this._syncSniperReleaseBtns(Boolean(snapshot.sniperReleaseFire));
    }
    if (this.touchAdsBtn && snapshot.fpsAds !== undefined) {
      const adsOn = Boolean(snapshot.fpsAds);
      this.touchAdsBtn.classList.toggle('active', adsOn);
      this.touchAdsBtn.textContent = adsOn ? '✕ ADS' : 'ADS';
    }
    if (this.btnAutoAimHud && snapshot.autoAimEnabled !== undefined) {
      const on = Boolean(snapshot.autoAimEnabled);
      this.btnAutoAimHud.textContent = on ? 'AIM:AUTO' : 'AIM:MAN';
      this.btnAutoAimHud.classList.toggle('active', on);
    }

    // Valorant Agent Ability Dock update
    if (snapshot.agentRole && snapshot.skills) {
      const roleDef = AGENT_ROLES[snapshot.agentRole] || AGENT_ROLES.duelist;
      if (this.hudAgentBadgeEl) {
        this.hudAgentBadgeEl.textContent = `${roleDef.codename} • ${roleDef.role}`;
        this.hudAgentBadgeEl.style.color = roleDef.colorCss;
        this.hudAgentBadgeEl.style.borderColor = roleDef.colorCss;
      }

      const updateSlot = (btnEl, iconEl, nameEl, pipsEl, cdEl, skillDef, skillState, isBuffActive) => {
        if (!btnEl || !skillDef || !skillState) return;
        if (iconEl) {
          const wantSrc = `./assets/pixel/skill-${skillDef.id}.png`;
          if (iconEl.dataset.skillId !== skillDef.id) {
            iconEl.dataset.skillId = skillDef.id;
            iconEl.src = wantSrc;
          }
        }
        if (nameEl) nameEl.textContent = skillDef.short;
        if (pipsEl) {
          let html = '';
          for (let i = 0; i < skillState.maxCharges; i++) {
            html += `<i class="pip${i < skillState.charges ? ' filled' : ''}" style="${i < skillState.charges ? `background:${roleDef.colorCss}` : ''}"></i>`;
          }
          pipsEl.innerHTML = html;
        }
        const onCd = skillState.cooldown > 0.05;
        const empty = skillState.charges <= 0;
        if (cdEl) {
          cdEl.textContent = onCd ? `${Math.ceil(skillState.cooldown)}s` : '';
          cdEl.classList.toggle('hidden', !onCd);
        }
        btnEl.classList.toggle('depleted', empty || onCd);
        btnEl.classList.toggle('buff-active', Boolean(isBuffActive));
        btnEl.style.setProperty('--role-accent', roleDef.colorCss);
      };

      updateSlot(
        this.btnSkillQ,
        this.skillQIconEl,
        this.skillQNameEl,
        this.skillQPipsEl,
        this.skillQCdEl,
        roleDef.skills.q,
        snapshot.skills.q,
        false
      );
      updateSlot(
        this.btnSkillSpace,
        this.skillSpaceIconEl,
        this.skillSpaceNameEl,
        this.skillSpacePipsEl,
        this.skillSpaceCdEl,
        roleDef.skills.space,
        snapshot.skills.space,
        snapshot.stimActive
      );
    }

    // Cash & Bomb carrier badge
    if (this.cashEl && snapshot.cash !== undefined) {
      this.cashEl.textContent = `$${Math.max(0, Math.floor(snapshot.cash))}`;
    }
    if (this.bombBadgeEl) {
      const hasBomb = Boolean(snapshot.hasBomb ?? snapshot.carryingBomb);
      this.bombBadgeEl.classList.toggle('hidden', !hasBomb);
    }

    // HP & Armor
    if (snapshot.hp !== undefined) {
      const hp = Math.max(0, Math.min(100, Math.round(snapshot.hp)));
      if (this.hpNumEl) this.hpNumEl.textContent = String(hp);
      if (this.hpBarEl) {
        this.hpBarEl.style.width = `${hp}%`;
        this.hpBarEl.classList.toggle('low', hp <= 30);
      }
    }

    if (snapshot.armor !== undefined) {
      const armor = Math.max(0, Math.min(150, Math.round(snapshot.armor)));
      if (this.armorNumEl) this.armorNumEl.textContent = String(armor);
      if (this.armorBarEl) {
        this.armorBarEl.style.width = `${Math.round((armor / 150) * 100)}%`;
      }
    }

    // Weapon slots
    const primaryWeapon = snapshot.primaryId ? WEAPONS[snapshot.primaryId] : null;
    const secondaryWeapon = snapshot.secondaryId ? WEAPONS[snapshot.secondaryId] : WEAPONS.pistol;

    if (this.slotPrimaryEl) {
      this.slotPrimaryEl.textContent = snapshot.primaryName ?? primaryWeapon?.name ?? 'NONE';
    }
    if (this.slotSecondaryEl) {
      this.slotSecondaryEl.textContent = snapshot.secondaryName ?? secondaryWeapon?.name ?? 'K-9 SILENCED';
    }
    if (this.slotGrenadeEl && snapshot.grenadeCount !== undefined) {
      this.slotGrenadeEl.textContent = `FRAG x${Math.max(0, snapshot.grenadeCount)}`;
    }

    const activeSlot = snapshot.activeSlot;
    if (activeSlot) {
      for (const btn of this.slotBtns) {
        btn.classList.toggle('active', btn.dataset.slot === activeSlot);
      }
    }

    // Active weapon name & ammo readout
    if (this.weaponNameEl) {
      const isReloading = Boolean(snapshot.reloading);
      const fallbackName =
        activeSlot === 'grenade'
          ? 'HE FRAG'
          : activeSlot === 'primary'
            ? primaryWeapon?.name || 'NONE'
            : secondaryWeapon?.name || 'K-9 SILENCED';
      this.weaponNameEl.textContent = isReloading
        ? 'RELOADING...'
        : String(snapshot.weaponName ?? fallbackName);
      this.weaponNameEl.classList.toggle('reloading', isReloading);
    }

    const mag = snapshot.ammoMag ?? snapshot.mag ?? snapshot.ammo;
    const reserve = snapshot.ammoReserve ?? snapshot.reserve;
    if (this.ammoMagEl && mag !== undefined) {
      this.ammoMagEl.textContent = String(mag);
      const isLow = typeof mag === 'number' && mag <= 3 && activeSlot !== 'grenade';
      this.ammoMagEl.classList.toggle('low', isLow);
    }
    if (this.ammoReserveEl && reserve !== undefined) {
      this.ammoReserveEl.textContent = String(reserve);
    }

    // Live Mobile Touch Action Controls: Change Weapon (GUN), Grenade (FRAG), & SPIKE
    const hasPrimary = Boolean(
      snapshot.primaryId || (snapshot.primaryName && snapshot.primaryName !== 'NONE')
    );
    if (this.touchSwapBtn) {
      this.touchSwapBtn.classList.toggle('has-item', hasPrimary);
      this.touchSwapBtn.classList.toggle('disabled-dim', !hasPrimary);
      if (this.touchSwapSubEl) {
        if (!hasPrimary) {
          this.touchSwapSubEl.textContent = 'PISTOL';
        } else if (activeSlot === 'primary') {
          this.touchSwapSubEl.textContent = 'PISTOL';
        } else {
          const shortMap = {
            rifle: 'CARBINE',
            sniper: 'SNIPER',
            shotgun: 'SHOTGUN',
            smg: 'SMG'
          };
          this.touchSwapSubEl.textContent =
            shortMap[snapshot.primaryId] || String(snapshot.primaryName || 'PRIMARY').split(' ')[0];
        }
      }
    }

    const nadeCount = Math.max(0, Number(snapshot.grenadeCount || 0));
    if (this.touchGrenadeBtn) {
      this.touchGrenadeBtn.classList.toggle('has-item', nadeCount > 0);
      this.touchGrenadeBtn.classList.toggle('disabled-dim', nadeCount === 0);
      if (this.touchGrenadeSubEl) {
        this.touchGrenadeSubEl.textContent = `x${nadeCount}`;
      }
    }

    if (this.touchInteractBtn) {
      const canPlant = Boolean(snapshot.canPlantSpike);
      const canDisarm = Boolean(snapshot.canDisarmSpike);
      const spikeReady = canPlant || canDisarm;
      this.touchInteractBtn.classList.toggle('ready-pulse', spikeReady);
      this.touchInteractBtn.classList.toggle('disabled-dim', !spikeReady && !snapshot.hasBomb && !snapshot.bombPlanted);
      if (this.touchInteractSubEl) {
        this.touchInteractSubEl.textContent = canPlant
          ? 'PLANT'
          : canDisarm
            ? 'DISARM'
            : snapshot.hasBomb
              ? 'SITE'
              : 'HOLD';
      }
    }

    this._kdaLastSnapshot = snapshot;
    if (this._kdaOpen) {
      this._renderKDAScoreboard(snapshot);
    }
  }

  setScoreboardVisible(visible, interactive = false) {
    this._kdaOpen = Boolean(visible);
    if (!this.kdaOverlayEl) return;
    this.kdaOverlayEl.classList.toggle('hidden', !this._kdaOpen);
    this.kdaOverlayEl.classList.toggle('interactive', this._kdaOpen && Boolean(interactive));
    if (this._kdaOpen && this._kdaLastSnapshot) {
      this._renderKDAScoreboard(this._kdaLastSnapshot);
    }
  }

  toggleScoreboard() {
    this.setScoreboardVisible(!this._kdaOpen, !this._kdaOpen);
  }

  _renderKDAScoreboard(snapshot) {
    if (!snapshot || !this.kdaRowsCTEl || !this.kdaRowsTEl) return;
    if (this.kdaScoreCTEl) this.kdaScoreCTEl.textContent = String(snapshot.scoreCT ?? 0);
    if (this.kdaScoreTEl) this.kdaScoreTEl.textContent = String(snapshot.scoreT ?? 0);
    if (this.kdaRoundLabelEl) {
      const rn = snapshot.roundNumber || 1;
      const phase = snapshot.phaseLabel || 'LIVE';
      this.kdaRoundLabelEl.textContent = `FROSTVALE // ROUND ${rn} • ${phase}`;
    }

    const players = Array.isArray(snapshot.scoreboardPlayers) ? snapshot.scoreboardPlayers : [];
    const playerTeam = snapshot.playerTeam || 'CT';
    const sortPlayers = (list) =>
      list.slice().sort((a, b) => {
        if (b.kills !== a.kills) return b.kills - a.kills;
        if (b.assists !== a.assists) return b.assists - a.assists;
        return a.deaths - b.deaths;
      });

    const buildRows = (list) =>
      sortPlayers(list)
        .map((pl) => {
          const roleDef = AGENT_ROLES[pl.agentRole] || AGENT_ROLES.duelist;
          const isAlly = pl.team === playerTeam;
          const rowCls = `kda-row${pl.isPlayer ? ' is-self' : ''}${pl.alive ? '' : ' is-dead'}`;
          const youBadge = pl.isPlayer ? '<span class="kda-badge you">YOU</span>' : '';
          const deadBadge = !pl.alive ? '<span class="kda-badge dead">DEAD</span>' : '';
          const roleBadge = `<span class="kda-badge role">${roleDef.codename}</span>`;
          const creditsText = isAlly ? `$${Number(pl.cash || 0).toLocaleString()}` : '—';
          const wepText = pl.alive ? pl.weaponName || 'K-9 SILENCED' : 'ELIMINATED';
          return `
            <div class="${rowCls}">
              <div class="kda-op-cell">
                <span class="kda-role-dot" style="background:${roleDef.colorCss}"></span>
                <span class="kda-op-name">${pl.name || 'OPERATOR'}</span>
                ${youBadge}${roleBadge}${deadBadge}
              </div>
              <div class="kda-wep-cell">${wepText}</div>
              <div class="kda-num-cell kills">${pl.kills}</div>
              <div class="kda-num-cell deaths">${pl.deaths}</div>
              <div class="kda-num-cell assists">${pl.assists}</div>
              <div class="kda-cash-cell">${creditsText}</div>
            </div>
          `;
        })
        .join('');

    this.kdaRowsCTEl.innerHTML = buildRows(players.filter((pl) => pl.team === 'CT'));
    this.kdaRowsTEl.innerHTML = buildRows(players.filter((pl) => pl.team === 'T'));
  }

  showBanner(title, sub = '', durationMs = 2400) {
    if (!this.bannerEl) return;
    if (this.bannerTimer) {
      clearTimeout(this.bannerTimer);
      this.bannerTimer = null;
    }

    if (this.bannerTitleEl) this.bannerTitleEl.textContent = title || '';
    if (this.bannerSubEl) this.bannerSubEl.textContent = sub || '';

    // Restart pop animation cleanly
    this.bannerEl.classList.remove('hidden');
    this.bannerEl.style.animation = 'none';
    // Force reflow
    void this.bannerEl.offsetWidth;
    this.bannerEl.style.animation = '';

    if (durationMs > 0) {
      this.bannerTimer = setTimeout(() => {
        this.bannerEl?.classList.add('hidden');
        this.bannerTimer = null;
      }, durationMs);
    }
  }

  showKillBanner({
    killCount = 1,
    totalEnemies = 4,
    isAce = false,
    isFirstBlood = false,
    isHeadshot = false,
    victimName = '',
    weaponName = ''
  } = {}) {
    if (!this.killBannerEl) return;
    const count = Math.max(1, Number(killCount) || 1);
    const total = Math.max(count, Number(totalEnemies) || 4);

    let title = 'ELIMINATION';
    let icon = '✦';
    let tierClass = 'tier-1';
    let durationMs = 2100;

    if (isAce) {
      title = 'ACE!';
      icon = '♛';
      tierClass = 'tier-ace';
      durationMs = 4200;
    } else if (count >= 4) {
      title = 'QUADRA KILL';
      icon = '⚡';
      tierClass = 'tier-4';
      durationMs = 2700;
    } else if (count === 3) {
      title = 'TRIPLE KILL';
      icon = '★';
      tierClass = 'tier-3';
      durationMs = 2500;
    } else if (count === 2) {
      title = 'DOUBLE KILL';
      icon = '✦';
      tierClass = 'tier-2';
      durationMs = 2300;
    } else if (isFirstBlood) {
      title = 'FIRST BLOOD';
      icon = '◆';
      tierClass = 'tier-1';
      durationMs = 2300;
    }

    const hsTag = isHeadshot ? ' • ★ HEADSHOT' : '';
    const sub = isAce
      ? `ALL ${total} HOSTILES ELIMINATED • TEAM WIPE${hsTag}`
      : `${victimName || 'HOSTILE'} • ${weaponName || 'FIREARM'}${hsTag}`;

    this.killBannerEl.classList.remove('hidden', 'tier-1', 'tier-2', 'tier-3', 'tier-4', 'tier-ace');
    void this.killBannerEl.offsetWidth; // restart crisp pop animation on rapid multi-kills
    this.killBannerEl.classList.add(tierClass);

    if (this.killBannerIconEl) this.killBannerIconEl.textContent = icon;
    if (this.killBannerCountEl) this.killBannerCountEl.textContent = isAce ? 'ACE' : `${count}K`;
    if (this.killBannerTitleEl) this.killBannerTitleEl.textContent = title;
    if (this.killBannerSubEl) this.killBannerSubEl.textContent = sub;
    if (this.killBannerPipsEl) {
      this.killBannerPipsEl.innerHTML = '';
      for (let i = 0; i < total; i++) {
        const pip = document.createElement('span');
        pip.className = i < count ? 'kb-pip filled' : 'kb-pip';
        this.killBannerPipsEl.appendChild(pip);
      }
    }

    if (this.killBannerTimer) clearTimeout(this.killBannerTimer);
    this.killBannerTimer = setTimeout(() => {
      this.killBannerEl?.classList.add('hidden');
      this.killBannerTimer = null;
    }, durationMs);
  }

  hideKillBanner() {
    if (this.killBannerTimer) {
      clearTimeout(this.killBannerTimer);
      this.killBannerTimer = null;
    }
    this.killBannerEl?.classList.add('hidden');
  }

  setAllyCoreAction({ visible = false, mode = 'plant', actorName = 'ALLY', siteId = '', progress01 = 0 } = {}) {
    if (!this.allyDetonateEl) return;
    this.allyDetonateEl.classList.toggle('hidden', !visible);
    if (!visible) return;

    const isDefuse = mode === 'defuse';
    this.allyDetonateEl.classList.toggle('mode-defuse', isDefuse);
    const pct = Math.round(Math.max(0, Math.min(1, Number(progress01) || 0)) * 100);
    const siteTag = siteId ? ` • SITE ${siteId}` : '';
    const actionWord = isDefuse ? 'DISARMING CORE' : 'DETONATING CORE';
    if (this.allyDetonateTitleEl) {
      this.allyDetonateTitleEl.textContent = `${actorName} ${actionWord}${siteTag}`;
    }
    if (this.allyDetonatePctEl) {
      this.allyDetonatePctEl.textContent = `${pct}%`;
    }
    if (this.allyDetonateBarEl) {
      this.allyDetonateBarEl.style.width = `${pct}%`;
    }
  }

  setActionPrompt(visible, text = '', progress01 = 0) {
    if (!this.actionPromptEl) return;
    this.actionPromptEl.classList.toggle('hidden', !visible);
    if (!visible) return;

    if (this.actionPromptTextEl && text) {
      this.actionPromptTextEl.textContent = text;
    }
    if (this.actionProgressBarEl) {
      const pct = Math.max(0, Math.min(1, Number(progress01) || 0)) * 100;
      this.actionProgressBarEl.style.width = `${pct}%`;
    }
  }

  pushKillFeed({ killerName, killerTeam, victimName, victimTeam, weaponName }) {
    if (!this.killfeedEl) return;

    const entry = document.createElement('div');
    const killerClass = killerTeam === 'CT' ? 'ct' : 't';
    const victimClass = victimTeam === 'CT' ? 'ct' : 't';
    entry.className = `kill-entry ${killerClass}-kill`;

    const killerSpan = document.createElement('span');
    killerSpan.className = `kf-name ${killerClass}`;
    killerSpan.textContent = killerName || 'OPERATOR';

    const weaponSpan = document.createElement('span');
    weaponSpan.className = 'kf-weapon';
    weaponSpan.textContent = `[${weaponName || 'FIREARM'}]`;

    const victimSpan = document.createElement('span');
    victimSpan.className = `kf-name ${victimClass}`;
    victimSpan.textContent = victimName || 'HOSTILE';

    entry.append(killerSpan, weaponSpan, victimSpan);
    this.killfeedEl.appendChild(entry);

    // Keep max 5 entries visible
    while (this.killfeedEl.children.length > 5) {
      this.killfeedEl.firstElementChild?.remove();
    }

    setTimeout(() => {
      entry.classList.add('fading');
      setTimeout(() => entry.remove(), 340);
    }, 5000);
  }

  isBuyMenuOpen() {
    return Boolean(this.buyOverlayEl && !this.buyOverlayEl.classList.contains('hidden'));
  }

  closeBuyMenu() {
    this.buyOverlayEl?.classList.add('hidden');
  }

  openBuyMenu(playerState, onBuyWeapon, onBuyUtility, onSelectPreset, onRunAutoBuy) {
    if (!this.buyOverlayEl) return;
    this.resetTouchControls();
    this.buyOverlayEl.classList.remove('hidden');

    const defaultNote = playerState?.canBuy
      ? 'Purchase gear before leaving spawn or select an Auto-Buy Preset'
      : 'Buy zone unavailable — return to spawn or wait for next round';

    this._renderBuyMenu(
      { ...playerState },
      onBuyWeapon,
      onBuyUtility,
      onSelectPreset,
      onRunAutoBuy,
      defaultNote,
      playerState?.canBuy ? '' : 'err'
    );
  }

  _renderBuyMenu(
    state,
    onBuyWeapon,
    onBuyUtility,
    onSelectPreset,
    onRunAutoBuy,
    statusMessage = '',
    statusTone = ''
  ) {
    if (!this.buyGridEl) return;

    const cash = Math.max(0, Math.floor(state.cash ?? 0));
    const canBuy = Boolean(state.canBuy) && state.alive !== false;

    if (this.buyCashEl) {
      this.buyCashEl.textContent = `$${cash}`;
    }

    if (this.buyStatusNoteEl) {
      this.buyStatusNoteEl.textContent = statusMessage;
      this.buyStatusNoteEl.classList.remove('ok', 'err');
      if (statusTone) this.buyStatusNoteEl.classList.add(statusTone);
    }

    const refreshState = (res, fallbackPatch) => {
      if (this.engine && typeof this.engine.getPlayerState === 'function') {
        return this.engine.getPlayerState();
      }
      if (res && res.state) return res.state;
      return { ...state, ...fallbackPatch };
    };

    // Render Auto-Buy Preset Bar
    if (this.buyPresetBarEl) {
      this.buyPresetBarEl.innerHTML = '';

      const head = document.createElement('div');
      head.className = 'preset-bar-head';
      head.innerHTML = `
        <div>
          <strong>AUTO-BUY PRESET</strong>
          <small>Automatically equips your preset at the start of every round</small>
        </div>
      `;

      const runBtn = document.createElement('button');
      runBtn.type = 'button';
      runBtn.className = 'preset-run-btn';
      const activePresetId = state.autoBuyPreset || 'off';
      runBtn.disabled = !canBuy || activePresetId === 'off';
      runBtn.textContent = activePresetId === 'off' ? 'SELECT PRESET' : 'RUN PRESET NOW [F]';
      runBtn.addEventListener('click', () => {
        const res = onRunAutoBuy ? onRunAutoBuy() : { ok: false, message: 'Unavailable' };
        const nextState = refreshState(res, {});
        this._renderBuyMenu(
          nextState,
          onBuyWeapon,
          onBuyUtility,
          onSelectPreset,
          onRunAutoBuy,
          res?.message || 'Auto-buy executed',
          res?.ok ? 'ok' : ''
        );
      });
      head.appendChild(runBtn);
      this.buyPresetBarEl.appendChild(head);

      const chipRow = document.createElement('div');
      chipRow.className = 'preset-chip-row';
      for (const preset of AUTO_BUY_PRESETS) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `preset-chip${activePresetId === preset.id ? ' active' : ''}`;
        chip.title = preset.desc;
        chip.innerHTML = `<strong>${preset.name}</strong><span>${preset.shortLabel}</span>`;
        chip.addEventListener('click', () => {
          const nextState = onSelectPreset
            ? onSelectPreset(preset.id)
            : { ...state, autoBuyPreset: preset.id };
          this._renderBuyMenu(
            nextState,
            onBuyWeapon,
            onBuyUtility,
            onSelectPreset,
            onRunAutoBuy,
            `Auto-Buy set to ${preset.name}: ${preset.desc}`,
            'ok'
          );
        });
        chipRow.appendChild(chip);
      }
      this.buyPresetBarEl.appendChild(chipRow);
    }

    this.buyGridEl.innerHTML = '';

    // Weapons
    for (const weapon of Object.values(WEAPONS)) {
      const isOwned =
        (weapon.slot === 'primary' && state.primaryId === weapon.id) ||
        (weapon.slot === 'secondary' && (state.secondaryId === weapon.id || weapon.price === 0));
      const canAfford = cash >= weapon.price;
      const disabled = isOwned || !canBuy || !canAfford;

      const card = document.createElement('div');
      card.className = `buy-item${isOwned ? ' owned' : ''}`;

      const dmgText = weapon.pellets > 1 ? `DMG ${weapon.damage}x${weapon.pellets}` : `DMG ${weapon.damage}`;
      const rpm = Math.round(60 / weapon.fireRate);
      const priceText = weapon.price === 0 ? 'FREE' : `$${weapon.price}`;

      card.innerHTML = `
        <div>
          <div class="buy-item-head">
            <div>
              <div class="buy-item-cat">${weapon.category}</div>
              <div class="buy-item-name">${weapon.name}</div>
            </div>
            <div class="buy-item-price${!canAfford && !isOwned ? ' unaffordable' : ''}">${priceText}</div>
          </div>
          <p class="buy-item-desc">${weapon.desc}</p>
        </div>
        <div class="buy-item-stats">
          <span class="stat-badge">${dmgText}</span>
          <span class="stat-badge">${rpm} RPM</span>
          <span class="stat-badge">MAG ${weapon.magSize}</span>
        </div>
      `;

      const btn = document.createElement('button');
      btn.className = `buy-item-btn${isOwned ? ' owned-btn' : ''}`;
      btn.disabled = disabled;
      btn.textContent = isOwned
        ? 'OWNED'
        : !canBuy
          ? 'BUY LOCKED'
          : !canAfford
            ? 'INSUFFICIENT CASH'
            : `BUY ${weapon.name}`;

      btn.addEventListener('click', () => {
        const res = onBuyWeapon ? onBuyWeapon(weapon.id) : { ok: false, message: 'Unavailable' };
        const ok = Boolean(res?.ok);
        const nextState = ok
          ? refreshState(res, {
              cash: Math.max(0, cash - weapon.price),
              primaryId: weapon.slot === 'primary' ? weapon.id : state.primaryId,
              secondaryId: weapon.slot === 'secondary' ? weapon.id : state.secondaryId
            })
          : refreshState(res, {});

        this._renderBuyMenu(
          nextState,
          onBuyWeapon,
          onBuyUtility,
          onSelectPreset,
          onRunAutoBuy,
          res?.message || (ok ? `Equipped ${weapon.name}` : 'Cannot purchase item'),
          ok ? 'ok' : 'err'
        );
      });

      card.appendChild(btn);
      this.buyGridEl.appendChild(card);
    }

    // Utility & Gear items
    for (const item of UTILITY_ITEMS) {
      const isArmorFull = item.id === 'armor' && (state.armor ?? 0) >= 150;
      const grenadeCount = state.grenadeCount ?? 0;
      const isMaxGrenade = item.id === 'grenade' && grenadeCount >= 2;
      const isOwned = isArmorFull || isMaxGrenade;
      const canAfford = cash >= item.price;
      const disabled = isOwned || !canBuy || !canAfford;

      const card = document.createElement('div');
      card.className = `buy-item${isOwned ? ' owned' : ''}`;

      const badgeText =
        item.id === 'armor'
          ? `CURRENT ${Math.round(state.armor ?? 0)} / 150`
          : `CARRIED ${grenadeCount} / 2`;

      card.innerHTML = `
        <div>
          <div class="buy-item-head">
            <div>
              <div class="buy-item-cat">${item.category}</div>
              <div class="buy-item-name">${item.name}</div>
            </div>
            <div class="buy-item-price${!canAfford && !isOwned ? ' unaffordable' : ''}">$${item.price}</div>
          </div>
          <p class="buy-item-desc">${item.desc}</p>
        </div>
        <div class="buy-item-stats">
          <span class="stat-badge">${badgeText}</span>
        </div>
      `;

      const btn = document.createElement('button');
      btn.className = `buy-item-btn${isOwned ? ' owned-btn' : ''}`;
      btn.disabled = disabled;
      btn.textContent = isArmorFull
        ? 'FULL ARMOR'
        : isMaxGrenade
          ? 'MAX CARRIED'
          : !canBuy
            ? 'BUY LOCKED'
            : !canAfford
              ? 'INSUFFICIENT CASH'
              : `BUY ${item.name}`;

      btn.addEventListener('click', () => {
        const res = onBuyUtility ? onBuyUtility(item.id) : { ok: false, message: 'Unavailable' };
        const ok = Boolean(res?.ok);
        const fallbackPatch =
          item.id === 'armor'
            ? { cash: Math.max(0, cash - item.price), armor: 150 }
            : { cash: Math.max(0, cash - item.price), grenadeCount: grenadeCount + 1 };
        const nextState = ok ? refreshState(res, fallbackPatch) : refreshState(res, {});

        this._renderBuyMenu(
          nextState,
          onBuyWeapon,
          onBuyUtility,
          onSelectPreset,
          onRunAutoBuy,
          res?.message || (ok ? `Purchased ${item.name}` : 'Cannot purchase item'),
          ok ? 'ok' : 'err'
        );
      });

      card.appendChild(btn);
      this.buyGridEl.appendChild(card);
    }
  }

  showMatchSummary({
    won,
    scoreCT,
    scoreT,
    kills,
    deaths,
    coinsEarned,
    online,
    onDoubleCoins,
    onRematch,
    onMenu
  }) {
    if (!this.matchEndOverlayEl) return;

    this.closeBuyMenu();
    this.setActionPrompt(false);

    if (this.summaryResultEl) {
      this.summaryResultEl.textContent = won ? 'VICTORY' : 'DEFEAT';
      this.summaryResultEl.classList.toggle('victory', Boolean(won));
      this.summaryResultEl.classList.toggle('defeat', !won);
    }

    if (this.summaryScoreEl) {
      this.summaryScoreEl.textContent = `VANGUARD ${scoreCT ?? 0} - ${scoreT ?? 0} PHANTOM`;
    }

    const baseCoins = Math.max(0, Math.floor(coinsEarned ?? 0));
    if (this.sumKillsEl) this.sumKillsEl.textContent = String(kills ?? 0);
    if (this.sumDeathsEl) this.sumDeathsEl.textContent = String(deaths ?? 0);
    if (this.sumCoinsEl) this.sumCoinsEl.textContent = `+${baseCoins}`;

    // Strictly hide rewarded ad row when offline
    const showAdBonus = online === true;
    if (this.summaryAdRowEl) {
      this.summaryAdRowEl.classList.toggle('hidden', !showAdBonus);
    }

    let doubled = false;
    if (this.btnDoubleCoins) {
      this.btnDoubleCoins.disabled = false;
      this.btnDoubleCoins.textContent = '2X COINS (AD)';
      this.btnDoubleCoins.onclick = async () => {
        if (doubled || !onDoubleCoins) return;
        doubled = true;
        this.btnDoubleCoins.disabled = true;
        this.btnDoubleCoins.textContent = 'LOADING AD...';
        try {
          const result = await onDoubleCoins();
          if (result === false) {
            doubled = false;
            this.btnDoubleCoins.disabled = false;
            this.btnDoubleCoins.textContent = '2X COINS (AD)';
            return;
          }
          if (this.sumCoinsEl) {
            this.sumCoinsEl.textContent = `+${baseCoins * 2}`;
          }
          this.btnDoubleCoins.textContent = '2X CLAIMED!';
        } catch {
          doubled = false;
          this.btnDoubleCoins.disabled = false;
          this.btnDoubleCoins.textContent = '2X COINS (AD)';
        }
      };
    }

    if (this.btnRematch) {
      this.btnRematch.onclick = () => {
        this.matchEndOverlayEl.classList.add('hidden');
        onRematch?.();
      };
    }

    if (this.btnReturnMenu) {
      this.btnReturnMenu.onclick = () => {
        this.matchEndOverlayEl.classList.add('hidden');
        document.getElementById('menu-overlay')?.classList.remove('hidden');
        onMenu?.();
      };
    }

    this.matchEndOverlayEl.classList.remove('hidden');
  }

  bindTouchControls(engine) {
    this.engine = engine;
    if (this.touchBound) return;
    this.touchBound = true;

    const isTouchDevice =
      'ontouchstart' in window ||
      navigator.maxTouchPoints > 0 ||
      Boolean(window.matchMedia?.('(pointer: coarse)').matches);
    this._setTouchEnabled(isTouchDevice);

    // Sync initial touch autoFire state with engine
    if (isTouchDevice) {
      this._emitTouchInput();
    }

    // Toggle mobile touch controls on/off (lets desktop players test mobile controls)
    this.btnTouchToggle?.addEventListener('click', () => {
      this._setTouchEnabled(!this.touchEnabled);
    });

    // HUD Camera Mode, Auto-Aim, Auto-Buy & Buy shortcut buttons
    this.btnCamHud?.addEventListener('click', () => {
      this.engine?.toggleCameraMode();
    });

    // Desktop Sniper Quick-Scope (Release Right-Click to Auto-Shoot) Toggle
    const handleSniperReleaseToggle = (silent = false) => {
      const on = Boolean(this.engine?.toggleSniperReleaseFire?.(silent));
      this._syncSniperReleaseBtns(on);
    };
    this.btnSniperReleaseHud?.addEventListener('click', () => handleSniperReleaseToggle(false));
    this.btnCtrlSniperRelease?.addEventListener('click', () => handleSniperReleaseToggle(true));
    this._syncSniperReleaseBtns(this.engine?.sniperReleaseFire !== false);

    this.btnAutoAimHud?.addEventListener('click', () => {
      this.engine?.toggleAutoAim();
    });

    this.btnAutoBuyHud?.addEventListener('click', () => {
      this.engine?.applyAutoBuyPreset(true);
    });

    this.btnBuyHud?.addEventListener('click', () => {
      this.engine?.toggleBuyMenu();
    });

    // Tap top-center scoreboard (mobile/mouse) to toggle KDA window
    this.scoreboardEl?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleScoreboard();
    });
    this.kdaOverlayEl?.addEventListener('click', () => {
      this.setScoreboardVisible(false);
    });

    // Valorant Ability Dock clicks (works on both desktop & touch!)
    this.btnSkillQ?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.engine?.triggerPlayerSkill('q');
    });
    this.btnSkillSpace?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.engine?.triggerPlayerSkill('space');
    });

    // Squad Strategy Radio Buttons
    for (const btn of this.stratBtns) {
      btn.addEventListener('click', () => {
        const strat = btn.dataset.strat;
        if (strat) this.engine?.setAlliedStrategy(strat);
      });
    }

    // HUD Weapon slot buttons
    for (const btn of this.slotBtns) {
      btn.addEventListener('click', () => {
        const slot = btn.dataset.slot;
        if (slot) this.engine?.switchSlot(slot);
      });
    }

    // Virtual joysticks using Pointer Events (works for both touch & mouse testing)
    this._bindJoystick(this.stickMoveEl, this.knobMoveEl, (nx, ny) => {
      this.touchState.moveX = nx;
      this.touchState.moveY = ny;
      this._emitTouchInput();
    });

    this._bindJoystick(this.stickAimEl, this.knobAimEl, (nx, ny, active) => {
      this.touchState.aimX = nx;
      this.touchState.aimY = ny;
      this.touchState.aiming = active && Math.hypot(nx, ny) > 0.12;
      this._emitTouchInput();
    });

    // Auto-fire removed — pure manual skill aiming
    this.touchState.autoFire = false;

    // FPS Touch-Drag Look Pad (Right half of screen — COD Mobile / Valorant Mobile feel)
    if (this.fpsLookPadEl) {
      let lookPointerId = null;
      let lastX = 0;
      let lastY = 0;

      const endLook = (e) => {
        if (lookPointerId === null) return;
        if (e && e.pointerId !== undefined && e.pointerId !== lookPointerId) return;
        lookPointerId = null;
      };

      const preventScroll = (e) => {
        if (e.cancelable) e.preventDefault();
      };
      this.fpsLookPadEl.addEventListener('touchstart', preventScroll, { passive: false });
      this.fpsLookPadEl.addEventListener('touchmove', preventScroll, { passive: false });

      this.fpsLookPadEl.addEventListener('pointerdown', (e) => {
        if (lookPointerId !== null) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        lookPointerId = e.pointerId;
        lastX = e.clientX;
        lastY = e.clientY;
        try {
          this.fpsLookPadEl.setPointerCapture?.(e.pointerId);
        } catch {
          // Ignore
        }
      });

      this.fpsLookPadEl.addEventListener('pointermove', (e) => {
        if (lookPointerId === null || e.pointerId !== lookPointerId) return;
        e.preventDefault();
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        this.engine?.applyTouchLook?.(dx, dy);
      });

      this.fpsLookPadEl.addEventListener('pointerup', endLook);
      this.fpsLookPadEl.addEventListener('pointercancel', endLook);
      this.fpsLookPadEl.addEventListener('lostpointercapture', endLook);
      window.addEventListener('pointerup', endLook);
      window.addEventListener('pointercancel', endLook);
      this._stickResetters.push(() => {
        lookPointerId = null;
      });
    }

    // FPS Dedicated FIRE Hold Button (with built-in Drag-to-Aim look control like CODM / Valorant Mobile!)
    if (this.touchFireBtn) {
      let firePointerId = null;
      let fireLastX = 0;
      let fireLastY = 0;
      const releaseFire = (e) => {
        if (firePointerId === null) return;
        if (e && e.pointerId !== undefined && e.pointerId !== firePointerId) return;
        firePointerId = null;
        this.touchFireBtn.classList.remove('pressed');
        this.engine?.setTouchFire?.(false);
      };
      const preventFireScroll = (e) => {
        if (e.cancelable) e.preventDefault();
      };
      this.touchFireBtn.addEventListener('touchstart', preventFireScroll, { passive: false });
      this.touchFireBtn.addEventListener('touchmove', preventFireScroll, { passive: false });
      this.touchFireBtn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        firePointerId = e.pointerId;
        fireLastX = e.clientX;
        fireLastY = e.clientY;
        try {
          this.touchFireBtn.setPointerCapture?.(e.pointerId);
        } catch {
          // Ignore
        }
        this.touchFireBtn.classList.add('pressed');
        this.engine?.setTouchFire?.(true);
      });
      this.touchFireBtn.addEventListener('pointermove', (e) => {
        if (firePointerId === null || e.pointerId !== firePointerId) return;
        e.preventDefault();
        e.stopPropagation();
        const dx = e.clientX - fireLastX;
        const dy = e.clientY - fireLastY;
        fireLastX = e.clientX;
        fireLastY = e.clientY;
        this.engine?.applyTouchLook?.(dx, dy);
      });
      this.touchFireBtn.addEventListener('pointerup', releaseFire);
      this.touchFireBtn.addEventListener('pointercancel', releaseFire);
      this.touchFireBtn.addEventListener('lostpointercapture', releaseFire);
      window.addEventListener('pointerup', releaseFire);
      window.addEventListener('pointercancel', releaseFire);
      this._stickResetters.push(() => {
        firePointerId = null;
        this.touchFireBtn.classList.remove('pressed');
        this.engine?.setTouchFire?.(false);
      });
    }

    // FPS ADS / Sniper Scope Toggle Button
    this.touchAdsBtn?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const on = Boolean(this.engine?.toggleAds?.());
      this.touchAdsBtn.classList.toggle('active', on);
      this.touchAdsBtn.textContent = on ? '✕ ADS' : 'ADS';
    });

    // Quick Weapon Swap button (Primary <-> Pistol on mobile)
    this.touchSwapBtn?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.engine?.swapWeapon?.();
    });

    // Jump button (mobile)
    this.touchJumpBtn?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.engine?.triggerJump?.();
    });

    // Reload button
    this.touchReloadBtn?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.engine?.triggerReload();
    });

    // Grenade button
    this.touchGrenadeBtn?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.engine?.triggerGrenade();
    });

    // Interact / Plant / Defuse Spike hold button
    if (this.touchInteractBtn) {
      let interactPointerId = null;

      const releaseInteract = (e) => {
        if (interactPointerId === null || e.pointerId !== interactPointerId) return;
        interactPointerId = null;
        this.touchInteractBtn.classList.remove('pressed');
        this.engine?.setInteractHeld(false);
      };

      this.touchInteractBtn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        interactPointerId = e.pointerId;
        this.touchInteractBtn.setPointerCapture?.(e.pointerId);
        this.touchInteractBtn.classList.add('pressed');
        this.engine?.setInteractHeld(true);
      });

      this.touchInteractBtn.addEventListener('pointerup', releaseInteract);
      this.touchInteractBtn.addEventListener('pointercancel', releaseInteract);
      this.touchInteractBtn.addEventListener('lostpointercapture', releaseInteract);
      window.addEventListener('pointerup', releaseInteract);
      window.addEventListener('pointercancel', releaseInteract);
      this._stickResetters.push(() => {
        interactPointerId = null;
        this.touchInteractBtn.classList.remove('pressed');
        this.engine?.setInteractHeld(false);
      });
    }

    // Safety reset whenever app loses focus, rotates, or tab is hidden
    window.addEventListener('blur', () => this.resetTouchControls());
    window.addEventListener('orientationchange', () => this.resetTouchControls());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.resetTouchControls();
    });
  }

  resetTouchControls() {
    for (const reset of this._stickResetters) {
      reset();
    }
    this.touchState.moveX = 0;
    this.touchState.moveY = 0;
    this.touchState.aimX = 0;
    this.touchState.aimY = 0;
    this.touchState.aiming = false;
    if (this.knobMoveEl) this.knobMoveEl.style.transform = 'translate3d(0px, 0px, 0)';
    if (this.knobAimEl) this.knobAimEl.style.transform = 'translate3d(0px, 0px, 0)';
    this._emitTouchInput();
  }

  _syncSniperReleaseBtns(on) {
    if (this.btnSniperReleaseHud) {
      this.btnSniperReleaseHud.textContent = on ? 'QS:ON' : 'QS:OFF';
      this.btnSniperReleaseHud.classList.toggle('active', on);
    }
    if (this.btnCtrlSniperRelease) {
      this.btnCtrlSniperRelease.textContent = on ? 'ON' : 'OFF';
      this.btnCtrlSniperRelease.classList.toggle('active', on);
    }
  }

  _setTouchEnabled(enabled) {
    this.touchEnabled = Boolean(enabled);
    this.touchControlsEl?.classList.toggle('hidden', !this.touchEnabled);
    this.btnTouchToggle?.classList.toggle('active', this.touchEnabled);
    document.body.classList.toggle('touch-mode', this.touchEnabled);

    if (!this.touchEnabled) {
      this.resetTouchControls();
    }
  }

  _emitTouchInput() {
    this.engine?.setTouchInput({
      moveX: this.touchState.moveX,
      moveY: this.touchState.moveY,
      aimX: this.touchState.aimX,
      aimY: this.touchState.aimY,
      aiming: this.touchState.aiming,
      autoFire: this.touchState.autoFire
    });
  }

  _bindJoystick(zoneEl, knobEl, onUpdate) {
    if (!zoneEl || !knobEl) return;

    const baseEl = zoneEl.querySelector('.joystick-base') || zoneEl;
    let activePointerId = null;
    let originX = 0;
    let originY = 0;
    let maxRadius = 44;

    const forceReset = () => {
      activePointerId = null;
      zoneEl.classList.remove('active');
      baseEl.style.transform = 'translate3d(0px, 0px, 0)';
      knobEl.style.transform = 'translate3d(0px, 0px, 0)';
      onUpdate(0, 0, false);
    };

    const updateFromCoords = (clientX, clientY) => {
      const rawDx = clientX - originX;
      const rawDy = clientY - originY;
      const rawDist = Math.hypot(rawDx, rawDy);
      const deadzone = 6;

      if (rawDist <= deadzone) {
        knobEl.style.transform = 'translate3d(0px, 0px, 0)';
        onUpdate(0, 0, true);
        return;
      }

      const clampedDist = Math.min(rawDist, maxRadius);
      const dirX = rawDx / rawDist;
      const dirY = rawDy / rawDist;
      const visDx = dirX * clampedDist;
      const visDy = dirY * clampedDist;

      // Smoothly remap magnitude from [deadzone..maxRadius] -> [0..1]
      const normMag = Math.min(1, (clampedDist - deadzone) / Math.max(1, maxRadius - deadzone));

      knobEl.style.transform = `translate3d(${visDx.toFixed(1)}px, ${visDy.toFixed(1)}px, 0)`;
      onUpdate(dirX * normMag, dirY * normMag, true);
    };

    const resetStick = (e) => {
      if (activePointerId === null) return;
      if (e && e.pointerId !== undefined && e.pointerId !== activePointerId) return;
      forceReset();
    };

    // Guard native touch scrolling / pull-to-refresh on Android Chrome / Samsung Internet
    const preventNativeTouch = (e) => {
      if (e.cancelable) e.preventDefault();
    };
    zoneEl.addEventListener('touchstart', preventNativeTouch, { passive: false });
    zoneEl.addEventListener('touchmove', preventNativeTouch, { passive: false });

    zoneEl.addEventListener('pointerdown', (e) => {
      if (activePointerId !== null) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      activePointerId = e.pointerId;
      zoneEl.classList.add('active');
      try {
        zoneEl.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore if capture is unsupported or rejected
      }

      // Floating-origin neutral center: wherever thumb lands = (0, 0), clamped inside zone
      const zoneRect = zoneEl.getBoundingClientRect();
      const baseWidth = baseEl.offsetWidth || 104;
      const baseHeight = baseEl.offsetHeight || 104;
      maxRadius = Math.max(28, baseWidth * 0.44);

      const zoneCx = zoneRect.left + zoneRect.width / 2;
      const zoneCy = zoneRect.top + zoneRect.height / 2;
      const maxShiftX = Math.max(0, (zoneRect.width - baseWidth) * 0.5 + 14);
      const maxShiftY = Math.max(0, (zoneRect.height - baseHeight) * 0.5 + 14);
      const shiftX = Math.max(-maxShiftX, Math.min(maxShiftX, e.clientX - zoneCx));
      const shiftY = Math.max(-maxShiftY, Math.min(maxShiftY, e.clientY - zoneCy));

      baseEl.style.transform = `translate3d(${shiftX.toFixed(1)}px, ${shiftY.toFixed(1)}px, 0)`;
      originX = e.clientX;
      originY = e.clientY;

      knobEl.style.transform = 'translate3d(0px, 0px, 0)';
      onUpdate(0, 0, true);
    });

    zoneEl.addEventListener('pointermove', (e) => {
      if (activePointerId === null || e.pointerId !== activePointerId) return;
      e.preventDefault();
      updateFromCoords(e.clientX, e.clientY);
    });

    zoneEl.addEventListener('pointerup', resetStick);
    zoneEl.addEventListener('pointercancel', resetStick);
    zoneEl.addEventListener('lostpointercapture', resetStick);
    window.addEventListener('pointerup', resetStick);
    window.addEventListener('pointercancel', resetStick);

    this._stickResetters.push(forceReset);
  }
}
