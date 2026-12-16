import '@angular/compiler';
import { Injector, runInInjectionContext, signal } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { AuthService } from '../../services/auth.service';
import { GeminiService } from '../../services/gemini.service';
import { ModalService } from '../../services/modal.service';
import { PersistenceService } from '../../services/persistence.service';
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
  const persistence = Object.assign(Object.create(PersistenceService.prototype), {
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
    ],
  });
  const host = runInInjectionContext(injector, () => new (class extends RecipeViewBase {})());
  host.recipe.set(initial);
  return { host, currentUser, sessionGeneration, saveRecipe, show, saveRecipeDetailed };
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
    }
  });
});
