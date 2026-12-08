import {
  MAP_WIDTH,
  MAP_HEIGHT,
  TILE_SIZE,
  getTile,
  isSolidTile,
  gridToWorld,
  worldToGrid
} from '../config/mapData.js';

/**
 * Detect whether a '#' wall tile is a slim interior divider wall (walkable on opposite sides).
 */
export function getWallShape(gx, gz) {
  const ch = getTile(gx, gz);
  if (ch !== '#') return 'solid';
  const nWalk = !isSolidTile(gx, gz - 1);
  const sWalk = !isSolidTile(gx, gz + 1);
  const wWalk = !isSolidTile(gx - 1, gz);
  const eWalk = !isSolidTile(gx + 1, gz);

  if (nWalk && sWalk && !wWalk && !eWalk) return 'thin-h';
  if (wWalk && eWalk && !nWalk && !sWalk) return 'thin-v';
  return 'solid';
}

/**
 * Resolve circle vs solid grid tiles in 2D (matches thin divider wall dimensions accurately!).
 */
export function resolveWorldCollision(x, z, radius) {
  let nx = x;
  let nz = z;
  const center = worldToGrid(nx, nz);

  for (let gz = center.gz - 1; gz <= center.gz + 1; gz++) {
    for (let gx = center.gx - 1; gx <= center.gx + 1; gx++) {
      if (!isSolidTile(gx, gz)) continue;
      const tileCenter = gridToWorld(gx, gz);
      const shape = getWallShape(gx, gz);
      const halfX = shape === 'thin-v' ? 0.56 : TILE_SIZE * 0.5;
      const halfZ = shape === 'thin-h' ? 0.56 : TILE_SIZE * 0.5;
      const minX = tileCenter.x - halfX;
      const maxX = tileCenter.x + halfX;
      const minZ = tileCenter.z - halfZ;
      const maxZ = tileCenter.z + halfZ;

      const closestX = Math.max(minX, Math.min(nx, maxX));
      const closestZ = Math.max(minZ, Math.min(nz, maxZ));
      const dx = nx - closestX;
      const dz = nz - closestZ;
      const distSq = dx * dx + dz * dz;

      if (distSq < radius * radius) {
        const dist = Math.sqrt(distSq);
        if (dist > 0.0001) {
          const push = radius - dist;
          nx += (dx / dist) * push;
          nz += (dz / dist) * push;
        } else {
          // Center inside tile fallback
          nx += radius;
        }
      }
    }
  }

  return { x: nx, z: nz };
}

/**
 * Raycast against solid map tiles. Returns distance to first hit (or maxDist).
 */
export function raycastMap(x0, z0, dirX, dirZ, maxDist) {
  const step = 0.25;
  let dist = 0;
  while (dist < maxDist) {
    dist += step;
    const px = x0 + dirX * dist;
    const pz = z0 + dirZ * dist;
    const { gx, gz } = worldToGrid(px, pz);
    if (isSolidTile(gx, gz)) {
      return { hit: true, dist: Math.max(0, dist - step * 0.5), x: px, z: pz };
    }
  }
  return {
    hit: false,
    dist: maxDist,
    x: x0 + dirX * maxDist,
    z: z0 + dirZ * maxDist
  };
}

/**
 * Fast Line-of-Sight check between two world positions (optionally blocked by active smoke zones).
 */
export function hasLineOfSight(x0, z0, x1, z1, smokeZones = null) {
  const dx = x1 - x0;
  const dz = z1 - z0;
  const dist = Math.hypot(dx, dz);
  if (dist < 0.05) return true;
  const res = raycastMap(x0, z0, dx / dist, dz / dist, dist - 0.15);
  if (res.hit) return false;

  if (smokeZones && smokeZones.length > 0) {
    if (isSegmentBlockedBySmokes(x0, z0, x1, z1, smokeZones)) {
      return false;
    }
  }
  return true;
}

/**
 * Checks whether the 2D segment (x0,z0)->(x1,z1) intersects any active smoke dome.
 * Actors standing inside the same smoke can still see very close (< 2.1u).
 */
export function isSegmentBlockedBySmokes(x0, z0, x1, z1, smokeZones) {
  if (!smokeZones || smokeZones.length === 0) return false;
  const segDx = x1 - x0;
  const segDz = z1 - z0;
  const segLenSq = segDx * segDx + segDz * segDz;
  if (segLenSq < 4.4) return false; // Point-blank inside smoke stays visible

  for (let i = 0; i < smokeZones.length; i++) {
    const s = smokeZones[i];
    if (s.type !== 'smoke') continue;
    const t = Math.max(
      0,
      Math.min(1, ((s.x - x0) * segDx + (s.z - z0) * segDz) / segLenSq)
    );
    const closestX = x0 + t * segDx;
    const closestZ = z0 + t * segDz;
    const dSq = (s.x - closestX) ** 2 + (s.z - closestZ) ** 2;
    const r = (s.radius || 4.2) * 0.92;
    if (dSq < r * r) return true;
  }
  return false;
}

/**
 * Raycast against both map walls and active smoke domes (for vision cone occlusion).
 */
export function raycastVision(x0, z0, dirX, dirZ, maxDist, smokeZones = null) {
  const wallRes = raycastMap(x0, z0, dirX, dirZ, maxDist);
  let bestDist = wallRes.dist;
  let hit = wallRes.hit;

  if (smokeZones && smokeZones.length > 0) {
    for (let i = 0; i < smokeZones.length; i++) {
      const s = smokeZones[i];
      if (s.type !== 'smoke') continue;
      const ox = s.x - x0;
      const oz = s.z - z0;
      const r = (s.radius || 4.2) * 0.92;
      const distSqOrigin = ox * ox + oz * oz;

      // If observer is inside smoke, vision is tightly limited
      if (distSqOrigin < r * r) {
        if (2.2 < bestDist) {
          bestDist = 2.2;
          hit = true;
        }
        continue;
      }

      const proj = ox * dirX + oz * dirZ;
      if (proj <= 0 || proj >= bestDist) continue;
      const perpSq = distSqOrigin - proj * proj;
      if (perpSq < r * r) {
        const hitDist = Math.max(0.5, proj - Math.sqrt(r * r - perpSq));
        if (hitDist < bestDist) {
          bestDist = hitDist;
          hit = true;
        }
      }
    }
  }

  return {
    hit,
    dist: bestDist,
    x: x0 + dirX * bestDist,
    z: z0 + dirZ * bestDist
  };
}

/**
 * 2D Grid A* pathfinding returning array of world {x, z} waypoints.
 */
export function findPath(startX, startZ, goalX, goalZ) {
  const start = worldToGrid(startX, startZ);
  const goal = worldToGrid(goalX, goalZ);

  if (
    goal.gx < 0 ||
    goal.gx >= MAP_WIDTH ||
    goal.gz < 0 ||
    goal.gz >= MAP_HEIGHT ||
    isSolidTile(goal.gx, goal.gz)
  ) {
    return [];
  }

  const key = (gx, gz) => gz * MAP_WIDTH + gx;
  const startKey = key(start.gx, start.gz);
  const goalKey = key(goal.gx, goal.gz);

  if (startKey === goalKey) return [{ x: goalX, z: goalZ }];

  const open = [startKey];
  const inOpen = new Set([startKey]);
  const closed = new Set();
  const cameFrom = new Map();
  const gScore = new Map([[startKey, 0]]);
  const fScore = new Map([
    [startKey, Math.abs(goal.gx - start.gx) + Math.abs(goal.gz - start.gz)]
  ]);

  const dirs = [
    [1, 0, 1],
    [-1, 0, 1],
    [0, 1, 1],
    [0, -1, 1],
    [1, 1, 1.414],
    [-1, 1, 1.414],
    [1, -1, 1.414],
    [-1, -1, 1.414]
  ];

  let iterations = 0;
  while (open.length > 0 && iterations < 2800) {
    iterations++;
    let bestIdx = 0;
    let bestF = fScore.get(open[0]) ?? Infinity;
    for (let i = 1; i < open.length; i++) {
      const f = fScore.get(open[i]) ?? Infinity;
      if (f < bestF) {
        bestF = f;
        bestIdx = i;
      }
    }

    const current = open.splice(bestIdx, 1)[0];
    inOpen.delete(current);

    if (current === goalKey) {
      const path = [];
      let node = current;
      while (node !== undefined && node !== startKey) {
        const gx = node % MAP_WIDTH;
        const gz = Math.floor(node / MAP_WIDTH);
        path.push(gridToWorld(gx, gz));
        node = cameFrom.get(node);
      }
      path.reverse();
      return path;
    }

    closed.add(current);
    const cx = current % MAP_WIDTH;
    const cz = Math.floor(current / MAP_WIDTH);

    for (const [dx, dz, cost] of dirs) {
      const nx = cx + dx;
      const nz = cz + dz;
      if (nx < 0 || nx >= MAP_WIDTH || nz < 0 || nz >= MAP_HEIGHT) continue;
      if (isSolidTile(nx, nz)) continue;
      // Prevent corner cutting on diagonals
      if (dx !== 0 && dz !== 0 && (isSolidTile(cx + dx, cz) || isSolidTile(cx, cz + dz))) {
        continue;
      }

      const nKey = key(nx, nz);
      if (closed.has(nKey)) continue;

      const tentativeG = (gScore.get(current) ?? Infinity) + cost;
      if (tentativeG < (gScore.get(nKey) ?? Infinity)) {
        cameFrom.set(nKey, current);
        gScore.set(nKey, tentativeG);
        const h = Math.hypot(goal.gx - nx, goal.gz - nz);
        fScore.set(nKey, tentativeG + h);
        if (!inOpen.has(nKey)) {
          open.push(nKey);
          inOpen.add(nKey);
        }
      }
    }
  }

  return [];
}
