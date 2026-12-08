-- StrikeOps 3D — Official Aseprite Lua Asset Generator
-- Usage:
--   aseprite -b --script aseprite/generate_all.lua
--
-- Generates editable .aseprite source files in aseprite/src/ AND exports
-- crisp PNG spritesheets + Aseprite JSON metadata into public/assets/pixel/.

local OUT_SRC = "aseprite/src"
local OUT_PUB = "public/assets/pixel"

app.fs.makeAllDirectories(OUT_SRC)
app.fs.makeAllDirectories(OUT_PUB)

local function hex(h, a)
  local r = (h >> 16) & 255
  local g = (h >> 8) & 255
  local b = h & 255
  return Color { r = r, g = g, b = b, a = a or 255 }
end

local function fillRect(img, x, y, w, h, c)
  for py = y, y + h - 1 do
    for px = x, x + w - 1 do
      if px >= 0 and px < img.width and py >= 0 and py < img.height then
        img:drawPixel(px, py, c)
      end
    end
  end
end

local function fillCircle(img, cx, cy, r, c)
  for py = math.floor(cy - r), math.ceil(cy + r) do
    for px = math.floor(cx - r), math.ceil(cx + r) do
      local dx = px - cx
      local dy = py - cy
      if dx * dx + dy * dy <= r * r then
        if px >= 0 and px < img.width and py >= 0 and py < img.height then
          img:drawPixel(px, py, c)
        end
      end
    end
  end
end

local function exportSprite(spr, name, isSheet)
  spr:saveAs(OUT_SRC .. "/" .. name .. ".aseprite")
  if isSheet then
    app.command.ExportSpriteSheet {
      ui = false,
      askOverwrite = false,
      type = SpriteSheetType.HORIZONTAL,
      textureFilename = OUT_PUB .. "/" .. name .. ".png",
      dataFilename = OUT_PUB .. "/" .. name .. ".json",
      dataFormat = SpriteSheetDataFormat.JSON_HASH,
      listTags = true
    }
  else
    spr:saveCopyAs(OUT_PUB .. "/" .. name .. ".png")
  end
  spr:close()
end

-- 1. Generate Character Spritesheets (4 Roles x 2 Teams, 4 walk frames of 32x32)
local ROLES = {
  { id = "duelist",    accent = 0xff4655, visor = 0xffb3ba },
  { id = "controller", accent = 0x8b5cf6, visor = 0xd8b4fe },
  { id = "initiator",  accent = 0x06b6d4, visor = 0x67e8f9 },
  { id = "sentinel",   accent = 0x10b981, visor = 0x6ee7b7 }
}

local TEAMS = {
  { id = "ct", armor = 0x243b5c, vest = 0x1a283d, helmet = 0x325582 },
  { id = "t",  armor = 0x5c3624, vest = 0x3d2419, helmet = 0x824a2e }
}

for _, role in ipairs(ROLES) do
  for _, team in ipairs(TEAMS) do
    local spr = Sprite(32, 32, ColorMode.RGB)
    for f = 1, 4 do
      if f > 1 then spr:newEmptyFrame() end
      local cel = spr.cels[f]
      local img = cel.image
      local stepShift = (f == 2 and 2) or (f == 4 and -2) or 0

      -- Boots (animated stride)
      fillRect(img, 11 + stepShift, 7, 5, 4, hex(0x161a20))
      fillRect(img, 11 - stepShift, 21, 5, 4, hex(0x161a20))

      -- Shoulders & Role Pauldrons
      fillRect(img, 9, 6, 10, 20, hex(team.armor))
      fillRect(img, 10, 5, 8, 4, hex(role.accent))
      fillRect(img, 10, 23, 8, 4, hex(role.accent))

      -- Tactical Vest
      fillRect(img, 11, 9, 9, 14, hex(team.vest))

      -- Helmet & Glowing Visor facing +X
      fillCircle(img, 15, 16, 6, hex(team.helmet))
      fillRect(img, 18, 12, 4, 8, hex(role.visor))

      -- Forward Tactical Arm
      fillRect(img, 18, 19, 8, 4, hex(team.armor))
      fillRect(img, 24, 19, 4, 3, hex(0x2b313a))
    end
    exportSprite(spr, "char-" .. role.id .. "-" .. team.id, true)
  end
end

-- 2. Generate 32x32 Map Tiles (Floor, Wall, Wall Top, Crate)
local function buildFloorTile()
  local spr = Sprite(32, 32, ColorMode.RGB)
  local img = spr.cels[1].image
  fillRect(img, 0, 0, 32, 32, hex(0xc7ae83))
  fillRect(img, 0, 0, 32, 1, hex(0xa88f64))
  fillRect(img, 0, 0, 1, 32, hex(0xa88f64))
  fillRect(img, 0, 16, 32, 1, hex(0xb3996e))
  fillRect(img, 16, 0, 1, 16, hex(0xb3996e))
  fillRect(img, 8, 16, 1, 16, hex(0xb3996e))
  exportSprite(spr, "tile-floor", false)
end

local function buildWallTile()
  local spr = Sprite(32, 32, ColorMode.RGB)
  local img = spr.cels[1].image
  fillRect(img, 0, 0, 32, 32, hex(0x8c7b65))
  for row = 0, 3 do
    local y = row * 8
    fillRect(img, 0, y, 32, 1, hex(0x594d3f))
    local off = (row % 2) * 8
    fillRect(img, off, y, 1, 8, hex(0x594d3f))
    fillRect(img, (off + 16) % 32, y, 1, 8, hex(0x594d3f))
  end
  exportSprite(spr, "tile-wall", false)
end

local function buildCrateTile()
  local spr = Sprite(32, 32, ColorMode.RGB)
  local img = spr.cels[1].image
  fillRect(img, 0, 0, 32, 32, hex(0x9a6d3e))
  fillRect(img, 0, 0, 32, 3, hex(0x634322))
  fillRect(img, 0, 29, 32, 3, hex(0x634322))
  fillRect(img, 0, 0, 3, 32, hex(0x634322))
  fillRect(img, 29, 0, 3, 32, hex(0x634322))
  for i = 4, 27 do
    img:drawPixel(i, i, hex(0x754f27))
    img:drawPixel(31 - i, i, hex(0x754f27))
  end
  exportSprite(spr, "tile-crate", false)
end

buildFloorTile()
buildWallTile()
buildCrateTile()

print("StrikeOps 3D Aseprite assets exported to " .. OUT_PUB)
