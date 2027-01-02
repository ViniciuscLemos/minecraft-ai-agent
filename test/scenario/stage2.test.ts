// Stage 2 against a real server: the skills from wood to a house, and the reflexes.
import type { Bot } from 'mineflayer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgentBot, runSkill } from '../../src/bot.ts';
import { house } from '../../src/skills/build.ts';
import { countItem, isLog } from '../../src/skills/context.ts';
import { Vec3 } from 'vec3';
import { joinPlayer, nextChat, sleep, startServer, VERSION, waitFor, type TestServer } from './harness.ts';

const PORT = 25602;
const BOT = 'Steve_AI';

let server: TestServer;
let owner: Bot;
let agent: Bot;

beforeAll(async () => {
  server = await startServer(PORT);
  owner = await joinPlayer('Tester', PORT);
  const greeting = nextChat(owner, BOT, /!help/);
  agent = createAgentBot({ host: 'localhost', port: PORT, version: VERSION, username: BOT, owners: ['Tester'] });
  await greeting;
  server.command(`tp ${BOT} 0 -60 0`);
  server.command('tp Tester -3 -60 -3');
  await waitFor(() => agent.entity.position.distanceTo(new Vec3(0.5, -60, 0.5)) < 2, 'the bot to be teleported');
});

afterAll(async () => {
  agent?.quit();
  owner?.quit();
  await server?.stop();
});

describe('skills', () => {
  it('chops a tree for logs', async () => {
    server.command('place feature minecraft:oak 7 -60 2');
    await waitFor(() => agent.findBlock({ matching: (b) => isLog(b.name), maxDistance: 16 }) !== null, 'the tree to show up');

    const result = await runSkill(agent, 'collect_wood', { amount: 3 });
    expect(result).toMatch(/^Got \d+ logs/);
    expect(countItem(agent, isLog)).toBeGreaterThanOrEqual(3);
  });

  it('says which tool is missing instead of punching stone', async () => {
    server.command('setblock 3 -60 -4 minecraft:stone');
    await sleep(500);
    const result = await runSkill(agent, 'mine', { block: 'stone', amount: 1 });
    expect(result).toBe('I need a wooden_pickaxe (or better) to mine stone.');
  });

  it('crafts a pickaxe from logs, making the planks, sticks and table on the way', async () => {
    const result = await runSkill(agent, 'craft', { item: 'wooden_pickaxe' });
    expect(result).toMatch(/^Crafted 1 wooden_pickaxe/);
    expect(agent.findBlock({ matching: agent.registry.blocksByName.crafting_table!.id, maxDistance: 8 })).not.toBeNull();
  });

  it('mines the stone once it has the pickaxe', async () => {
    const result = await runSkill(agent, 'mine', { block: 'stone', amount: 1 });
    expect(result).toMatch(/^Mined 1 stone/);
    expect(countItem(agent, (name) => name === 'cobblestone')).toBe(1);
  });

  it('explains what is missing to build a house', async () => {
    const result = await runSkill(agent, 'build', { structure: 'hut' });
    expect(result).toMatch(/^To build a hut I need \d+ more planks\.$/);
  });

  it('builds a small house from planks', async () => {
    server.command(`give ${BOT} minecraft:oak_planks 64`);
    await waitFor(() => countItem(agent, (name) => name === 'oak_planks') >= 64, 'the planks to arrive');

    const result = await runSkill(agent, 'build', { structure: 'hut', x: -8, y: -60, z: 4 });
    expect(result).toBe('Built a hut at -8 -60 4.');
    const corner = new Vec3(-8, -60, 4);
    const misplaced = house(4, 4, 2).blocks.filter((block) => agent.blockAt(corner.plus(block.at))?.name !== 'oak_planks');
    expect(misplaced).toEqual([]);
  }, 120_000);

  it('makes glass in a furnace it crafts and places itself, then glass panes', async () => {
    server.command(`give ${BOT} minecraft:cobblestone 8`);
    server.command(`give ${BOT} minecraft:sand 6`);
    await waitFor(() => countItem(agent, (name) => name === 'sand') >= 6, 'the sand to arrive');

    const result = await runSkill(agent, 'smelt', { item: 'sand', amount: 6 });
    expect(result).toMatch(/^Smelted 6 sand into glass/);
    expect(countItem(agent, (name) => name === 'glass')).toBe(6);
    expect(await runSkill(agent, 'craft', { item: 'glass_pane', amount: 16 })).toMatch(/^Crafted 16 glass_pane/);
  }, 150_000);

  it('drops what it is doing on !stop', async () => {
    server.command('place feature minecraft:oak 30 -60 30');
    await sleep(500);
    const working = runSkill(agent, 'collect_wood', { amount: 20 });
    await sleep(1500);
    owner.chat('!stop');
    expect(await working).toBe('Stopped.');
    await sleep(1000);
    expect(agent.pathfinder.isMoving()).toBe(false);
  });
});

describe('!sleep', () => {
  it('waits for the night, uses the bed it carries, gets up on !stop and sleeps until morning', async () => {
    server.command('time set 6000');
    await waitFor(() => agent.time.timeOfDay < 7000, 'the bot to see it is day');
    const early = nextChat(owner, BOT, /still day/);
    owner.chat('!sleep');
    await early;

    server.command('time set 13000');
    server.command(`give ${BOT} minecraft:red_bed`);
    await waitFor(() => agent.time.timeOfDay >= 13_000 && countItem(agent, (name) => name === 'red_bed') === 1, 'night and a bed');
    // the player is still up, so the night stays and so does the bot, until it's told to stop
    const inBed = nextChat(owner, BOT, /^In bed/, 30_000);
    owner.chat('!sleep');
    await inBed;
    expect(agent.isSleeping).toBe(true);
    owner.chat('!stop');
    await waitFor(() => !agent.isSleeping, 'the bot to get up');

    // now half the players are enough: the same bed, and the morning comes
    server.command('gamerule playersSleepingPercentage 50');
    const morning = nextChat(owner, BOT, /^Good morning/, 40_000);
    owner.chat('!sleep');
    await morning;
    expect(agent.isSleeping).toBe(false);
  }, 100_000);
});

describe('!store', () => {
  const inChest = async (pos: Vec3, name: string) => {
    const chest = await agent.openContainer(agent.blockAt(pos)!);
    const count = chest.containerCount(agent.registry.itemsByName[name]!.id, null);
    chest.close();
    await sleep(300);
    return count;
  };

  it('puts the haul in the chest, keeps the gear, and uses the next chest when one is full', async () => {
    const [near, far] = [new Vec3(22, -60, -20), new Vec3(26, -60, -20)];
    server.command(`clear ${BOT}`);
    server.command(`tp ${BOT} 20 -60 -20`);
    await waitFor(() => agent.entity.position.distanceTo(new Vec3(20.5, -60, -19.5)) < 2, 'the bot to be teleported');

    const none = nextChat(owner, BOT, /nothing to put away/);
    owner.chat('!store');
    await none;

    // the near one only has room for 10 more cobblestone
    server.command(`setblock ${near.x} ${near.y} ${near.z} minecraft:chest`);
    for (let slot = 0; slot < 27; slot++) {
      server.command(`item replace block ${near.x} ${near.y} ${near.z} container.${slot} with minecraft:cobblestone ${slot ? 64 : 54}`);
    }
    server.command(`setblock ${far.x} ${far.y} ${far.z} minecraft:barrel`);
    for (const given of ['cobblestone 70', 'dirt 5', 'stone_pickaxe', 'bread 3']) server.command(`give ${BOT} minecraft:${given}`);
    await waitFor(() => countItem(agent, (name) => name === 'bread') === 3 && agent.blockAt(far)?.name === 'barrel', 'the items and the barrel');

    const stored = nextChat(owner, BOT, /^Put /, 30_000);
    owner.chat('!store');
    expect(await stored).toBe('Put 70 cobblestone and 5 dirt in 2 chests.');
    const carried = agent.inventory.items().map((item) => `${item.count} ${item.name}`).sort();
    expect(carried).toEqual(['1 stone_pickaxe', '3 bread']);
    expect(await inChest(near, 'cobblestone')).toBe(27 * 64);
    expect(await inChest(far, 'cobblestone')).toBe(60);
    expect(await inChest(far, 'dirt')).toBe(5);

    // by name, even the food goes
    const bread = nextChat(owner, BOT, /^Put 2 bread/, 30_000);
    owner.chat('!store bread 2');
    await bread;
    expect(countItem(agent, (name) => name === 'bread')).toBe(1);
  }, 120_000);
});

describe('reflexes', () => {
  it('eats when it gets hungry', async () => {
    server.command(`give ${BOT} minecraft:bread 5`);
    // peaceful refills hunger by itself, so this one needs a real difficulty
    server.command('difficulty easy');
    server.command(`effect give ${BOT} minecraft:hunger 20 255`);
    await waitFor(() => agent.food < 14, 'the bot to get hungry', 30_000);
    await waitFor(() => countItem(agent, (name) => name === 'bread') < 5, 'the bot to eat some bread', 20_000);
    server.command(`effect clear ${BOT}`);
    server.command('difficulty peaceful');
  }, 60_000);
});
