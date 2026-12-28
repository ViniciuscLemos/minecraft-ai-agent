// What "!sleep" does. The night is only skipped when everyone on the server is in bed, so a
// bot standing around keeps its owner awake: it goes to a bed too.
import type { Vec3 } from 'vec3';
import { goNear, sleep, SkillError, type SkillContext } from './skills/context.ts';
import { placeNear } from './skills/place.ts';

// the part of the 24000-tick day when a bed works, the same limits mineflayer checks
const NIGHT_STARTS = 12_541;
const NIGHT_ENDS = 23_458;

const BED_RANGE = 32;

export const isBed = (name: string) => name.endsWith('_bed');

export const isNight = (timeOfDay: number) => timeOfDay >= NIGHT_STARTS && timeOfDay <= NIGHT_ENDS;

/** "It's still day. Beds work in about 5 min.", in real minutes (20 ticks a second). */
export function tooEarlyLine(timeOfDay: number): string {
  // the last ticks before dawn count from the next evening
  const ticks = (NIGHT_STARTS - timeOfDay + 24_000) % 24_000;
  const minutes = Math.ceil(ticks / 20 / 60);
  return `It's still day. Beds work in about ${minutes} min.`;
}

/** Says why the bed was refused in a way the player can fix. */
export function bedProblem(message: string): string {
  if (/monsters/.test(message)) return "I can't sleep, there are monsters nearby.";
  if (/occupied/.test(message)) return 'Someone is already in that bed.';
  if (/half bed/.test(message)) return 'That bed is broken in half.';
  return `I couldn't get into the bed: ${message}.`;
}

/** Finds a free bed (or puts down the one it carries), gets in and stays until it wakes up. */
export async function goToBed(ctx: SkillContext): Promise<string> {
  const { bot } = ctx;
  const thunderstorm = bot.isRaining && bot.thunderState > 0;
  if (!thunderstorm && !isNight(bot.time.timeOfDay)) throw new SkillError(tooEarlyLine(bot.time.timeOfDay));

  const bed = nearestBed(ctx) ?? (await placeOwnBed(ctx));
  await goNear(ctx, bed.position, 2);
  try {
    await bot.sleep(bed);
  } catch (error) {
    throw new SkillError(bedProblem((error as Error).message));
  }

  const awake = new Promise<void>((resolve) => bot.once('wake', () => resolve()));
  // a new order or !stop gets it out of bed
  const getUp = () => void bot.wake().catch(() => {});
  if (ctx.signal.aborted) getUp();
  ctx.signal.addEventListener('abort', getUp, { once: true });
  if (!ctx.signal.aborted) bot.chat('In bed. The night passes once everyone is sleeping.');
  await awake;
  ctx.signal.removeEventListener('abort', getUp);

  // the new time comes in its own packet, up to a second after waking up
  await sleep(1500);
  return isNight(bot.time.timeOfDay) ? "I'm up, but it's still night." : 'Good morning!';
}

function nearestBed({ bot }: SkillContext) {
  const ids = bot.registry.blocksArray.filter((block) => isBed(block.name)).map((block) => block.id);
  return bot
    .findBlocks({ matching: ids, maxDistance: BED_RANGE, count: 32 })
    .map((pos) => bot.blockAt(pos))
    .find((block) => block && !block.getProperties().occupied);
}

async function placeOwnBed(ctx: SkillContext) {
  const own = ctx.bot.inventory.items().find((item) => isBed(item.name));
  if (!own) throw new SkillError(`I see no free bed within ${BED_RANGE} blocks and I don't carry one.`);
  const bed = await placeNear(ctx, own.name);
  // the head comes in its own block update, a moment after the foot: going to bed before it
  // arrives fails with "there's only half bed"
  for (let waited = 0; waited < 2000 && !hasOtherHalf(ctx, bed.position); waited += 100) await sleep(100);
  return bed;
}

const hasOtherHalf = ({ bot }: SkillContext, foot: Vec3) =>
  [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => isBed(bot.blockAt(foot.offset(dx!, 0, dz!))?.name ?? ''));
