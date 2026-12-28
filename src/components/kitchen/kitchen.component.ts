import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '../../services/auth.service';
import { PersistenceService } from '../../services/persistence.service';
import { GeminiService } from '../../services/gemini.service';
import { RecipeStateService } from '../../services/recipe-state.service';
import { ToastService } from '../../services/toast.service';
import { ModalService } from '../../services/modal.service';
import {
  DELETE_CHECK_TIMEOUT_MS,
  FeedbackService,
  isSignedIn,
} from '../../services/feedback.service';
import { exportableRecipe, hasEverBeenPublished } from '../../utils/recipe-row';
import type { Recipe } from '../../recipe.types';
import { DialogFocusDirective } from '../shared/dialog-focus.directive';
import { BreadcrumbComponent } from '../shared/breadcrumb.component';
import { kitchenTrail } from '../../utils/breadcrumbs';
import {
  KitchenEmptyBinModalComponent,
  KitchenRecipeCardComponent,
  KitchenRecycleCardComponent,
} from './kitchen-cards.component';

/**
 * KAN-289 — which confirmation the delete button opens.
 *
 * 'published' — live on the site. Deleting is refused outright (the server
 *               answers 409 too). The dialog only says to unpublish first:
 *               no link or shortcut to do it, by design (Adam, 2026-09-28).
 * 'retiring'  — unpublished, but it once had a public page, or its slug is
 *               reserved (KAN-291: a KAN-288 owner marker). Deleting retires
 *               that /r/<slug> for good (410, never reused), so the user types
 *               the slug to confirm.
 * 'bin'       — never published: the ordinary recycle-bin confirmation.
 */
export type DeleteMode = 'published' | 'retiring' | 'bin';

type FeedbackCheck =
  { kind: 'idle' | 'checking' | 'error' | 'signed-out' } | { kind: 'entry'; id: number };

interface RecipeDeleteDialog {
  recipe: Recipe;
  accountId: string | undefined;
  generation: number;
}

export function deleteModeFor(recipe: Recipe): DeleteMode {
  if (recipe.is_public) return 'published';
  return hasEverBeenPublished(recipe) || recipe.slug_reserved ? 'retiring' : 'bin';
}

/** What the user must type to confirm a 'retiring' delete. */
export function retiringConfirmationText(recipe: Recipe): string {
  return recipe.slug || recipe.name;
}

/** KAN-298: the Kitchen's sort orders. Saved recipes carry no date, so there is no "newest". */
export type KitchenSort = 'saved' | 'name' | 'quickest';

const KITCHEN_SORT_OPTIONS: readonly { value: KitchenSort; label: string }[] = [
  { value: 'saved', label: 'Order saved' },
  { value: 'name', label: 'Name A to Z' },
  { value: 'quickest', label: 'Quickest first' },
];

/**
 * Prep plus cook time; a recipe with no usable time sorts last. Imported JSON
 * may lack either field, so each is read on its own.
 */
function totalMinutes(recipe: Recipe): number {
  const minutes = (value: unknown) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  return minutes(recipe.prepTime) + minutes(recipe.cookTime) || Number.POSITIVE_INFINITY;
}

/** Widths the Backend's `?w=` variant route accepts that fit a kitchen card. */
const KITCHEN_CARD_WIDTHS = [400, 600, 800] as const;

@Component({
  selector: 'app-kitchen',
  standalone: true,
  imports: [
    CommonModule,
    DialogFocusDirective,
    BreadcrumbComponent,
    KitchenRecipeCardComponent,
    KitchenRecycleCardComponent,
    KitchenEmptyBinModalComponent,
  ],
  templateUrl: './kitchen.component.html',
})
export class KitchenComponent {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  readonly authService = inject(AuthService);
  private readonly persistenceService = inject(PersistenceService);
  private readonly recipeState = inject(RecipeStateService);
  private readonly toast = inject(ToastService);
  private readonly geminiService = inject(GeminiService);
  readonly modalService = inject(ModalService);
  private readonly feedbackService = inject(FeedbackService);

  /**
   * KAN-243: the tile `src`. `ai_image_url` is the canonical URL, so after a
   * regenerate the browser would re-serve the pre-regen bytes — for public
   * recipes the API sends `Cache-Control: public, max-age=86400`, so for up to
   * 24 h. Routing through the state service applies the display-only `_t`
   * marker for recipes regenerated this session.
   */
  imageSrc(r: { id: string; ai_image_url?: string | null }): string | null {
    return this.recipeState.imageDisplayUrl(r.id, r.ai_image_url);
  }

  /**
   * KAN-459: card-sized WebP variants (`?w=`, KAN-271) for an image served by
   * our own API. A card is at most ~400 CSS px wide, so the full-size original
   * (~700 KB) is wasted bytes. Private images are sent `no-store`, so every
   * kitchen visit downloaded every original again, and those downloads starved
   * the generator's status polls. `null` for any other URL (`data:`, external,
   * legacy imports): those have no variants and keep the plain `src`.
   */
  imageVariants(r: {
    id: string;
    ai_image_url?: string | null;
  }): { src: string; srcset: string } | null {
    const url = this.imageSrc(r);
    if (!url || !/^\/api\/recipes\/[^/?#]+\/image(\?[^#]*)?$/.test(url)) return null;
    const at = (w: number) => `${url}${url.includes('?') ? '&' : '?'}w=${w}`;
    return {
      src: at(600),
      srcset: KITCHEN_CARD_WIDTHS.map((w) => `${at(w)} ${w}w`).join(', '),
    };
  }

  /**
   * `imageVariants` per displayed card, keyed by recipe id. Computed so the
   * template does not re-run the regex and rebuild every srcset on each
   * change-detection pass; it recomputes only when the list or a regenerate
   * marker changes.
   */
  readonly cardImageVariants = computed(
    () => new Map(this.displayedKitchenRecipes().map((r) => [r.id, this.imageVariants(r)]))
  );

  /** KAN-459: the card shows a spinner while its image is being generated. */
  isImagePending(id: string): boolean {
    return this.recipeState.isImagePending(id);
  }

  private destroyed = false;

  constructor() {
    // Entering the recipe list ends the prior detail-page analytics view.
    // Keep the cached recipe for fast return navigation, but allow selecting
    // the same recipe again to count as a new view.
    this.recipeState.leaveRecipeView();
    this.authService.ensureGuestSession();

    // Mirror the awaited-after-destroy guard so applyRouteCookbook cannot
    // navigate the user away from a different page they moved to while
    // firstSyncSettled was still in flight.
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
    });

    // KAN-321: the selected cookbook lives in the URL (/kitchen/<id>), so
    // back/forward, reload and deep links all land on the same view.
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      void this.applyRouteCookbook(params.get('cookbookId'));
    });

    // KAN-459 / #3758: rejoin photos still being generated, once the rows
    // carrying their status have actually arrived.
    void this.rejoinPendingImages();
  }

  /**
   * KAN-459 / #3758 — join the image request for any recipe the server says is
   * still generating one.
   *
   * `RecipeStateService` tracks in-flight images only for requests THIS page
   * made, and a reload discards that, so a card whose photo was still being
   * generated fell back to the empty placeholder until another reload. The row
   * `status` (Backend #442) is the authoritative answer, and
   * `generateImage(id, false)` is a join rather than a second request: the
   * Backend recovers the existing owner-scoped request and returns 202.
   *
   * Narrow on purpose. `generating_image` only — a `ready` row with no image
   * would have a NEW photo queued for it, which is exactly the accidental-work
   * trap `rejoinPendingImage` guards against on the recipe page. And only rows
   * with no image at all, so a regenerate in flight elsewhere is left alone.
   */
  private async rejoinPendingImages(): Promise<void> {
    // The rows arrive from `loadFromApi`, which is usually still in flight
    // when this component is built, so reading saved recipes now would see an
    // empty cookbook. Awaiting the same settle gate `applyRouteCookbook` uses
    // covers both orders: a cold reload, and opening the Kitchen later (the
    // promise is already resolved by then).
    try {
      await this.authService.ready;
      await this.persistenceService.firstSyncSettled;
    } catch {
      // Judge by whatever state we have, as above.
    }
    if (this.destroyed) return;
    for (const recipe of this.authService.currentUser()?.savedRecipes ?? []) {
      if (recipe.status !== 'generating_image' || recipe.ai_image_url) continue;
      // Already tracked: this page started it, or a previous pass did.
      if (this.recipeState.isImagePending(recipe.id)) continue;
      const pending = this.geminiService.generateImage(recipe.id, false);
      this.recipeState.trackImageGeneration(recipe.id, pending);
      pending.then(
        (imageUrl) => {
          // The card reads `ai_image_url` off the saved copy, so the swap from
          // spinner to photo needs this write — nothing else performs it for a
          // generation this page did not start.
          if (imageUrl) this.authService.updateRecipeField(recipe.id, 'ai_image_url', imageUrl);
        },
        () => {
          // A failed or timed-out join is not worth a toast on a grid: the
          // refcount clears and the card falls back to the placeholder it
          // would have shown anyway.
        }
      );
    }
  }

  /**
   * Select the route's cookbook. An id that is not one of this user's (or
   * guest's) cookbooks falls back to /kitchen, replacing the dead entry.
   *
   * Not on first sight: the signed-in user's cookbooks are seeded from
   * localStorage and merged from the API afterwards, so a cookbook made on
   * another device is absent until the first sync settles. Bouncing before
   * then would throw away a legitimate deep link.
   */
  private async applyRouteCookbook(id: string | null) {
    this.activeCookbookId.set(id);
    if (!id) return;
    this.showRecycleBin.set(false);
    if (this.ownsCookbook(id)) return;
    try {
      await this.authService.ready;
      await this.persistenceService.firstSyncSettled;
    } catch {
      // Fall through and judge by whatever state we have.
    }
    // The user may have moved on while we waited — including off the Kitchen
    // entirely. Firing router.navigate in that case replaces the user's
    // current page with /kitchen.
    if (this.destroyed) return;
    if (this.activeCookbookId() !== id || this.ownsCookbook(id)) return;
    void this.router.navigate(['/kitchen'], { replaceUrl: true });
  }

  private ownsCookbook(id: string): boolean {
    return !!this.authService.currentUser()?.cookbooks.some((cb) => cb.id === id);
  }

  activeCookbookId = signal<string | null>(null);
  showRecycleBin = signal(false);
  private readonly deleteDialog = signal<RecipeDeleteDialog | null>(null);
  readonly recipeToDelete = computed(() => {
    const dialog = this.deleteDialog();
    return dialog && this.isCurrentDeleteDialog(dialog) ? dialog.recipe : null;
  });
  readonly showDeleteConfirmation = computed(() => this.recipeToDelete() !== null);
  deleteMode = computed<DeleteMode | null>(() => {
    const r = this.recipeToDelete();
    return r ? deleteModeFor(r) : null;
  });
  retiringText = computed(() => {
    const r = this.recipeToDelete();
    return r ? retiringConfirmationText(r) : '';
  });
  deleteConfirmationTyped = signal('');
  deleteInFlight = signal(false);
  /** Why the last delete attempt was refused; shown inside the dialog. */
  deleteError = signal<string | null>(null);
  private readonly feedbackCheck = signal<FeedbackCheck>({ kind: 'idle' });
  readonly deleteFeedbackToo = signal(false);
  readonly deleteFeedbackChecking = computed(() => this.feedbackCheck().kind === 'checking');
  readonly deleteFeedbackCheckFailed = computed(() => this.feedbackCheck().kind === 'error');
  readonly deleteFeedbackTarget = computed(() =>
    this.feedbackCheck().kind === 'entry' ? (this.recipeToDelete()?.sourceRecipeId ?? null) : null
  );
  private readonly jointDeleteIssue = signal<'sign-in' | 'feedback-changed' | 'unconfirmed' | null>(
    null
  );
  readonly deleteSignInRequired = computed(
    () => this.feedbackCheck().kind === 'signed-out' || this.jointDeleteIssue() === 'sign-in'
  );
  readonly deleteFeedbackChanged = computed(() => this.jointDeleteIssue() === 'feedback-changed');
  readonly deleteUnconfirmed = computed(() => this.jointDeleteIssue() === 'unconfirmed');
  readonly recheckingDeletedCopy = signal(false);
  canConfirmDelete = computed(() => {
    const r = this.recipeToDelete();
    if (
      !r ||
      this.deleteInFlight() ||
      this.recheckingDeletedCopy() ||
      this.deleteFeedbackChecking() ||
      this.deleteFeedbackChanged() ||
      this.deleteSignInRequired()
    ) {
      return false;
    }
    switch (this.deleteMode()) {
      case 'bin':
        return true;
      case 'retiring':
        return this.deleteConfirmationTyped().trim() === retiringConfirmationText(r);
      default:
        return false;
    }
  });
  showEmptyBinConfirmation = signal(false);

  recycleBinRecipes = computed(() => this.authService.currentUser()?.deletedRecipes || []);
  recycleBinCount = computed(() => this.recycleBinRecipes().length);

  activeCookbook = computed(() => {
    const id = this.activeCookbookId();
    if (!id) return null;
    return this.authService.currentUser()?.cookbooks.find((cb) => cb.id === id) || null;
  });

  /** KAN-295: the visible trail; a selected cookbook is its last crumb. */
  breadcrumbs = computed(() => kitchenTrail(this.activeCookbook()));

  /** KAN-298: what the list is narrowed to and ordered by; both stay client-side. */
  kitchenFilter = signal('');
  kitchenSort = signal<KitchenSort>('saved');
  readonly kitchenSortOptions = KITCHEN_SORT_OPTIONS;

  /** The open cookbook's recipes, or every saved recipe, before filter and sort. */
  cookbookRecipes = computed(() => {
    const user = this.authService.currentUser();
    if (!user) return [];
    const cookbook = this.activeCookbook();
    if (cookbook) {
      return user.savedRecipes.filter((r) => cookbook.recipeIds.includes(r.id));
    }
    return user.savedRecipes;
  });

  /**
   * KAN-298: `cookbookRecipes` narrowed by the filter text, then sorted. Every
   * word typed must appear in the recipe's name or one of its tags, in any
   * order and any case. `saved` keeps the order the recipes were saved in.
   */
  displayedKitchenRecipes = computed(() => {
    const words = this.kitchenFilter().toLowerCase().split(/\s+/).filter(Boolean);
    const matching = words.length
      ? this.cookbookRecipes().filter((r) => {
          const tags = Array.isArray(r.tags) ? r.tags : [];
          const haystack = [r.name, ...tags].join(' ').toLowerCase();
          return words.every((word) => haystack.includes(word));
        })
      : this.cookbookRecipes();
    const sort = this.kitchenSort();
    if (sort === 'name') {
      return [...matching].sort((a, b) =>
        String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' })
      );
    }
    if (sort === 'quickest') {
      return [...matching].sort((a, b) => totalMinutes(a) - totalMinutes(b));
    }
    return matching;
  });

  setKitchenSort(value: string) {
    if (KITCHEN_SORT_OPTIONS.some((option) => option.value === value)) {
      this.kitchenSort.set(value as KitchenSort);
    }
  }

  /**
   * KAN-321: selecting is navigating; the route handler applies it. The bin
   * closes here because "All Recipes" from the bin at /kitchen is a same-URL
   * navigation, which the router ignores.
   */
  selectCookbook(id: string | null) {
    this.showRecycleBin.set(false);
    void this.router.navigate(id ? ['/kitchen', id] : ['/kitchen']);
  }

  switchView(view: 'generator' | 'kitchen') {
    this.router.navigate([view === 'kitchen' ? '/kitchen' : '/generate']);
  }

  viewRecipe(r: Recipe) {
    // Stage the fast-path state now; RecipeDetailComponent records the view
    // only after the detail route actually activates.
    this.recipeState.stageRecipeForNavigation(r);
    // KAN-321: carry the cookbook so the recipe's trail and "Back to Kitchen"
    // return to it. The recipe page checks membership before trusting it.
    const cookbookId = this.activeCookbookId();
    this.router.navigate(
      ['/recipe', r.id],
      cookbookId ? { queryParams: { cookbook: cookbookId } } : undefined
    );
  }

  async deleteCookbook(id: string, event: Event) {
    event.stopPropagation();
    if (
      confirm('Are you sure you want to delete this cookbook? Recipes will remain in "All Saved".')
    ) {
      const wasOpen = this.activeCookbookId() === id;
      try {
        await this.persistenceService.deleteCookbook(id);
      } finally {
        // The cookbook leaves local state before the DELETE is sent, so even a
        // failed request leaves /kitchen/<id> pointing at nothing: replace it.
        // Mirror the applyRouteCookbook destroy guard — if the user moved off
        // Kitchen while the DELETE was in flight, firing navigate() replaces
        // their current page with /kitchen.
        if (!this.destroyed && wasOpen && this.activeCookbookId() === id) {
          void this.router.navigate(['/kitchen'], { replaceUrl: true });
        }
      }
    }
  }

  toggleRecycleBin() {
    this.showRecycleBin.update((v) => !v);
    // The bin is a view of /kitchen, not of a cookbook (KAN-321). Push, don't
    // replace: the /kitchen/<id> entry is still a live view (unlike after
    // deleteCookbook), so Back from the bin returns to that cookbook, and the
    // route handler closes the bin when it lands.
    if (this.activeCookbookId()) void this.router.navigate(['/kitchen']);
  }

  promptDeleteRecipe(recipe: Recipe, event: Event) {
    event.stopPropagation();
    // KAN-139: canonical recipes are server-locked (DELETE returns 400);
    // the template disables the button — this backstops it.
    if (recipe.is_canonical || this.deleteInFlight() || this.recheckingDeletedCopy()) return;
    this.openDeleteDialog(recipe);
  }

  private openDeleteDialog(recipe: Recipe) {
    const dialog: RecipeDeleteDialog = {
      recipe,
      accountId: this.authService.currentUser()?.id,
      generation: this.authService.sessionGeneration(),
    };
    this.deleteDialog.set(dialog);
    this.deleteConfirmationTyped.set('');
    const pending = this.persistenceService.hasPendingJointDelete(recipe.id);
    this.deleteError.set(
      pending
        ? 'The last deletion and feedback outcome is unconfirmed. Recheck the saved copy.'
        : null
    );
    this.feedbackCheck.set({ kind: 'idle' });
    this.deleteFeedbackToo.set(false);
    this.jointDeleteIssue.set(pending ? 'unconfirmed' : null);
    return this.checkFeedbackForDelete(dialog);
  }

  private isCurrentDeleteDialog(dialog: RecipeDeleteDialog) {
    return (
      !this.destroyed &&
      dialog === this.deleteDialog() &&
      dialog.accountId === this.authService.currentUser()?.id &&
      dialog.generation === this.authService.sessionGeneration()
    );
  }

  private async checkFeedbackForDelete(dialog: RecipeDeleteDialog) {
    const target = dialog.recipe.sourceRecipeId;
    if (!target || !isSignedIn(this.authService.currentUser())) return;
    this.feedbackCheck.set({ kind: 'checking' });
    const result = await this.feedbackService.load(target, DELETE_CHECK_TIMEOUT_MS);
    if (!this.isCurrentDeleteDialog(dialog)) return;
    if (result.kind === 'ok') {
      const entry = result.state.entry;
      this.feedbackCheck.set(
        result.state.role === 'cook' &&
          entry &&
          !entry.deleted_at &&
          Number.isSafeInteger(entry.id) &&
          entry.id > 0
          ? { kind: 'entry', id: entry.id }
          : { kind: 'idle' }
      );
    } else {
      this.feedbackCheck.set({ kind: result.kind === 'none' ? 'idle' : result.kind });
    }
  }

  recheckFeedbackForDelete() {
    const recipe = this.recipeToDelete();
    if (recipe && this.deleteFeedbackChanged()) return this.openDeleteDialog(recipe);
  }

  async recheckDeletedCopy() {
    const dialog = this.deleteDialog();
    if (!dialog || !this.isCurrentDeleteDialog(dialog) || !this.deleteUnconfirmed()) return;
    if (this.deleteInFlight() || this.recheckingDeletedCopy()) return;
    this.recheckingDeletedCopy.set(true);
    try {
      const result = await this.persistenceService.checkSavedCopy(dialog.recipe.id);
      if (!this.isCurrentDeleteDialog(dialog)) return;
      if (result === 'deleted') return this.finishDelete(dialog.recipe.id, true);
      if (result === 'sign-in') this.jointDeleteIssue.set('sign-in');
      this.deleteError.set(
        {
          available: 'The saved copy is available. The feedback outcome is still unconfirmed.',
          unavailable:
            'The saved copy is not available to this account. The feedback outcome is still unconfirmed.',
          'sign-in': 'Your session expired. Sign in with Google to recheck the saved copy.',
          error: 'Could not recheck the saved copy. The feedback outcome is still unconfirmed.',
        }[result]
      );
    } finally {
      this.recheckingDeletedCopy.set(false);
    }
  }

  async signInForDelete() {
    const dialog = this.deleteDialog();
    if (!dialog || !this.isCurrentDeleteDialog(dialog) || !this.deleteSignInRequired()) return;
    try {
      await this.authService.login();
    } catch {
      if (this.isCurrentDeleteDialog(dialog)) {
        this.deleteError.set('Could not start sign-in. Please try again.');
      }
    }
  }

  async confirmDeleteRecipe() {
    const dialog = this.deleteDialog();
    if (!dialog || !this.canConfirmDelete()) return;
    const r = dialog.recipe;
    this.deleteInFlight.set(true);
    this.deleteError.set(null);
    this.jointDeleteIssue.set(null);
    try {
      const feedback = this.feedbackCheck();
      if (feedback.kind === 'entry' && this.deleteFeedbackToo()) {
        const outcome = await this.persistenceService.deleteRecipeAndFeedback(r.id, feedback.id);
        if (!this.isCurrentDeleteDialog(dialog)) return;
        if (!outcome.ok) {
          const reason = outcome.reason;
          if (reason === 'copy-deleted') return this.finishDelete(r.id, true);
          if (reason === 'sign-in' || reason === 'feedback-changed' || reason === 'unconfirmed') {
            this.jointDeleteIssue.set(reason);
          }
          this.deleteError.set(
            {
              'sign-in':
                'Your session expired. Sign in with Google to delete the copy and feedback.',
              'not-copy': 'Only a saved copy can be deleted together with feedback.',
              'feedback-changed':
                'Your feedback changed. Recheck it before choosing what to delete.',
              unconfirmed:
                'The deletion outcome could not be confirmed. Recheck the saved copy or try again.',
              failed: 'Could not delete the copy and feedback together. Try again.',
            }[reason]
          );
          return;
        }
      } else {
        const outcome = await this.persistenceService.deleteRecipe(r.id);
        if (!this.isCurrentDeleteDialog(dialog)) return;
        if (!outcome.ok) {
          if ('signInRequired' in outcome) this.jointDeleteIssue.set('sign-in');
          this.deleteError.set(outcome.message);
          return;
        }
        if (outcome.feedbackUnconfirmed) return this.finishDelete(r.id, true);
      }
      this.finishDelete(r.id);
    } finally {
      this.deleteInFlight.set(false);
    }
  }

  private finishDelete(recipeId: string, feedbackUnconfirmed = false) {
    if (this.recipeState.currentRecipe()?.id === recipeId) this.recipeState.clearRecipe();
    this.closeDeleteDialog();
    if (feedbackUnconfirmed) {
      this.toast.show('The saved copy was deleted. The feedback outcome is still unconfirmed.');
    }
  }

  cancelDeleteRecipe() {
    // Once DELETE has reached the server, closing the dialog cannot cancel it.
    // Keep the operation visible until its outcome is known so Cancel never
    // promises something the client can no longer deliver.
    if (this.deleteInFlight() || this.recheckingDeletedCopy()) return;
    this.closeDeleteDialog();
  }

  private closeDeleteDialog() {
    this.deleteDialog.set(null);
    this.deleteConfirmationTyped.set('');
    this.deleteError.set(null);
    this.deleteFeedbackToo.set(false);
    this.feedbackCheck.set({ kind: 'idle' });
    this.jointDeleteIssue.set(null);
  }

  async restoreRecipe(recipeId: string) {
    const generation = this.authService.sessionGeneration();
    const accountId = this.authService.currentUser()?.id;
    const outcome = await this.persistenceService.restoreRecipe(recipeId);
    if (
      !outcome.ok &&
      !this.destroyed &&
      generation === this.authService.sessionGeneration() &&
      accountId === this.authService.currentUser()?.id
    ) {
      this.toast.show('Could not confirm the restore. Check your connection and try again.');
    }
  }

  async permanentlyDeleteRecipe(recipeId: string) {
    if (!(await this.persistenceService.permanentlyDeleteRecipe(recipeId))) {
      this.toast.show('A restore is not confirmed. Retry the restore before removing this recipe.');
    }
  }

  promptEmptyRecycleBin() {
    this.showEmptyBinConfirmation.set(true);
  }

  async confirmEmptyRecycleBin() {
    if (!(await this.persistenceService.emptyRecycleBin())) {
      this.toast.show('A restore is not confirmed. Retry the restore before emptying the bin.');
    }
    this.showEmptyBinConfirmation.set(false);
  }

  cancelEmptyRecycleBin() {
    this.showEmptyBinConfirmation.set(false);
  }

  exportRecipe() {
    // KAN-330: the file carries the recipes, not the server's decisions about
    // them (see exportableRecipe).
    const dataToExport = (this.authService.currentUser()?.savedRecipes || []).map(exportableRecipe);
    const blob = new Blob([JSON.stringify(dataToExport, null, 2)], {
      type: 'application/json',
    });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'my_vegan_cookbook.json';
    a.click();
    window.URL.revokeObjectURL(url);
  }
}
