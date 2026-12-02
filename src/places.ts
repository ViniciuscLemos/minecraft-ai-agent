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

/** "home (10 64 -20), mine (3 12 40)", by name. */
export function placesLine(places: Places): string {
  const names = Object.keys(places).sort();
  if (!names.length) return 'No places marked yet. Stand somewhere and type !mark <name>.';
  return names.map((name) => {
    const { x, y, z } = places[name]!;
    return `${name} (${x} ${y} ${z})`;
  }).join(', ');
}
