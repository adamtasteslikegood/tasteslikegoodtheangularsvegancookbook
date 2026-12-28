import { Injectable, effect, signal, untracked, inject } from '@angular/core';
import { AuthService } from './auth.service';
import { DELETE_CHECK_TIMEOUT_MS, isSignedIn } from './feedback.service';
import { Recipe } from '../recipe.types';
import { Cookbook, User } from '../auth.types';
import { adoptImagePipelineFields, recipeFromRow, RecipeRow } from '../utils/recipe-row';
import {
  boundedRequest,
  matchesToggle,
  PendingRecipeWrites,
  publicationFromRow,
  validFence,
  type WriteFence,
  writePath,
} from './recipe-write';
import {
  beginMembershipOp,
  DELETE_CANONICAL_LOCK_REFUSAL,
  DELETE_PUBLISHED_REFUSAL,
  DELETE_SYNC_FAILURE,
  type DeleteOutcome,
  endMembershipOp,
  extractExistingCookbookFrom409,
  interpretDeleteResponse,
  interpretMembershipResponse,
  interpretSaveResponse,
  type MembershipOpEntry,
  type RawCookbookPayload,
  recipeWithServerIdentity,
  type SaveOutcome,
  type SaveRefusal,
  type SaveResponseLike,
  shouldUndoOptimisticSave,
  shouldWriteCookbookMembership,
  toCookbook,
} from './persistence-outcomes';

export {
  DELETE_CANONICAL_LOCK_REFUSAL,
  DELETE_PUBLISHED_REFUSAL,
  DELETE_SYNC_FAILURE,
  type DeleteOutcome,
  interpretDeleteResponse,
  interpretMembershipResponse,
  interpretSaveResponse,
  recipeWithServerIdentity,
  type SaveOutcome,
  type SaveRefusal,
  type SaveResponseLike,
  shouldUndoOptimisticSave,
  shouldWriteCookbookMembership,
};

type JointDeleteFailure =
  'sign-in' | 'not-copy' | 'feedback-changed' | 'unconfirmed' | 'copy-deleted' | 'failed';
type JointDeleteOutcome = { ok: true } | { ok: false; reason: JointDeleteFailure };
type RecipeDeleteOutcome =
  | { ok: true; feedbackUnconfirmed?: boolean }
  | { ok: false; message: string; signInRequired?: boolean };
type Preparation = WriteFence | { error: Response };
type SaveKind = 'save' | 'publication' | 'restore';
type SaveResult = SaveOutcome & { identity?: unknown; recovered?: Recipe };
export const PUBLICATION_CHANGE = Symbol('publicationChange');
const SAVE_WAIT_MS = 15_000;
const saveUnconfirmed = { ok: false, refusal: 'sync', unconfirmed: true } as const;
const recipeKey = (accountId: string | undefined, id: string) => JSON.stringify([accountId, id]);

/**
 * PersistenceService — hybrid persistence layer for Phase IV.
 *
 * Strategy:
 *   - Guest users  → Flask API scoped by session_id + localStorage cache
 *   - Logged-in    → Flask API scoped by user_id + localStorage cache
 *
 * All calls go through relative URLs so the Express proxy forwards
 * them to Flask transparently (no CORS, no env var changes needed).
 * See docs/ADR-001-auth-and-persistence-routing.md for the full decision record.
 */
@Injectable({
  providedIn: 'root',
})
export class PersistenceService {
  /** Prevents duplicate API loads for the same session. */
  private syncedGeneration?: number;
  private readonly auth = inject(AuthService);
  private readonly recipeSaves = new Map<string, Promise<SaveOutcome>>();
  private exclusiveWrites?: Set<string>;
  private uncertainWrites?: Set<string>;
  private pendingWrites?: PendingRecipeWrites;

  private get journal() {
    return (this.pendingWrites ??= new PendingRecipeWrites());
  }

  /**
   * KAN-139 — publish state is server-owned, so the publish toggle renders
   * greyed until the first API load settles: 'pending' while the initial
   * sync is in flight, 'synced' once server rows have been merged in,
   * 'failed' when all retries were exhausted (local state is then the best
   * we have and the toggle re-enables rather than staying dead).
   */
  readonly publishStateSync = signal<'pending' | 'synced' | 'failed'>('pending');

  /** Resolves when the first loadFromApi() settles (success OR exhausted
   *  retries) — lets flows that must see server rows (the SSR CTA's
   *  repeat-save dedup) wait for the merge instead of racing it. */
  readonly firstSyncSettled: Promise<void>;
  private _settleFirstSync!: () => void;

  constructor() {
    this.firstSyncSettled = new Promise<void>((resolve) => {
      this._settleFirstSync = resolve;
    });
    // Auto-load from API when a logged-in user's session is confirmed.
    // Uses untracked() so signal writes inside loadFromApi() don't
    // create a reactive dependency in the effect.
    effect(() => {
      const user = this.auth.currentUser();
      const loading = this.auth.authLoading();
      const generation = this.auth.sessionGeneration();

      if (!user) {
        this.syncedGeneration = undefined;
        return;
      }

      if (!loading && this.syncedGeneration !== generation) {
        this.syncedGeneration = generation;
        console.log(
          '[PersistenceService] Effect triggered: loading from API for',
          user.email || user.id
        );
        untracked(() => this.loadFromApi());
      }
    });
  }

  // ─── Public API (components call these instead of AuthService directly) ──

  /** Saves a recipe locally first, then to the API, and reports the outcome:
   *  why a save was refused (KAN-155), or that there was no session (KAN-306).
   *  Never rejects — see `_apiSaveRecipe`. */
  async saveRecipeDetailed({
    [PUBLICATION_CHANGE]: changePublication,
    ...recipe
  }: Recipe & { [PUBLICATION_CHANGE]?: true }): Promise<SaveOutcome> {
    const user = this.auth.currentUser();
    if (!user) return { ok: true, noSession: true };
    const key = recipeKey(user.id, recipe.id);
    if (
      this.exclusiveWrites?.has(key) ||
      user.deletedRecipes?.some((d) => d.recipe.id === recipe.id)
    )
      return saveUnconfirmed;
    const generation = this.auth.sessionGeneration();

    // Whether this id was ALREADY a saved row before the optimistic write
    // below. Must be sampled first: auth.saveRecipe dedups by id, so after it
    // runs a ghost and a pre-existing row are indistinguishable. Reads the
    // `user` captured above rather than re-calling currentUser(), so the sample
    // is a true snapshot of the same state the guard above validated.
    const wasAlreadySaved = user.savedRecipes.some((r) => r.id === recipe.id);

    // Always update localStorage first for instant UI feedback.
    this.auth.saveRecipe(recipe);

    const outcome = await this._apiSaveRecipe(recipe, changePublication ? 'publication' : 'save');

    // KAN-241: the server said "you already have this recipe" — the optimistic
    // localStorage write above added a ghost (fresh UUID, so auth.saveRecipe's
    // ID dedup did not catch it). Remove the ghost; the original is already on
    // the server and will appear on the next hydrate. Scope the undo to the
    // duplicate case only — ownership refusals are KAN-155 territory and have
    // their own lifecycle.
    //
    // The `!wasAlreadySaved` guard is load-bearing, not belt-and-braces. This
    // is a generic layer and only SsrEntryService mints a ghost; every other
    // caller passes an id that is already a real local row. saveNotes()
    // (recipe-view.base.ts) is the dangerous one — it re-saves an existing
    // recipe, and a duplicate 409 there is reachable whenever the local id has
    // diverged from the server's (which is precisely the state this cleanup
    // leaves behind until the next hydrate). Without the guard, the user's real
    // recipe is deleted from localStorage while saveNotes closes the editor and
    // reports success.
    if (
      shouldUndoOptimisticSave(outcome.refusal, wasAlreadySaved) &&
      this.isSameSession(user.id, generation)
    ) {
      this.auth.removeRecipeById(recipe.id);
      return { ok: true, alreadySaved: true };
    }

    return outcome;
  }

  /**
   * KAN-255 — re-read ONE recipe's authoritative row and merge it into local state.
   *
   * The image pipeline finishes server-side. The Pub/Sub worker writes
   * `ai_image_gcs`, `ai_metadata.image_generation`, and flips
   * `ai_metadata.image_request.status` / `ai_metadata.image_enqueue.status` from
   * `pending` to `complete` (Backend `worker_api_bp._image_generation_metadata`).
   * The client only ever wrote `ai_image_url` back, so navigating away during
   * image generation and returning left the in-memory copy AND localStorage
   * still claiming the image was pending — visible the moment a single recipe
   * was exported as JSON.
   *
   * Contract, deliberately narrow:
   *  - Never rejects. This runs as a background reconcile after an image
   *    settles; a failed reconcile must not take the caller down. Resolves to
   *    the merged recipe, or `null` when the row could not be read.
   *  - Local write only. The row came FROM the server, so POSTing it back is a
   *    pointless round trip that can also lose a race with the worker.
   *  - Never ADDS a row. A cold deep-linked recipe (recipe-detail, saved=false)
   *    is not in the user's cookbook, and a background image reconcile must not
   *    be the thing that saves it for them.
   *  - The server wins for the image-pipeline fields ONLY
   *    (`adoptImagePipelineFields`), not wholesale. Adopting the whole row here
   *    reverted a concurrent notes edit or publish made during the 30-60s image
   *    window, and — because `saveNotes` POSTs the whole recipe — the next save
   *    after that clobber wrote the stale copy back to the server for good.
   */
  async refreshRecipeFromApi(recipeId: string): Promise<Recipe | null> {
    if (!this.auth.currentUser()) return null;
    try {
      const res = await this._fetch(`/api/recipes/${encodeURIComponent(recipeId)}`);
      if (!res.ok) return null;
      // Column-over-blob merge (KAN-139) — same contract as loadFromApi and
      // recipe-detail's cold deep-link fetch. See utils/recipe-row.ts.
      const fresh = recipeFromRow(await res.json());
      if (!fresh?.id || fresh.id !== recipeId) return null;
      const current = this.auth.currentUser();
      const local = current?.savedRecipes.find((r) => r.id === fresh.id);
      if (!local) return fresh;
      // Merge onto the SAVED row, not onto `fresh`: anything the user changed
      // locally while the image was generating lives here and must survive.
      const merged = adoptImagePipelineFields(local, fresh);
      this.auth.saveRecipe(merged);
      return merged;
    } catch (err) {
      console.warn(`[PersistenceService] refreshRecipeFromApi failed for ${recipeId}:`, err);
      return null;
    }
  }

  async readRecipePublication(recipeId: string) {
    const user = this.auth.currentUser();
    if (!user) return null;
    const generation = this.auth.sessionGeneration();
    const key = recipeKey(user.id, recipeId);
    if (this.exclusiveWrites?.has(key)) return null;
    if (this.uncertainWrites?.has(key) || this.journal.snapshot(key)?.length !== 0) {
      const recovery = await this.recoverRecipe(recipeId, key);
      return this.isSameSession(user.id, generation) &&
        !this.journal.snapshot(key)?.some(({ change }) => change === 'publication') &&
        recovery &&
        'recipe' in recovery &&
        recovery.recipe
        ? publicationFromRow(recovery.recipe, recipeId)
        : null;
    }
    return boundedRequest(10_000, async (signal) => {
      const res = await this._fetch(`/api/recipes/${encodeURIComponent(recipeId)}`, {
        cache: 'no-store',
        signal,
      });
      if (!res.ok) return null;
      const row = await res.json();
      if (
        !this.isSameSession(user.id, generation) ||
        this.uncertainWrites?.has(key) ||
        this.journal.snapshot(key)?.length !== 0
      )
        return null;
      return publicationFromRow(row, recipeId);
    });
  }

  private async recoverRecipe(recipeId: string, key: string) {
    if (this.exclusiveWrites?.has(key) || this.recipeSaves?.has(key)) return null;
    (this.exclusiveWrites ??= new Set()).add(key);
    try {
      return await this.withRecipeFence(
        recipeId,
        async (prepared) => prepared,
        undefined,
        DELETE_CHECK_TIMEOUT_MS
      );
    } finally {
      this.exclusiveWrites.delete(key);
    }
  }

  /**
   * KAN-289 — server first, then the local recycle bin, and only on success.
   *
   * This used to move the recipe to the bin (and out of every cookbook) and
   * then fire the DELETE without reading the answer. Once the server can say
   * no — KAN-288 refuses to delete a published recipe with 409 — that order
   * orphans the row: still public on the site, gone from the owner's kitchen,
   * so the toggle that would unpublish it is unreachable. That is exactly how
   * the zucchini poppers page was stranded.
   */
  async deleteRecipe(recipeId: string): Promise<RecipeDeleteOutcome> {
    const user = this.auth.currentUser();
    if (!user) return { ok: false, message: DELETE_SYNC_FAILURE };
    const key = recipeKey(user.id, recipeId);
    if (this.recipeSaves?.has(key) || this.exclusiveWrites?.has(key)) {
      return { ok: false, message: 'This recipe is still syncing. Try deleting it again shortly.' };
    }
    return this.deleteSavedRecipe<RecipeDeleteOutcome>(
      recipeId,
      key,
      async (res) => {
        if (res.status === 401) {
          return {
            ok: false,
            signInRequired: true,
            message: 'Your session expired. Sign in with Google to delete the saved copy.',
          };
        }
        if (isSignedIn(user) && res.status === 404) {
          return {
            ok: false,
            message:
              'Could not confirm the copy was deleted. Refresh Kitchen or sign in again to check.',
          };
        }
        return interpretDeleteResponse(res);
      },
      { ok: false, message: DELETE_SYNC_FAILURE },
      (joint) => (joint ? { ok: true, feedbackUnconfirmed: true } : { ok: true })
    );
  }

  async deleteRecipeAndFeedback(
    recipeId: string,
    expectedFeedbackId: number
  ): Promise<JointDeleteOutcome> {
    const user = this.auth.currentUser();
    if (!isSignedIn(user)) return { ok: false, reason: 'sign-in' };
    const key = recipeKey(user?.id, recipeId);
    if (this.recipeSaves?.has(key) || this.exclusiveWrites?.has(key))
      return { ok: false, reason: 'failed' };
    const query = new URLSearchParams({
      delete_feedback: 'true',
      expected_feedback_id: String(expectedFeedbackId),
    });
    return this.deleteSavedRecipe<JointDeleteOutcome>(
      recipeId,
      key,
      async (res) => {
        switch (res.status) {
          case 200:
            return { ok: true };
          case 400:
            return { ok: false, reason: 'not-copy' };
          case 401:
            return { ok: false, reason: 'sign-in' };
          case 409: {
            const body = await res.json().catch(() => null);
            if (body?.code === 'feedback_changed') return { ok: false, reason: 'feedback-changed' };
            return { ok: false, reason: 'failed' };
          }
          case 412:
          case 428:
          case 500:
            return { ok: false, reason: 'failed' };
          default:
            return { ok: false, reason: 'unconfirmed' };
        }
      },
      { ok: false, reason: 'unconfirmed' },
      () => ({ ok: false, reason: 'copy-deleted' }),
      `?${query}`
    );
  }

  private async deleteSavedRecipe<T extends { ok: boolean }>(
    id: string,
    key: string,
    interpret: (res: Response) => Promise<T>,
    unconfirmed: T,
    alreadyDeleted: (joint: boolean) => T,
    query = ''
  ): Promise<T> {
    const user = this.auth.currentUser();
    const generation = this.auth.sessionGeneration();
    const pending = this.pendingDeletes(key);
    let attempt: ReturnType<PendingRecipeWrites['begin']> | undefined;
    (this.exclusiveWrites ??= new Set()).add(key);
    try {
      const outcome = await this.withRecipeFence<T | 'deleted' | null>(
        id,
        async (prepared, signal) => {
          if ('error' in prepared) {
            return prepared.error.status === 401 ? interpret(prepared.error) : null;
          }
          if (prepared.deleted) return 'deleted';
          if (!prepared.recipe) return user?.isGuest ? 'deleted' : null;
          attempt = this.journal.begin(key, query ? 'joint' : 'delete');
          const res = await this._fetch(writePath(id) + query, {
            method: 'DELETE',
            redirect: 'error',
            signal,
            headers: { 'X-Recipe-Revision': prepared.revision },
          });
          if (res.status === 408 || res.status >= 502) return null;
          return interpret(res);
        },
        undefined,
        30_000
      );
      if (!outcome) (this.uncertainWrites ??= new Set()).add(key);
      if (!this.isSameSession(user?.id, generation)) return unconfirmed;
      if (outcome === 'deleted' || outcome?.ok) {
        this.auth.deleteRecipe(id);
        this.journal.settle(pending);
      }
      const ambiguous =
        outcome && outcome !== 'deleted' && 'reason' in outcome && outcome.reason === 'unconfirmed';
      if (attempt && outcome && !ambiguous) this.journal.settle([attempt]);
      return outcome === 'deleted'
        ? alreadyDeleted(pending.some(({ change }) => change === 'joint'))
        : (outcome ?? unconfirmed);
    } finally {
      this.exclusiveWrites.delete(key);
    }
  }

  private isSameSession(accountId: string | undefined, generation: number): boolean {
    return (
      this.auth.currentUser()?.id === accountId && this.auth.sessionGeneration() === generation
    );
  }

  private pendingDeletes(key: string) {
    return (
      this.journal
        .snapshot(key)
        ?.filter(({ change }) => change === 'delete' || change === 'joint') ?? []
    );
  }

  hasPendingJointDelete(id: string) {
    const key = recipeKey(this.auth.currentUser()?.id, id);
    return this.pendingDeletes(key).some(({ change }) => change === 'joint');
  }

  async checkSavedCopy(
    recipeId: string
  ): Promise<'available' | 'unavailable' | 'deleted' | 'sign-in' | 'error'> {
    const user = this.auth.currentUser();
    if (!user) return 'sign-in';
    const generation = this.auth.sessionGeneration();
    const key = recipeKey(user.id, recipeId);
    const pending = this.pendingDeletes(key);
    const result = await this.recoverRecipe(recipeId, key);
    if (!result || !this.isSameSession(user.id, generation)) return 'error';
    if ('error' in result) return result.error.status === 401 ? 'sign-in' : 'error';
    if (result.deleted) {
      this.auth.deleteRecipe(recipeId);
      this.journal.settle(pending);
      return 'deleted';
    }
    if (result.recipe) this.journal.settle(pending);
    return result.recipe ? 'available' : 'unavailable';
  }

  async restoreRecipe(recipeId: string): Promise<SaveOutcome> {
    const user = this.auth.currentUser();
    if (!user) return { ok: false, noSession: true };
    const key = recipeKey(user.id, recipeId);
    if (this.exclusiveWrites?.has(key) || this.recipeSaves?.has(key)) return saveUnconfirmed;

    const entry = (user.deletedRecipes || []).find((d) => d.recipe.id === recipeId);
    if (!entry) return { ok: false, refusal: 'sync' };
    return this._apiSaveRecipe(entry.recipe, 'restore');
  }

  private restoreUnresolved(user: User, id: string) {
    const key = recipeKey(user.id, id);
    return (
      this.recipeSaves?.has(key) ||
      this.exclusiveWrites?.has(key) ||
      user.savedRecipes.some((recipe) => recipe.id === id) ||
      this.journal.snapshot(key)?.some(({ change }) => change === 'restore') !== false
    );
  }

  async permanentlyDeleteRecipe(recipeId: string): Promise<boolean> {
    const user = this.auth.currentUser();
    if (!user || this.restoreUnresolved(user, recipeId)) return false;

    this.auth.permanentlyDeleteRecipe(recipeId);
    return true;
  }

  async emptyRecycleBin(): Promise<boolean> {
    const user = this.auth.currentUser();
    if (!user || user.deletedRecipes?.some(({ recipe }) => this.restoreUnresolved(user, recipe.id)))
      return false;
    this.auth.emptyRecycleBin();
    return true;
  }

  /**
   * Creates a cookbook and returns its resolved id, or null if creation
   * failed outright (caller should not treat the operation as complete).
   */
  async createCookbook(name: string, description = ''): Promise<string | null> {
    const user = this.auth.currentUser();
    if (!user) return null;

    // Pre-generated so the same id is reused by every path below (server
    // create, 409 reconcile, or local fallback) — a fallback that minted
    // its own id would leave the server and local caches holding two
    // different cookbooks with the same name.
    const id = crypto.randomUUID();
    let res: Response;
    try {
      res = await this._fetch('/api/collections', {
        method: 'POST',
        // The backend honors either this header or the body `id` for
        // idempotent replay, returning the existing cookbook instead of a
        // fresh insert (adamtasteslikegood/tasteslikegood.com#216).
        headers: { 'Idempotency-Key': id },
        body: JSON.stringify({ id, name, description }),
      });
    } catch {
      // Network failure — fall back to localStorage so the UI still works.
      return this.auth.createCookbook(name, description, id)?.id ?? null;
    }

    // 409 = a cookbook with this name already exists for this owner. The
    // server is authoritative, so do NOT fall back to a local duplicate;
    // reconcile the existing cookbook into local state if it isn't there yet
    // (server-side enforcement + idempotent replay shipped in #216).
    if (res.status === 409) {
      const body = await res.json().catch(() => null);
      const existing = extractExistingCookbookFrom409(body);
      if (!existing) return null;
      const current = this.auth.currentUser();
      if (current && !current.cookbooks.some((c) => c.id === existing.id)) {
        this.auth.hydrate(current.savedRecipes, [...current.cookbooks, this._toCookbook(existing)]);
      }
      return existing.id;
    }

    if (res.status >= 500) {
      // Server error — fall back to localStorage so the UI still works.
      return this.auth.createCookbook(name, description, id)?.id ?? null;
    }

    if (!res.ok) {
      // Genuine client-side rejection (400/401/403/...) — do not fall back
      // to a local duplicate the server never agreed to.
      console.warn(`[PersistenceService] createCookbook ${res.status}`);
      return null;
    }

    const data = await res.json();
    // Sync the server-assigned cookbook into local state — guard against duplicates
    // the same way the 409 path does, in case loadFromApi already hydrated it (KAN-242).
    const current = this.auth.currentUser();
    if (current && !current.cookbooks.some((c) => c.id === data?.id)) {
      this.auth.hydrate(current.savedRecipes, [...current.cookbooks, this._toCookbook(data)]);
    }
    return data?.id ?? null;
  }

  async deleteCookbook(cookbookId: string): Promise<void> {
    const user = this.auth.currentUser();
    if (!user) return;

    this.auth.deleteCookbook(cookbookId);

    await this._fetch(`/api/collections/${cookbookId}`, { method: 'DELETE' });
  }

  /**
   * KAN-333: resolves to whether the change reached the server. The local
   * cookbook is updated first so the dialog feels instant; when the server
   * does not take the change, the local membership is put back, so the
   * screen shows what the account holds and saving again sends the request.
   */
  async addRecipeToCookbook(cookbookId: string, recipe: Recipe): Promise<SaveOutcome> {
    const user = this.auth.currentUser();
    if (!user) return { ok: false, noSession: true };

    const localId = this.auth.cookbookRecipeIdFor(recipe);
    const op = this._beginMembershipOp(user, cookbookId, localId);
    this.auth.addRecipeToCookbook(cookbookId, recipe);
    const outcome = await this._addMembership(cookbookId, recipe);
    this._endMembershipOp(op, cookbookId, localId, true, outcome.ok);
    return outcome;
  }

  /** KAN-333: see `beginMembershipOp` / `endMembershipOp` in `persistence-outcomes.ts`. */
  private readonly _membership = new Map<string, MembershipOpEntry>();
  private _membershipOpSeq = 0;

  private _beginMembershipOp(user: User, cookbookId: string, recipeId: string): number {
    return beginMembershipOp(this._membership, ++this._membershipOpSeq, user, cookbookId, recipeId);
  }

  private _endMembershipOp(
    op: number,
    cookbookId: string,
    recipeId: string,
    present: boolean,
    ok: boolean
  ) {
    endMembershipOp(this._membership, op, cookbookId, recipeId, present, ok, (cid, rid, conf) =>
      this.auth.setCookbookMembership(cid, rid, conf)
    );
  }

  private async _addMembership(cookbookId: string, recipe: Recipe): Promise<SaveOutcome> {
    // Ensure the recipe exists in the DB before naming it in a membership.
    // KAN-330: when that save never landed (connection, write pause), the
    // membership would reference a row the server does not have — skip it
    // and report the save's outcome instead.
    const saved = await this._apiSaveRecipe(recipe);
    if (!shouldWriteCookbookMembership(saved)) return saved;
    let res: Response | null = null;
    try {
      res = await this._fetch(`/api/collections/${cookbookId}/recipes`, {
        method: 'POST',
        body: JSON.stringify({ recipe_id: recipe.id }),
      });
    } catch (err) {
      console.warn('[PersistenceService] addRecipeToCookbook failed:', err);
    }
    return interpretMembershipResponse(res);
  }

  /** KAN-333: resolves to whether the removal reached the server. */
  async removeRecipeFromCookbook(cookbookId: string, recipeId: string): Promise<SaveOutcome> {
    const user = this.auth.currentUser();
    if (!user) return { ok: false, noSession: true };

    const op = this._beginMembershipOp(user, cookbookId, recipeId);
    this.auth.removeRecipeFromCookbook(cookbookId, recipeId);

    let res: Response | null = null;
    try {
      res = await this._fetch(`/api/collections/${cookbookId}/recipes/${recipeId}`, {
        method: 'DELETE',
      });
    } catch (err) {
      console.warn('[PersistenceService] removeRecipeFromCookbook failed:', err);
    }
    const outcome = interpretMembershipResponse(res);
    this._endMembershipOp(op, cookbookId, recipeId, false, outcome.ok);
    return outcome;
  }

  // ─── Internal: API sync ───────────────────────────────────────────────────

  /**
   * Load all recipes and cookbooks from the Flask API and merge into
   * the Angular user state via AuthService.hydrate().
   * Called once after Google OAuth login is confirmed.
   * Retries up to 2 times on failure (session may not be ready immediately after OAuth redirect).
   * The awaited loop makes retries run sequentially within a single invocation, and any
   * caller that explicitly awaits this method will wait for the full operation (including retries).
   * This method does not by itself prevent separate loadFromApi() invocations from overlapping.
   */
  async loadFromApi(retries = 2): Promise<void> {
    const user = this.auth.currentUser();
    const generation = this.auth.sessionGeneration();
    const sameSession = () => this.isSameSession(user?.id, generation);
    const pending =
      user?.savedRecipes.filter(({ id }) => {
        const deletes = this.pendingDeletes(recipeKey(user.id, id));
        return deletes.length && deletes.every(({ change }) => change === 'delete');
      }) ?? [];
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (attempt > 0) {
        if (!sameSession()) return;
        const remaining = retries - attempt;
        console.log(`[PersistenceService] Retrying in 1s (${remaining} retries left)...`);
        await new Promise<void>((resolve) => setTimeout(resolve, 1000));
        if (!sameSession()) return;
      }
      try {
        console.log('[PersistenceService] Loading recipes from API...');
        const [recipesRes, collectionsRes] = await Promise.all([
          this._fetch('/api/recipes'),
          this._fetch('/api/collections'),
        ]);

        console.log(
          `[PersistenceService] API responses: recipes=${recipesRes.status}, collections=${collectionsRes.status}`
        );

        if (!recipesRes.ok || !collectionsRes.ok) {
          console.warn('[PersistenceService] API returned non-OK');
          continue;
        }

        const recipesData = await recipesRes.json();
        const collectionsData = await collectionsRes.json();

        // Column-over-blob merge (KAN-139) — see recipeFromRow for the
        // contract; shared with recipe-detail's cold deep-link fetch (KAN-149).
        const recipes: Recipe[] = (recipesData.recipes ?? []).map((r: RecipeRow) =>
          recipeFromRow(r)
        );

        const cookbooks: Cookbook[] = (collectionsData.collections ?? []).map(this._toCookbook);

        console.log(
          `[PersistenceService] Hydrating ${recipes.length} recipes, ${cookbooks.length} cookbooks`
        );
        if (!sameSession()) return;
        const inBin = new Set(
          this.auth.currentUser()?.deletedRecipes?.map(({ recipe }) => recipe.id)
        );
        this.auth.hydrate(
          recipes.filter(({ id }) => !inBin.has(id)),
          cookbooks
        );
        await Promise.all(pending.map(({ id }) => this.checkSavedCopy(id)));
        if (!sameSession()) return;
        this.publishStateSync.set('synced');
        this._settleFirstSync();
        return;
      } catch (err) {
        console.warn('[PersistenceService] loadFromApi attempt failed:', err);
      }
    }
    if (!sameSession()) return;
    console.warn(
      '[PersistenceService] loadFromApi failed after all retries, will retry on next auth change'
    );
    this.syncedGeneration = undefined;
    this.publishStateSync.set('failed');
    this._settleFirstSync();
  }

  private async withRecipeFence<T>(
    id: string,
    run: (prepared: Preparation, signal: AbortSignal) => Promise<T>,
    previous?: Promise<SaveOutcome>,
    waitMs = SAVE_WAIT_MS
  ): Promise<T | null> {
    const accountId = this.auth.currentUser()?.id;
    const generation = this.auth.sessionGeneration();
    const sameSession = () => this.isSameSession(accountId, generation);
    const result = await boundedRequest(waitMs, async (signal, expired) => {
      if (previous) await previous;
      if (expired() || !sameSession()) return null;
      const key = recipeKey(accountId, id);
      const pending = this.journal.snapshot(key);
      const response = await this._fetch(`${writePath(id)}-fence`, {
        method: 'POST',
        body: '{}',
        cache: 'no-store',
        redirect: 'error',
        signal,
      });
      if (response.status !== 200) return run({ error: response }, signal);
      const prepared: WriteFence = await response.json();
      if (expired() || !sameSession() || !validFence(prepared, id)) return null;
      this.uncertainWrites?.delete(key);
      this.journal.settle(pending?.filter(({ change }) => change === 'publication') ?? []);
      return run(prepared, signal);
    });
    return sameSession() ? result : null;
  }

  private async _apiSaveRecipe(recipe: Recipe, kind: SaveKind = 'save'): Promise<SaveOutcome> {
    const accountId = this.auth.currentUser()?.id;
    const generation = this.auth.sessionGeneration();
    const key = recipeKey(accountId, recipe.id);
    if (this.exclusiveWrites?.has(key)) return saveUnconfirmed;
    const previous = this.recipeSaves.get(key);
    const restores =
      kind === 'restore'
        ? (this.journal.snapshot(key)?.filter(({ change }) => change === 'restore') ?? [])
        : [];
    let attempt: ReturnType<PendingRecipeWrites['begin']> | undefined;
    if (kind === 'restore') {
      try {
        attempt = this.journal.begin(key, kind);
      } catch {
        return saveUnconfirmed;
      }
    }
    let sent = false;
    const current = this.withRecipeFence<SaveResult>(
      recipe.id,
      async (prepared, signal) => {
        if (
          kind === 'restore' &&
          !this.journal.snapshot(key)?.some(({ token }) => token === attempt?.token)
        )
          return saveUnconfirmed;
        return this.postRecipe(recipe, prepared, signal, kind, () => {
          if (kind === 'publication') attempt = this.journal.begin(key, kind);
          if (kind === 'restore') this.journal.settle(restores);
          sent = true;
        });
      },
      previous
    )
      .then((result) => {
        const { identity, recovered, ...outcome }: SaveResult = result ?? saveUnconfirmed;
        if (outcome.unconfirmed) (this.uncertainWrites ??= new Set()).add(key);
        if (attempt && !sent && !outcome.ok) this.journal.settle([attempt]);
        if (!this.isSameSession(accountId, generation)) return { ok: false, noSession: true };
        if (outcome.ok && kind === 'restore') {
          this.auth.restoreRecipe(recipe.id);
          if (recovered) this.auth.saveRecipe(recovered);
          this.journal.settle(restores);
        }
        if (attempt && !outcome.unconfirmed) this.journal.settle([attempt]);
        if (identity) {
          const local = this.auth.currentUser()?.savedRecipes.find((r) => r.id === recipe.id);
          if (local) {
            const syncedRecipe = recipeWithServerIdentity(local, identity);
            if (syncedRecipe !== local) this.auth.saveRecipe(syncedRecipe);
          }
        }
        return outcome;
      })
      .finally(() => {
        if (this.recipeSaves.get(key) === current) this.recipeSaves.delete(key);
      });
    this.recipeSaves.set(key, current);
    return current;
  }

  private async postRecipe(
    recipe: Recipe,
    prepared: Preparation,
    signal: AbortSignal,
    kind: SaveKind,
    beforeSend: () => void
  ): Promise<SaveResult> {
    if ('error' in prepared)
      return (await interpretSaveResponse(prepared.error)) ?? saveUnconfirmed;
    if (prepared.deleted && kind !== 'restore') return saveUnconfirmed;
    if (kind === 'publication' && !matchesToggle(prepared.recipe, recipe)) return saveUnconfirmed;
    if (kind === 'restore' && prepared.recipe) {
      return {
        ok: true,
        recovered: {
          ...recipeFromRow(prepared.recipe),
          ...publicationFromRow(prepared.recipe, recipe.id),
          id: recipe.id,
        },
      };
    }
    const payload = { ...recipe };
    delete payload.slug;
    if (kind !== 'publication') delete payload.is_public;
    beforeSend();
    const res = await this._fetch(writePath(recipe.id), {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        'X-Recipe-Revision': prepared.revision,
        ...(kind === 'restore' ? { 'X-Recipe-Restore': '1' } : {}),
      },
      body: JSON.stringify(payload),
    });
    const refused = await interpretSaveResponse(res);
    if (refused) {
      return (res.status === 408 || res.status >= 500) && refused.refusal === 'sync'
        ? saveUnconfirmed
        : refused;
    }
    const identity = await res.json();
    if (
      !identity ||
      typeof identity !== 'object' ||
      (identity.id !== undefined && identity.id !== recipe.id)
    )
      return saveUnconfirmed;
    if (kind === 'publication' && identity.is_public !== recipe.is_public) return saveUnconfirmed;
    return { ok: true, identity };
  }

  /** Fetch with session cookie and JSON content-type. */
  private _fetch(path: string, init: RequestInit = {}): Promise<Response> {
    return fetch(path, {
      ...init,
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(init.headers ?? {}),
      },
    });
  }

  /** Map Flask collection JSON → Angular Cookbook interface. */
  private _toCookbook(raw: RawCookbookPayload): Cookbook {
    return toCookbook(raw);
  }
}
