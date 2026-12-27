import { Injectable, computed, signal } from '@angular/core';
import type { Recipe } from '../recipe.types';
import { resetRecipeViewTracking, trackRecipeView } from '../utils/analytics';

/**
 * Set/replace a `_t=<epoch>` cache-buster on an image URL, preserving any
 * existing query params and fragment. `searchParams.set` means a repeat
 * regenerate replaces the marker instead of stacking `?_t=A&_t=B`.
 *
 * This produces a **display-only** value. It must never be persisted — see
 * `imageDisplayUrl` below. Deliberately module-local: building busted URLs
 * outside this service is how the persistence trap re-opens.
 */
function withCacheBuster(imageUrl: string, at: number): string {
  // A `data:` URI has no server round-trip, so busting it is meaningless — and
  // actively harmful: it would be treated as relative below and the scheme
  // would be lost.
  if (imageUrl.startsWith('data:')) return imageUrl;

  // Absolute http(s): round-tripping through URL is safe and normalises.
  if (/^https?:\/\//i.test(imageUrl)) {
    const url = new URL(imageUrl);
    url.searchParams.set('_t', String(at));
    return url.toString();
  }

  // Every other form — root-relative (`/a.jpg`), protocol-relative
  // (`//host/a.jpg`) and document-relative (`a.jpg`) — is edited textually.
  //
  // Resolving these against a placeholder base and reassembling from
  // pathname/search/hash silently rewrote them: `//host/a.jpg` lost its host
  // and `a.jpg` was rebased to `/a.jpg`. Rows saved through the JSON import
  // that existed before KAN-330 carry arbitrary `ai_image_url` values, so
  // both forms are still reachable.
  const hashAt = imageUrl.indexOf('#');
  const hash = hashAt === -1 ? '' : imageUrl.slice(hashAt);
  const beforeHash = hashAt === -1 ? imageUrl : imageUrl.slice(0, hashAt);
  const queryAt = beforeHash.indexOf('?');
  const path = queryAt === -1 ? beforeHash : beforeHash.slice(0, queryAt);
  const params = new URLSearchParams(queryAt === -1 ? '' : beforeHash.slice(queryAt + 1));
  params.set('_t', String(at));
  return `${path}?${params.toString()}${hash}`;
}

@Injectable({ providedIn: 'root' })
export class RecipeStateService {
  readonly currentRecipe = signal<Recipe | null>(null);
  readonly generatedImageUrl = signal<string | null>(null);
  readonly isSaved = signal(false);
  private readonly publicationWrites = signal(new Map<string, { pending: boolean }>());

  publicationWrite(recipeId: string) {
    return this.publicationWrites().get(recipeId);
  }

  setPublicationWritePending(recipeId: string, pending: boolean) {
    this.publicationWrites.update((writes) => new Map(writes).set(recipeId, { pending }));
  }

  /**
   * KAN-376 / KAN-377: whether a recipe's text is being generated.
   *
   * Held here, not on GeneratorComponent, for the reason the image state is
   * (KAN-243): the generation outlives the component that started it. As a
   * component signal it reset to "idle" when the user left the generator and
   * came back, and it never guarded the Enter key at all, so either route
   * started a second generation beside the first.
   */
  private readonly _recipeGenerating = signal(false);
  readonly isRecipeGenerating = this._recipeGenerating.asReadonly();

  /** Why the last generation failed, for whichever generator is on screen. */
  readonly recipeGenerationError = signal<string | null>(null);

  /** Claim the one generation slot. False means one is already in flight. */
  beginRecipeGeneration(): boolean {
    if (this._recipeGenerating()) return false;
    this._recipeGenerating.set(true);
    return true;
  }

  endRecipeGeneration(): void {
    this._recipeGenerating.set(false);
  }

  /**
   * KAN-378: how many generator views are on screen (0 or 1 in practice; a
   * count so a route change that builds the next one before destroying the
   * last cannot leave it wrong). A finished generation may only take over
   * `currentRecipe` while this is true, because the recipe page reads the
   * same signal.
   */
  private readonly _generatorViews = signal(0);
  readonly isGeneratorOnScreen = computed(() => this._generatorViews() > 0);

  enterGenerator(): void {
    this._generatorViews.update((n) => n + 1);
  }

  leaveGenerator(): void {
    this._generatorViews.update((n) => Math.max(0, n - 1));
  }

  /**
   * KAN-243: in-flight image generations, as recipe id -> outstanding count.
   *
   * Tracked at the service level (root-scoped singleton) so the loading
   * state survives component destruction during SPA navigation. Before
   * this, `isImageLoading` was a per-component-instance signal — navigating
   * away from the generator destroyed the signal while the detached async
   * kept running, so recipe-detail showed neither image nor spinner.
   */
  private readonly _pendingImageIds = signal(new Map<string, number>());

  /** Whether the currently viewed recipe has an in-flight image generation. */
  readonly isImageGenerating = computed(() => {
    const recipe = this.currentRecipe();
    return recipe ? this._pendingImageIds().has(recipe.id) : false;
  });

  /**
   * Whether `recipeId` has an in-flight image generation. For lists such as
   * the My Kitchen grid, where the recipe is not the one being viewed.
   */
  isImagePending(recipeId: string): boolean {
    return this._pendingImageIds().has(recipeId);
  }

  /**
   * Register an in-flight image generation. The promise's settlement
   * (resolve or reject) automatically clears the pending state.
   */
  trackImageGeneration(recipeId: string, completion: Promise<string>): void {
    // Refcounted, not a Set: a user can start a second regenerate for the same
    // recipe while the first is still in flight (the button reappears as soon
    // as `isImageLoading()` goes false). With a Set, the first promise to
    // settle cleared the id and the spinner vanished while the second call was
    // still polling — the exact failure KAN-243 exists to fix.
    this._pendingImageIds.update((counts) => {
      const next = new Map(counts);
      next.set(recipeId, (next.get(recipeId) ?? 0) + 1);
      return next;
    });
    const clear = () => {
      this._pendingImageIds.update((counts) => {
        const next = new Map(counts);
        const remaining = (next.get(recipeId) ?? 1) - 1;
        if (remaining > 0) next.set(recipeId, remaining);
        else next.delete(recipeId);
        return next;
      });
    };
    completion.then(clear, clear);
  }

  /**
   * KAN-243: epoch ms of the last successful image regeneration, per recipe id.
   *
   * The `_t` cache-buster is a *display* concern, so it lives here rather than
   * on the recipe. #3420's follow-up (61f8e6e) wrote the busted URL into
   * `savedRecipes` — the only way the marker then survived nav-away — but that
   * put a client-only value into persisted state, and `saveNotes` POSTs the
   * whole recipe, so it was written back as the canonical `ai_image_url`.
   *
   * Keying the timestamp by recipe id keeps `ai_image_url` canonical
   * everywhere while the buster still survives SPA navigation, because this
   * service is a root-scoped singleton and outlives the components.
   */
  private readonly _imageRegeneratedAt = signal<Record<string, number>>({});

  /** Record that a recipe's image was just regenerated. */
  markImageRegenerated(recipeId: string, at: number = Date.now()): void {
    this._imageRegeneratedAt.update((seen) => ({ ...seen, [recipeId]: at }));
  }

  /**
   * The URL to render for a recipe's image: the canonical URL, plus a `_t`
   * marker only when this session has regenerated that recipe's image (without
   * it the browser re-serves the pre-regen bytes). Never persist this value.
   */
  imageDisplayUrl(recipeId: string, canonicalUrl: string | null | undefined): string | null {
    if (!canonicalUrl) return null;
    const at = this._imageRegeneratedAt()[recipeId];
    return at ? withCacheBuster(canonicalUrl, at) : canonicalUrl;
  }

  // saved=false is the cold deep-link path (GH #3210): the recipe came from
  // the API, not the user's cookbook, so the Save button must stay live.
  viewRecipe(r: Recipe, saved = true) {
    this.stageRecipeForNavigation(r, saved);
    // KAN-292: RUM custom action (a no-op without analytics consent).
    trackRecipeView(r, saved);
  }

  /**
   * Cache a selected recipe before routing without claiming that its detail
   * page displayed. RecipeDetailComponent calls `viewRecipe` after the route
   * activates, which is the analytics boundary.
   */
  stageRecipeForNavigation(r: Recipe, saved = true) {
    this.currentRecipe.set(r);
    this.generatedImageUrl.set(this.imageDisplayUrl(r.id, r.ai_image_url));
    this.isSaved.set(saved);
  }

  /** Start a new analytics view boundary without discarding cached recipe state. */
  leaveRecipeView() {
    resetRecipeViewTracking();
  }

  clearRecipe() {
    this.currentRecipe.set(null);
    this.generatedImageUrl.set(null);
    this.isSaved.set(false);
    resetRecipeViewTracking();
  }
}
