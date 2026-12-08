import './style.css';
import { WEAPONS, WEAPON_SKINS, AUTO_BUY_PRESETS } from './config/weapons.js';
import { AGENT_ROLE_LIST } from './config/agents.js';
import { WorldRenderer } from './game/world.js';
import { SoundEngine } from './game/audio.js';
import { AdAndProfileManager } from './game/adManager.js';
import { HUDController } from './ui/hud.js';
import { StrikeOpsEngine } from './game/engine.js';

function toHexColor(num) {
  return `#${Number(num).toString(16).padStart(6, '0')}`;
}

function initApp() {
  const canvas = document.getElementById('game-canvas');
  const minimapCanvas = document.getElementById('minimap-canvas');

  const menuOverlay = document.getElementById('menu-overlay');
  const matchEndOverlay = document.getElementById('match-end-overlay');
  const menuRankEl = document.getElementById('menu-rank');
  const menuCoinsEl = document.getElementById('menu-coins');
  const menuSkinEl = document.getElementById('menu-skin');
  const menuNetStatusEl = document.getElementById('menu-net-status');
  const skinListEl = document.getElementById('skin-list');
  const menuAgentListEl = document.getElementById('menu-agent-list');
  const menuPresetListEl = document.getElementById('menu-preset-list');
  const adRewardBarEl = document.getElementById('ad-reward-bar');
  const btnWatchAdCoins = document.getElementById('btn-watch-ad-coins');
  const btnPlay = document.getElementById('btn-play');
  const btnPlayHero = document.getElementById('btn-play-hero');
  const heroTitleEl = document.getElementById('hero-title');
  const heroRoleSubEl = document.getElementById('hero-role-sub');
  const heroDescEl = document.getElementById('hero-desc');
  const btnMute = document.getElementById('btn-mute');
  const btnPause = document.getElementById('btn-pause');
  const teamButtons = Array.from(document.querySelectorAll('.team-choice'));
  const menuTabs = Array.from(document.querySelectorAll('.menu-tab'));
  const menuPanes = Array.from(document.querySelectorAll('.menu-pane'));

  // Minimalist Lobby Tab Switching + A/D keyboard cycling on slanted Agent Carousel
  for (const tab of menuTabs) {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      for (const t of menuTabs) t.classList.toggle('active', t.dataset.tab === target);
      for (const p of menuPanes) p.classList.toggle('active', p.dataset.pane === target);
    });
  }

  window.addEventListener('keydown', (e) => {
    if (!menuOverlay || menuOverlay.classList.contains('hidden')) return;
    if (e.code !== 'KeyA' && e.code !== 'KeyD') return;
    const currentRole = adManager.profile.agentRole || 'duelist';
    const idx = AGENT_ROLE_LIST.findIndex((a) => a.id === currentRole);
    const nextIdx =
      (idx + (e.code === 'KeyD' ? 1 : -1) + AGENT_ROLE_LIST.length) %
      AGENT_ROLE_LIST.length;
    sound.unlock();
    engine.setPlayerRole(AGENT_ROLE_LIST[nextIdx].id);
    sound.playReload();
    renderMenu();
  });

  // Instantiate core subsystems
  const sound = new SoundEngine();
  const adManager = new AdAndProfileManager();
  const world = new WorldRenderer(canvas);
  const hud = new HUDController();
  const engine = new StrikeOpsEngine({
    canvas,
    minimapCanvas,
    hud,
    sound,
    adManager,
    world
  });

  // Bind virtual touch controls & HUD action triggers
  hud.bindTouchControls(engine);

  // Keep renderer sized to viewport (including mobile visualViewport & rotation)
  const syncViewport = () => world.resize();
  syncViewport();
  window.addEventListener('resize', syncViewport);
  window.visualViewport?.addEventListener('resize', syncViewport);
  window.addEventListener('orientationchange', () => {
    syncViewport();
    setTimeout(syncViewport, 140);
  });

  // Unlock Web Audio context on first user gesture
  const unlockAudio = () => {
    sound.unlock();
  };
  window.addEventListener('pointerdown', unlockAudio, { once: true });
  window.addEventListener('keydown', unlockAudio, { once: true });

  // Selected faction state ('CT' or 'T')
  let selectedTeam = 'CT';
  for (const btn of teamButtons) {
    btn.addEventListener('click', () => {
      sound.unlock();
      selectedTeam = btn.dataset.team === 'T' ? 'T' : 'CT';
      for (const b of teamButtons) {
        b.classList.toggle('active', b.dataset.team === selectedTeam);
      }
    });
  }

  // Render profile strip, online/offline indicator, ad bar & skin armory
  function renderMenu() {
    const { profile, online } = adManager;
    const activeSkin =
      WEAPON_SKINS.find((s) => s.id === profile.activeSkin) || WEAPON_SKINS[0];

    if (menuRankEl) menuRankEl.textContent = adManager.getRankName();
    if (menuCoinsEl) menuCoinsEl.textContent = String(profile.coins);
    if (menuSkinEl) menuSkinEl.textContent = activeSkin.name;

    if (menuNetStatusEl) {
      menuNetStatusEl.textContent = online ? 'ONLINE' : 'OFFLINE';
      menuNetStatusEl.classList.toggle('online', online);
      menuNetStatusEl.classList.toggle('offline', !online);
    }

    // Show rewarded ad bar strictly when online
    if (adRewardBarEl) {
      adRewardBarEl.classList.toggle('hidden', online !== true);
    }

    // Render weapon finish chips
    if (skinListEl) {
      skinListEl.innerHTML = '';
      for (const skin of WEAPON_SKINS) {
        const isEquipped = profile.activeSkin === skin.id;
        const isUnlocked = profile.unlockedSkins.includes(skin.id);
        const canAfford = profile.coins >= skin.cost;

        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `skin-chip${
          isEquipped ? ' equipped' : isUnlocked ? ' unlocked' : ' locked'
        }`;
        chip.title = isEquipped
          ? `${skin.name} (Equipped)`
          : isUnlocked
            ? `Equip ${skin.name}`
            : `Unlock ${skin.name} for ${skin.cost} coins`;

        const primaryHex = toHexColor(skin.color);
        const accentHex = toHexColor(skin.accent);
        const statusText = isEquipped
          ? 'EQUIPPED'
          : isUnlocked
            ? 'EQUIP'
            : `${skin.cost} COINS`;

        chip.innerHTML = `
          <span class="skin-swatch" style="background: linear-gradient(135deg, ${primaryHex} 55%, ${accentHex} 100%)"></span>
          <span class="skin-chip-name">${skin.name}</span>
          <span class="skin-chip-status">${statusText}</span>
        `;

        if (!isUnlocked && !canAfford) {
          chip.style.opacity = '0.58';
        }

        chip.addEventListener('click', () => {
          sound.unlock();
          const res = adManager.unlockOrEquipSkin(skin);
          if (res.ok) {
            engine.applyPlayerSkin(skin.id);
            sound.playChime(true);
            renderMenu();
          } else {
            chip.classList.remove('shake');
            void chip.offsetWidth;
            chip.classList.add('shake');
          }
        });

        skinListEl.appendChild(chip);
      }
    }

    // Render 4 Slanted Valorant Agent Cards in bottom carousel + sync Left Hero Briefing!
    if (menuAgentListEl) {
      const currentRole = profile.agentRole || 'duelist';
      const activeAgent = AGENT_ROLE_LIST.find((a) => a.id === currentRole) || AGENT_ROLE_LIST[0];

      if (heroTitleEl) {
        heroTitleEl.innerHTML = `${activeAgent.codename} <span style="color:${activeAgent.colorCss}">${activeAgent.role}</span>`;
      }
      if (heroRoleSubEl) {
        heroRoleSubEl.textContent = `Q: ${activeAgent.skills.q.name}  //  SPC: ${activeAgent.skills.space.name}`;
      }
      if (heroDescEl) {
        heroDescEl.textContent = activeAgent.summary;
      }

      menuAgentListEl.innerHTML = '';
      for (const agent of AGENT_ROLE_LIST) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = `val-skew-card${currentRole === agent.id ? ' active' : ''}`;
        card.style.setProperty('--role-color', agent.colorCss);
        card.innerHTML = `
          <div class="val-skew-inner">
            <div class="val-card-icons">
              <img class="pixel-skill-card" src="./assets/pixel/skill-${agent.skills.q.id}.png" alt="" />
              <img class="pixel-skill-card" src="./assets/pixel/skill-${agent.skills.space.id}.png" alt="" />
            </div>
            <div class="val-card-meta">
              <span class="val-card-role">${agent.role}</span>
              <strong class="val-card-name">${agent.codename}</strong>
            </div>
          </div>
        `;
        card.title = `${agent.summary}\nQ: ${agent.skills.q.desc}\nSPACE: ${agent.skills.space.desc}`;
        card.addEventListener('click', () => {
          sound.unlock();
          engine.setPlayerRole(agent.id);
          sound.playReload();
          // Switch back to Play hero when clicking an agent from carousel
          for (const t of menuTabs) t.classList.toggle('active', t.dataset.tab === 'play');
          for (const p of menuPanes) p.classList.toggle('active', p.dataset.pane === 'play');
          renderMenu();
        });
        menuAgentListEl.appendChild(card);
      }
    }

    // Render Right Vertical Rail Auto-Buy Preset pills
    if (menuPresetListEl) {
      const currentPreset = profile.autoBuyPreset || 'rifles';
      menuPresetListEl.innerHTML = '';
      for (const preset of AUTO_BUY_PRESETS) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `val-rail-btn${currentPreset === preset.id ? ' active' : ''}`;
        chip.title = `${preset.name}: ${preset.desc}`;
        chip.innerHTML = `<span>${preset.shortLabel}</span>`;
        chip.addEventListener('click', () => {
          sound.unlock();
          engine.setAutoBuyPreset(preset.id);
          sound.playReload();
          renderMenu();
        });
        menuPresetListEl.appendChild(chip);
      }
    }
  }

  // Re-render menu whenever profile or connectivity changes
  adManager.onChange(() => renderMenu());

  // Online-only rewarded ad button (+150 Coins)
  let watchingAd = false;
  btnWatchAdCoins?.addEventListener('click', async () => {
    if (watchingAd || !adManager.online) return;
    sound.unlock();
    watchingAd = true;
    btnWatchAdCoins.disabled = true;
    btnWatchAdCoins.textContent = 'LOADING AD...';

    try {
      const completed = await adManager.showRewardedAd();
      if (completed) {
        adManager.addCoins(150);
        sound.playChime(true);
        btnWatchAdCoins.textContent = '+150 CLAIMED!';
        setTimeout(() => {
          btnWatchAdCoins.textContent = 'WATCH AD (+150)';
          btnWatchAdCoins.disabled = false;
          watchingAd = false;
        }, 1200);
        return;
      }
    } catch {
      // Fall through to restore button
    }

    btnWatchAdCoins.textContent = 'WATCH AD (+150)';
    btnWatchAdCoins.disabled = false;
    watchingAd = false;
  });

  // Deploy match from Top Center PLAY or Left Hero JOIN THE FIGHT
  const deployMatch = () => {
    sound.unlock();
    menuOverlay?.classList.add('hidden');
    matchEndOverlay?.classList.add('hidden');
    engine.applyPlayerSkin(adManager.profile.activeSkin);
    engine.startMatch(selectedTeam, adManager.profile.agentRole || 'duelist');
  };
  btnPlay?.addEventListener('click', deployMatch);
  btnPlayHero?.addEventListener('click', deployMatch);

  // Mute / Unmute SFX button
  btnMute?.addEventListener('click', () => {
    sound.unlock();
    const muted = sound.toggleMute();
    btnMute.textContent = muted ? 'MUTE' : 'SFX';
    btnMute.classList.toggle('muted', muted);
  });

  // Pause / Return to Main Menu button
  btnPause?.addEventListener('click', () => {
    engine.stopToMenu();
    hud.closeBuyMenu();
    hud.showHUD(false);
    matchEndOverlay?.classList.add('hidden');
    menuOverlay?.classList.remove('hidden');
    renderMenu();
  });

  // Apply saved skin, ensure default arsenal is loaded, render menu & start render loop
  void WEAPONS;
  engine.applyPlayerSkin(adManager.profile.activeSkin);
  renderMenu();
  engine.startLoop();
}

initApp();
