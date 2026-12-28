/**
 * KAN-321 — routable cookbooks.
 *
 * The selected cookbook lives in the URL (/kitchen/<cookbookId>), so the
 * recipe page's cookbook crumb has somewhere in-app to point, and back/forward,
 * reload and deep links land on the same view. Vitest runs in node with no
 * DOM renderer, so the component is constructed in an injection context with
 * the router and route stubbed, the way recipe-detail.component.test.ts does.
 */
import '@angular/compiler';
import { Injector, runInInjectionContext, signal } from '@angular/core';
import { ActivatedRoute, Router, UrlSegment } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KitchenComponent } from './kitchen.component';
import { kitchenMatcher, routes } from '../../app.routes';
import { AuthService } from '../../services/auth.service';
import { GeminiService } from '../../services/gemini.service';
import { PersistenceService } from '../../services/persistence.service';
import { fenceResponse } from '../../services/recipe-write.test-helpers';
import { RecipeStateService } from '../../services/recipe-state.service';
import { ToastService } from '../../services/toast.service';
import { ModalService } from '../../services/modal.service';
import { DELETE_CHECK_TIMEOUT_MS, FeedbackService } from '../../services/feedback.service';
import type { Cookbook, User } from '../../auth.types';
import type { Recipe } from '../../recipe.types';

const asParamMap = (params: Record<string, string>) =>
  ({
    keys: Object.keys(params),
    has: (k: string) => k in params,
    get: (k: string) => params[k] ?? null,
    getAll: (k: string) => (k in params ? [params[k]] : []),
  }) as unknown as Map<string, string>;

const cookbook = (id: string, name: string, recipeIds: string[] = []): Cookbook => ({
  id,
  name,
  description: '',
  recipeIds,
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('KitchenComponent routable cookbooks (KAN-321)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const createKitchen = (
    opts: {
      cookbookId?: string;
      cookbooks?: Cookbook[];
      firstSyncSettled?: Promise<void>;
      imageDisplayUrl?: (id: string, url: string | null | undefined) => string | null;
      isImagePending?: (id: string) => boolean;
      /** KAN-459: rows the kitchen may rejoin a pending image for. */
      savedRecipes?: unknown[];
      generateImage?: (id: string, force: boolean) => Promise<string>;
      /** KAN-356: the feedback lookup the delete dialog makes. */
      feedbackLoad?: (target: string, timeoutMs?: number) => Promise<unknown>;
      useRecipePersistence?: boolean;
    } = {}
  ) => {
    const params = new BehaviorSubject(
      asParamMap(opts.cookbookId ? { cookbookId: opts.cookbookId } : {})
    );
    const navigate = vi.fn().mockResolvedValue(true);
    const user = signal<User | null>({
      id: 'guest-1',
      name: 'Guest Chef',
      isGuest: true,
      authProvider: 'guest',
      savedRecipes: (opts.savedRecipes ?? []) as User['savedRecipes'],
      cookbooks: opts.cookbooks ?? [cookbook('cb-1', 'Weeknights', ['r-1'])],
    });
    const sessionGeneration = signal(1);
    const auth = {
      currentUser: user,
      sessionGeneration,
      login: vi.fn().mockResolvedValue(undefined),
      deleteRecipe: vi.fn(),
      ensureGuestSession: vi.fn(),
      updateRecipeField: vi.fn(),
      ready: Promise.resolve(),
    };
    const stageRecipeForNavigation = vi.fn();
    const persistence = {
      firstSyncSettled: opts.firstSyncSettled ?? Promise.resolve(),
      deleteCookbook: vi.fn().mockResolvedValue(undefined),
      ...(opts.useRecipePersistence ? {} : { hasPendingJointDelete: () => false }),
    };
    const injector = Injector.create({
      providers: [
        { provide: ActivatedRoute, useValue: { paramMap: params.asObservable() } },
        { provide: Router, useValue: { navigate } },
        { provide: AuthService, useValue: auth },
        { provide: ToastService, useValue: { show: vi.fn() } },
        {
          provide: PersistenceService,
          useValue: opts.useRecipePersistence
            ? Object.assign(Object.create(PersistenceService.prototype), persistence, { auth })
            : persistence,
        },
        {
          provide: GeminiService,
          useValue: { generateImage: vi.fn(opts.generateImage ?? (async () => '')) },
        },
        {
          provide: RecipeStateService,
          useValue: {
            leaveRecipeView: vi.fn(),
            stageRecipeForNavigation,
            imageDisplayUrl: opts.imageDisplayUrl ?? (() => null),
            isImagePending: opts.isImagePending ?? (() => false),
            trackImageGeneration: vi.fn(),
            currentRecipe: () => null,
          },
        },
        { provide: ModalService, useValue: {} },
        {
          provide: FeedbackService,
          useValue: opts.feedbackLoad ? { load: vi.fn(opts.feedbackLoad), remove: vi.fn() } : {},
        },
      ],
    });
    const kitchen = runInInjectionContext(injector, () => new KitchenComponent());
    const emitCookbook = (id: string | null) =>
      params.next(asParamMap(id ? { cookbookId: id } : {}));
    return { kitchen, navigate, user, emitCookbook, stageRecipeForNavigation, injector, auth };
  };

  // KAN-459 / #3758: in-flight image tracking is per page, so a reload left a
  // card whose photo was still generating on the empty placeholder until
  // another reload. The row `status` (Backend #442) is the authoritative
  // answer, and generateImage(id, false) joins rather than re-queues.
  describe('rejoining a pending image after a reload (KAN-459 / #3758)', () => {
    const row = (over: Record<string, unknown>) => ({
      id: 'r-1',
      name: 'Vegan Cornbread',
      ingredients: {},
      instructions: ['bake'],
      ...over,
    });

    it('joins the image and writes the URL onto the saved copy when it lands', async () => {
      const { kitchen, injector } = createKitchen({
        savedRecipes: [row({ status: 'generating_image' })],
        generateImage: async () => '/api/recipes/r-1/image',
      });
      const recipeState = injector.get(RecipeStateService);
      const authService = injector.get(AuthService);
      await flush();

      expect(injector.get(GeminiService).generateImage).toHaveBeenCalledWith('r-1', false);
      expect(recipeState.trackImageGeneration).toHaveBeenCalledWith('r-1', expect.anything());
      // Nothing else performs this write for a generation the page did not
      // start, and the card reads ai_image_url off the saved copy.
      expect(authService.updateRecipeField).toHaveBeenCalledWith(
        'r-1',
        'ai_image_url',
        '/api/recipes/r-1/image'
      );
      expect(kitchen).toBeTruthy();
    });

    // The gate is load-bearing: queue_image_generation publishes a NEW job for
    // a ready row with no image, so this would generate a photo for every
    // image-less recipe on every visit to the Kitchen.
    it('does not touch a ready row that has no image', async () => {
      const { injector } = createKitchen({ savedRecipes: [row({ status: 'ready' })] });
      await flush();
      expect(injector.get(GeminiService).generateImage).not.toHaveBeenCalled();
    });

    it('does not touch a row that already has an image', async () => {
      const { injector } = createKitchen({
        savedRecipes: [row({ status: 'generating_image', ai_image_url: '/api/recipes/r-1/image' })],
      });
      await flush();
      expect(injector.get(GeminiService).generateImage).not.toHaveBeenCalled();
    });

    // An older Backend (before #442) sends no status at all, and the Kitchen
    // must then behave exactly as it does today.
    it('does not touch a row whose status the Backend did not send', async () => {
      const { injector } = createKitchen({ savedRecipes: [row({})] });
      await flush();
      expect(injector.get(GeminiService).generateImage).not.toHaveBeenCalled();
    });

    it('does not re-request an image this page is already tracking', async () => {
      const { injector } = createKitchen({
        savedRecipes: [row({ status: 'generating_image' })],
        isImagePending: () => true,
      });
      await flush();
      expect(injector.get(GeminiService).generateImage).not.toHaveBeenCalled();
    });
  });

  it('routes /kitchen and /kitchen/<id> through one config, so the view is reused', () => {
    const seg = (...paths: string[]) => paths.map((p) => new UrlSegment(p, {}));
    expect(kitchenMatcher(seg('kitchen'))?.posParams).toEqual({});
    expect(kitchenMatcher(seg('kitchen', 'cb-1'))?.posParams?.['cookbookId'].path).toBe('cb-1');
    expect(kitchenMatcher(seg('kitchen', 'cb-1', 'x'))).toBeNull();
    expect(kitchenMatcher(seg('recipe', 'r-1'))).toBeNull();
    const kitchenRoutes = routes.filter((r) => r.matcher === kitchenMatcher);
    expect(kitchenRoutes).toHaveLength(1);
    expect(routes.some((r) => r.path === 'kitchen' || r.path?.startsWith('kitchen/'))).toBe(false);
  });

  it('selects the cookbook from the route on load', () => {
    const { kitchen, navigate } = createKitchen({ cookbookId: 'cb-1' });
    expect(kitchen.activeCookbookId()).toBe('cb-1');
    expect(kitchen.activeCookbook()?.name).toBe('Weeknights');
    expect(kitchen.breadcrumbs()).toEqual([
      { name: 'My Kitchen', url: '/kitchen' },
      { name: 'Weeknights', url: '/kitchen/cb-1' },
    ]);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('follows a param change on the same instance (back/forward)', () => {
    const { kitchen, emitCookbook } = createKitchen({
      cookbooks: [cookbook('cb-1', 'Weeknights'), cookbook('cb-2', 'Desserts')],
    });
    expect(kitchen.activeCookbookId()).toBeNull();
    expect(kitchen.breadcrumbs()).toEqual([{ name: 'My Kitchen', url: '/kitchen' }]);

    emitCookbook('cb-2');
    expect(kitchen.activeCookbook()?.name).toBe('Desserts');
    emitCookbook(null);
    expect(kitchen.activeCookbookId()).toBeNull();
  });

  it('navigates when a cookbook or All Recipes is selected (click, enter and space alike)', () => {
    const { kitchen, navigate } = createKitchen();
    kitchen.selectCookbook('cb-1');
    expect(navigate).toHaveBeenLastCalledWith(['/kitchen', 'cb-1']);
    kitchen.selectCookbook(null);
    expect(navigate).toHaveBeenLastCalledWith(['/kitchen']);
  });

  it('keeps the keyboard handlers on the cookbook rows wired to selectCookbook', async () => {
    const { readFileSync } = await import('node:fs');
    const html = readFileSync(new URL('./kitchen.component.html', import.meta.url), 'utf8');
    expect(html).toContain('(keydown.enter)="selectCookbook(cb.id); $event.preventDefault()"');
    expect(html).toContain('(keydown.space)="selectCookbook(cb.id); $event.preventDefault()"');
  });

  it('falls back to /kitchen, replacing the entry, for an unknown cookbook id', async () => {
    const { navigate } = createKitchen({ cookbookId: 'nope' });
    await flush();
    expect(navigate).toHaveBeenCalledWith(['/kitchen'], { replaceUrl: true });
  });

  it('waits for the first API sync before calling a cookbook unknown', async () => {
    let settle: () => void = () => {};
    const firstSyncSettled = new Promise<void>((resolve) => (settle = resolve));
    const { kitchen, navigate, user } = createKitchen({
      cookbookId: 'cb-remote',
      cookbooks: [],
      firstSyncSettled,
    });
    await flush();
    expect(navigate).not.toHaveBeenCalled();

    // Made on another device: arrives with the API merge.
    user.update((u) => (u ? { ...u, cookbooks: [cookbook('cb-remote', 'Remote')] } : u));
    settle();
    await flush();
    expect(navigate).not.toHaveBeenCalled();
    expect(kitchen.activeCookbook()?.name).toBe('Remote');
  });

  it('does not bounce a route the user has already left', async () => {
    let settle: () => void = () => {};
    const firstSyncSettled = new Promise<void>((resolve) => (settle = resolve));
    const { navigate, emitCookbook } = createKitchen({ cookbookId: 'nope', firstSyncSettled });
    emitCookbook('cb-1');
    settle();
    await flush();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('does not navigate after the Kitchen is destroyed mid-wait', async () => {
    let settle: () => void = () => {};
    const firstSyncSettled = new Promise<void>((resolve) => (settle = resolve));
    const { navigate, injector } = createKitchen({ cookbookId: 'nope', firstSyncSettled });
    (injector as unknown as { destroy(): void }).destroy(); // the user left the Kitchen
    settle();
    await flush();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('carries the cookbook to the recipe page, and nothing from All Recipes', () => {
    const recipe = { id: 'r-1', name: 'Tofu Scramble' } as Recipe;
    const { kitchen, navigate, emitCookbook } = createKitchen({ cookbookId: 'cb-1' });
    kitchen.viewRecipe(recipe);
    expect(navigate).toHaveBeenLastCalledWith(['/recipe', 'r-1'], {
      queryParams: { cookbook: 'cb-1' },
    });

    emitCookbook(null);
    kitchen.viewRecipe(recipe);
    expect(navigate).toHaveBeenLastCalledWith(['/recipe', 'r-1'], undefined);
  });

  it('opens the Recycle Bin from a cookbook on /kitchen and keeps it open', () => {
    const { kitchen, navigate, emitCookbook } = createKitchen({ cookbookId: 'cb-1' });
    kitchen.toggleRecycleBin();
    expect(kitchen.showRecycleBin()).toBe(true);
    // A push, not a replace: /kitchen/cb-1 stays in history as a live view.
    expect(navigate).toHaveBeenLastCalledWith(['/kitchen']);
    emitCookbook(null); // the navigation lands
    expect(kitchen.showRecycleBin()).toBe(true);

    // Browser Back to /kitchen/cb-1 returns to the cookbook and closes the bin.
    emitCookbook('cb-1');
    expect(kitchen.activeCookbookId()).toBe('cb-1');
    expect(kitchen.showRecycleBin()).toBe(false);
    emitCookbook(null);
    kitchen.toggleRecycleBin();

    // "All Recipes" from the bin is a same-URL navigation: close it directly.
    kitchen.selectCookbook(null);
    expect(kitchen.showRecycleBin()).toBe(false);
  });

  it('replaces /kitchen/<id> even when the DELETE request fails', async () => {
    vi.stubGlobal('confirm', () => true);
    const { kitchen, navigate, injector } = createKitchen({ cookbookId: 'cb-1' });
    const persistence = injector.get(PersistenceService) as unknown as {
      deleteCookbook: ReturnType<typeof vi.fn>;
    };
    persistence.deleteCookbook.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(kitchen.deleteCookbook('cb-1', new Event('click'))).rejects.toThrow();
    expect(navigate).toHaveBeenCalledWith(['/kitchen'], { replaceUrl: true });
    vi.unstubAllGlobals();
  });

  it('replaces /kitchen/<id> when the open cookbook is deleted', async () => {
    vi.stubGlobal('confirm', () => true);
    const { kitchen, navigate } = createKitchen({ cookbookId: 'cb-1' });
    await kitchen.deleteCookbook('cb-1', new Event('click'));
    expect(navigate).toHaveBeenCalledWith(['/kitchen'], { replaceUrl: true });
    vi.unstubAllGlobals();
  });

  it('does not navigate after the Kitchen is destroyed mid-delete', async () => {
    vi.stubGlobal('confirm', () => true);
    let settle: () => void = () => {};
    const pending = new Promise<void>((resolve) => (settle = resolve));
    const { kitchen, navigate, injector } = createKitchen({ cookbookId: 'cb-1' });
    const persistence = injector.get(PersistenceService) as unknown as {
      deleteCookbook: ReturnType<typeof vi.fn>;
    };
    persistence.deleteCookbook.mockReturnValueOnce(pending);
    const inFlight = kitchen.deleteCookbook('cb-1', new Event('click'));
    (injector as unknown as { destroy(): void }).destroy(); // user left Kitchen
    settle();
    await inFlight;
    expect(navigate).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  describe('filter and sort (KAN-298)', () => {
    const recipe = (id: string, name: string, extra: Partial<Recipe> = {}): Recipe =>
      ({ id, name, prepTime: 10, cookTime: 10, tags: [], ...extra }) as Recipe;

    const saved = [
      recipe('r-1', 'Zucchini Fritters', { tags: ['Dinner'], prepTime: 15, cookTime: 30 }),
      recipe('r-2', 'apple crumble', { tags: ['dessert', 'baking'], prepTime: 5, cookTime: 5 }),
      recipe('r-3', 'Banana Bread', { tags: ['Dessert'], prepTime: 0, cookTime: 0 }),
      recipe('r-4', 'Chocolate Mousse', { tags: ['dessert'], prepTime: 20, cookTime: 0 }),
    ];

    const kitchenWith = (opts: { cookbookId?: string; cookbooks?: Cookbook[] } = {}) => {
      const made = createKitchen(opts);
      made.user.update((u) => ({ ...u!, savedRecipes: saved }));
      const shown = () => made.kitchen.displayedKitchenRecipes().map((r) => r.id);
      return { ...made, shown };
    };

    it('lists every recipe in saved order until a filter or sort is chosen', () => {
      const { shown } = kitchenWith();
      expect(shown()).toEqual(['r-1', 'r-2', 'r-3', 'r-4']);
    });

    it('filters by name or tag, ignoring case, with every word required', () => {
      const { kitchen, shown } = kitchenWith();

      kitchen.kitchenFilter.set('DESSERT');
      expect(shown()).toEqual(['r-2', 'r-3', 'r-4']);

      kitchen.kitchenFilter.set('  bread ');
      expect(shown()).toEqual(['r-3']);

      kitchen.kitchenFilter.set('dessert baking');
      expect(shown()).toEqual(['r-2']);

      kitchen.kitchenFilter.set('no such thing');
      expect(shown()).toEqual([]);

      kitchen.kitchenFilter.set('');
      expect(shown()).toEqual(['r-1', 'r-2', 'r-3', 'r-4']);
    });

    it('filters an imported recipe whose tags are not a list by its name', () => {
      const { kitchen, user, shown } = kitchenWith();
      const odd = { id: 'r-7', name: 'Odd Import', tags: { a: 1 } } as unknown as Recipe;
      user.update((u) => ({ ...u!, savedRecipes: [...saved, odd] }));
      kitchen.kitchenFilter.set('odd');
      expect(shown()).toEqual(['r-7']);
    });

    it('sorts by name without regard to case', () => {
      const { kitchen, shown } = kitchenWith();
      kitchen.setKitchenSort('name');
      expect(shown()).toEqual(['r-2', 'r-3', 'r-4', 'r-1']);
    });

    it('sorts an imported recipe whose name is a number without throwing', () => {
      const { kitchen, user, shown } = kitchenWith();
      const numeric = { id: 'r-8', name: 42, tags: [] } as unknown as Recipe;
      user.update((u) => ({ ...u!, savedRecipes: [...saved, numeric] }));
      kitchen.setKitchenSort('name');
      expect(shown()).toEqual(['r-8', 'r-2', 'r-3', 'r-4', 'r-1']);
    });

    it('sorts quickest first, with untimed recipes last', () => {
      const { kitchen, shown } = kitchenWith();
      kitchen.setKitchenSort('quickest');
      expect(shown()).toEqual(['r-2', 'r-4', 'r-1', 'r-3']);
    });

    it('ranks a recipe with only one of its two times by the time it has', () => {
      const { kitchen, user, shown } = kitchenWith();
      // Imported JSON may carry prepTime or cookTime alone.
      const cookOnly = { id: 'r-5', name: 'Toast', cookTime: 3, tags: [] } as unknown as Recipe;
      const prepOnly = { id: 'r-6', name: 'Salad', prepTime: 12, tags: [] } as unknown as Recipe;
      user.update((u) => ({ ...u!, savedRecipes: [...saved, cookOnly, prepOnly] }));
      kitchen.setKitchenSort('quickest');
      expect(shown()).toEqual(['r-5', 'r-2', 'r-6', 'r-4', 'r-1', 'r-3']);
    });

    it('ignores a sort it does not offer', () => {
      const { kitchen, shown } = kitchenWith();
      kitchen.setKitchenSort('name');
      kitchen.setKitchenSort('sideways');
      expect(kitchen.kitchenSort()).toBe('name');
      expect(shown()).toEqual(['r-2', 'r-3', 'r-4', 'r-1']);
    });

    it('filters and sorts inside the open cookbook only', () => {
      const { kitchen, shown } = kitchenWith({
        cookbookId: 'cb-1',
        cookbooks: [cookbook('cb-1', 'Sweets', ['r-4', 'r-2', 'r-1'])],
      });
      expect(shown()).toEqual(['r-1', 'r-2', 'r-4']);

      kitchen.kitchenFilter.set('dessert');
      kitchen.setKitchenSort('name');
      expect(shown()).toEqual(['r-2', 'r-4']);
      expect(kitchen.cookbookRecipes().map((r) => r.id)).toEqual(['r-1', 'r-2', 'r-4']);
    });

    it('never reorders the saved list itself', () => {
      const { kitchen, user } = kitchenWith();
      kitchen.setKitchenSort('name');
      kitchen.displayedKitchenRecipes();
      expect(user()!.savedRecipes.map((r) => r.id)).toEqual(['r-1', 'r-2', 'r-3', 'r-4']);
    });

    it('offers the controls only when there is something to filter', async () => {
      const { readFile } = await import('node:fs/promises');
      const html = await readFile(new URL('./kitchen.component.html', import.meta.url), 'utf8');
      expect(html).toContain('(input)="kitchenFilter.set($any($event.target).value)"');
      expect(html).toContain('(change)="setKitchenSort($any($event.target).value)"');
      expect(html).toContain(
        '@if (cookbookRecipes().length > 0 && displayedKitchenRecipes().length === 0)'
      );
    });
  });
  // KAN-459: cards load a card-sized WebP, not the ~700 KB original, which
  // private images re-download on every visit (`no-store`).
  it('serves card-sized variants for API images only', () => {
    const { kitchen } = createKitchen({ imageDisplayUrl: (_id, url) => url ?? null });
    expect(kitchen.imageVariants({ id: 'r-1', ai_image_url: '/api/recipes/r-1/image' })).toEqual({
      src: '/api/recipes/r-1/image?w=600',
      srcset:
        '/api/recipes/r-1/image?w=400 400w, /api/recipes/r-1/image?w=600 600w, /api/recipes/r-1/image?w=800 800w',
    });
    expect(
      kitchen.imageVariants({ id: 'r-1', ai_image_url: '/api/recipes/r-1/image?_t=5' })?.src
    ).toBe('/api/recipes/r-1/image?_t=5&w=600');
    expect(
      kitchen.imageVariants({ id: 'r-1', ai_image_url: 'data:image/png;base64,AA' })
    ).toBeNull();
    expect(kitchen.imageVariants({ id: 'r-1', ai_image_url: 'https://cdn.test/a.jpg' })).toBeNull();
    expect(kitchen.imageVariants({ id: 'r-1', ai_image_url: null })).toBeNull();
    // Only the owned image route: other same-origin paths keep the plain src.
    for (const other of [
      '/static/img/r-1.jpg',
      '/api/recipes/r-1/image/extra',
      '/api/recipes/r-1/notes',
      '/api/recipes//image',
      'api/recipes/r-1/image',
      '//evil.test/api/recipes/r-1/image',
    ]) {
      expect(kitchen.imageVariants({ id: 'r-1', ai_image_url: other })).toBeNull();
    }
  });

  it('computes card variants once per list, keyed by recipe id', () => {
    const { kitchen, user } = createKitchen({ imageDisplayUrl: (_id, url) => url ?? null });
    const saved = [
      { id: 'r-1', name: 'A', ai_image_url: '/api/recipes/r-1/image' },
      { id: 'r-2', name: 'B', ai_image_url: null },
    ] as unknown as Recipe[];
    user.update((u) => (u ? { ...u, savedRecipes: saved } : u));
    const first = kitchen.cardImageVariants();
    expect(first.get('r-1')?.src).toBe('/api/recipes/r-1/image?w=600');
    expect(first.get('r-2')).toBeNull();
    // Unchanged inputs: the same Map, not a rebuild.
    expect(kitchen.cardImageVariants()).toBe(first);
  });

  it('reports a card image as pending from the shared tracker', () => {
    const { kitchen } = createKitchen({ isImagePending: (id) => id === 'r-2' });
    expect(kitchen.isImagePending('r-2')).toBe(true);
    expect(kitchen.isImagePending('r-1')).toBe(false);
  });

  // KAN-356: confirming before the feedback lookup settles skipped the
  // keep-or-delete choice and left the feedback public.
  describe('delete dialog feedback check (KAN-356)', () => {
    const copy = { id: 'r-1', name: 'Saved Noodles', sourceRecipeId: 'pub-1' } as unknown as Recipe;
    const fence = '/api/recipes/r-1/write-fence';
    const prepare = () => vi.fn().mockResolvedValueOnce(fenceResponse(copy));
    const signIn = (user: ReturnType<typeof createKitchen>['user']) =>
      user.update((u) => (u ? { ...u, isGuest: false, authProvider: 'google' } : u));

    const feedback = (id: number) => ({
      kind: 'ok',
      state: { role: 'cook', entry: { id, deleted_at: null } },
    });

    async function openCopyDialog(
      feedbackLoad: (target: string, timeoutMs?: number) => Promise<unknown> = async () =>
        feedback(17)
    ) {
      const fixture = createKitchen({ feedbackLoad, useRecipePersistence: true });
      signIn(fixture.user);
      fixture.kitchen.promptDeleteRecipe(copy, new Event('click'));
      await flush();
      return fixture;
    }

    it('requires Google sign-in before deleting after a lookup 401 without clearing the account', async () => {
      const { kitchen, user, auth } = await openCopyDialog(async () => ({ kind: 'signed-out' }));
      const before = user();
      expect(kitchen.deleteSignInRequired()).toBe(true);
      expect(kitchen.deleteFeedbackTarget()).toBeNull();
      expect(kitchen.deleteFeedbackCheckFailed()).toBe(false);
      expect(kitchen.canConfirmDelete()).toBe(false);
      await kitchen.signInForDelete();
      expect(auth.login).toHaveBeenCalledOnce();
      expect(user()).toBe(before);
    });

    it('ignores an old 401 after closing and reopening the same copy dialog', async () => {
      let finish!: (result: unknown) => void;
      const load = vi
        .fn()
        .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
        .mockResolvedValueOnce(feedback(17));
      const { kitchen, user } = createKitchen({ feedbackLoad: load });
      signIn(user);
      kitchen.promptDeleteRecipe(copy, new Event('click'));
      kitchen.cancelDeleteRecipe();
      kitchen.promptDeleteRecipe(copy, new Event('click'));
      await flush();
      finish({ kind: 'signed-out' });
      await flush();

      expect(kitchen.deleteSignInRequired()).toBe(false);
      expect(kitchen.deleteFeedbackTarget()).toBe('pub-1');
    });

    it('does not give a reopened copy dialog a different copy’s feedback result', async () => {
      let finish!: (result: unknown) => void;
      const load = vi
        .fn()
        .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
        .mockResolvedValueOnce({ kind: 'none' });
      const { kitchen, user } = createKitchen({ feedbackLoad: load });
      signIn(user);
      kitchen.promptDeleteRecipe(copy, new Event('click'));
      kitchen.promptDeleteRecipe(
        { ...copy, id: 'r-2', sourceRecipeId: 'pub-2' },
        new Event('click')
      );
      finish(feedback(17));
      await flush();

      expect(kitchen.deleteFeedbackTarget()).toBeNull();
      expect(kitchen.deleteFeedbackChecking()).toBe(false);
      expect(kitchen.canConfirmDelete()).toBe(true);
    });

    it.each(['account switch', 'same-account renewal'])(
      'discards the old Kitchen dialog’s result after %s',
      async (change) => {
        let finish!: (result: unknown) => void;
        const { kitchen, user, auth } = createKitchen({
          feedbackLoad: () => new Promise((resolve) => (finish = resolve)),
        });
        signIn(user);
        kitchen.promptDeleteRecipe(copy, new Event('click'));
        if (change === 'account switch') user.update((u) => ({ ...u!, id: 'user-2' }));
        else auth.sessionGeneration.update((n) => n + 1);
        const latest = user();
        finish(feedback(17));
        await flush();

        expect(kitchen.deleteFeedbackTarget()).toBeNull();
        expect(kitchen.canConfirmDelete()).toBe(false);
        expect(user()).toBe(latest);
      }
    );

    it('accepts feedback from the same account through a library-only update', async () => {
      let finish!: (result: unknown) => void;
      const { kitchen, user } = createKitchen({
        feedbackLoad: () => new Promise((resolve) => (finish = resolve)),
      });
      signIn(user);
      kitchen.promptDeleteRecipe(copy, new Event('click'));
      user.update((u) => ({ ...u!, savedRecipes: [copy] }));
      finish(feedback(17));
      await flush();
      expect(kitchen.deleteFeedbackTarget()).toBe('pub-1');
    });

    it('uses a plain recipe DELETE when Keep is left selected', async () => {
      const fetch = prepare().mockResolvedValue(Response.json({}));
      vi.stubGlobal('fetch', fetch);
      const { kitchen, auth, injector } = await openCopyDialog();
      await kitchen.confirmDeleteRecipe();

      expect(fetch.mock.calls.map(([url]) => url)).toEqual([fence, '/api/recipes/r-1/write']);
      expect(fetch).toHaveBeenLastCalledWith(
        '/api/recipes/r-1/write',
        expect.objectContaining({ method: 'DELETE', credentials: 'include' })
      );
      expect(injector.get(FeedbackService).remove).not.toHaveBeenCalled();
      expect(auth.deleteRecipe).toHaveBeenCalledWith('r-1');
    });

    it.each([401, 404])(
      'does not claim a signed-in Keep deletion succeeded on HTTP %s',
      async (status) => {
        vi.stubGlobal('fetch', prepare().mockResolvedValue(Response.json({}, { status })));
        const { kitchen, auth, injector } = await openCopyDialog();
        await kitchen.confirmDeleteRecipe();

        expect(auth.deleteRecipe).not.toHaveBeenCalled();
        expect(injector.get(FeedbackService).remove).not.toHaveBeenCalled();
        expect(kitchen.showDeleteConfirmation()).toBe(true);
        expect(kitchen.deleteSignInRequired()).toBe(status === 401);
        expect(kitchen.deleteError()).toMatch(
          status === 401 ? /session expired/i : /could not confirm/i
        );
      }
    );

    it.each(['switched account', 'renewed session'] as const)(
      'does not apply a late Keep deletion locally after a %s',
      async (change) => {
        let finish!: (response: Response) => void;
        vi.stubGlobal(
          'fetch',
          prepare().mockImplementation(() => new Promise((resolve) => (finish = resolve)))
        );
        const { kitchen, auth, user } = await openCopyDialog();
        const deleting = kitchen.confirmDeleteRecipe();
        await flush();
        if (change === 'switched account') user.update((u) => ({ ...u!, id: 'user-2' }));
        else auth.sessionGeneration.update((n) => n + 1);
        finish(Response.json({}));
        await deleting;

        expect(auth.deleteRecipe).not.toHaveBeenCalled();
      }
    );

    it.each([
      { kind: 'none' },
      { kind: 'ok', state: { role: 'cook', entry: null } },
      { kind: 'ok', state: { role: 'author', entry: { id: 17 } } },
      { kind: 'ok', state: { role: 'cook', entry: { id: '17' } } },
      { kind: 'ok', state: { role: 'cook', entry: { id: 17, deleted_at: '2026-12-14' } } },
    ])('never opts in without a confirmed active numeric cook entry: %j', async (result) => {
      const fetch = prepare().mockResolvedValue(Response.json({}));
      vi.stubGlobal('fetch', fetch);
      const { kitchen } = await openCopyDialog(async () => result);
      expect(kitchen.deleteFeedbackTarget()).toBeNull();
      kitchen.deleteFeedbackToo.set(true);
      await kitchen.confirmDeleteRecipe();
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([fence, '/api/recipes/r-1/write']);
      expect(fetch).toHaveBeenLastCalledWith(
        '/api/recipes/r-1/write',
        expect.objectContaining({ method: 'DELETE' })
      );
    });

    it('opts in with one authenticated recipe DELETE fenced by the observed entry', async () => {
      const fetch = prepare().mockResolvedValue(Response.json({}));
      vi.stubGlobal('fetch', fetch);
      const { kitchen, auth, injector } = await openCopyDialog();
      kitchen.deleteFeedbackToo.set(true);
      await kitchen.confirmDeleteRecipe();

      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        fence,
        '/api/recipes/r-1/write?delete_feedback=true&expected_feedback_id=17',
      ]);
      expect(fetch).toHaveBeenLastCalledWith(
        '/api/recipes/r-1/write?delete_feedback=true&expected_feedback_id=17',
        expect.objectContaining({ method: 'DELETE', credentials: 'include' })
      );
      expect(injector.get(FeedbackService).remove).not.toHaveBeenCalled();
      expect(auth.deleteRecipe).toHaveBeenCalledExactlyOnceWith('r-1');
      expect(kitchen.showDeleteConfirmation()).toBe(false);
    });

    it('does not update the new account when a joint deletion finishes after a switch', async () => {
      let finish!: (response: Response) => void;
      vi.stubGlobal(
        'fetch',
        prepare().mockImplementation(() => new Promise((resolve) => (finish = resolve)))
      );
      const { kitchen, auth, user } = await openCopyDialog();
      kitchen.deleteFeedbackToo.set(true);
      const deleting = kitchen.confirmDeleteRecipe();
      await flush();
      user.update((u) => ({ ...u!, id: 'user-2' }));
      finish(Response.json({}));
      await deleting;

      expect(auth.deleteRecipe).not.toHaveBeenCalled();
    });

    it.each([
      ['network', /could not be confirmed/i],
      [404, /could not be confirmed/i],
      [502, /could not be confirmed/i],
      [401, /session expired/i],
      [400, /saved copy/i],
      [500, /could not.*delet/i],
    ] as const)(
      'keeps the selected joint deletion and shows the right error on %s',
      async (status, message) => {
        const fetch = prepare();
        if (status === 'network') fetch.mockRejectedValue(new TypeError('Network unreachable'));
        else fetch.mockResolvedValue(Response.json({}, { status }));
        vi.stubGlobal('fetch', fetch);
        const { kitchen, auth, injector } = await openCopyDialog();
        kitchen.deleteFeedbackToo.set(true);
        await kitchen.confirmDeleteRecipe();

        expect(kitchen.deleteError()).toMatch(message);
        expect(kitchen.deleteError()).not.toMatch(/nothing was deleted|still in your cookbook/i);
        expect(kitchen.deleteFeedbackToo()).toBe(true);
        expect(kitchen.showDeleteConfirmation()).toBe(true);
        expect(kitchen.deleteSignInRequired()).toBe(status === 401);
        expect(auth.deleteRecipe).not.toHaveBeenCalled();
        expect(injector.get(FeedbackService).remove).not.toHaveBeenCalled();
        expect(fetch.mock.calls.map(([url]) => url)).toEqual([
          fence,
          '/api/recipes/r-1/write?delete_feedback=true&expected_feedback_id=17',
        ]);
      }
    );

    it('can recheck a missing copy without inferring the feedback outcome or dropping the opt-in', async () => {
      const fetch = prepare()
        .mockResolvedValueOnce(Response.json({}, { status: 404 }))
        .mockResolvedValueOnce(fenceResponse(null));
      vi.stubGlobal('fetch', fetch);
      const { kitchen, auth } = await openCopyDialog();
      kitchen.deleteFeedbackToo.set(true);
      await kitchen.confirmDeleteRecipe();
      await kitchen.recheckDeletedCopy();

      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        fence,
        '/api/recipes/r-1/write?delete_feedback=true&expected_feedback_id=17',
        fence,
      ]);
      expect(kitchen.deleteError()).toMatch(/not available.*feedback.*unconfirmed/i);
      expect(kitchen.deleteFeedbackToo()).toBe(true);
      expect(auth.deleteRecipe).not.toHaveBeenCalled();
    });

    it.each(['recheck', 'retry'])(
      'reconciles a tombstone on joint %s without claiming feedback was removed',
      async (action) => {
        const fetch = prepare()
          .mockRejectedValueOnce(new TypeError('reply lost'))
          .mockResolvedValueOnce(fenceResponse(null, true));
        vi.stubGlobal('fetch', fetch);
        const { kitchen, auth, injector } = await openCopyDialog();
        kitchen.deleteFeedbackToo.set(true);
        await kitchen.confirmDeleteRecipe();
        expect(auth.deleteRecipe).not.toHaveBeenCalled();
        if (action === 'recheck') await kitchen.recheckDeletedCopy();
        else await kitchen.confirmDeleteRecipe();
        expect(auth.deleteRecipe).toHaveBeenCalledExactlyOnceWith(copy.id);
        expect(kitchen.showDeleteConfirmation()).toBe(false);
        expect(injector.get(ToastService).show).toHaveBeenCalledWith(
          expect.stringMatching(/copy.*deleted.*feedback.*unconfirmed/i)
        );
        expect(fetch.mock.calls.map(([url]) => url)).toEqual([
          fence,
          '/api/recipes/r-1/write?delete_feedback=true&expected_feedback_id=17',
          fence,
        ]);
      }
    );

    it('retries an ambiguous deletion with the same opt-in and expected entry', async () => {
      const fetch = prepare()
        .mockRejectedValueOnce(new TypeError('Reply lost'))
        .mockResolvedValueOnce(fenceResponse(copy))
        .mockResolvedValue(Response.json({}, { status: 404 }));
      vi.stubGlobal('fetch', fetch);
      const { kitchen } = await openCopyDialog();
      kitchen.deleteFeedbackToo.set(true);
      await kitchen.confirmDeleteRecipe();
      await kitchen.confirmDeleteRecipe();
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        fence,
        '/api/recipes/r-1/write?delete_feedback=true&expected_feedback_id=17',
        fence,
        '/api/recipes/r-1/write?delete_feedback=true&expected_feedback_id=17',
      ]);
      expect(kitchen.deleteError()).toMatch(/could not be confirmed/i);
    });

    it('warns about the prior joint attempt when Keep encounters a tombstone', async () => {
      const fetch = prepare()
        .mockRejectedValueOnce(new TypeError('reply lost'))
        .mockResolvedValueOnce(fenceResponse(null, true));
      vi.stubGlobal('fetch', fetch);
      const { kitchen, auth, injector } = await openCopyDialog();
      kitchen.deleteFeedbackToo.set(true);
      await kitchen.confirmDeleteRecipe();
      kitchen.deleteFeedbackToo.set(false);
      await kitchen.confirmDeleteRecipe();
      expect(auth.deleteRecipe).toHaveBeenCalledExactlyOnceWith(copy.id);
      expect(injector.get(ToastService).show).toHaveBeenCalledWith(
        expect.stringMatching(/copy.*deleted.*feedback.*unconfirmed/i)
      );
      expect(fetch).toHaveBeenCalledTimes(3);
    });

    it('requires a fresh choice after the server detects changed feedback', async () => {
      const fetch = prepare()
        .mockResolvedValueOnce(Response.json({ code: 'feedback_changed' }, { status: 409 }))
        .mockResolvedValueOnce(fenceResponse(copy))
        .mockResolvedValueOnce(Response.json({}));
      vi.stubGlobal('fetch', fetch);
      const lookup = vi
        .fn()
        .mockResolvedValueOnce(feedback(17))
        .mockResolvedValueOnce(feedback(18));
      const { kitchen } = await openCopyDialog(lookup);
      kitchen.deleteFeedbackToo.set(true);
      await kitchen.confirmDeleteRecipe();

      expect(kitchen.deleteError()).toMatch(/feedback changed/i);
      expect(kitchen.canConfirmDelete()).toBe(false);
      await kitchen.recheckFeedbackForDelete();
      expect(kitchen.deleteFeedbackToo()).toBe(false);
      expect(kitchen.canConfirmDelete()).toBe(true);
      kitchen.deleteFeedbackToo.set(true);
      await kitchen.confirmDeleteRecipe();
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        fence,
        '/api/recipes/r-1/write?delete_feedback=true&expected_feedback_id=17',
        fence,
        '/api/recipes/r-1/write?delete_feedback=true&expected_feedback_id=18',
      ]);
    });

    it('keeps Delete disabled until the lookup settles, then offers the choice', async () => {
      let settle!: (v: unknown) => void;
      const { kitchen, user } = createKitchen({
        feedbackLoad: () => new Promise((r) => (settle = r)),
      });
      signIn(user);
      kitchen.promptDeleteRecipe(copy, new Event('click'));
      expect(kitchen.deleteFeedbackChecking()).toBe(true);
      expect(kitchen.canConfirmDelete()).toBe(false);

      settle({ kind: 'ok', state: { role: 'cook', entry: { id: 1 } } });
      await flush();
      expect(kitchen.deleteFeedbackChecking()).toBe(false);
      expect(kitchen.deleteFeedbackTarget()).toBe('pub-1');
      expect(kitchen.canConfirmDelete()).toBe(true);
    });

    it('says so when the lookup fails, and still lets the copy go', async () => {
      const { kitchen, user } = createKitchen({
        feedbackLoad: async () => ({ kind: 'error' }),
      });
      signIn(user);
      kitchen.promptDeleteRecipe(copy, new Event('click'));
      await flush();
      expect(kitchen.deleteFeedbackCheckFailed()).toBe(true);
      expect(kitchen.deleteFeedbackTarget()).toBeNull();
      expect(kitchen.canConfirmDelete()).toBe(true);
    });

    it('gives up on the lookup sooner than a page load, so Delete is not held long', async () => {
      let timeout: number | undefined;
      const { kitchen, user } = createKitchen({
        feedbackLoad: async (_target, timeoutMs) => {
          timeout = timeoutMs;
          return { kind: 'none' };
        },
      });
      signIn(user);
      kitchen.promptDeleteRecipe(copy, new Event('click'));
      await flush();
      expect(timeout).toBe(DELETE_CHECK_TIMEOUT_MS);
      expect(DELETE_CHECK_TIMEOUT_MS).toBeLessThanOrEqual(3_000);
    });

    it('does not wait at all for a recipe that is not a saved copy', () => {
      const load = vi.fn();
      const { kitchen, user } = createKitchen({ feedbackLoad: load });
      signIn(user);
      const own = { id: 'r-2', name: 'My Noodles' } as unknown as Recipe;
      kitchen.promptDeleteRecipe(own, new Event('click'));
      expect(load).not.toHaveBeenCalled();
      expect(kitchen.deleteFeedbackChecking()).toBe(false);
      expect(kitchen.canConfirmDelete()).toBe(true);
    });
  });
});

describe('Kitchen recipe grids on phones (KAN-297)', () => {
  it('start at two cards per row, with no single-column base', async () => {
    const { readFileSync } = await import('node:fs');
    const html = readFileSync(new URL('./kitchen.component.html', import.meta.url), 'utf8');
    const cardGrids = [...html.matchAll(/class="(grid [^"]*lg:grid-cols-3[^"]*)"/g)];
    expect(cardGrids).toHaveLength(2);
    for (const [, classes] of cardGrids) {
      // Whole tokens: `sm:grid-cols-2` alone would leave phones on one column.
      const tokens = classes.split(/\s+/);
      expect(tokens).toContain('grid-cols-2');
      expect(tokens).not.toContain('grid-cols-1');
    }
  });
});
