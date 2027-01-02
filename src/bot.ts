// The bot itself: joins the server, obeys chat commands and runs skills, with the
// reflexes always on underneath. The movement uses mineflayer-pathfinder with safe settings: no long falls, no digging
// through the floor and no walking into lava or water when there's another way.
import mineflayer, { type Bot } from 'mineflayer';
import pathfinderPkg from 'mineflayer-pathfinder';
import { canCommand, helpLines, parseCommand, type Command } from './commands.ts';
import { loadPlaces, markPlace, nearestLine, placesLine, renamePlace, savePlaces, unmarkPlace, type Places } from './places.ts';
import type { Config } from './config.ts';
import { addReflexes } from './reflexes.ts';
import { giveLine, pickToGive } from './give.ts';
import { CliPlanner } from './planner/cli.ts';
import { carryOut, PlanError, type Planner } from './planner/index.ts';
import { ScriptedPlanner } from './planner/scripted.ts';
import { worldState } from './planner/state.ts';
import { findSkill, SkillError, type SkillContext } from './skills/index.ts';
import { needLine } from './skills/build.ts';
import { walk } from './skills/context.ts';
import { goToBed } from './sleep.ts';
import { store } from './store.ts';

const { pathfinder, Movements, goals } = pathfinderPkg;

// how close it stays when following someone
const FOLLOW_DISTANCE = 2;

// the places marked with !mark, read the first time one is needed
const PLACES_FILE = process.env.PLACES_FILE || 'places.json';
let places: Places | null = null;
const knownPlaces = () => (places ??= loadPlaces(PLACES_FILE));

export function createAgentBot(config: Config): Bot {
  const bot = mineflayer.createBot({
    host: config.host,
    port: config.port,
    version: config.version,
    username: config.username,
    // offline-mode server: no Microsoft account involved
    auth: 'offline',
    // 1.21.1 sends an armor trim registry the protocol library can't fully read: harmless,
    // but it printed a page of stack trace on every login
    hideErrors: true,
  });

  bot.loadPlugin(pathfinder);

  bot.once('spawn', () => {
    const movements = new Movements(bot);
    movements.maxDropDown = 3; // falls of more than 3 blocks hurt
    movements.allowParkour = false; // jumping over gaps is where bots fall in holes
    movements.canDig = false; // it breaks blocks on purpose (skills), never to make a path
    // the default lets it pillar up with cobblestone, which is the farmhouse's foundation:
    // a survival run ran out of it halfway through the build. Junk stone and dirt only.
    movements.scafoldingBlocks = ['dirt', 'granite', 'diorite', 'andesite', 'tuff', 'cobbled_deepslate']
      .map((name) => bot.registry.itemsByName[name]?.id)
      .filter((id): id is number => id !== undefined);
    bot.pathfinder.setMovements(movements);
    log(bot, `joined at ${position(bot)}`);
    bot.chat('Hi! Type !help to see what I can do.');
  });

  bot.on('chat', (player, message) => {
    if (player === bot.username) return;
    const parsed = parseCommand(message);
    if (!parsed) return;
    if (!canCommand(player, config.owners)) return bot.whisper(player, 'Sorry, I only take orders from my owner.');
    if (!parsed.ok) return bot.chat(parsed.error);
    run(bot, parsed.command, player);
  });

  addReflexes(bot, (text) => log(bot, text), () => cancelTask(bot));

  // skills retry paths a lot (114 noPath in one survival run), and vanilla kicks
  // a player for chat spam, so the chat only hears about it once every 10 s
  let lastNoPath = 0;
  bot.on('path_update', (result) => {
    if (result.status !== 'noPath') return;
    if (Date.now() - lastNoPath < 10_000) return;
    lastNoPath = Date.now();
    bot.chat("I can't find a way there.");
  });
  bot.on('kicked', (reason) => log(bot, `kicked: ${JSON.stringify(reason)}`));
  bot.on('error', (error) => log(bot, `error: ${error.message}`));

  planners.set(bot, config.planner === 'scripted' ? new ScriptedPlanner() : new CliPlanner());
  return bot;
}

const planners = new WeakMap<Bot, Planner>();

function plannerFor(bot: Bot) {
  return planners.get(bot) ?? new ScriptedPlanner();
}

// the skill running right now, so a new order or !stop can cancel it
const tasks = new WeakMap<Bot, { controller: AbortController; done: Promise<unknown> }>();

export function cancelTask(bot: Bot) {
  tasks.get(bot)?.controller.abort();
}

/** Runs a skill and reports back in the chat. Resolves with the message it said. */
export async function runSkill(bot: Bot, name: string, args: Record<string, unknown>): Promise<string> {
  const skill = findSkill(name);
  if (!skill) return say(bot, `I don't have a skill called ${name}.`);
  return runTask(bot, `skill ${name} ${JSON.stringify(args)}`, (ctx) => skill.run(ctx, args));
}

/** Plans a plain text request, runs it and replans when a step fails. */
export function runRequest(bot: Bot, request: string, planner: Planner): Promise<string> {
  return runTask(bot, `request "${request}"`, async (ctx) => {
    const result = await carryOut(ctx, planner, request, () => worldState(bot));
    if (result.ok) return result.results.at(-1) ?? 'Done.';
    throw new SkillError(`I couldn't finish: ${result.failed.error}`);
  });
}

// one task at a time: a skill or a whole request, cancelled by !stop or a new order
async function runTask(bot: Bot, label: string, work: (ctx: SkillContext) => Promise<string>): Promise<string> {
  // the previous skill has to really finish first: its pathfinder.stop() would otherwise
  // land on the new skill's path and cancel it
  const previous = tasks.get(bot);
  if (previous) {
    previous.controller.abort();
    await Promise.race([previous.done, new Promise((resolve) => setTimeout(resolve, 5000))]);
  }
  const controller = new AbortController();
  let finish = () => {};
  tasks.set(bot, { controller, done: new Promise<void>((resolve) => (finish = resolve)) });
  log(bot, label);
  try {
    const result = await work({ bot, signal: controller.signal, log: (text) => log(bot, text) });
    return controller.signal.aborted ? 'Stopped.' : say(bot, result);
  } catch (error) {
    if (controller.signal.aborted) return 'Stopped.';
    // a plan the planner got wrong is reported like a skill that couldn't do its job
    if (error instanceof SkillError || error instanceof PlanError) return say(bot, error.message);
    log(bot, `${label} crashed: ${(error as Error).stack}`);
    return say(bot, `Something went wrong: ${(error as Error).message}`);
  } finally {
    if (tasks.get(bot)?.controller === controller) tasks.delete(bot);
    finish();
  }
}

function say(bot: Bot, message: string) {
  bot.chat(message);
  return message;
}

export function run(bot: Bot, command: Command, player: string) {
  const target = bot.players[player]?.entity;
  // any new order replaces the one it was working on
  if (!['where', 'inventory', 'help', 'mark', 'unmark', 'rename', 'places', 'need'].includes(command.name)) cancelTask(bot);

  switch (command.name) {
    case 'help':
      helpLines(command.topic).forEach((line) => bot.chat(line));
      return;

    case 'follow':
      if (!target) return bot.chat("I can't see you. Come closer.");
      // dynamic goal: it keeps following while the player moves
      bot.pathfinder.setGoal(new goals.GoalFollow(target, FOLLOW_DISTANCE), true);
      return bot.chat(`Following you, ${player}.`);

    case 'come':
      if (!target) return bot.chat("I can't see you. Come closer.");
      const { x, y, z } = target.position.floored();
      bot.pathfinder.setGoal(new goals.GoalNear(x, y, z, 1));
      return bot.chat('On my way.');

    case 'goto':
      if ('place' in command) {
        const spot = knownPlaces()[command.place];
        if (!spot) return bot.chat(`I don't know a place called ${command.place}. ${placesLine(knownPlaces())}`);
        bot.pathfinder.setGoal(new goals.GoalNear(spot.x, spot.y, spot.z, 1));
        return bot.chat(`Going to ${command.place} (${spot.x} ${spot.y} ${spot.z}).`);
      }
      bot.pathfinder.setGoal(
        command.y === null
          ? new goals.GoalXZ(command.x, command.z)
          : new goals.GoalBlock(Math.floor(command.x), Math.floor(command.y), Math.floor(command.z)),
      );
      return bot.chat(`Going to ${command.x} ${command.y ?? '~'} ${command.z}.`);

    case 'mark': {
      // coordinates typed with it, or where the player stands; the bot's own spot when
      // the player is too far to see
      const spot = command.spot ?? (target ?? bot.entity).position;
      const error = markPlace(knownPlaces(), command.place, spot);
      if (error) return bot.chat(error);
      savePlaces(PLACES_FILE, knownPlaces());
      const { x, y, z } = knownPlaces()[command.place]!;
      return bot.chat(`Marked ${command.place} at ${x} ${y} ${z}. !goto ${command.place} brings me here.`);
    }

    case 'unmark': {
      const error = unmarkPlace(knownPlaces(), command.place);
      if (error) return bot.chat(`${error} ${placesLine(knownPlaces())}`);
      savePlaces(PLACES_FILE, knownPlaces());
      return bot.chat(`Forgot ${command.place}.`);
    }

    case 'rename': {
      const error = renamePlace(knownPlaces(), command.from, command.to);
      if (error) return bot.chat(`${error} ${placesLine(knownPlaces())}`);
      savePlaces(PLACES_FILE, knownPlaces());
      return bot.chat(`${command.from} is now ${command.to}. !goto ${command.to} brings me there.`);
    }

    case 'places':
      return bot.chat(placesLine(knownPlaces(), bot.entity.position));

    case 'stop':
      bot.pathfinder.stop();
      return bot.chat('Stopped.');

    case 'where': {
      const near = nearestLine(knownPlaces(), bot.entity.position);
      return bot.chat(`I'm at ${position(bot)}${near ? `, ${near}` : ''}.`);
    }

    case 'sleep':
      void runTask(bot, 'sleep', goToBed);
      return;

    case 'store':
      void runTask(bot, `store ${command.item ?? 'everything'}`, (ctx) => store(ctx, command.item, command.amount));
      return;

    case 'inventory': {
      const items = bot.inventory.items().map((item) => `${item.count} ${item.name}`);
      return bot.chat(items.length ? `I have: ${items.join(', ')}` : 'My inventory is empty.');
    }

    case 'need':
      return bot.chat(needLine(command.structure, bot.inventory.items()));

    case 'give': {
      if (!target) return bot.chat("I can't see you. Come closer.");
      const pick = pickToGive(bot.inventory.items(), command.item, command.amount);
      if (!pick.ok) return bot.chat(pick.error);
      // walks up close (a toss only flies a few blocks), faces the player and throws
      void runTask(bot, `give ${command.item}`, async (ctx) => {
        const { x, y, z } = target.position.floored();
        await walk(ctx, new goals.GoalNear(x, y, z, 2), player);
        await bot.lookAt(target.position.offset(0, 1.6, 0));
        for (const stack of pick.stacks) await bot.toss(stack.type, null, stack.count);
        const short = command.amount !== undefined && pick.total < command.amount ? ` (all I had, not ${command.amount})` : '';
        return `Here you go: ${giveLine(pick.stacks)}${short}.`;
      });
      return;
    }

    case 'skill':
      bot.chat('On it.');
      void runSkill(bot, command.skill, command.args);
      return;

    case 'do':
      bot.chat('Let me think about that.');
      void runRequest(bot, command.request, plannerFor(bot));
      return;
  }
}

export function position(bot: Bot) {
  const { x, y, z } = bot.entity.position.floored();
  return `${x} ${y} ${z}`;
}

function log(bot: Bot, text: string) {
  console.log(`[${new Date().toLocaleTimeString()}] ${bot.username}: ${text}`);
  // the web panel shows the same lines
  bot.emit('agent_log' as never, text as never);
}
