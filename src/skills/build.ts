// Building from a blueprint: a list of blocks (with a direction for stairs and doors),
// placed in an order where each one always has something to be placed against.
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { checkAborted, countItem, isLog, isPlanks, SkillError, sleep, walk, type SkillContext } from './context.ts';
import { blockNames, canReach, isTall, onlyMobInTheWay, placeAt, type Facing } from './place.ts';
import { levelSite, nearbyCorners, planSite, siteWork, type SitePlan } from './site.ts';

const { goals } = pathfinderPkg;

// "planks" and "log" accept any wood; anything else is an exact item name
export type Material = string;

export interface BlueprintBlock {
  // offset from the corner with the smallest x and z, at ground level (y = 0 is the first layer)
  at: Vec3;
  material: Material;
  facing?: Facing;
}

export interface Blueprint {
  name: string;
  width: number; // x
  depth: number; // z
  blocks: BlueprintBlock[];
  // height of the floor inside, where the bot stands to reach the roof (1 on a foundation)
  floorY?: number;
}

/** A plain box: walls with a door gap in the front and a flat roof. */
export function house(width = 5, depth = 5, wallHeight = 3, name = 'house'): Blueprint {
  const blocks: BlueprintBlock[] = [];
  const doorX = Math.floor(width / 2);
  for (let y = 0; y < wallHeight; y++) {
    for (let x = 0; x < width; x++) {
      for (let z = 0; z < depth; z++) {
        const edge = x === 0 || z === 0 || x === width - 1 || z === depth - 1;
        const door = z === 0 && x === doorX && y < 2;
        if (edge && !door) blocks.push({ at: new Vec3(x, y, z), material: 'planks' });
      }
    }
  }
  const center = new Vec3((width - 1) / 2, wallHeight, (depth - 1) / 2);
  const roof: Vec3[] = [];
  for (let x = 0; x < width; x++) for (let z = 0; z < depth; z++) roof.push(new Vec3(x, wallHeight, z));
  roof.sort((a, b) => ringOf(b, center) - ringOf(a, center));
  return { name, width, depth, blocks: [...blocks, ...roof.map((at) => ({ at, material: 'planks' as const }))] };
}

// how far from the middle, counted in rings, so the outer ring of the roof goes first
function ringOf(pos: Vec3, center: Vec3) {
  return Math.max(Math.abs(pos.x - center.x), Math.abs(pos.z - center.z));
}

/**
 * A cottage: log pillars and a log beam around the top, plank walls with glass windows,
 * a door, and a pitched roof of stairs that overhangs the walls on every side.
 */
export function cottage(width = 7, depth = 5): Blueprint {
  const blocks: BlueprintBlock[] = [];
  const add = (x: number, y: number, z: number, material: Material, facing?: Facing) =>
    blocks.push({ at: new Vec3(x, y, z), material, facing });
  const doorX = Math.floor(width / 2);
  const ridgeZ = Math.floor(depth / 2);
  const windows = new Set([`1,0`, `${width - 2},0`, `2,${depth - 1}`, `${width - 3},${depth - 1}`, `0,${ridgeZ}`, `${width - 1},${ridgeZ}`]);

  // walls, 3 high: logs in the corners, planks between them
  for (let y = 0; y < 3; y++) {
    for (let x = 0; x < width; x++) {
      for (let z = 0; z < depth; z++) {
        const edgeX = x === 0 || x === width - 1;
        const edgeZ = z === 0 || z === depth - 1;
        if (!edgeX && !edgeZ) continue;
        if (z === 0 && x === doorX && y < 2) continue; // the door goes in last
        if (y === 1 && windows.has(`${x},${z}`)) continue; // the panes go in after the walls
        add(x, y, z, edgeX && edgeZ ? 'log' : 'planks');
      }
    }
  }
  for (const key of windows) {
    const [x, z] = key.split(',').map(Number);
    add(x!, 1, z!, 'glass_pane');
  }

  // a log beam all around the top of the walls
  for (let x = 0; x < width; x++) {
    for (let z = 0; z < depth; z++) {
      if (x === 0 || z === 0 || x === width - 1 || z === depth - 1) add(x, 3, z, 'log');
    }
  }

  // the two triangles of the gable ends
  for (let level = 1; level <= ridgeZ; level++) {
    for (let z = level; z < depth - level; z++) {
      add(0, 3 + level, z, 'planks');
      add(width - 1, 3 + level, z, 'planks');
    }
  }

  // the roof: rows of stairs going up from both sides, one block past the walls, and
  // planks along the ridge
  for (let level = 0; level <= ridgeZ; level++) {
    for (let x = -1; x <= width; x++) {
      add(x, 3 + level, level - 1, 'oak_stairs', 'south');
      add(x, 3 + level, depth - level, 'oak_stairs', 'north');
    }
  }
  for (let x = -1; x <= width; x++) add(x, 4 + ridgeZ, ridgeZ, 'planks');

  add(doorX, 0, 0, 'oak_door', 'south');
  return { name: 'cottage', width, depth, blocks };
}

export interface Palette {
  foundation: string;
  frame: string; // logs
  walls: string;
  floor: string;
  roof: string; // stairs
  ridge: string;
  door: string;
}

export const DEFAULT_PALETTE: Palette = {
  foundation: 'cobblestone',
  frame: 'oak_log',
  walls: 'birch_planks',
  floor: 'oak_planks',
  roof: 'spruce_stairs',
  ridge: 'spruce_planks',
  door: 'spruce_door',
};

/**
 * A farmhouse: a cobblestone foundation with a step up to the door, a log frame, pale
 * plank walls with double windows, a dark pitched roof that overhangs on every side, a
 * stone chimney on one gable, torches by the door, and a crafting table, a furnace and
 * a chest inside. Everything is within reach from the ground or from the floor inside.
 */
export function farmhouse(palette: Palette = DEFAULT_PALETTE): Blueprint {
  const width = 9;
  const depth = 5;
  const blocks: BlueprintBlock[] = [];
  const taken = new Set<string>();
  const add = (x: number, y: number, z: number, material: Material, facing?: Facing) => {
    const key = `${x},${y},${z}`;
    if (taken.has(key)) return;
    taken.add(key);
    blocks.push({ at: new Vec3(x, y, z), material, facing });
  };
  const doorX = 4;
  const ridgeZ = 2;
  const chimney = (x: number, z: number) => x === width - 1 && z === ridgeZ;
  const edge = (x: number, z: number) => x === 0 || z === 0 || x === width - 1 || z === depth - 1;
  const windows = new Set(['1,0', '2,0', '6,0', '7,0', '2,4', '3,4', '5,4', '6,4', '0,2']);

  // the chimney is added first so nothing else takes its spots
  for (let y = 0; y <= 7; y++) add(width - 1, y, ridgeZ, 'cobblestone');

  // foundation all around, a floor inside, and a step in front of the door
  for (let x = 0; x < width; x++) {
    for (let z = 0; z < depth; z++) add(x, 0, z, edge(x, z) ? palette.foundation : palette.floor);
  }
  add(doorX, 0, -1, palette.roof, 'south');

  // walls, 2 high: logs in the corners, double windows
  for (let y = 1; y <= 2; y++) {
    for (let x = 0; x < width; x++) {
      for (let z = 0; z < depth; z++) {
        if (!edge(x, z) || chimney(x, z)) continue;
        if (z === 0 && x === doorX) continue;
        if (y === 2 && windows.has(`${x},${z}`)) continue;
        const corner = (x === 0 || x === width - 1) && (z === 0 || z === depth - 1);
        add(x, y, z, corner ? palette.frame : palette.walls);
      }
    }
  }
  for (const key of windows) {
    const [x, z] = key.split(',').map(Number);
    add(x!, 2, z!, 'glass_pane');
  }

  // a log beam around the top of the walls
  for (let x = 0; x < width; x++) {
    for (let z = 0; z < depth; z++) if (edge(x, z)) add(x, 3, z, palette.frame);
  }

  // gables, with a little window in the one without the chimney
  add(0, 4, ridgeZ, 'glass_pane');
  for (let level = 1; level <= ridgeZ; level++) {
    for (let z = level; z < depth - level; z++) {
      add(0, 3 + level, z, palette.walls);
      add(width - 1, 3 + level, z, palette.walls);
    }
  }

  // the roof: stairs going up from both sides, one block past the walls, then the ridge
  for (let level = 0; level <= ridgeZ; level++) {
    for (let x = -1; x <= width; x++) {
      add(x, 3 + level, level - 1, palette.roof, 'south');
      add(x, 3 + level, depth - level, palette.roof, 'north');
    }
  }
  for (let x = -1; x <= width; x++) add(x, 4 + ridgeZ, ridgeZ, palette.ridge);

  // torches by the door and inside, then the furniture
  add(doorX - 1, 2, -1, 'torch');
  add(doorX + 1, 2, -1, 'torch');
  add(doorX, 2, depth - 2, 'torch');
  add(1, 1, depth - 2, 'crafting_table');
  add(2, 1, depth - 2, 'furnace');
  add(width - 2, 1, depth - 2, 'chest');

  add(doorX, 1, 0, palette.door, 'south');
  return { name: 'farmhouse', width, depth, blocks, floorY: 1 };
}

// the palette only changes the farmhouse; the small ones are made of whatever planks it has
export const BLUEPRINTS: Record<string, (palette?: Palette) => Blueprint> = {
  farmhouse: (palette) => farmhouse(palette),
  cottage: () => cottage(),
  house: () => house(),
  hut: () => house(4, 4, 2, 'hut'),
};

// for counting items in the inventory
const matches = (material: Material) => (name: string) =>
  material === 'planks' ? isPlanks(name) : material === 'log' ? isLog(name) : name === material;

// for checking blocks already in the world (a torch item becomes a wall_torch block)
const isPlaced = (material: Material, blockName: string) =>
  material === 'planks' || material === 'log' ? matches(material)(blockName) : blockNames(material).includes(blockName);

// furniture, torches and the door go in after the house itself, the door last of all:
// the gap it fills is the way in and out
function phase(material: Material) {
  if (material.endsWith('_door')) return 2;
  if (/torch|chest|furnace|crafting_table/.test(material)) return 1;
  return 0;
}

/** How many of each material these blocks take. */
export function materialsNeeded(blocks: BlueprintBlock[]) {
  const needed = new Map<Material, number>();
  for (const block of blocks) needed.set(block.material, (needed.get(block.material) ?? 0) + 1);
  return needed;
}

export interface Lack {
  material: Material;
  lack: number;
}

/** What these blocks take that the inventory doesn't have yet. */
export function materialsLacking(blocks: BlueprintBlock[], items: { name: string; count: number }[]): Lack[] {
  return [...materialsNeeded(blocks)]
    .map(([material, count]) => {
      const has = items.filter((item) => matches(material)(item.name)).reduce((sum, item) => sum + item.count, 0);
      return { material, lack: count - has };
    })
    .filter(({ lack }) => lack > 0);
}

/** The answer to "!need hut": the shopping list, without starting the build. */
export function needLine(name: string, items: { name: string; count: number }[]) {
  const make = Object.hasOwn(BLUEPRINTS, name) ? BLUEPRINTS[name] : undefined;
  if (!make) return `I don't know how to build a "${name}". I can build: ${Object.keys(BLUEPRINTS).join(', ')}.`;
  const { blocks } = make();
  const lacking = materialsLacking(blocks, items);
  // no "more" before each one: the farmhouse's list has to fit in a 256 character message
  return lacking.length
    ? `A ${name} takes ${blocks.length} blocks. I still need ${lacking.map(({ material, lack }) => `${lack} ${material}`).join(', ')}.`
    : `I have everything for a ${name}. !build ${name} starts it.`;
}

// where a build stopped halfway (out of blocks, a path that took too long...): asked again
// it goes back to finish that house instead of looking for new ground. A survival run
// once left half a farmhouse on the surface and then tried to start over in a cave.
const unfinished = new WeakMap<object, { name: string; corner: Vec3 }>();

export async function build(ctx: SkillContext, name: string, origin?: Vec3, palette?: Palette) {
  const { bot } = ctx;
  const make = BLUEPRINTS[name.toLowerCase()];
  if (!make) throw new SkillError(`I don't know how to build a "${name}". I can build: ${Object.keys(BLUEPRINTS).join(', ')}.`);
  const blueprint = make(palette);

  const started = origin ? undefined : unfinished.get(bot);
  const resume = started?.name === blueprint.name ? started.corner : undefined;
  const site = origin || resume ? undefined : findSpotOrGoBack(ctx, blueprint);
  const corner = origin?.floored() ?? resume ?? site!.corner;
  const todo = blueprint.blocks
    .map((block) => ({ ...block, pos: corner.plus(block.at) }))
    .filter((block) => !isPlaced(block.material, bot.blockAt(block.pos)?.name ?? ''));

  const lacking = materialsLacking(todo, bot.inventory.items());
  if (lacking.length) {
    const list = lacking.map(({ material, lack }) => `${lack} more ${material}`).join(', ');
    throw new SkillError(`To build a ${blueprint.name} I need ${list}.`);
  }

  // only once it knows it has everything: no point digging up the ground for nothing
  if (site) await levelSite(ctx, site);
  ctx.log(`${resume ? 'back to the' : 'building a'} ${blueprint.name} at ${corner} (${todo.length} blocks)`);
  unfinished.set(bot, { name: blueprint.name, corner });
  const total = todo.length;
  let placed = 0;
  const waited = new Map<string, number>();
  while (todo.length) {
    checkAborted(ctx);
    const index = nextBlock(ctx, todo);
    if (index === -1) throw new SkillError(`I can't figure out how to place the rest of the ${blueprint.name}.`);
    const [block] = todo.splice(index, 1);
    await standFor(ctx, block!.pos, corner, blueprint, block!.material);
    const item = bot.inventory.items().find((it) => matches(block!.material)(it.name));
    if (!item) throw new SkillError(`I ran out of ${block!.material} halfway through.`);
    // in a normal world sheep and pigs walk into the half-built house; that block waits
    // for later instead of the whole build stopping
    const key = block!.pos.toString();
    const mobInTheWay =
      onlyMobInTheWay(ctx, block!.pos) || (isTall(block!.material) && onlyMobInTheWay(ctx, block!.pos.offset(0, 1, 0)));
    if (mobInTheWay && (waited.get(key) ?? 0) < 10) {
      waited.set(key, (waited.get(key) ?? 0) + 1);
      todo.push(block!);
      await sleep(500);
      continue;
    }
    // the ground was cleared before, so a block here now is one the pathfinder put down to
    // climb (dirt, granite...) or a sapling that dropped in: it goes, the house block stays
    const intruder = bot.blockAt(block!.pos);
    if (intruder && /^(dirt|grass_block|granite|diorite|andesite|tuff|cobbled_deepslate|.*_sapling)$/.test(intruder.name)) {
      await bot.dig(intruder, true);
    }
    await placeAt(ctx, item.name, block!.pos, block!.facing);
    placed++;
    if (placed % 15 === 0 || todo.length === 0) ctx.log(`placed ${placed} of ${total} blocks`);
  }
  unfinished.delete(bot);
  return `Built a ${blueprint.name} at ${corner.x} ${corner.y} ${corner.z}.`;
}

/**
 * Which block to place next: one on the lowest layer left that already has a neighbour
 * to go against, the closest to the bot first so it doesn't keep walking around the
 * house. Furniture, torches and the door come after the rest (see phase).
 */
function nextBlock(ctx: SkillContext, todo: (BlueprintBlock & { pos: Vec3 })[]) {
  const here = ctx.bot.entity.position;
  const current = Math.min(...todo.map((block) => phase(block.material)));
  let best = -1;
  let bestScore = Infinity;
  todo.forEach((block, i) => {
    if (phase(block.material) !== current) return;
    if (!hasSupport(ctx, block.pos)) return;
    // a layer costs more than any walk, so it still builds bottom up
    const score = block.pos.y * 1000 + block.pos.distanceTo(here);
    if (score < bestScore) {
      best = i;
      bestScore = score;
    }
  });
  return best;
}

const NEIGHBOURS = [new Vec3(0, -1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1), new Vec3(0, 1, 0)];

function hasSupport(ctx: SkillContext, pos: Vec3) {
  return NEIGHBOURS.some((dir) => ctx.bot.blockAt(pos.plus(dir))?.boundingBox === 'block');
}

/**
 * The ground to build on: the closest spot that is already flat and empty, or else the
 * one that takes the least digging and filling to get there (weighed against the walk).
 */
function findSpot(ctx: SkillContext, blueprint: Blueprint, feet = ctx.bot.entity.position.floored()): SitePlan {
  const blockAt = (pos: Vec3) => ctx.bot.blockAt(pos);
  let best: SitePlan | undefined;
  let bestScore = Infinity;
  const dirt = countItem(ctx.bot, (n) => n === 'dirt');
  for (const corner of nearbyCorners(blockAt, feet, blueprint.width, blueprint.depth)) {
    const plan = planSite(blockAt, corner, blueprint.width, blueprint.depth);
    // grass and dirt it digs up come back as dirt, and that's what the holes are filled with
    if (!plan || plan.fill.length > dirt + plan.cut.filter((p) => /dirt|grass_block|podzol/.test(blockAt(p)?.name ?? '')).length) continue;
    const score = siteWork(plan) + corner.distanceTo(feet) / 2;
    if (siteWork(plan) === 0) return plan;
    if (score < bestScore) {
      best = plan;
      bestScore = score;
    }
  }
  if (!best) throw new SkillError(`There's no ${blueprint.width}x${blueprint.depth} spot near me I can clear for the ${blueprint.name}.`);
  return best;
}

/**
 * After mining it often ends at the bottom of its own stairs or deep in a forest, with no
 * flat ground in reach; the spawn point was open enough to start from, so it looks there.
 */
function findSpotOrGoBack(ctx: SkillContext, blueprint: Blueprint): SitePlan {
  try {
    return findSpot(ctx, blueprint);
  } catch (error) {
    const spawn = ctx.bot.spawnPoint?.floored();
    if (!spawn || spawn.distanceTo(ctx.bot.entity.position) < 16) throw error;
    ctx.log(`nothing flat around here, looking near ${spawn} where I started`);
    return findSpot(ctx, blueprint, spawn);
  }
}

/** Whether pos is inside the footprint (grown by `margin` blocks on every side). */
function contains(corner: Vec3, blueprint: Blueprint, pos: Vec3, margin = 0) {
  return (
    pos.x >= corner.x - margin && pos.x < corner.x + blueprint.width + margin &&
    pos.z >= corner.z - margin && pos.z < corner.z + blueprint.depth + margin
  );
}

/**
 * Moves to a spot where it can reach `pos` without standing in its way: outside the
 * walls when that's in reach, otherwise inside, under the roof (the top of the roof is
 * too high to reach from the ground outside).
 */
async function standFor(ctx: SkillContext, pos: Vec3, corner: Vec3, blueprint: Blueprint, material?: string) {
  const { bot } = ctx;
  const here = bot.entity.position;
  const insideNow = contains(corner, blueprint, here.floored());
  const roofLevel = pos.y - corner.y >= (blueprint.floorY ?? 0) + 3;
  // a door fills the block above as well, so the bot can't stand in either
  const tall = material !== undefined && isTall(material);
  const blocked = (feet: Vec3) => inTheWay(feet, pos) || (tall && inTheWay(feet, pos.offset(0, 1, 0)));
  if (canReach(here, pos) && !blocked(here) && (!insideNow || roofLevel)) return;

  const free = (s: Vec3) =>
    bot.blockAt(s)?.boundingBox === 'empty' && bot.blockAt(s.offset(0, 1, 0))?.boundingBox === 'empty';
  const spots = [outsideSpot(pos, corner, blueprint), ...insideSpots(pos, corner, blueprint)].filter(free);
  const spot = spots.find((s) => canReach(s.offset(0.5, 0, 0.5), pos) && !blocked(s.offset(0.5, 0, 0.5)));
  if (!spot) throw new SkillError(`I can't find a place to stand to reach ${pos.x} ${pos.y} ${pos.z}.`);
  if (here.floored().equals(spot)) return;
  await walk(ctx, new goals.GoalBlock(spot.x, spot.y, spot.z), 'a spot next to the house');
}

// standing right next to the spot, its hitbox can be where the block has to go
function inTheWay(feet: Vec3, pos: Vec3) {
  if (pos.y >= Math.floor(feet.y) + 2 || pos.y < Math.floor(feet.y) - 1) return false;
  return Math.hypot(feet.x - (pos.x + 0.5), feet.z - (pos.z + 0.5)) < 1.5;
}

/** Floor cells inside the walls, closest to the block first. */
function insideSpots(pos: Vec3, corner: Vec3, blueprint: Blueprint) {
  const spots: Vec3[] = [];
  for (let x = 1; x < blueprint.width - 1; x++) {
    for (let z = 1; z < blueprint.depth - 1; z++) spots.push(corner.offset(x, blueprint.floorY ?? 0, z));
  }
  const flat = (s: Vec3) => Math.hypot(s.x - pos.x, s.z - pos.z);
  return spots.sort((a, b) => flat(a) - flat(b));
}

/**
 * The ground spot outside the wall that is closest to `pos`. Two blocks out, not one:
 * standing right against the wall, its hitbox can touch the spot and the server
 * refuses the block.
 */
export function outsideSpot(pos: Vec3, corner: Vec3, blueprint: { width: number; depth: number }) {
  const { width, depth } = blueprint;
  const GAP = 2;
  const clampX = Math.min(Math.max(pos.x, corner.x), corner.x + width - 1);
  const clampZ = Math.min(Math.max(pos.z, corner.z), corner.z + depth - 1);
  const sides = [
    { gap: pos.x - corner.x, spot: new Vec3(corner.x - GAP, corner.y, clampZ) },
    { gap: corner.x + width - 1 - pos.x, spot: new Vec3(corner.x + width - 1 + GAP, corner.y, clampZ) },
    { gap: pos.z - corner.z, spot: new Vec3(clampX, corner.y, corner.z - GAP) },
    { gap: corner.z + depth - 1 - pos.z, spot: new Vec3(clampX, corner.y, corner.z + depth - 1 + GAP) },
  ];
  return sides.sort((a, b) => a.gap - b.gap)[0]!.spot;
}
