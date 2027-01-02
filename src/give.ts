// What "!give" hands over. People type it the way they say it ("!give logs 10", "!give
// cobble"), and the game names it oak_log or cobblestone, so the match is loose.

export interface Carried {
  name: string;
  type: number;
  count: number;
}

export type GivePick = { ok: true; stacks: { name: string; type: number; count: number }[]; total: number } | { ok: false; error: string };

// the short names people use in chat
const NICKNAMES: Record<string, string> = { cobble: 'cobblestone', logs: 'log', planks: 'planks', wood: 'log' };

/**
 * Picks what to toss for "give <wanted> [amount]". The exact name wins; otherwise every
 * kind whose name ends in the word (log -> oak_log and birch_log) or contains it. A plural
 * "s" is dropped. Without an amount it gives all of it. When it has less than asked, it
 * gives what it has and says so in the total.
 */
export function pickToGive(items: Carried[], wanted: string, amount?: number): GivePick {
  const word = wanted.toLowerCase().replace(/\s+/g, '_');
  const tries = [word, NICKNAMES[word], word.replace(/s$/, '')].filter((w): w is string => !!w);
  let matching: Carried[] = [];
  for (const w of tries) {
    matching = items.filter((item) => item.name === w);
    if (!matching.length) matching = items.filter((item) => item.name.endsWith(`_${w}`));
    if (!matching.length) matching = items.filter((item) => item.name.includes(w));
    if (matching.length) break;
  }
  if (!matching.length) {
    const have = [...new Set(items.map((item) => item.name))];
    return { ok: false, error: have.length ? `I don't have any ${wanted}. I have: ${have.join(', ')}` : `I don't have any ${wanted}, my inventory is empty.` };
  }

  let left = amount ?? Infinity;
  const stacks = [];
  for (const kind of byKind(matching)) {
    if (left <= 0) break;
    const count = Math.min(kind.count, left);
    stacks.push({ ...kind, count });
    left -= count;
  }
  return { ok: true, stacks, total: stacks.reduce((sum, s) => sum + s.count, 0) };
}

/** The same kind can be in several stacks: added up per kind, biggest first. */
export function byKind(items: Carried[]): Carried[] {
  const kinds = new Map<string, Carried>();
  for (const item of items) {
    const kind = kinds.get(item.name) ?? { name: item.name, type: item.type, count: 0 };
    kind.count += item.count;
    kinds.set(item.name, kind);
  }
  return [...kinds.values()].sort((a, b) => b.count - a.count);
}

/** "10 oak_log and 2 birch_log", for the chat. */
export function giveLine(stacks: { name: string; count: number }[]) {
  const parts = stacks.map((s) => `${s.count} ${s.name}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? '');
}
