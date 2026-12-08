# SIGHTBREACH

Offline-first top-down 3D tactical shooter built with **Three.js + Vite**.

## Features
- **Pure Offline Playable:** 3v3 Bomb Defusal vs Tactical Bots (First to 5 rounds) on a 3-lane low-poly 3D Dust Compound map.
- **Tactical Fog of War & Sound Radar:** Real-time 2D raycast vision cone + visible footstep & gunshot rings through walls.
- **Economy & Arsenal:** USP-9, MP9-T, M3 Breacher, AK-47V, AWM-300, Kevlar+Helmet, and bouncing HE Frag Grenades.
- **Offline Progression + Online-Only Ads:** Local save for Rank XP, Coins, and Weapon Skins. Rewarded/Interstitial ad UI automatically appears only when online (`navigator.onLine`) and stays hidden offline.
- **PC & Mobile Controls:** Full `WASD` + Mouse support on desktop, plus dual virtual joysticks + Auto-Fire toggle for touch devices (can also be toggled on desktop via the `TOUCH` button).

## Run Locally
```bash
npm install
npm run dev
```

## Controls (PC)
- `WASD` / Arrow Keys — Move
- `Mouse` + Left Click — Aim & Fire
- `1` / `2` / `G` — Primary / Secondary / Throw Frag Grenade
- `R` — Reload
- `B` — Tactical Buy Menu (during Buy Phase or near spawn early in round)
- `E` — Hold to Plant C4 (at Site A/B) or Defuse C4
- `Esc` — Close Buy Menu / Main Menu

## Packaging for Android / iOS (Offline + Online AdMob)
1. Build web assets:
   ```bash
   npm run build
   ```
2. Add Capacitor & AdMob plugin:
   ```bash
   npm install @capacitor/core @capacitor/cli @capacitor/android @capacitor-community/admob
   npx cap init "SIGHTBREACH" "com.sightbreach.game" --web-dir dist
   npx cap add android
   npx cap sync
   ```
3. Configure your Google AdMob App ID & Rewarded/Interstitial Ad Unit IDs in `src/game/adManager.js` and `android/app/src/main/AndroidManifest.xml`.
