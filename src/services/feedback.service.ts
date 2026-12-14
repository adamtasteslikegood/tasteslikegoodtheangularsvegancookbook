import { Injectable, signal } from '@angular/core';
import type { Recipe } from '../recipe.types';
import type { User } from '../auth.types';

/**
 * KAN-356 — recipe feedback, the SPA half (design `docs/designs/recipe-feedback.md`).
 *
 * Every entry is keyed to the PUBLIC recipe's id (the "target"): a saved copy's
 * `sourceRecipeId`, or an author's own published recipe. The Backend decides
 * eligibility and role; the SPA only asks.
 */

export type NoteStatus = 'held' | 'approved' | 'published' | 'rejected' | 'hidden' | null;

export interface FeedbackEntry {
  id: number;
  recipe_id: string;
  stars: number;
  note: string | null;
  note_status: NoteStatus;
  entry_hidden: boolean;
  created_at: string | null;
  deleted_at: string | null;
}

/** `GET /api/feedback/<target_id>`. */
export interface FeedbackState {
  target_id: string;
  target_public: boolean;
  target_slug: string | null;
  role: 'author' | 'cook';
  first_name: string;
  account_new: boolean;
  visible_from: string | null;
  account_trusted: boolean;
  can_post: boolean;
  entry: FeedbackEntry | null;
}

export type FeedbackLoad =
  | { kind: 'ok'; state: FeedbackState }
  /** 401: the browser is not signed in after all. */
  | { kind: 'signed-out' }
  /** 404: not this account's recipe or saved copy. Show nothing. */
  | { kind: 'none' }
  | { kind: 'error' };

export type FeedbackPost =
  | { kind: 'posted'; entry: FeedbackEntry }
  | { kind: 'not-public' }
  | { kind: 'exists'; entry: FeedbackEntry | null }
  | { kind: 'signed-out' }
  | { kind: 'error' };

export type FeedbackDelete = { kind: 'deleted' | 'signed-out' | 'error' };

export type ModerationAction = 'approve' | 'reject' | 'hide-note' | 'hide-entry' | 'show-again';

export interface ModerationRow {
  id: number;
  stars: number;
  note: string | null;
  note_status: NoteStatus;
  entry_hidden: boolean;
  created_at: string | null;
  hidden_at: string | null;
  deleted_at: string | null;
  recipe: { id: string; name: string; slug: string | null; is_public: boolean };
  user: {
    name: string | null;
    email: string | null;
    created_at: string | null;
    account_new: boolean;
    feedback_trusted: boolean;
    is_author: boolean;
  };
}

export interface ModerationLists {
  held: ModerationRow[];
  published_without_review: ModerationRow[];
  hidden_and_deleted: ModerationRow[];
}

export interface ModerationLookup {
  entries: ModerationRow[];
  next_before: number | null;
}

/** The one key the `?feedback=` intent lives under while the cook is at Google (R15). */
export const FEEDBACK_INTENT_KEY = 'tlg.feedbackIntent';

export const NOTE_MAX_LENGTH = 1000;

const SLUG_RE = /^[a-z0-9-]+$/;
const RECIPE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

type RecipeFeedbackIntent = { recipeId: string; targetId: string };
type FeedbackIntent = string | RecipeFeedbackIntent;

/** A slug the guard may act on, lowercased, or null. Same rule as `?save=`. */
export function normalizeFeedbackSlug(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const slug = value.trim().toLowerCase();
  return SLUG_RE.test(slug) ? slug : null;
}

/** Remember which recipe "Add feedback" was for, across the Google round trip. */
export function storeFeedbackIntent(intent: FeedbackIntent, storage?: Storage): void {
  const payload = typeof intent === 'string' ? { feedback: intent } : { version: 1, ...intent };
  try {
    (storage ?? sessionStorage).setItem(FEEDBACK_INTENT_KEY, JSON.stringify(payload));
  } catch {
    // Private mode or a full quota: the cook lands on the home page instead.
  }
}

/** Read the intent once and delete it, so it can never fire twice. */
export function takeFeedbackIntent(storage?: Storage): FeedbackIntent | null {
  let raw: string | null;
  try {
    const store = storage ?? sessionStorage;
    raw = store.getItem(FEEDBACK_INTENT_KEY);
    store.removeItem(FEEDBACK_INTENT_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      feedback?: unknown;
      version?: unknown;
      recipeId?: unknown;
      targetId?: unknown;
    } | null;
    if (parsed?.version === undefined) return normalizeFeedbackSlug(parsed?.feedback);
    if (
      parsed?.version === 1 &&
      typeof parsed.recipeId === 'string' &&
      typeof parsed.targetId === 'string' &&
      RECIPE_ID_RE.test(parsed.recipeId) &&
      RECIPE_ID_RE.test(parsed.targetId)
    ) {
      return { recipeId: parsed.recipeId, targetId: parsed.targetId };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * The public recipe this recipe's feedback belongs to, or null for none.
 * A copy uses `sourceRecipeId` only; a copy carrying just `sourceSlug` gets no
 * control (A4). An own recipe qualifies only while it is published.
 */
export function feedbackTargetId(recipe: Recipe | null | undefined): string | null {
  if (!recipe) return null;
  if (recipe.sourceRecipeId) return recipe.sourceRecipeId;
  if (recipe.origin === 'saved' || recipe.sourceSlug) return null;
  // Entries are kept through an unpublish, so an author whose recipe was ever
  // published still needs the control to see or delete theirs.
  return recipe.is_public || recipe.first_published_at ? recipe.id : null;
}

export function isSignedIn(user: User | null | undefined): boolean {
  return !!user && !user.isGuest && user.authProvider !== 'guest';
}

/** The Backend sends naive UTC ISO strings; read them as UTC. */
export function parseServerTime(value: string | null | undefined): Date | null {
  if (!value) return null;
  const withZone = /(?:Z|[+-]\d\d:?\d\d)$/.test(value) ? value : `${value}Z`;
  const date = new Date(withZone);
  return Number.isNaN(date.getTime()) ? null : date;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** "13 October". */
export function formatDay(date: Date): string {
  return `${date.getDate()} ${MONTHS[date.getMonth()]}`;
}

/** "14 October, 3:10 pm", in the cook's own time zone. */
export function formatDayTime(date: Date): string {
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${formatDay(date)}, ${hour12}:${minutes} ${hours < 12 ? 'am' : 'pm'}`;
}

// A stalled request must end in an error, never leave a button or dialog
// waiting. Writes get longer: a post may send a moderator email first.
const LOAD_TIMEOUT_MS = 10_000;
/**
 * The kitchen's Delete waits on this check, and a failed check still lets the
 * copy go with its feedback kept, so it gives up sooner than a page load.
 */
export const DELETE_CHECK_TIMEOUT_MS = 3_000;
const WRITE_TIMEOUT_MS = 30_000;

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

@Injectable({ providedIn: 'root' })
export class FeedbackService {
  /** From `/api/auth/me`. False until the server says otherwise (R2 fails closed). */
  readonly isModerator = signal(false);

  async load(targetId: string, timeoutMs = LOAD_TIMEOUT_MS): Promise<FeedbackLoad> {
    try {
      const res = await fetch(`/api/feedback/${encodeURIComponent(targetId)}`, {
        credentials: 'include',
        // A hung lookup must end in the error state, not leave callers waiting
        // (the kitchen's Delete waits on it).
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 401) return { kind: 'signed-out' };
      if (res.status === 404) return { kind: 'none' };
      if (!res.ok) return { kind: 'error' };
      const body = await readJson(res);
      return body ? { kind: 'ok', state: body as unknown as FeedbackState } : { kind: 'error' };
    } catch {
      return { kind: 'error' };
    }
  }

  async post(targetId: string, stars: number, note: string): Promise<FeedbackPost> {
    try {
      const res = await fetch(`/api/feedback/${encodeURIComponent(targetId)}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stars, note: note.trim() || null }),
        signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
      });
      if (res.status === 401) return { kind: 'signed-out' };
      const body = await readJson(res);
      if (res.ok && body?.['entry']) {
        return { kind: 'posted', entry: body['entry'] as FeedbackEntry };
      }
      if (res.status === 409 && body?.['code'] === 'recipe_not_public')
        return { kind: 'not-public' };
      if (res.status === 409 && body?.['code'] === 'entry_exists') {
        return { kind: 'exists', entry: (body['entry'] as FeedbackEntry) ?? null };
      }
      return { kind: 'error' };
    } catch {
      return { kind: 'error' };
    }
  }

  async remove(targetId: string): Promise<FeedbackDelete> {
    try {
      const res = await fetch(`/api/feedback/${encodeURIComponent(targetId)}`, {
        method: 'DELETE',
        credentials: 'include',
        signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
      });
      if (res.status === 401) return { kind: 'signed-out' };
      return { kind: res.ok || res.status === 404 ? 'deleted' : 'error' };
    } catch {
      return { kind: 'error' };
    }
  }

  /** Ask the server whether this account moderates feedback (R2). */
  async refreshModerator(user: User | null | undefined): Promise<void> {
    if (!isSignedIn(user)) {
      this.isModerator.set(false);
      return;
    }
    try {
      const res = await fetch('/api/auth/me', { credentials: 'include' });
      const body = res.ok ? await readJson(res) : null;
      this.isModerator.set(body?.['is_moderator'] === true);
    } catch {
      this.isModerator.set(false);
    }
  }

  /** `refused` is a 401 or 403: not signed in, or not a moderator (R2). */
  async moderationLists(): Promise<
    { kind: 'ok'; lists: ModerationLists } | { kind: 'refused' } | { kind: 'error' }
  > {
    try {
      const res = await fetch('/api/feedback/moderation', {
        credentials: 'include',
        signal: AbortSignal.timeout(LOAD_TIMEOUT_MS),
      });
      if (res.status === 401 || res.status === 403) return { kind: 'refused' };
      const body = res.ok ? await readJson(res) : null;
      return body ? { kind: 'ok', lists: body as unknown as ModerationLists } : { kind: 'error' };
    } catch {
      return { kind: 'error' };
    }
  }

  async moderationLookup(
    slug: string,
    before: number | null
  ): Promise<{ kind: 'ok'; page: ModerationLookup } | { kind: 'refused' } | { kind: 'error' }> {
    const query = new URLSearchParams({ slug });
    if (before !== null) query.set('before', String(before));
    try {
      const res = await fetch(`/api/feedback/moderation/lookup?${query}`, {
        credentials: 'include',
        signal: AbortSignal.timeout(LOAD_TIMEOUT_MS),
      });
      if (res.status === 401 || res.status === 403) return { kind: 'refused' };
      const body = res.ok ? await readJson(res) : null;
      return body &&
        Array.isArray(body['entries']) &&
        (body['next_before'] === null || typeof body['next_before'] === 'number')
        ? { kind: 'ok', page: body as unknown as ModerationLookup }
        : { kind: 'error' };
    } catch {
      return { kind: 'error' };
    }
  }

  async moderate(
    entryId: number,
    action: ModerationAction
  ): Promise<{ ok: true; row: ModerationRow } | { ok: false; message: string }> {
    try {
      const res = await fetch(`/api/feedback/moderation/${entryId}/${action}`, {
        method: 'POST',
        credentials: 'include',
        signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
      });
      const body = await readJson(res);
      if (res.ok && body?.['entry']) return { ok: true, row: body['entry'] as ModerationRow };
      const message = typeof body?.['error'] === 'string' ? body['error'] : 'That did not work.';
      return { ok: false, message };
    } catch {
      return { ok: false, message: 'Could not reach the server. Try again.' };
    }
  }
}
