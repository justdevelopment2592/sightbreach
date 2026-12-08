import { WEAPONS } from '../config/weapons.js';
import {
  MAP_WIDTH,
  MAP_HEIGHT,
  isSolidTile,
  gridToWorld,
  worldToGrid
} from '../config/mapData.js';
import { findPath, hasLineOfSight } from './pathfinding.js';

const MAX_VISION_DIST = 27;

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

/**
 * Find the nearest walkable world coordinate if the target lands inside a wall/crate.
 */
function snapToWalkable(x, z) {
  const { gx, gz } = worldToGrid(x, z);
  if (gx >= 0 && gx < MAP_WIDTH && gz >= 0 && gz < MAP_HEIGHT && !isSolidTile(gx, gz)) {
    return { x, z };
  }
  for (let r = 1; r <= 4; r++) {
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
        const nx = gx + dx;
        const nz = gz + dz;
        if (nx >= 0 && nx < MAP_WIDTH && nz >= 0 && nz < MAP_HEIGHT && !isSolidTile(nx, nz)) {
          return gridToWorld(nx, nz);
        }
      }
    }
  }
  return { x, z };
}

function getWeaponIdealRange(weaponId) {
  switch (weaponId) {
    case 'shotgun':
      return 6.8;
    case 'smg':
      return 11.0;
    case 'sniper':
      return 21.5;
    case 'rifle':
      return 15.0;
    default:
      return 11.5;
  }
}

function ensureAIState(bot) {
  if (!bot.ai) {
    bot.ai = {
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
      scanAngle: bot.angle,
      scanTimer: 1.4 + Math.random() * 1.8,
      stuckTimer: 0,
      lastX: bot.x,
      lastZ: bot.z,
      roundSite: null,
      stageIndex: 0,
      lastStrategy: null,
      grenadeCooldown: 3.5 + Math.random() * 4.0
    };
  }
  return bot.ai;
}

/**
 * Spend bot's cash smartly at round start (primary weapon + armor + grenade).
 */
export function botBuyGear(bot) {
  if (!bot) return;

  const currentPrimaryId = bot.weapons?.primary?.id || null;
  const hasStrongPrimary = currentPrimaryId === 'rifle' || currentPrimaryId === 'sniper';

  const prefersSniper = bot.slotIndex === 1;
  const prefersCQB = bot.slotIndex === 2;

  if (!hasStrongPrimary) {
    let pick = null;

    if (bot.cash >= WEAPONS.sniper.price + 400 && (prefersSniper || Math.random() < 0.22)) {
      pick = 'sniper';
    } else if (bot.cash >= WEAPONS.rifle.price) {
      pick = 'rifle';
    } else if (!currentPrimaryId) {
      if (bot.cash >= WEAPONS.shotgun.price && (prefersCQB || Math.random() < 0.35)) {
        pick = 'shotgun';
      } else if (bot.cash >= WEAPONS.smg.price) {
        pick = 'smg';
      }
    }

    if (pick && pick !== currentPrimaryId) {
      const def = WEAPONS[pick];
      if (bot.cash >= def.price) {
        bot.cash -= def.price;
        bot.weapons.primary = {
          id: def.id,
          mag: def.magSize,
          reserve: def.reserveMax
        };
      }
    }
  }

  if (bot.armor < 65 && bot.cash >= 850) {
    bot.cash -= 850;
    bot.armor = 100;
  }

  if ((bot.grenades || 0) < 1 && bot.cash >= 400 && Math.random() < 0.72) {
    bot.cash -= 400;
    bot.grenades = (bot.grenades || 0) + 1;
  }

  if (bot.weapons?.primary) {
    bot.activeSlot = 'primary';
  } else {
    bot.activeSlot = 'secondary';
  }
}

/**
 * Build staged multi-waypoint tactical routes based on team, role (slotIndex), and active strategy.
 * Roles:
 *  - slot 0 (or bomb carrier): Main lane / Entry
 *  - slot 1: Flanker / Split lane (Mid -> Short)
 *  - slot 2: Support / Rear cover / Anchor
 */
function getStrategyWaypoints(bot, strategy, mapData) {
  const lanes = mapData.lanes;
  const isCT = bot.team === 'CT';
  const role = bot.slotIndex % 3;

  if (strategy === 'PUSH_A') {
    if (isCT) {
      // Aggressive CT push / stack on Site A & Long A
      if (role === 1) return [lanes.midNorth, lanes.aShort, mapData.siteA.center];
      if (role === 2) return [lanes.aLongNorth, lanes.aLongSouth];
      return [mapData.siteA.center, lanes.aLongNorth];
    } else {
      // Coordinated T Execute A: Main Long A + Mid-to-Short A Split
      if (bot.hasBomb) return [lanes.aLongSouth, lanes.aLongNorth, mapData.siteA.center];
      if (role === 1) return [lanes.midSouth, lanes.midCenter, lanes.aShort, mapData.siteA.center];
      return [lanes.aLongSouth, lanes.aLongNorth, mapData.siteA.center];
    }
  }

  if (strategy === 'PUSH_B') {
    if (isCT) {
      if (role === 1) return [lanes.midNorth, lanes.bShort, mapData.siteB.center];
      if (role === 2) return [lanes.bTunnelNorth, lanes.bTunnelSouth];
      return [mapData.siteB.center, lanes.bTunnelNorth];
    } else {
      // Coordinated T Execute B: Main B Tunnel + Mid-to-Short B Split
      if (bot.hasBomb) return [lanes.bTunnelSouth, lanes.bTunnelNorth, mapData.siteB.center];
      if (role === 1) return [lanes.midSouth, lanes.midCenter, lanes.bShort, mapData.siteB.center];
      return [lanes.bTunnelSouth, lanes.bTunnelNorth, mapData.siteB.center];
    }
  }

  if (strategy === 'SPLIT_MID') {
    const endSite = bot.ai?.roundSite === 'B' ? mapData.siteB.center : mapData.siteA.center;
    const splitShort = bot.ai?.roundSite === 'B' ? lanes.bShort : lanes.aShort;
    if (isCT) {
      if (role === 1) return [lanes.midNorth, lanes.midCenter];
      if (role === 2) return [lanes.aShort, lanes.midCenter];
      return [lanes.bShort, lanes.midCenter];
    } else {
      if (role === 1) return [lanes.midSouth, lanes.midCenter, lanes.midNorth, splitShort, endSite];
      if (role === 2) return [lanes.midSouth, lanes.midCenter, splitShort, endSite];
      return [lanes.midSouth, lanes.midCenter, endSite];
    }
  }

  // HOLD / DEFAULT
  if (isCT) {
    return [mapData.ctGuardPoints[role % mapData.ctGuardPoints.length]];
  }
  // T Default map control: hold lane control first, then converge on target site
  const defaultPt = mapData.tDefaultPoints[role % mapData.tDefaultPoints.length];
  const targetSite = bot.ai?.roundSite === 'B' ? mapData.siteB.center : mapData.siteA.center;
  return [defaultPt, targetSite];
}

/**
 * Per-frame strategic tactical AI update for a bot.
 */
export function updateBotAI(bot, ctx, dt) {
  if (!bot.alive) return;

  const ai = ensureAIState(bot);
  const { actors, mapData, bomb, phase } = ctx;
  const teamStrategy = ctx.teamStrategy || (bot.team === 'CT' ? 'HOLD' : 'PUSH_A');

  // Reset staged waypoints whenever team strategy changes (e.g., player issues radio order)
  if (ai.lastStrategy !== teamStrategy) {
    ai.lastStrategy = teamStrategy;
    ai.stageIndex = 0;
    ai.repathTimer = 0;
    ai.path = [];
  }

  // During buy phase, face forward toward battle lanes
  if (phase === 'BUY_PHASE') {
    const targetAngle = bot.team === 'CT' ? -Math.PI * 0.5 : Math.PI * 0.5;
    bot.angle = rotateTowards(bot.angle, targetAngle, 5.0 * dt);
    return;
  }

  if (phase !== 'LIVE' && phase !== 'BOMB_PLANTED') {
    return;
  }

  // Update timers
  ai.repathTimer -= dt;
  if (ai.grenadeCooldown > 0) ai.grenadeCooldown = Math.max(0, ai.grenadeCooldown - dt);
  if (ai.investigateTimer > 0) {
    ai.investigateTimer = Math.max(0, ai.investigateTimer - dt);
    if (ai.investigateTimer === 0) ai.investigatePos = null;
  }
  if (ai.lastKnownTarget) {
    ai.lastKnownTarget.ttl -= dt;
    if (ai.lastKnownTarget.ttl <= 0) ai.lastKnownTarget = null;
  }

  // Listen to recent nearby enemy sounds
  if (ctx.soundEvents && ctx.soundEvents.length > 0) {
    for (let i = ctx.soundEvents.length - 1; i >= 0; i--) {
      const ev = ctx.soundEvents[i];
      if (ev.team === bot.team) continue;
      if (ev.age > 0.35) continue;
      const dist = Math.hypot(ev.x - bot.x, ev.z - bot.z);
      const hearRange = ev.type === 'shot' || ev.type === 'explosion' ? 32 : 11;
      if (dist <= hearRange) {
        ai.investigatePos = { x: ev.x, z: ev.z };
        ai.investigateTimer = 6.0;
        break;
      }
    }
  }

  // Shared squad callout intel (from teammates who spotted or engaged enemies)
  const squadIntel = ctx.teamIntel;
  if (squadIntel && squadIntel.ttl > 0 && !ai.investigatePos) {
    const distToIntel = Math.hypot(squadIntel.x - bot.x, squadIntel.z - bot.z);
    if (distToIntel < 34) {
      ai.investigatePos = { x: squadIntel.x, z: squadIntel.z };
      ai.investigateTimer = Math.min(4.5, squadIntel.ttl);
    }
  }

  // Weapon & ammo maintenance
  const activeWeapon = bot.weapons[bot.activeSlot] || bot.weapons.secondary;
  const weaponDef = WEAPONS[activeWeapon.id] || WEAPONS.pistol;

  if (!bot.reloading && activeWeapon.mag <= 0) {
    if (activeWeapon.reserve > 0) {
      ctx.tryReload(bot);
    } else if (bot.activeSlot === 'primary' && bot.weapons.secondary.mag > 0) {
      bot.activeSlot = 'secondary';
    }
  }

  // 1. Target Acquisition (LOS check within MAX_VISION_DIST, blocked by active smokes!)
  let bestEnemy = null;
  let bestScore = Infinity;
  const smokeZones = ctx.smokeZones || null;

  for (let i = 0; i < actors.length; i++) {
    const other = actors[i];
    if (!other.alive || other.team === bot.team) continue;
    const dist = Math.hypot(other.x - bot.x, other.z - bot.z);
    if (dist > MAX_VISION_DIST) continue;
    const reconRevealed = (other.revealedTimer || 0) > 0;
    if (!reconRevealed && !hasLineOfSight(bot.x, bot.z, other.x, other.z, smokeZones)) continue;

    // Prioritize enemies threatening the player or planting/defusing!
    let threatBonus = other.id === ai.targetId ? 2.5 : 0;
    if (bomb.planter && bomb.planter.id === other.id) threatBonus += 6.0;
    if (bomb.defuser && bomb.defuser.id === other.id) threatBonus += 6.0;

    const score = dist - threatBonus;
    if (score < bestScore) {
      bestScore = score;
      bestEnemy = other;
    }
  }

  if (bestEnemy) {
    if (ai.targetId !== bestEnemy.id) {
      ai.targetId = bestEnemy.id;
      ai.reactionTimer = 0.16 + Math.random() * 0.14;
      ai.burstTimer = 0.35 + Math.random() * 0.3;
      ai.burstPause = 0;
    }
    ai.lastKnownTarget = { x: bestEnemy.x, z: bestEnemy.z, ttl: 5.0 };
    // Share spotted enemy with teammates for coordinated trade-kills!
    if (ctx.reportEnemySpotted) {
      ctx.reportEnemySpotted(bot.team, bestEnemy.x, bestEnemy.z);
    }
  } else {
    ai.targetId = null;
  }

  // 2. Combat Engagement (if blinded by Flash Orb, fall back and avoid pinpoint firing)
  if ((bot.blindTimer || 0) > 0) {
    const retreatAng = bot.angle + Math.PI + Math.sin(performance.now() * 0.008) * 0.6;
    ctx.moveActor(bot, Math.cos(retreatAng), Math.sin(retreatAng), dt, 0.65);
    return;
  }

  if (bestEnemy) {
    const dx = bestEnemy.x - bot.x;
    const dz = bestEnemy.z - bot.z;
    const dist = Math.hypot(dx, dz) || 0.001;
    const desiredAngle = Math.atan2(dz, dx);

    bot.angle = rotateTowards(bot.angle, desiredAngle, 11.0 * dt);

    // Role-based tactical skill usage during combat!
    if (ctx.triggerSkill && bot.skills) {
      if (bot.agentRole === 'duelist') {
        if (bot.hp < 75 && bot.skills.space.charges > 0 && bot.skills.space.cooldown <= 0) {
          ctx.triggerSkill(bot, 'space');
        } else if (dist < 14 && bot.skills.q.charges > 0 && bot.skills.q.cooldown <= 0 && Math.random() < 0.025) {
          ctx.triggerSkill(bot, 'q');
        }
      } else if (bot.agentRole === 'controller') {
        if (dist > 7 && dist < 17 && bot.skills.q.charges > 0 && bot.skills.q.cooldown <= 0 && Math.random() < 0.018) {
          ctx.triggerSkill(bot, 'q', (bot.x + bestEnemy.x) * 0.5, (bot.z + bestEnemy.z) * 0.5);
        } else if (dist < 15 && bot.skills.space.charges > 0 && bot.skills.space.cooldown <= 0 && Math.random() < 0.018) {
          ctx.triggerSkill(bot, 'space', bestEnemy.x, bestEnemy.z);
        }
      } else if (bot.agentRole === 'initiator') {
        if (dist > 6 && dist < 13 && bot.skills.space.charges > 0 && bot.skills.space.cooldown <= 0 && Math.random() < 0.03) {
          ctx.triggerSkill(bot, 'space', bestEnemy.x, bestEnemy.z);
        }
      } else if (bot.agentRole === 'sentinel') {
        if (bot.hp < 65 && bot.skills.space.charges > 0 && bot.skills.space.cooldown <= 0) {
          ctx.triggerSkill(bot, 'space');
        } else if (bot.skills.q.charges > 0 && bot.skills.q.cooldown <= 0 && Math.random() < 0.025) {
          ctx.triggerSkill(bot, 'q');
        }
      }
    }

    // Tactical grenade throw if enemy is at mid-range and bot has a frag
    if (
      ctx.throwGrenade &&
      bot.grenades > 0 &&
      ai.grenadeCooldown <= 0 &&
      dist >= 7.5 &&
      dist <= 15.5 &&
      Math.random() < 0.03
    ) {
      ai.grenadeCooldown = 8.0;
      ctx.throwGrenade(bot, bestEnemy.x, bestEnemy.z);
    }

    // Tactical strafing & spacing
    ai.strafeTimer -= dt;
    if (ai.strafeTimer <= 0) {
      ai.strafeDir = -ai.strafeDir;
      ai.strafeTimer = 0.55 + Math.random() * 0.7;
    }

    const dirX = dx / dist;
    const dirZ = dz / dist;
    const perpX = -dirZ * ai.strafeDir;
    const perpZ = dirX * ai.strafeDir;

    const idealRange = getWeaponIdealRange(weaponDef.id);
    let forwardPush = 0;
    if (dist > idealRange + 4.0) forwardPush = 0.65;
    else if (dist < idealRange - 3.0) forwardPush = -0.55;

    const combatMoveScale = weaponDef.id === 'sniper' ? 0.42 : 0.74;
    ctx.moveActor(
      bot,
      perpX * 0.85 + dirX * forwardPush,
      perpZ * 0.85 + dirZ * forwardPush,
      dt,
      combatMoveScale
    );

    if (ai.reactionTimer > 0) {
      ai.reactionTimer -= dt;
    } else if (!bot.reloading) {
      const aimError = Math.abs(normalizeAngle(desiredAngle - bot.angle));
      const maxAimError = weaponDef.id === 'sniper' ? 0.12 : 0.24;

      if (aimError <= maxAimError && dist <= weaponDef.range) {
        if (weaponDef.automatic) {
          if (ai.burstPause > 0) {
            ai.burstPause -= dt;
          } else {
            ctx.tryFire(bot);
            ai.burstTimer -= dt;
            if (ai.burstTimer <= 0) {
              ai.burstPause = 0.18 + Math.random() * 0.15;
              ai.burstTimer = 0.35 + Math.random() * 0.32;
            }
          }
        } else {
          ctx.tryFire(bot);
        }
      }
    }

    return;
  }

  // Non-combat role utility usage (Initiator Recon dart / Sentinel Turret on anchor / Heal hurt ally)
  if (ctx.triggerSkill && bot.skills) {
    if (
      bot.agentRole === 'initiator' &&
      bot.skills.q.charges > 0 &&
      bot.skills.q.cooldown <= 0 &&
      (ai.investigatePos || ai.lastKnownTarget) &&
      Math.random() < 0.015
    ) {
      const scanPt = ai.lastKnownTarget || ai.investigatePos;
      if (Math.hypot(scanPt.x - bot.x, scanPt.z - bot.z) < 22) {
        ctx.triggerSkill(bot, 'q', scanPt.x, scanPt.z);
      }
    } else if (
      bot.agentRole === 'sentinel' &&
      bot.skills.q.charges > 0 &&
      bot.skills.q.cooldown <= 0 &&
      (bomb.planted || Math.hypot(mapData.siteA.center.x - bot.x, mapData.siteA.center.z - bot.z) < 10 || Math.hypot(mapData.siteB.center.x - bot.x, mapData.siteB.center.z - bot.z) < 10) &&
      Math.random() < 0.015
    ) {
      ctx.triggerSkill(bot, 'q');
    } else if (
      bot.agentRole === 'sentinel' &&
      bot.skills.space.charges > 0 &&
      bot.skills.space.cooldown <= 0 &&
      bot.hp < 70
    ) {
      ctx.triggerSkill(bot, 'space');
    }
  }

  // Throw frag at last-known enemy hiding around a corner
  if (
    ctx.throwGrenade &&
    bot.grenades > 0 &&
    ai.grenadeCooldown <= 0 &&
    ai.lastKnownTarget &&
    ai.lastKnownTarget.ttl > 2.5
  ) {
    const dLast = Math.hypot(ai.lastKnownTarget.x - bot.x, ai.lastKnownTarget.z - bot.z);
    if (dLast >= 6.5 && dLast <= 14.5) {
      const ang = Math.atan2(ai.lastKnownTarget.z - bot.z, ai.lastKnownTarget.x - bot.x);
      bot.angle = rotateTowards(bot.angle, ang, 14.0 * dt);
      if (Math.abs(normalizeAngle(ang - bot.angle)) < 0.25) {
        ai.grenadeCooldown = 9.0;
        ctx.throwGrenade(bot, ai.lastKnownTarget.x, ai.lastKnownTarget.z);
      }
    }
  }

  // Tactical reload when safe
  if (
    !bot.reloading &&
    activeWeapon.mag < Math.ceil(weaponDef.magSize * 0.35) &&
    activeWeapon.reserve > 0
  ) {
    ctx.tryReload(bot);
  }

  // 3. Coordinated Strategy & Objective Logic
  let goalPos = null;
  let holdPosition = false;
  let lookTarget = null;

  // Priority A: Actively cover an ally who is planting or defusing right now!
  const activeObjAlly =
    bot.team === 'T'
      ? bomb.planter && bomb.planter.id !== bot.id
        ? bomb.planter
        : null
      : bomb.defuser && bomb.defuser.id !== bot.id
        ? bomb.defuser
        : null;

  if (activeObjAlly && activeObjAlly.alive) {
    const coverSpot = getSpreadOffset(activeObjAlly.x, activeObjAlly.z, bot.slotIndex, 4.4);
    if (Math.hypot(coverSpot.x - bot.x, coverSpot.z - bot.z) < 2.2) {
      holdPosition = true;
      lookTarget = ai.investigatePos || mapData.midCenter;
    } else {
      goalPos = coverSpot;
    }
  }

  // Priority B: Squad FOLLOW Player Strategy (for allies on player's team)
  if (
    !goalPos &&
    !holdPosition &&
    teamStrategy === 'FOLLOW' &&
    ctx.player &&
    ctx.player.alive &&
    ctx.player.team === bot.team
  ) {
    const p = ctx.player;
    // Left and right tactical wingman formation slightly behind/beside player
    const side = bot.slotIndex % 2 === 1 ? 1 : -1;
    const wingAngle = p.angle + Math.PI + side * 0.72;
    const followTarget = snapToWalkable(
      p.x + Math.cos(wingAngle) * 4.2,
      p.z + Math.sin(wingAngle) * 4.2
    );
    const distToSpot = Math.hypot(followTarget.x - bot.x, followTarget.z - bot.z);

    // If an enemy was just spotted near the player, push slightly to trade-kill
    if (squadIntel && squadIntel.ttl > 2.2 && Math.hypot(squadIntel.x - p.x, squadIntel.z - p.z) < 18) {
      goalPos = { x: squadIntel.x, z: squadIntel.z };
    } else if (distToSpot < 2.1) {
      holdPosition = true;
      // Watch flanks / rear while player watches front!
      const flankAng = p.angle + side * 1.15;
      lookTarget = {
        x: bot.x + Math.cos(flankAng) * 8,
        z: bot.z + Math.sin(flankAng) * 8
      };
    } else {
      goalPos = followTarget;
    }
  }

  // Priority C: Team Objectives & Named Strategies
  if (!goalPos && !holdPosition) {
    if (bot.team === 'T') {
      const targetSiteKey =
        teamStrategy === 'PUSH_A'
          ? 'A'
          : teamStrategy === 'PUSH_B'
            ? 'B'
            : ai.roundSite || ctx.roundTargetSite || 'A';
      const targetSite = targetSiteKey === 'B' ? mapData.siteB : mapData.siteA;

      if (!bomb.planted) {
        if (bot.hasBomb) {
          const distToSite = Math.hypot(
            targetSite.center.x - bot.x,
            targetSite.center.z - bot.z
          );
          if (distToSite <= targetSite.radius * 0.76) {
            bot.angle = rotateTowards(bot.angle, Math.PI * 0.5, 6.0 * dt);
            ctx.startOrContinuePlant(bot, dt);
            return;
          }
          // Follow staged route to target site
          goalPos = pickStagedGoal(bot, ai, teamStrategy, mapData) || targetSite.center;
        } else if (bomb.dropped) {
          const isClosestT = isClosestAliveOnTeam(bot, actors, bomb.x, bomb.z);
          if (isClosestT) {
            goalPos = { x: bomb.x, z: bomb.z };
          } else {
            goalPos = getSpreadOffset(bomb.x, bomb.z, bot.slotIndex, 4.8);
          }
        } else {
          // Follow coordinated strategy waypoints (Entry / Mid Split / Default)
          const staged = pickStagedGoal(bot, ai, teamStrategy, mapData);
          if (staged) {
            goalPos = staged;
          } else {
            const siteGuard = getSpreadOffset(
              targetSite.center.x,
              targetSite.center.z,
              bot.slotIndex,
              4.6
            );
            if (Math.hypot(siteGuard.x - bot.x, siteGuard.z - bot.z) < 2.4) {
              holdPosition = true;
              lookTarget = ai.investigatePos || mapData.midCenter;
            } else {
              goalPos = siteGuard;
            }
          }
        }
      } else {
        // Post-plant: hold tactical crossfire angles around planted C4!
        const guardSpot = getSpreadOffset(bomb.x, bomb.z, bot.slotIndex, 6.0);
        if (Math.hypot(guardSpot.x - bot.x, guardSpot.z - bot.z) < 2.4) {
          holdPosition = true;
          lookTarget = ai.investigatePos || mapData.midCenter;
        } else {
          goalPos = guardSpot;
        }
      }
    } else {
      // CT AI
      if (bomb.planted) {
        // Coordinated Retake: closest CT defuses when clear, teammates clear/cover!
        const distToBomb = Math.hypot(bomb.x - bot.x, bomb.z - bot.z);
        const isClosestCT = isClosestAliveOnTeam(bot, actors, bomb.x, bomb.z);

        if (isClosestCT && distToBomb < 2.4) {
          ctx.startOrContinueDefuse(bot, dt);
          return;
        }

        if (isClosestCT) {
          goalPos = { x: bomb.x, z: bomb.z };
        } else {
          const coverSpot = getSpreadOffset(bomb.x, bomb.z, bot.slotIndex, 5.4);
          if (Math.hypot(coverSpot.x - bot.x, coverSpot.z - bot.z) < 2.4) {
            holdPosition = true;
            lookTarget = ai.investigatePos || mapData.midCenter;
          } else {
            goalPos = coverSpot;
          }
        }
      } else if (teamStrategy === 'PUSH_A' || teamStrategy === 'PUSH_B' || teamStrategy === 'SPLIT_MID') {
        // Active CT push / stack strategy ordered by player or team
        const staged = pickStagedGoal(bot, ai, teamStrategy, mapData);
        if (staged) {
          goalPos = staged;
        } else if (ai.investigatePos) {
          goalPos = ai.investigatePos;
        } else {
          holdPosition = true;
          lookTarget = mapData.midCenter;
        }
      } else {
        // Default CT HOLD: anchor A, Mid, B; rotate on confirmed intel/shots!
        if (ai.lastKnownTarget) {
          goalPos = { x: ai.lastKnownTarget.x, z: ai.lastKnownTarget.z };
        } else if (ai.investigatePos) {
          const dInv = Math.hypot(ai.investigatePos.x - bot.x, ai.investigatePos.z - bot.z);
          if (dInv < 4.0) {
            ai.investigatePos = null;
            ai.investigateTimer = 0;
          } else {
            goalPos = ai.investigatePos;
          }
        }

        if (!goalPos) {
          const guardPoint =
            mapData.ctGuardPoints[bot.slotIndex % mapData.ctGuardPoints.length];
          if (Math.hypot(guardPoint.x - bot.x, guardPoint.z - bot.z) < 2.2) {
            holdPosition = true;
          } else {
            goalPos = guardPoint;
          }
        }
      }
    }
  }

  // Holding position: scan tactical angles
  if (holdPosition || !goalPos) {
    if (lookTarget) {
      const lookAng = Math.atan2(lookTarget.z - bot.z, lookTarget.x - bot.x);
      bot.angle = rotateTowards(bot.angle, lookAng, 5.2 * dt);
    } else {
      ai.scanTimer -= dt;
      if (ai.scanTimer <= 0) {
        const baseAngle = bot.team === 'CT' ? -Math.PI * 0.5 : Math.PI * 0.5;
        ai.scanAngle = baseAngle + (Math.random() - 0.5) * 1.9;
        ai.scanTimer = 1.6 + Math.random() * 1.8;
      }
      bot.angle = rotateTowards(bot.angle, ai.scanAngle, 3.8 * dt);
    }
    return;
  }

  // 4. A* Pathfinding (staggered 0.65-1.0s recompute) & Waypoint Following
  const moved = Math.hypot(bot.x - ai.lastX, bot.z - ai.lastZ);
  ai.lastX = bot.x;
  ai.lastZ = bot.z;
  if (moved < 0.12 * dt) {
    ai.stuckTimer += dt;
  } else {
    ai.stuckTimer = 0;
  }

  const needRepath =
    ai.repathTimer <= 0 ||
    !ai.path ||
    ai.path.length === 0 ||
    ai.pathIndex >= ai.path.length ||
    ai.stuckTimer > 0.55;

  if (needRepath) {
    const safeGoal = snapToWalkable(goalPos.x, goalPos.z);
    const nextPath = findPath(bot.x, bot.z, safeGoal.x, safeGoal.z);
    ai.path = nextPath.length > 0 ? nextPath : [safeGoal];
    ai.pathIndex = 0;
    ai.repathTimer = 0.65 + Math.random() * 0.35;
    if (ai.stuckTimer > 0.55) {
      ai.stuckTimer = 0;
      const nudgeAngle = bot.angle + (Math.random() < 0.5 ? 1.3 : -1.3);
      ctx.moveActor(bot, Math.cos(nudgeAngle), Math.sin(nudgeAngle), dt, 0.85);
    }
  }

  while (ai.pathIndex < ai.path.length - 1) {
    const wp = ai.path[ai.pathIndex];
    if (Math.hypot(wp.x - bot.x, wp.z - bot.z) < 1.1) {
      ai.pathIndex++;
    } else {
      break;
    }
  }

  const targetWp = ai.path[ai.pathIndex] || goalPos;
  const toX = targetWp.x - bot.x;
  const toZ = targetWp.z - bot.z;
  const toDist = Math.hypot(toX, toZ);

  if (toDist > 0.15) {
    const dirX = toX / toDist;
    const dirZ = toZ / toDist;
    ctx.moveActor(bot, dirX, dirZ, dt, 1.0);

    const moveAngle = Math.atan2(dirZ, dirX);
    bot.angle = rotateTowards(bot.angle, moveAngle, 7.5 * dt);
  }
}

function pickStagedGoal(bot, ai, strategy, mapData) {
  const waypoints = getStrategyWaypoints(bot, strategy, mapData);
  if (!waypoints || waypoints.length === 0) return null;

  while (ai.stageIndex < waypoints.length) {
    const wp = waypoints[ai.stageIndex];
    if (Math.hypot(wp.x - bot.x, wp.z - bot.z) < 3.6) {
      ai.stageIndex += 1;
    } else {
      return wp;
    }
  }

  return null;
}

function isClosestAliveOnTeam(bot, actors, tx, tz) {
  const myDist = Math.hypot(tx - bot.x, tz - bot.z);
  for (let i = 0; i < actors.length; i++) {
    const other = actors[i];
    if (!other.alive || other.team !== bot.team || other.id === bot.id) continue;
    const d = Math.hypot(tx - other.x, tz - other.z);
    if (d < myDist - 0.1) return false;
  }
  return true;
}

function getSpreadOffset(cx, cz, slotIndex, radius) {
  const angles = [0.6, 2.7, -1.6];
  const ang = angles[slotIndex % angles.length];
  return snapToWalkable(cx + Math.cos(ang) * radius, cz + Math.sin(ang) * radius);
}
