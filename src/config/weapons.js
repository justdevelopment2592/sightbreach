export const WEAPONS = {
  pistol: {
    id: 'pistol',
    name: 'K-9 SILENCED',
    slot: 'secondary',
    category: 'Sidearm',
    price: 0,
    damage: 24,
    fireRate: 0.24,
    spread: 0.045,
    magSize: 12,
    reserveMax: 48,
    reloadTime: 1.35,
    range: 16.5,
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
    damage: 19,
    fireRate: 0.095,
    spread: 0.09,
    magSize: 30,
    reserveMax: 90,
    reloadTime: 1.6,
    range: 14.5,
    pellets: 1,
    speed: 64,
    automatic: true,
    killReward: 500,
    moveScale: 0.96,
    tracerColor: 0xffc864,
    barrelLength: 0.62,
    soundType: 'smg',
    desc: 'High fire rate, fast movement, big kill bonus.'
  },
  shotgun: {
    id: 'shotgun',
    name: 'BREACHER-12',
    slot: 'primary',
    category: 'Shotgun',
    price: 1400,
    damage: 16,
    fireRate: 0.78,
    spread: 0.22,
    magSize: 6,
    reserveMax: 24,
    reloadTime: 2.0,
    range: 10.5,
    pellets: 6,
    speed: 58,
    automatic: false,
    killReward: 600,
    moveScale: 0.92,
    tracerColor: 0xff9f43,
    barrelLength: 0.78,
    soundType: 'shotgun',
    desc: 'Devastating close-range 6-pellet blast.'
  },
  rifle: {
    id: 'rifle',
    name: 'KOBRA-76',
    slot: 'primary',
    category: 'Rifle',
    price: 2700,
    damage: 34,
    fireRate: 0.12,
    spread: 0.055,
    magSize: 30,
    reserveMax: 90,
    reloadTime: 1.95,
    range: 22.0,
    pellets: 1,
    speed: 78,
    automatic: true,
    killReward: 300,
    moveScale: 0.88,
    tracerColor: 0xffd166,
    barrelLength: 0.88,
    soundType: 'rifle',
    desc: 'Heavy tactical rifle. 3-shot kill on unarmored.'
  },
  sniper: {
    id: 'sniper',
    name: 'VALKYRIE-50',
    slot: 'primary',
    category: 'Sniper',
    price: 4200,
    damage: 105,
    fireRate: 1.25,
    spread: 0.008,
    magSize: 5,
    reserveMax: 15,
    reloadTime: 2.35,
    range: 32.0,
    pellets: 1,
    speed: 112,
    automatic: false,
    killReward: 200,
    moveScale: 0.82,
    tracerColor: 0x74f2ff,
    barrelLength: 1.15,
    soundType: 'sniper',
    desc: 'Pinpoint bolt-action. One-shot elimination.'
  }
};

export const UTILITY_ITEMS = [
  {
    id: 'armor',
    name: 'KEVLAR + HELM',
    category: 'Gear',
    price: 850,
    desc: 'Restores 100 Armor (absorbs 45% bullet damage).'
  },
  {
    id: 'grenade',
    name: 'HE FRAG GRENADE',
    category: 'Utility',
    price: 400,
    desc: 'Thrown explosive (press G). Up to 85 splash damage.'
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
    desc: 'Breacher-12 / VX-9 SMG + Armor if cash is enough (+ Frag)',
    primary: ['shotgun', 'smg'],
    armor: true,
    grenades: 1
  },
  {
    id: 'rifles',
    name: 'RIFLES',
    shortLabel: 'RIFLES',
    desc: 'Kobra-76 Rifle + Armor if cash is enough (+ Frag)',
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
