// What "!store" does: empties its pockets into the chests around, so a mining trip ends with
// the stone in the base instead of in the bot.
import type { Block } from 'prismarine-block';
import { byKind, giveLine, pickToGive, type Carried } from './give.ts';
import { checkAborted, goNear, sleep, SkillError, type SkillContext } from './skills/context.ts';

const CHEST_RANGE = 32;
const CONTAINERS = ['chest', 'trapped_chest', 'barrel'];

// what it can't work or stay alive without: only put away when asked for by name
const GEAR = /_(pickaxe|axe|shovel|hoe|sword|helmet|chestplate|leggings|boots|bed)$|^(shield|bow|crossbow|arrow|torch)$/;

/** Everything it carries except tools, armor, torches, its bed and food. */
export function notNeeded(items: Carried[], isFood: (name: string) => boolean) {
  return items.filter((item) => !GEAR.test(item.name) && !isFood(item.name));
}

/** How many more of an item fit in a chest: the empty slots plus what its own stacks still take. */
export function roomFor(slots: ({ type: number; count: number } | null)[], type: number, stackSize: number) {
  return slots.reduce((room, slot) => {
    if (!slot) return room + stackSize;
    return slot.type === type ? room + Math.max(0, stackSize - slot.count) : room;
  }, 0);
}

/** The line for the chat, which cuts messages at 256 characters: a few kinds, then a count. */
export function storedLine(stored: { name: string; count: number }[]) {
  const shown = stored.slice(0, 5);
  const more = stored.length - shown.length;
  return more > 0 ? `${shown.map((s) => `${s.count} ${s.name}`).join(', ')} and ${more} more kinds` : giveLine(shown);
}

export async function store(ctx: SkillContext, wanted?: string, amount?: number): Promise<string> {
  const { bot } = ctx;
  const isFood = (name: string) => name in bot.registry.foodsByName;
  const carried = bot.inventory.items();
  let stacks = byKind(notNeeded(carried, isFood));
  if (wanted) {
    const pick = pickToGive(carried, wanted, amount);
    if (!pick.ok) throw new SkillError(pick.error);
    stacks = pick.stacks;
  }
  if (!stacks.length) throw new SkillError('I have nothing to put away, only my gear and food.');

  const chests = nearbyChests(ctx);
  if (!chests.length) throw new SkillError(`I see no chest or barrel within ${CHEST_RANGE} blocks.`);

  const left = new Map(stacks.map((stack) => [stack.name, { ...stack }]));
  const stored = new Map<string, number>();
  let used = 0;
  let reason = '';
  for (const chest of chests) {
    checkAborted(ctx);
    try {
      if (await fill(ctx, chest, left, stored)) used++;
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      // a block on top keeps a chest shut, and one behind a wall can't be reached: on to the next
      reason = (error as Error).message;
      ctx.log(`couldn't use the ${chest.name} at ${chest.position}: ${reason}`);
    }
    if (!left.size) break;
  }

  const done = [...stored].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
  if (!done.length) throw new SkillError(reason ? "I couldn't open any chest around here." : 'Every chest around here is full.');
  const rest = [...left.values()].reduce((sum, stack) => sum + stack.count, 0);
  const where = used > 1 ? `${used} chests` : 'the chest';
  return `Put ${storedLine(done)} in ${where}.${rest ? ` ${rest} items didn't fit.` : ''}`;
}

function nearbyChests({ bot }: SkillContext): Block[] {
  const ids = CONTAINERS.map((name) => bot.registry.blocksByName[name]!.id);
  return (
    bot
      .findBlocks({ matching: ids, maxDistance: CHEST_RANGE, count: 16 })
      .map((pos) => bot.blockAt(pos))
      // the two halves of a double chest open the same window, so one is enough
      .filter((block): block is Block => !!block && block.getProperties().type !== 'right')
  );
}

/** Puts what fits in one chest, taking it off `left`. Says whether anything went in. */
async function fill(ctx: SkillContext, chest: Block, left: Map<string, { type: number; count: number }>, stored: Map<string, number>) {
  const { bot } = ctx;
  await goNear(ctx, chest.position, 2);
  const window = await bot.openContainer(chest);
  let any = false;
  try {
    for (const [name, stack] of [...left]) {
      checkAborted(ctx);
      const slots = window.slots.slice(0, window.inventoryStart);
      const count = Math.min(stack.count, roomFor(slots, stack.type, bot.registry.items[stack.type]!.stackSize));
      if (!count) continue;
      const before = window.containerCount(stack.type, null);
      await window.deposit(stack.type, null, count);
      // counted in the chest, not assumed
      const moved = window.containerCount(stack.type, null) - before;
      if (moved <= 0) continue;
      any = true;
      stored.set(name, (stored.get(name) ?? 0) + moved);
      stack.count -= moved;
      if (stack.count <= 0) left.delete(name);
    }
  } finally {
    window.close();
    // the inventory goes back to being its own window a moment later
    await sleep(300);
  }
  return any;
}
