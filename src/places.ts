// Places marked with !mark, like "home" or "mine", so "!goto home" works without the
// coordinates. They go to places.json, so a restart of the bot doesn't lose them.
import { readFileSync, writeFileSync } from 'node:fs';

export type Spot = { x: number; y: number; z: number };
export type Places = Record<string, Spot>;

// a word, not a number, or "!goto 10" would read as a place
export const PLACE_NAME = /^[a-z][a-z0-9_-]{0,19}$/;
// a chat line listing more than this gets cut by the server
export const MAX_PLACES = 30;

const isSpot = (value: unknown): value is Spot =>
  typeof value === 'object' && value !== null
  && ['x', 'y', 'z'].every((key) => Number.isFinite((value as Record<string, unknown>)[key]));

/** What is in the file; a missing or broken file is just no places yet. */
export function loadPlaces(path: string): Places {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return {};
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return {};
  return Object.fromEntries(Object.entries(data).filter(([name, spot]) => PLACE_NAME.test(name) && isSpot(spot)));
}

export function savePlaces(path: string, places: Places) {
  writeFileSync(path, JSON.stringify(places, null, 2) + '\n');
}

/** Marks a place, replacing one with the same name. Returns an error to say in chat, or null. */
export function markPlace(places: Places, name: string, spot: Spot): string | null {
  if (!(name in places) && Object.keys(places).length >= MAX_PLACES) {
    return `I already know ${MAX_PLACES} places. Mark over an old name instead.`;
  }
  places[name] = { x: Math.floor(spot.x), y: Math.floor(spot.y), z: Math.floor(spot.z) };
  return null;
}

/** Forgets a place. Returns an error to say in chat, or null. */
export function unmarkPlace(places: Places, name: string): string | null {
  if (!(name in places)) return `I don't know a place called ${name}.`;
  delete places[name];
  return null;
}

/**
 * Gives a marked place another name, keeping where it is: "base" turned into "home"
 * without walking back there to mark it again. Returns an error to say in chat, or null.
 */
export function renamePlace(places: Places, from: string, to: string): string | null {
  if (!(from in places)) return `I don't know a place called ${from}.`;
  if (from === to) return `It's already called ${to}.`;
  // marking over a name is on purpose with !mark; here it would lose a place without asking
  if (to in places) return `There's already a place called ${to}. !unmark ${to} first.`;
  places[to] = places[from]!;
  delete places[from];
  return null;
}

// north is -z and east is +x in Minecraft, the way the F3 screen says it
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];

/**
 * Where the bot stands compared to the nearest marked place, for !where: "12 blocks
 * north-east of home". Coordinates alone don't say much in chat; a place you named does.
 * Empty when nothing is marked.
 */
export function nearestLine(places: Places, from: Spot): string {
  let best: [string, number] | null = null;
  for (const [name, spot] of Object.entries(places)) {
    const far = Math.hypot(spot.x - from.x, spot.y - from.y, spot.z - from.z);
    if (!best || far < best[1]) best = [name, far];
  }
  if (!best) return '';
  const [name, far] = best;
  if (far < 3) return `right at ${name}`;
  const spot = places[name]!;
  const angle = Math.atan2(from.x - spot.x, spot.z - from.z) * 180 / Math.PI;
  const side = COMPASS[((Math.round(angle / 45) % 8) + 8) % 8];
  return `${Math.round(far)} blocks ${side} of ${name}`;
}

/**
 * "home (10 64 -20), mine (3 12 40)", by name. Given where the bot is, nearest first with
 * how far each one is, which is what you want to know before picking one to !goto.
 */
export function placesLine(places: Places, from?: Spot): string {
  const names = Object.keys(places).sort();
  if (!names.length) return 'No places marked yet. Stand somewhere and type !mark <name>.';
  const away = (name: string) => {
    const spot = places[name]!;
    return Math.round(Math.hypot(spot.x - from!.x, spot.y - from!.y, spot.z - from!.z));
  };
  if (from) names.sort((a, b) => away(a) - away(b));
  return names.map((name) => {
    const { x, y, z } = places[name]!;
    return from ? `${name} (${x} ${y} ${z}, ${away(name)} blocks)` : `${name} (${x} ${y} ${z})`;
  }).join(', ');
}
