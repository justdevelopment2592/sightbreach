export const AGENT_ROLES = {
  duelist: {
    id: 'duelist',
    role: 'STRIKER',
    shortTag: 'ST',
    codename: 'BLAZE',
    colorHex: 0xff4655,
    colorCss: '#ff4655',
    summary: 'High-tempo entry specialist built to break lines and dominate duels.',
    skills: {
      q: {
        id: 'dash',
        key: 'Q',
        name: 'GALE DASH',
        short: 'DASH',
        charges: 1,
        cooldown: 9,
        desc: 'Burst dash in move/aim direction + brief fire-rate boost.'
      },
      space: {
        id: 'stim',
        key: 'SPACE',
        name: 'OVERDRIVE',
        short: 'OVERDRIVE',
        charges: 1,
        cooldown: 16,
        desc: '+28% fire rate, +22% speed & +25 HP heal for 5s.'
      }
    }
  },
  controller: {
    id: 'controller',
    role: 'TACTICIAN',
    shortTag: 'TC',
    codename: 'VAPOR',
    colorHex: 0x8b5cf6,
    colorCss: '#8b5cf6',
    summary: 'Slices sightlines with shadow smoke domes and denies zones with embers.',
    skills: {
      q: {
        id: 'smoke',
        key: 'Q',
        name: 'SHADOW VEIL',
        short: 'VEIL',
        charges: 2,
        cooldown: 8,
        desc: 'Deploys a vision-blocking smoke dome at aim point (11s).'
      },
      space: {
        id: 'molly',
        key: 'SPACE',
        name: 'EMBER POOL',
        short: 'EMBER',
        charges: 1,
        cooldown: 15,
        desc: 'Incendiary pool at aim point burning hostiles for 24 DPS.'
      }
    }
  },
  initiator: {
    id: 'initiator',
    role: 'RECON',
    shortTag: 'RC',
    codename: 'PULSE',
    colorHex: 0x06b6d4,
    colorCss: '#06b6d4',
    summary: 'Exposes hidden hostiles through walls and blinds angles for entry.',
    skills: {
      q: {
        id: 'recon',
        key: 'Q',
        name: 'SONAR PULSE',
        short: 'SONAR',
        charges: 2,
        cooldown: 11,
        desc: 'Sonar beacon reveals hostiles through walls & smoke (5.5s).'
      },
      space: {
        id: 'flash',
        key: 'SPACE',
        name: 'STROBE ORB',
        short: 'STROBE',
        charges: 2,
        cooldown: 9,
        desc: 'Blinds & disorients hostiles in sight within 9.5u for 2.6s.'
      }
    }
  },
  sentinel: {
    id: 'sentinel',
    role: 'WARDEN',
    shortTag: 'WD',
    codename: 'AEGIS',
    colorHex: 0x10b981,
    colorCss: '#10b981',
    summary: 'Locks down sectors with an automated sentry rig and squad nano-mend.',
    skills: {
      q: {
        id: 'turret',
        key: 'Q',
        name: 'SENTRY RIG',
        short: 'SENTRY',
        charges: 1,
        cooldown: 18,
        desc: 'Deploys an autonomous 3D sentry turret (90 HP, 16.5u range).'
      },
      space: {
        id: 'heal',
        key: 'SPACE',
        name: 'NANO FIELD',
        short: 'MEND',
        charges: 1,
        cooldown: 15,
        desc: 'Healing field (+15 HP/s) + instant +30 Armor for nearby allies.'
      }
    }
  }
};

export const AGENT_ROLE_LIST = Object.values(AGENT_ROLES);
export const ROLE_ORDER = ['duelist', 'controller', 'initiator', 'sentinel'];
