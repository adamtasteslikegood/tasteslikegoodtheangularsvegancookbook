import '@angular/compiler';
import {
  Injector,
  runInInjectionContext,
  signal,
  ɵChangeDetectionScheduler,
  ɵEffectScheduler,
} from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { AuthService } from '../../services/auth.service';
import { GeminiService } from '../../services/gemini.service';
import { ModalService } from '../../services/modal.service';
import { PersistenceService } from '../../services/persistence.service';
import { fenceResponse } from '../../services/recipe-write.test-helpers';
import { RecipeStateService } from '../../services/recipe-state.service';
import { ToastService } from '../../services/toast.service';
import type { Recipe } from '../../recipe.types';
import { RecipeViewBase } from './recipe-view.base';

const recipe = (overrides: Partial<Recipe> = {}) =>
  ({
    id: 'recipe-1',
    name: 'Vegan Cornbread',
    origin: 'generated',
    is_public: false,
    ...overrides,
  }) as Recipe;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup(initial = recipe()) {
  const currentUser = signal({ id: 'owner', isGuest: false, savedRecipes: [initial] });
  const sessionGeneration = signal(0);
  const saveRecipe = vi.fn();
  const show = vi.fn();
  const saveRecipeDetailed = vi.fn().mockResolvedValue({ ok: true });
  const effects = new Set<{ run: () => void }>();
  const enqueue = (effect: { run: () => void }) => effects.add(effect);
  const flushEffects = () => {
    const queued = [...effects];
    effects.clear();
    queued.forEach((effect) => effect.run());
  };
  const persistence = Object.assign(Object.create(PersistenceService.prototype), {
    auth: { currentUser, sessionGeneration, saveRecipe },
    saveRecipeDetailed,
    publishStateSync: signal('synced'),
  });
  const injector = Injector.create({
    providers: [
      {
        provide: AuthService,
        useValue: { currentUser, sessionGeneration, authLoading: signal(false), saveRecipe },
      },
      { provide: PersistenceService, useValue: persistence },
      { provide: GeminiService, useValue: {} },
      { provide: RecipeStateService, useClass: RecipeStateService },
      { provide: ToastService, useValue: { show } },
      { provide: ModalService, useValue: {} },
      { provide: ɵChangeDetectionScheduler, useValue: { notify: () => {}, runningTick: false } },
      {
        provide: ɵEffectScheduler,
        useValue: { add: enqueue, schedule: enqueue, remove: effects.delete.bind(effects) },
      },
    ],
  });
  const createView = () =>
    runInInjectionContext(injector, () => new (class extends RecipeViewBase {})());
  const host = createView();
  host.recipe.set(initial);
  return {
    host,
    createView,
    flushEffects,
    currentUser,
    sessionGeneration,
    saveRecipe,
    show,
    saveRecipeDetailed,
    persistence,
  };
}

const row = (data: Recipe, fields: Record<string, unknown> = {}) =>
  Response.json({
    id: data.id,
    data,
    is_public: data.is_public,
    slug: data.slug ?? null,
    origin: data.origin ?? null,
    is_canonical: false,
    ...fields,
  });

afterEach(() => vi.unstubAllGlobals());

describe('publish toggle synchronization', () => {
  it('does not replay a failed publish through an overlapping notes edit', async () => {
    const { host, persistence, currentUser, sessionGeneration, saveRecipe } = setup();
    const reply = deferred<Response>();
    const requests = vi
      .fn()
      .mockReturnValueOnce(reply.promise)
      .mockResolvedValueOnce(Response.json({ is_public: false, slug: null }));
    saveRecipe.mockImplementation((r: Recipe) =>
      currentUser.update((user) => ({ ...user, savedRecipes: [r] }))
    );
    delete persistence.saveRecipeDetailed;
    Object.assign(persistence, {
      auth: { currentUser, sessionGeneration, saveRecipe },
      recipeSaves: new Map(),
      _fetch: (path: string, init: RequestInit) =>
        path.endsWith('/write-fence') ? fenceResponse(recipe()) : requests(path, init),
    });
    const publish = host.togglePublic(host.recipe()!);
    expect(host.recipe()?.is_public).toBe(true);
    host.editedNotes.set('new notes');
    const notes = host.saveNotes();
    await vi.waitFor(() => expect(requests).toHaveBeenCalledOnce());
    expect(requests).toHaveBeenCalledTimes(1);
    reply.resolve(new Response(null, { status: 500 }));
    await Promise.all([notes, publish]);
    expect(requests).toHaveBeenCalledTimes(2);
    expect(JSON.parse(requests.mock.calls[0][1].body).is_public).toBe(true);
    expect(JSON.parse(requests.mock.calls[1][1].body)).not.toHaveProperty('is_public');
    expect(host.recipe()).toMatchObject({ is_public: false, personalNotes: 'new notes' });
    expect(currentUser().savedRecipes[0]).toMatchObject({
      is_public: false,
      personalNotes: 'new notes',
    });
  });
  it('reports uncertainty rather than success on a timed out unpublish', async () => {
    const { host, show, saveRecipeDetailed } = setup(recipe({ is_public: true, slug: 'bread' }));
    saveRecipeDetailed.mockResolvedValueOnce({ ok: false, refusal: 'sync', unconfirmed: true });
    await host.togglePublic(host.recipe()!, true);
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith(expect.stringContaining('unknown'));
    expect(host.recipe()?.is_public).toBe(true);
    expect(host.publishing()).toBe(false);
  });
  it.each(['cancel', 'confirm'])(
    'rechecks focus before using a pending result: %s',
    async (action) => {
      const initial = recipe({ is_public: true, slug: 'public-page' });
      const { host, saveRecipe, saveRecipeDetailed } = setup(initial);
      const check = deferred<Response>();
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(row(initial))
        .mockReturnValueOnce(check.promise)
        .mockResolvedValueOnce(row(initial, { is_public: false, slug: null }));
      vi.stubGlobal('fetch', fetch);
      await host.refreshPublication();
      await host.togglePublic(host.recipe()!);
      const pending = host.confirmUnpublish();
      if (action === 'cancel') host.cancelUnpublish();
      await host.refreshPublication();
      await host.refreshPublication();
      check.resolve(row(initial));
      await pending;
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(host.recipe()?.is_public).toBe(false);
      expect(saveRecipe).toHaveBeenLastCalledWith(expect.objectContaining({ is_public: false }));
      expect(saveRecipeDetailed).not.toHaveBeenCalled();
    }
  );

  it('does not undo a refused publication in a replacement session', async () => {
    const { host, sessionGeneration, saveRecipeDetailed, saveRecipe, show } = setup();
    const save = deferred<{ ok: boolean }>();
    saveRecipeDetailed.mockReturnValueOnce(save.promise);
    const pending = host.togglePublic(host.recipe()!);
    sessionGeneration.update((value) => value + 1);
    save.resolve({ ok: false });
    await pending;
    expect(saveRecipe).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
  });

  it.each(['confirm', 'cancel', 'new session'])(
    'keeps a pending unpublish check across focus: %s',
    async (action) => {
      const initial = recipe({ is_public: true, slug: 'public-page' });
      const { host, sessionGeneration, saveRecipeDetailed } = setup(initial);
      const check = deferred<Response>();
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(row(initial))
        .mockReturnValueOnce(check.promise)
        .mockImplementation(async () => row(initial));
      vi.stubGlobal('fetch', fetch);
      await host.refreshPublication();
      await host.togglePublic(host.recipe()!);
      const confirmed = host.confirmUnpublish();
      const focus = host.refreshPublication();
      if (action === 'cancel') host.cancelUnpublish();
      if (action === 'new session') sessionGeneration.update((v) => v + 1);
      const repeated = host.confirmUnpublish();
      check.resolve(row(initial));
      await Promise.all([confirmed, focus, repeated]);
      expect(saveRecipeDetailed).toHaveBeenCalledTimes(action === 'confirm' ? 1 : 0);
      if (action === 'confirm') {
        expect(saveRecipeDetailed).toHaveBeenCalledWith(
          expect.objectContaining({ is_public: false })
        );
        expect(host.unpublishCandidate()).toBeNull();
      }
    }
  );

  it('gives a new view no stale read during a write and rechecks from the new view when it settles', async () => {
    const initial = recipe();
    const { host, createView, flushEffects, currentUser, saveRecipeDetailed } = setup(initial);
    const write = deferred<{ ok: boolean }>();
    saveRecipeDetailed.mockReturnValueOnce(write.promise);
    const fetch = vi
      .fn()
      .mockImplementation(async () => row(initial, { is_public: true, slug: 'published' }));
    vi.stubGlobal('fetch', fetch);
    const publishing = host.togglePublic(initial);
    host.ngOnDestroy();
    const nextView = createView();
    nextView.ngOnInit();
    flushEffects();

    expect(nextView.publicationStatus()).toBe('pending');
    expect(fetch).not.toHaveBeenCalled();
    currentUser.update((user) => ({
      ...user,
      savedRecipes: [{ ...initial, is_public: true, slug: 'published' }],
    }));
    write.resolve({ ok: true });
    await publishing;
    flushEffects();
    await vi.waitFor(() => expect(nextView.publicationStatus()).toBe('ready'));
    expect(fetch).toHaveBeenCalledOnce();
    expect(nextView.recipe()).toMatchObject({ is_public: true, slug: 'published' });
  });

  it('rejects a pre-write read even if it arrives after the write already settled', async () => {
    const initial = recipe();
    const { host, createView, currentUser, saveRecipe } = setup(initial);
    const stale = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(stale.promise));
    const otherView = createView();
    const reading = otherView.refreshPublication();
    currentUser.update((user) => ({
      ...user,
      savedRecipes: [{ ...initial, is_public: true, slug: 'published' }],
    }));
    await host.togglePublic(initial);
    stale.resolve(row(initial));
    await reading;
    expect(otherView.recipe()).toMatchObject({ is_public: true, slug: 'published' });
    expect(saveRecipe).not.toHaveBeenCalled();
  });

  it('rechecks after session replacement and clears the old unpublish dialog', async () => {
    const initial = recipe({ is_public: true, slug: 'published' });
    const { host, flushEffects, sessionGeneration } = setup(initial);
    const fetch = vi.fn().mockImplementation(async () => row(initial));
    vi.stubGlobal('fetch', fetch);
    host.ngOnInit();
    flushEffects();
    await vi.waitFor(() => expect(host.publicationStatus()).toBe('ready'));
    await host.requestPublishToggle(host.recipe()!);
    expect(host.unpublishCandidate()).not.toBeNull();
    sessionGeneration.update((generation) => generation + 1);
    flushEffects();
    expect(host.unpublishCandidate()).toBeNull();
    await vi.waitFor(() => expect(host.publicationStatus()).toBe('ready'));
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('discards a read from a previous session even when the same account signs back in', async () => {
    const initial = recipe();
    const { host, sessionGeneration, saveRecipe, saveRecipeDetailed } = setup(initial);
    const inFlight = deferred<Response>();
    const fetch = vi.fn().mockResolvedValueOnce(row(initial)).mockReturnValueOnce(inFlight.promise);
    vi.stubGlobal('fetch', fetch);
    await host.refreshPublication();
    const request = host.requestPublishToggle(initial);
    sessionGeneration.update((value) => value + 2);
    inFlight.resolve(row(initial));
    await request;

    expect(host.publicationStatus()).toBe('pending');
    expect(saveRecipe).toHaveBeenCalledTimes(1);
    expect(saveRecipeDetailed).not.toHaveBeenCalled();
  });

  it('blocks action until verified, then uses the public state and new slug from the server', async () => {
    const initial = recipe();
    const { host, show, saveRecipe, saveRecipeDetailed } = setup(initial);
    const reply = deferred<Response>();
    const publicRow = () => row(initial, { is_public: true, slug: 'server-slug' });
    const fetch = vi.fn().mockReturnValueOnce(reply.promise).mockResolvedValueOnce(publicRow());
    vi.stubGlobal('fetch', fetch);
    const sync = host.refreshPublication();

    expect(host.publicationStatus()).toBe('pending');
    await host.requestPublishToggle(initial);
    expect(saveRecipeDetailed).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith(
      '/api/recipes/recipe-1',
      expect.objectContaining({ cache: 'no-store', credentials: 'include' })
    );

    host.recipe.set({ ...initial, personalNotes: 'Edited while waiting' });
    reply.resolve(publicRow());
    await sync;
    expect(host.publicationStatus()).toBe('ready');
    expect(host.recipe()).toMatchObject({
      is_public: true,
      slug: 'server-slug',
      personalNotes: 'Edited while waiting',
    });
    expect(saveRecipe).toHaveBeenCalledWith(
      expect.objectContaining({ is_public: true, slug: 'server-slug' })
    );
    expect(show).toHaveBeenCalledWith('Publication status changed on the server.');
    await host.requestPublishToggle(host.recipe()!);
    expect(host.unpublishCandidate()).toMatchObject({ is_public: true, slug: 'server-slug' });
    expect(saveRecipeDetailed).not.toHaveBeenCalled();
  });

  it('does not unpublish or republish when a previously confirmed dialog is stale', async () => {
    const initial = recipe({ is_public: true, slug: 'public-page' });
    const { host, show, saveRecipeDetailed } = setup(initial);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(row(initial))
        .mockResolvedValueOnce(row(initial))
        .mockResolvedValueOnce(row(initial, { is_public: false }))
    );
    await host.refreshPublication();
    await host.requestPublishToggle(host.recipe()!);
    expect(host.unpublishCandidate()).not.toBeNull();

    await host.confirmUnpublish();
    expect(host.recipe()?.is_public).toBe(false);
    expect(host.unpublishCandidate()).toBeNull();
    expect(saveRecipeDetailed).not.toHaveBeenCalled();
    expect(show).toHaveBeenCalledWith('Publication status changed on the server.');
  });

  it('does not apply the previous account’s response or re-enable the toggle', async () => {
    const initial = recipe();
    const { host, currentUser, saveRecipe } = setup(initial);
    const reply = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(reply.promise));
    const pending = host.refreshPublication();
    currentUser.update((user) => ({ ...user, id: 'other-owner' }));
    reply.resolve(row(initial, { is_public: true, slug: 'other-account' }));
    await pending;

    expect(host.publicationStatus()).toBe('pending');
    expect(host.recipe()).toBe(initial);
    expect(saveRecipe).not.toHaveBeenCalled();
  });

  it('accepts regressions and ignores a late older response after focus', async () => {
    const initial = recipe({ is_public: true, slug: 'old', sourceSlug: 'old' });
    const { host, saveRecipe } = setup(initial);
    const older = deferred<Response>();
    const newer = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(newer.promise)
        .mockResolvedValueOnce(row(initial, { is_public: false, slug: null }))
    );
    const first = host.refreshPublication();
    const focus = host.refreshPublication();
    newer.resolve(row(initial, { is_public: false, slug: null }));
    await focus;
    older.resolve(row(initial));
    await first;

    expect(host.recipe()?.is_public).toBe(false);
    expect(host.recipe()?.slug).toBeUndefined();
    expect(host.publicLinkKind(host.recipe()!)).toBeNull();
    expect(host.publishToggleKind(host.recipe()!)).toBe('normal');
    expect(saveRecipe).toHaveBeenCalledTimes(1);
    await host.refreshPublication();
    expect(host.publicLinkKind(host.recipe()!)).toBeNull();
  });

  it('uses the same provenance as hydration and preserves omitted publication history', async () => {
    const initial = recipe({ first_published_at: '2026-10-01T00:00:00Z' });
    const { host, saveRecipe } = setup(initial);
    const serverData = recipe({
      origin: 'saved',
      sourceSlug: 'blob-slug',
      sourceRecipeId: 'source-id',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        row(serverData, {
          origin: undefined,
          source_slug: 'different-column-slug',
        })
      )
    );
    await host.refreshPublication();

    const expected = {
      origin: 'saved',
      sourceSlug: 'blob-slug',
      sourceRecipeId: 'source-id',
      first_published_at: initial.first_published_at,
    };
    expect(host.recipe()).toMatchObject(expected);
    expect(saveRecipe).toHaveBeenCalledWith(expect.objectContaining(expected));
  });

  it('does not let stale blob origin override an explicit null server origin', async () => {
    const initial = recipe();
    const { host, saveRecipeDetailed } = setup(initial);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => row(initial, { origin: null }))
    );
    await host.refreshPublication();
    expect(host.recipe()?.origin).toBeUndefined();
    expect(host.publishToggleKind(host.recipe()!)).toBe('manual');
    await host.requestPublishToggle(host.recipe()!);
    expect(saveRecipeDetailed).not.toHaveBeenCalled();
  });

  it('preserves real source provenance when the server clears the owned slug', async () => {
    const initial = recipe({
      slug: 'old',
      sourceSlug: 'old',
      sourceRecipeId: 'source-id',
      origin: 'saved',
    });
    const { host } = setup(initial);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(row(initial, { slug: null })));
    await host.refreshPublication();
    expect(host.recipe()?.slug).toBeUndefined();
    expect(host.publicLinkKind(host.recipe()!)).toBe('source');
  });
  it('keeps the last known state on failure and allows a retry', async () => {
    const initial = recipe({ is_public: true, slug: 'old' });
    const { host, saveRecipeDetailed } = setup(initial);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(row(initial))
    );
    await host.refreshPublication();
    expect(host.publicationStatus()).toBe('failed');
    expect(host.recipe()).toBe(initial);
    await host.requestPublishToggle(initial);
    expect(saveRecipeDetailed).not.toHaveBeenCalled();
    expect(host.unpublishCandidate()).toBeNull();
    await host.refreshPublication();
    expect(host.publicationStatus()).toBe('ready');
  });

  it('explains the generation gate for a legacy manual sourceSlug without calling it a saved copy', async () => {
    const initial = recipe({ sourceSlug: 'a-different-recipe' });
    const { host } = setup(initial);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(row(initial, { origin: 'manual' })));
    await host.refreshPublication();

    expect(host.publishToggleKind(host.recipe()!)).toBe('manual');
    expect(host.publicationNotice(host.recipe()!)).toMatch(
      /entered manually.*only recipes generated here/i
    );
    expect(host.publicationNotice(recipe({ origin: 'saved', sourceSlug: 'original' }))).toMatch(
      /this copy stays private/i
    );
    for (const path of ['generator/generator', 'recipe-detail/recipe-detail']) {
      const template = readFileSync(new URL(`../${path}.component.html`, import.meta.url), 'utf8');
      expect(template).toContain('{{ publicationNotice(r) }}');
      expect(template).toContain('Checking publication status…');
      expect(template).toContain('Could not verify publication status');
      expect(template).toContain('[attr.aria-busy]');
      const publicationSwitch = template.match(/<button[^>]*role="switch"[^>]*>/s)?.[0];
      expect(publicationSwitch).toContain('[attr.aria-disabled]');
      expect(publicationSwitch).not.toContain('[disabled]');
    }
  });
});
