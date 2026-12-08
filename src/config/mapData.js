export const TILE_SIZE = 2.6;

// 44 x 44 Tactical Layout inspired by uploaded Split blueprint:
//   ' ' = Void / Outside map silhouette (impassable, not rendered)
//   '#' = Stone Wall | 'C' = Tactical Crate | '.' = Floor
//   '2' = Attacker Side Spawn (Top-Center) | '1' = Defender Side Spawn (Bottom-Center)
//   'A' = Site A (Left)                    | 'B' = Site B (Right)
export const MAP_ROWS = [
  '                ##########                  ',
  '                #..2222..#                  ',
  '                #..2222..#                  ',
  '                #..2222..#                  ',
  '         ########..2222..###########        ',
  '         #......#..2222............#        ',
  '         #..C.......##.......C.....#        ',
  '         #..........##.............#        ',
  '         #####...#..##..######.....#        ',
  '             #...#..##..#    #.....#        ',
  '             #...#..##..#    #.....#        ',
  '     #########...#......#    #.....#####    ',
  '     #...........#......#    #.........#    ',
  '     #...C.......#..C...#    #....C....#    ',
  '     #...........#......######.........#    ',
  '     #####.......#...........#..####...#    ',
  '         #..######...C.......#..#  #...#    ',
  '    ######..#    #...........#..#  #...##   ',
  '    #.......#    #....##.....#..####....#   ',
  '    #.AAAA..######....##................#   ',
  '    #.AAAA..#.........##....########....#   ',
  '    #.A..A......C.....##....#      #....##  ',
  '    #.A.CA............##....#   ####.BBB.#  ',
  '    #.AAAA..###..######.....#   #....BBB.#  ',
  '    #.AAAA....#..#    #..C..#   #.C..B.B.#  ',
  '    #....C....#..#    #.....#   #....BBB.#  ',
  '    #.........#..#    #.....#####....BBB.#  ',
  '    #.........#..#    #..............BBB.#  ',
  '    #####.....#..######..............#####  ',
  '        #.....#.................C....#      ',
  '        #..C...........C.............#      ',
  '        #.....#......................#      ',
  '        #######..#....#####..#########      ',
  '              #..#....#   #..#              ',
  '              #..##########..#              ',
  '              #..............#              ',
  '              #...11111111...#              ',
  '              #...11111111...#              ',
  '              #...11111111...#              ',
  '              ####..1111..####              ',
  '                 #..1111..#                 ',
  '                 #........#                 ',
  '                 ##########                 ',
  '                                            '
];

export const MAP_HEIGHT = MAP_ROWS.length;
export const MAP_WIDTH = MAP_ROWS[0].length;

export function gridToWorld(gx, gz) {
  return {
    x: (gx - MAP_WIDTH / 2 + 0.5) * TILE_SIZE,
    z: (gz - MAP_HEIGHT / 2 + 0.5) * TILE_SIZE
  };
}

export function worldToGrid(x, z) {
  return {
    gx: Math.floor(x / TILE_SIZE + MAP_WIDTH / 2),
    gz: Math.floor(z / TILE_SIZE + MAP_HEIGHT / 2)
  };
}

export function getTile(gx, gz) {
  if (gz < 0 || gz >= MAP_HEIGHT || gx < 0 || gx >= MAP_WIDTH) {
    return '#';
  }
  return MAP_ROWS[gz][gx];
}

export function isVoidTile(gx, gz) {
  return getTile(gx, gz) === ' ';
}

export function isSolidTile(gx, gz) {
  const t = getTile(gx, gz);
  return t === '#' || t === 'C' || t === ' ';
}

export function extractMapData() {
  const ctSpawns = [];
  const tSpawns = [];
  const siteATiles = [];
  const siteBTiles = [];

  for (let gz = 0; gz < MAP_HEIGHT; gz++) {
    for (let gx = 0; gx < MAP_WIDTH; gx++) {
      const ch = MAP_ROWS[gz][gx];
      const pos = gridToWorld(gx, gz);
      if (ch === '1') ctSpawns.push(pos);
      if (ch === '2') tSpawns.push(pos);
      if (ch === 'A') siteATiles.push({ gx, gz, ...pos });
      if (ch === 'B') siteBTiles.push({ gx, gz, ...pos });
    }
  }

  const avg = (list) => ({
    x: list.reduce((s, p) => s + p.x, 0) / list.length,
    z: list.reduce((s, p) => s + p.z, 0) / list.length
  });

  const pickSpawns = (list) => {
    if (list.length <= 4) return list.slice();
    return [
      list[0],
      list[Math.floor((list.length - 1) * 0.33)],
      list[Math.floor((list.length - 1) * 0.66)],
      list[list.length - 1]
    ];
  };

  return {
    ctSpawns: pickSpawns(ctSpawns),
    tSpawns: pickSpawns(tSpawns),
    // Site A = Left Wing, Site B = Right Wing
    siteA: { id: 'A', center: avg(siteATiles), radius: TILE_SIZE * 2.55, tiles: siteATiles },
    siteB: { id: 'B', center: avg(siteBTiles), radius: TILE_SIZE * 2.55, tiles: siteBTiles },
    midCenter: gridToWorld(25, 22),
    lanes: {
      // Left Wing: A Lobby -> A Main -> Site A
      aLongSouth: gridToWorld(12, 13),
      aLongNorth: gridToWorld(11, 18),
      // Mid Catwalk -> A Tower / A Vent -> Site A
      aShort: gridToWorld(16, 22),
      // Mid Spine: Mid Bottom -> Mid Library -> Mid Top
      midSouth: gridToWorld(22, 16),
      midCenter: gridToWorld(25, 23),
      midNorth: gridToWorld(22, 30),
      // Right Wing: B Lobby -> B Main -> Site B
      bTunnelSouth: gridToWorld(32, 13),
      bTunnelNorth: gridToWorld(35, 19),
      // Mid Bend -> B Main / B Link
      bShort: gridToWorld(29, 19)
    },
    ctGuardPoints: [
      gridToWorld(11, 27), // Site A / A Link Defender anchor
      gridToWorld(24, 29), // Mid Top / Library Defender anchor
      gridToWorld(34, 29)  // Site B / B Tower Defender anchor
    ],
    tDefaultPoints: [
      gridToWorld(11, 14), // A Main Attacker control
      gridToWorld(23, 16), // Mid Bottom Attacker control
      gridToWorld(33, 14)  // B Main Attacker control
    ]
  };
}
