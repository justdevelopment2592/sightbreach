export const WEAPONS = {
  pistol: {
    id: 'pistol',
    name: 'K-9 SILENCED',
    slot: 'secondary',
    category: 'Sidearm',
    price: 0,
    damage: 17,
    fireRate: 0.24,
    spread: 0.068,
    magSize: 12,
    reserveMax: 48,
    reloadTime: 1.35,
    range: 28.0,
    pellets: 1,
    speed: 68,
    automatic: false,
    killReward: 300,
    moveScale: 1.0,
    tracerColor: 0xffe48f,
    barrelLength: 0.45,
    soundType: 'pistol',
    desc: 'Accurate suppressed sidearm. Always free.'
  },
  smg: {
    id: 'smg',
    name: 'VX-9 VECTOR',
    slot: 'primary',
    category: 'SMG',
    price: 1250,
    damage: 13,
    fireRate: 0.095,
    spread: 0.135,
    magSize: 30,
    reserveMax: 90,
    reloadTime: 1.6,
    range: 24.0,
    pellets: 1,
    speed: 64,
    automatic: true,
    killReward: 500,
    moveScale: 0.96,
    tracerColor: 0x68f0ff,
    barrelLength: 0.62,
    soundType: 'smg',
    desc: 'High fire rate short-range SMG. Lower accuracy at distance.'
  },
  shotgun: {
    id: 'shotgun',
    name: 'BREACHER-12',
    slot: 'primary',
    category: 'Shotgun',
    price: 1400,
    damage: 15,
    fireRate: 0.92,
    spread: 0.21,
    magSize: 5,
    reserveMax: 20,
    reloadTime: 2.15,
    range: 20.0,
    pellets: 8,
    speed: 62,
    automatic: false,
    killReward: 600,
    moveScale: 0.93,
    tracerColor: 0x4ef4ff,
    barrelLength: 0.72,
    soundType: 'shotgun',
    airburstDist: 7.5,
    airburstPellets: 6,
    airburstSpread: 0.165,
    airburstDamage: 13,
    desc: 'Ion pump shotgun. Wide close blast (120 max) + Right-Click 7.5m Airburst.'
  },
  rifle: {
    id: 'rifle',
    name: 'KOBRA-76',
    slot: 'primary',
    category: 'Carbine',
    price: 2700,
    damage: 23,
    fireRate: 0.12,
    spread: 0.018,
    magSize: 30,
    reserveMax: 90,
    reloadTime: 1.95,
    range: 48.0,
    pellets: 1,
    speed: 78,
    automatic: true,
    killReward: 300,
    moveScale: 0.88,
    tracerColor: 0x4ef4ff,
    barrelLength: 0.88,
    soundType: 'rifle',
    desc: 'Heavy plasma-core tactical carbine. Crisp mid-to-long accuracy.'
  },
  sniper: {
    id: 'sniper',
    name: 'VALKYRIE-50',
    slot: 'primary',
    category: 'Sniper',
    price: 4200,
    damage: 78,
    fireRate: 1.25,
    spread: 0.002,
    magSize: 5,
    reserveMax: 15,
    reloadTime: 2.35,
    range: 95.0,
    pellets: 1,
    speed: 112,
    automatic: false,
    killReward: 200,
    moveScale: 0.82,
    tracerColor: 0x74f2ff,
    barrelLength: 1.15,
    soundType: 'sniper',
    desc: 'Extreme long-range railgun sniper. Pinpoint headshot elimination.'
  }
};

export const UTILITY_ITEMS = [
  {
    id: 'armor',
    name: 'KEVLAR + HELM',
    category: 'Gear',
    price: 850,
    desc: 'Restores 150 Armor (absorbs 60% bullet damage).'
  },
  {
    id: 'grenade',
    name: 'HE FRAG GRENADE',
    category: 'Utility',
    price: 400,
    desc: 'Thrown explosive (press G). Wide 9.5m AOE blast, up to 145 damage.'
  }
];

export const WEAPON_SKINS = [
  { id: 'matte', name: 'MATTE OPS', color: 0x2b313a, accent: 0x525d6d, cost: 0 },
  { id: 'desert', name: 'SAND VIPER', color: 0xb99768, accent: 0x5a4630, cost: 120 },
  { id: 'crimson', name: 'CRIMSON RED', color: 0xa62639, accent: 0x222222, cost: 220 },
  { id: 'cobalt', name: 'COBALT PULSE', color: 0x1d6fe8, accent: 0x6ce5ff, cost: 320 },
  { id: 'gold', name: 'APEX GOLD', color: 0xd9a432, accent: 0x241d11, cost: 500 }
];

export const AUTO_BUY_PRESETS = [
  {
    id: 'pistol',
    name: 'PISTOL (DEFAULT)',
    shortLabel: 'PISTOL',
    desc: 'Start on K-9 Silenced Pistol + Armor (+ Frag)',
    primary: [],
    armor: true,
    grenades: 1
  },
  {
    id: 'off',
    name: 'OFF (MANUAL)',
    shortLabel: 'OFF',
    desc: 'Buy weapons and gear manually each round',
    primary: [],
    armor: false,
    grenades: 0
  },
  {
    id: 'long_range',
    name: 'LONG RANGE',
    shortLabel: 'LONG',
    desc: 'Valkyrie-50 Sniper + Armor if cash is enough (+ Frag)',
    primary: ['sniper'],
    armor: true,
    grenades: 1
  },
  {
    id: 'short_range',
    name: 'SHORT RANGE',
    shortLabel: 'SHORT',
    desc: 'Breacher-12 Ion Shotgun / VX-9 SMG + Armor (+ Frag)',
    primary: ['shotgun', 'smg'],
    armor: true,
    grenades: 1
  },
  {
    id: 'rifles',
    name: 'CARBINE',
    shortLabel: 'CARBINE',
    desc: 'Kobra-76 Carbine + Armor if cash is enough (+ Frag)',
    primary: ['rifle'],
    armor: true,
    grenades: 1
  }
];

export const TEAM_STRATEGIES = {
  PUSH_A: {
    id: 'PUSH_A',
    key: 'Z',
    label: 'PUSH A',
    banner: 'EXECUTE SITE A',
    desc: 'Entry Long A + Mid Split -> Plant/Clear A'
  },
  PUSH_B: {
    id: 'PUSH_B',
    key: 'X',
    label: 'PUSH B',
    banner: 'EXECUTE SITE B',
    desc: 'Entry B Tunnel + Mid Split -> Plant/Clear B'
  },
  SPLIT_MID: {
    id: 'SPLIT_MID',
    key: 'T',
    label: 'MID CTRL',
    banner: 'MID CONTROL SPLIT',
    desc: 'Contest Mid together, then rotate to site'
  },
  FOLLOW: {
    id: 'FOLLOW',
    key: 'C',
    label: 'FOLLOW',
    banner: 'SQUAD FOLLOW PLAYER',
    desc: 'Allies escort you, guard flanks & trade kills'
  },
  HOLD: {
    id: 'HOLD',
    key: 'V',
    label: 'HOLD',
    banner: 'DEFAULT / HOLD SITES',
    desc: 'Anchor A, Mid & B crossfires; retake together'
  }
};
