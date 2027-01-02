import { describe, expect, it } from 'vitest';
import { canCommand, HELP, helpLines, parseCommand } from '../src/commands.ts';
import { loadConfig } from '../src/config.ts';
import { loadPlaces, markPlace, MAX_PLACES, nearestLine, placesLine, renamePlace, savePlaces, unmarkPlace, type Places } from '../src/places.ts';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('parseCommand', () => {
  it('keeps a plain words request whole for the planner', () => {
    expect(parseCommand('!do get some wood and make a furnace')).toEqual({
      ok: true,
      command: { name: 'do', request: 'get some wood and make a furnace' },
    });
    expect(parseCommand('!do')).toEqual({ ok: false, error: 'Use !do <what you want, in plain words>' });
  });

  it('ignores normal chat', () => {
    expect(parseCommand('hello there')).toBeNull();
    expect(parseCommand('')).toBeNull();
  });

  it('reads simple commands and their aliases, any case', () => {
    expect(parseCommand('!follow')).toEqual({ ok: true, command: { name: 'follow' } });
    expect(parseCommand('  !STOP ')).toEqual({ ok: true, command: { name: 'stop' } });
    expect(parseCommand('!here')).toEqual({ ok: true, command: { name: 'come' } });
    expect(parseCommand('!inv')).toEqual({ ok: true, command: { name: 'inventory' } });
    expect(parseCommand('!bed')).toEqual({ ok: true, command: { name: 'sleep' } });
    expect(helpLines('sleep')).toHaveLength(1);
  });

  it('give with or without an amount', () => {
    expect(parseCommand('!give oak log 10')).toEqual({ ok: true, command: { name: 'give', item: 'oak log', amount: 10 } });
    expect(parseCommand('!give Cobblestone')).toEqual({ ok: true, command: { name: 'give', item: 'cobblestone' } });
    expect(parseCommand('!give')).toEqual({ ok: false, error: 'Use !give <item> [how many], like !give logs 10' });
    expect(parseCommand('!give stick 0')).toMatchObject({ ok: false });
    expect(helpLines('give')).toHaveLength(1);
  });

  it('store takes everything, one thing or some of it', () => {
    expect(parseCommand('!store')).toEqual({ ok: true, command: { name: 'store' } });
    expect(parseCommand('!deposit Oak Log')).toEqual({ ok: true, command: { name: 'store', item: 'oak log' } });
    expect(parseCommand('!store cobble 64')).toEqual({ ok: true, command: { name: 'store', item: 'cobble', amount: 64 } });
    for (const bad of ['!store 64', '!store dirt 0']) expect(parseCommand(bad), bad).toMatchObject({ ok: false });
    expect(helpLines('store')).toHaveLength(1);
  });

  it('need takes one structure', () => {
    expect(parseCommand('!need Farmhouse')).toEqual({ ok: true, command: { name: 'need', structure: 'farmhouse' } });
    expect(parseCommand('!need')).toEqual({ ok: false, error: 'Use !need <farmhouse|cottage|house|hut>' });
    expect(helpLines('need')).toHaveLength(1);
  });

  it('goto with 2 or 3 numbers', () => {
    expect(parseCommand('!goto 10 -20')).toEqual({ ok: true, command: { name: 'goto', x: 10, y: null, z: -20 } });
    expect(parseCommand('!goto 1.5 64 3')).toEqual({ ok: true, command: { name: 'goto', x: 1.5, y: 64, z: 3 } });
  });

  it('explains what went wrong', () => {
    expect(parseCommand('!goto 10, 64, -20')).toEqual({ ok: true, command: { name: 'goto', x: 10, y: 64, z: -20 } });
    expect(parseCommand('!goto XYZ: 10.5 / 64 / -20.3')).toEqual({ ok: true, command: { name: 'goto', x: 10.5, y: 64, z: -20.3 } });
    expect(parseCommand('!goto 10,-20')).toEqual({ ok: true, command: { name: 'goto', x: 10, y: null, z: -20 } });
    expect(parseCommand('!goto 10')).toEqual({ ok: false, error: 'Use !goto <x> <z> or !goto <x> <y> <z>' });
    expect(parseCommand('!goto a b')).toMatchObject({ ok: false });
    expect(parseCommand('!dance')).toEqual({ ok: false, error: 'I don\'t know "!dance". Try !help' });
    expect(parseCommand('!folow')).toEqual({ ok: false, error: 'I don\'t know "!folow". Did you mean !follow?' });
    expect(parseCommand('!crfat stick')).toEqual({ ok: false, error: 'I don\'t know "!crfat". Did you mean !craft?' });
  });
});

describe('skill commands', () => {
  it('turn the words after the command into skill arguments', () => {
    expect(parseCommand('!wood 6')).toEqual({ ok: true, command: { name: 'skill', skill: 'collect_wood', args: { amount: 6 } } });
    expect(parseCommand('!craft wooden_pickaxe')).toEqual({
      ok: true,
      command: { name: 'skill', skill: 'craft', args: { item: 'wooden_pickaxe', amount: 1 } },
    });
    expect(parseCommand('!mine stone 3')).toMatchObject({ command: { skill: 'mine', args: { block: 'stone', amount: 3 } } });
    expect(parseCommand('!BUILD house')).toMatchObject({ command: { skill: 'build', args: { structure: 'house' } } });
  });

  it('take item names with spaces, the way people type them', () => {
    expect(parseCommand('!craft wooden pickaxe 2')).toMatchObject({ command: { args: { item: 'wooden_pickaxe', amount: 2 } } });
    expect(parseCommand('!mine Iron Ore')).toMatchObject({ command: { args: { block: 'iron_ore', amount: 1 } } });
    expect(parseCommand('!place crafting table')).toMatchObject({ command: { args: { item: 'crafting_table' } } });
  });

  it('have sensible defaults', () => {
    expect(parseCommand('!chop')).toMatchObject({ command: { skill: 'collect_wood', args: { amount: 4 } } });
  });

  it('say how to use them when the arguments are wrong', () => {
    expect(parseCommand('!craft')).toEqual({ ok: false, error: 'Use !craft <item> [how many]' });
    expect(parseCommand('!wood lots')).toEqual({ ok: false, error: 'Use !wood <how many logs>' });
    expect(parseCommand('!mine stone 999')).toEqual({ ok: false, error: 'Use !mine <block> [how many]' });
  });
});

describe('help', () => {
  it('can be about one command', () => {
    expect(parseCommand('!help craft')).toEqual({ ok: true, command: { name: 'help', topic: 'craft' } });
    expect(helpLines('craft')).toEqual(['!craft <item> [n] - craft something, like !craft wooden_pickaxe']);
    expect(helpLines('!GOTO')).toEqual(['!goto <x> <z> or !goto <x> <y> <z> - walk to a place (or !goto home, after !mark home)']);
    // an alias finds the command it stands for
    expect(helpLines('inv')).toEqual(['!inventory - list what it carries']);
  });

  it('gives the whole list without a topic or with one it does not know', () => {
    expect(parseCommand('!help')).toEqual({ ok: true, command: { name: 'help' } });
    expect(helpLines()).toBe(HELP);
    expect(helpLines('dance')).toBe(HELP);
  });
});

describe('marked places', () => {
  it('!mark and !goto take a name', () => {
    expect(parseCommand('!mark Home')).toEqual({ ok: true, command: { name: 'mark', place: 'home' } });
    expect(parseCommand('!goto home')).toEqual({ ok: true, command: { name: 'goto', place: 'home' } });
    expect(parseCommand('!places')).toEqual({ ok: true, command: { name: 'places' } });
    // a number is still a coordinate, and a name is one word
    expect(parseCommand('!goto 10')).toMatchObject({ ok: false });
    expect(parseCommand('!mark')).toEqual({ ok: false, error: 'Use !mark <name>, one word like !mark home' });
    expect(parseCommand('!mark my house')).toMatchObject({ ok: false });
    expect(parseCommand('!mark 42')).toMatchObject({ ok: false });
  });

  it('!mark also takes coordinates, typed or pasted from F3', () => {
    expect(parseCommand('!mark Village 120 70 -340')).toEqual(
      { ok: true, command: { name: 'mark', place: 'village', spot: { x: 120, y: 70, z: -340 } } });
    expect(parseCommand('!mark village XYZ: 120.5 / 70 / -340.3')).toEqual(
      { ok: true, command: { name: 'mark', place: 'village', spot: { x: 120.5, y: 70, z: -340.3 } } });
    expect(parseCommand('!mark village 120, 70, -340')).toMatchObject({ ok: true });
    // a spot needs the height too, and the name still comes first
    const usage = 'Use !mark <name> or !mark <name> <x> <y> <z>, like !mark village 120 70 -340';
    expect(parseCommand('!mark village 120 -340')).toEqual({ ok: false, error: usage });
    expect(parseCommand('!mark 120 70 -340')).toEqual({ ok: false, error: usage });
    expect(parseCommand('!mark village up 70 -340')).toEqual({ ok: false, error: usage });
    // and it's rounded down to the block like any other mark
    const places: Places = {};
    markPlace(places, 'village', { x: 120.5, y: 70, z: -340.3 });
    expect(places.village).toEqual({ x: 120, y: 70, z: -341 });
  });

  it('are kept in a file, rounded down to the block', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'places-')), 'places.json');
    expect(loadPlaces(file)).toEqual({});
    const places: Places = {};
    expect(markPlace(places, 'home', { x: 10.7, y: 64, z: -20.2 })).toBeNull();
    markPlace(places, 'mine', { x: 3, y: 12, z: 40 });
    savePlaces(file, places);
    expect(loadPlaces(file)).toEqual({ home: { x: 10, y: 64, z: -21 }, mine: { x: 3, y: 12, z: 40 } });
    expect(placesLine(places)).toBe('home (10 64 -21), mine (3 12 40)');
    expect(placesLine({})).toContain('!mark <name>');
    // a broken file or a bad entry doesn't stop the bot
    writeFileSync(file, '{"home": {"x": 1, "y": 2}, "ok": {"x": 1, "y": 2, "z": 3}}');
    expect(loadPlaces(file)).toEqual({ ok: { x: 1, y: 2, z: 3 } });
    writeFileSync(file, 'not json');
    expect(loadPlaces(file)).toEqual({});
  });

  it('can be forgotten', () => {
    expect(parseCommand('!unmark Home')).toEqual({ ok: true, command: { name: 'unmark', place: 'home' } });
    expect(parseCommand('!forget mine')).toEqual({ ok: true, command: { name: 'unmark', place: 'mine' } });
    expect(parseCommand('!unmark')).toEqual({ ok: false, error: 'Use !unmark <name>, one word like !unmark home' });
    const places: Places = { home: { x: 0, y: 64, z: 0 }, mine: { x: 3, y: 12, z: 40 } };
    expect(unmarkPlace(places, 'home')).toBeNull();
    expect(Object.keys(places)).toEqual(['mine']);
    expect(unmarkPlace(places, 'home')).toBe("I don't know a place called home.");
  });

  it('can get another name and keep the spot', () => {
    expect(parseCommand('!rename Base home')).toEqual({ ok: true, command: { name: 'rename', from: 'base', to: 'home' } });
    expect(parseCommand('!rename base')).toEqual({ ok: false, error: 'Use !rename <old name> <new name>, like !rename base home' });
    expect(parseCommand('!rename base my home')).toMatchObject({ ok: false });
    expect(parseCommand('!rename base 42')).toMatchObject({ ok: false });
    const places: Places = { base: { x: 10, y: 64, z: -20 }, mine: { x: 3, y: 12, z: 40 } };
    expect(renamePlace(places, 'base', 'home')).toBeNull();
    expect(places).toEqual({ mine: { x: 3, y: 12, z: 40 }, home: { x: 10, y: 64, z: -20 } });
    expect(renamePlace(places, 'base', 'farm')).toBe("I don't know a place called base.");
    expect(renamePlace(places, 'home', 'home')).toBe("It's already called home.");
    // taking a name in use would lose that place without asking
    expect(renamePlace(places, 'home', 'mine')).toBe("There's already a place called mine. !unmark mine first.");
    expect(places.mine).toEqual({ x: 3, y: 12, z: 40 });
    expect(helpLines('rename')).toEqual(['!rename <old> <new> - give a marked place another name, like !rename base home']);
  });

  it('are listed nearest first when the bot knows where it is', () => {
    const places: Places = { farm: { x: 100, y: 64, z: 0 }, home: { x: 10, y: 64, z: 0 }, mine: { x: 0, y: 34, z: 40 } };
    expect(placesLine(places, { x: 0.5, y: 64, z: 0.5 }))
      .toBe('home (10 64 0, 10 blocks), mine (0 34 40, 50 blocks), farm (100 64 0, 100 blocks)');
  });

  it('!where says how far and which way from the nearest one', () => {
    const places: Places = { home: { x: 0, y: 64, z: 0 }, mine: { x: 200, y: 12, z: 0 } };
    // north is -z, east is +x
    expect(nearestLine(places, { x: 0.5, y: 64, z: -20 })).toBe('20 blocks north of home');
    expect(nearestLine(places, { x: 9, y: 64, z: 9 })).toBe('13 blocks south-east of home');
    expect(nearestLine(places, { x: 170, y: 20, z: 0 })).toBe('31 blocks west of mine');
    expect(nearestLine(places, { x: 1, y: 64, z: 1 })).toBe('right at home');
    expect(nearestLine({}, { x: 0, y: 64, z: 0 })).toBe('');
  });

  it('has a limit, but a name already marked can be moved', () => {
    const places: Places = Object.fromEntries(Array.from({ length: MAX_PLACES }, (_, i) => [`p${i}`, { x: 0, y: 0, z: 0 }]));
    expect(markPlace(places, 'one_more', { x: 1, y: 1, z: 1 })).toContain('Mark over an old name');
    expect(markPlace(places, 'p0', { x: 1, y: 1, z: 1 })).toBeNull();
    expect(places.p0).toEqual({ x: 1, y: 1, z: 1 });
  });
});

describe('canCommand', () => {
  it('anyone when there is no owner list', () => {
    expect(canCommand('Someone', [])).toBe(true);
  });

  it('only the owners otherwise, ignoring case', () => {
    expect(canCommand('vinicius', ['Vinicius'])).toBe(true);
    expect(canCommand('Other', ['Vinicius'])).toBe(false);
  });
});

describe('loadConfig', () => {
  it('has defaults for the local server', () => {
    expect(loadConfig({})).toEqual({ host: 'localhost', port: 25565, version: '1.21.1', username: 'Steve_AI', owners: [], planner: 'ai' });
  });

  it('reads the owner list and rejects bad values', () => {
    expect(loadConfig({ BOT_OWNERS: ' Ana, Vinicius ,' }).owners).toEqual(['Ana', 'Vinicius']);
    expect(() => loadConfig({ MC_PORT: 'abc' })).toThrow('MC_PORT');
    expect(() => loadConfig({ BOT_NAME: 'a name with spaces' })).toThrow('BOT_NAME');
    expect(() => loadConfig({ PLANNER: 'gpt' })).toThrow('PLANNER');
    expect(loadConfig({ PLANNER: 'scripted' }).planner).toBe('scripted');
  });
});
