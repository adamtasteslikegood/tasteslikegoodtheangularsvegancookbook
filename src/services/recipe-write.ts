import type { Recipe } from '../recipe.types';
import { recipeFromRow, type RecipeRow, withoutLegacySelfSource } from '../utils/recipe-row';

export type WriteFence = { revision: string; recipe: RecipeRow | null; deleted: boolean };

export const writePath = (id: string) => `/api/recipes/${encodeURIComponent(id)}/write`;

type Change = 'publication' | 'restore' | 'delete' | 'joint';
type Pending = { token: string; change: Change };

export class PendingRecipeWrites {
  private readonly memory = new Map<string, Change>();

  begin(key: string, change: Change): Pending {
    const token = `recipe-write:${key}:${crypto.randomUUID()}`;
    if (typeof window === 'undefined') this.memory.set(token, change);
    else window.localStorage.setItem(token, change);
    return { token, change };
  }

  snapshot(key: string): Pending[] | null {
    const prefix = `recipe-write:${key}:`;
    const entries: Pending[] = [];
    if (typeof window === 'undefined') {
      for (const [token, change] of this.memory) {
        if (token.startsWith(prefix)) entries.push({ token, change });
      }
      return entries;
    }
    try {
      const storage = window.localStorage;
      for (let i = 0; i < storage.length; i++) {
        const token = storage.key(i);
        if (!token?.startsWith(prefix)) continue;
        const change = storage.getItem(token);
        if (
          change === 'publication' ||
          change === 'restore' ||
          change === 'delete' ||
          change === 'joint'
        ) {
          entries.push({ token, change });
        }
      }
      return entries;
    } catch {
      return null;
    }
  }

  settle(entries: Pending[]) {
    for (const { token } of entries) {
      if (typeof window === 'undefined') this.memory.delete(token);
      else {
        try {
          window.localStorage.removeItem(token);
        } catch {
          return;
        }
      }
    }
  }
}

function isOwnerRow(row: RecipeRow, id: string): boolean {
  return (
    row?.id === id &&
    !!row.data &&
    typeof row.data === 'object' &&
    !Array.isArray(row.data) &&
    (row.data.id === undefined || row.data.id === id) &&
    typeof row.is_public === 'boolean' &&
    typeof row.is_canonical === 'boolean' &&
    (row.slug === null || typeof row.slug === 'string')
  );
}

export function validFence(value: WriteFence, id: string): boolean {
  return (
    typeof value?.revision === 'string' &&
    !!value.revision.trim() &&
    typeof value.deleted === 'boolean' &&
    (value.recipe === null || (!value.deleted && isOwnerRow(value.recipe, id)))
  );
}

export function publicationFromRow(row: RecipeRow, id: string) {
  if (!isOwnerRow(row, id)) return null;
  const { is_public, slug, is_canonical, origin, sourceSlug, sourceRecipeId, first_published_at } =
    recipeFromRow(row);
  return withoutLegacySelfSource(row.data.slug, {
    is_public,
    slug,
    is_canonical,
    origin: 'origin' in row ? (row.origin ?? undefined) : origin,
    sourceSlug,
    sourceRecipeId,
    ...('first_published_at' in row ? { first_published_at } : {}),
  });
}

export function matchesToggle(row: RecipeRow | null, target: Recipe): boolean {
  const current = row && publicationFromRow(row, target.id);
  return (
    !!current &&
    !current.is_canonical &&
    current.is_public === !target.is_public &&
    current.slug === target.slug &&
    current.origin === target.origin &&
    current.sourceSlug === target.sourceSlug &&
    current.sourceRecipeId === target.sourceRecipeId
  );
}

export async function boundedRequest<T>(
  waitMs: number,
  request: (signal: AbortSignal, expired: () => boolean) => Promise<T>
): Promise<T | null> {
  const abort = new AbortController();
  const deadline = Date.now() + waitMs;
  const expired = () => abort.signal.aborted || Date.now() >= deadline;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve(null);
    }, waitMs);
  });
  try {
    const result = await Promise.race([request(abort.signal, expired), timeout]);
    return expired() ? null : result;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
