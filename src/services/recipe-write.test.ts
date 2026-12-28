import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Injector,
  runInInjectionContext,
  signal,
  ɵChangeDetectionScheduler,
  ɵEffectScheduler,
} from '@angular/core';
import { AuthService } from './auth.service';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { User } from '../auth.types';
import type { Recipe } from '../recipe.types';
import { PersistenceService, PUBLICATION_CHANGE } from './persistence.service';
import { fenceResponse } from './recipe-write.test-helpers';
import {
  buildAuthenticatedUserFromCheck,
  hydrateUserLibrary,
  restoreDeletedRecipe,
  serializeSafeSessionUser,
  softDeleteSavedRecipe,
  upsertSavedRecipe,
} from './user-library.store';

const recipe = { id: 'a?b', name: 'Bread', is_public: false, origin: 'generated' } as Recipe;
const path = '/api/recipes/a%3Fb/write';

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => (resolve = done));
  return { resolve, promise };
}

function setup() {
  let user: User = {
    id: 'owner',
    name: 'Owner',
    authProvider: 'google',
    isGuest: false,
    savedRecipes: [recipe],
    cookbooks: [],
  };
  let generation = 0;
  const auth = {
    currentUser: () => user,
    sessionGeneration: () => generation,
    saveRecipe: (r: Recipe) => (user = upsertSavedRecipe(user, r)),
    deleteRecipe: (id: string) => (user = softDeleteSavedRecipe(user, id)),
    restoreRecipe: (id: string) => (user = restoreDeletedRecipe(user, id)!),
    permanentlyDeleteRecipe: vi.fn(),
    emptyRecycleBin: vi.fn(),
    hydrate: (recipes: Recipe[]) => (user = hydrateUserLibrary(user, recipes, [])),
  };
  const service: PersistenceService = Object.assign(Object.create(PersistenceService.prototype), {
    auth,
    recipeSaves: new Map(),
    publishStateSync: { set: vi.fn() },
    _settleFirstSync: vi.fn(),
  });
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal('fetch', fetch);
  const publish = () =>
    service.saveRecipeDetailed({ ...recipe, is_public: true, [PUBLICATION_CHANGE]: true });
  return {
    auth,
    service,
    fetch,
    publish,
    renew() {
      generation++;
      user = { ...user, savedRecipes: [] };
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('owner recipe writes', () => {
  it.each(['late success', 'late failure', 'guest still loading', 'batched switch'])(
    'only the current session can settle startup or trigger a library reload: %s',
    async (order) => {
      vi.useFakeTimers();
      const previous = deferredResponse();
      const guestLoad = deferredResponse();
      const currentUser = signal<User | null>({
        id: 'owner',
        name: 'Owner',
        authProvider: 'google',
        isGuest: false,
        cookbooks: [],
        savedRecipes: [],
      });
      const generation = signal(1);
      const hydrate = vi.fn((recipes: Recipe[]) =>
        currentUser.update((user) => hydrateUserLibrary(user!, recipes, []))
      );
      const pending = new Set<{ run: () => void }>();
      const enqueue = (item: { run: () => void }) => pending.add(item);
      const flush = async () => {
        for (const item of [...pending]) {
          pending.delete(item);
          item.run();
        }
        await vi.advanceTimersByTimeAsync(0);
      };
      const injector = Injector.create({
        providers: [
          {
            provide: AuthService,
            useValue: {
              currentUser,
              sessionGeneration: generation,
              authLoading: signal(false),
              hydrate,
            },
          },
          {
            provide: ɵChangeDetectionScheduler,
            useValue: { notify: () => {}, runningTick: false },
          },
          {
            provide: ɵEffectScheduler,
            useValue: { add: enqueue, schedule: enqueue, remove: pending.delete.bind(pending) },
          },
        ],
      });
      const fetch = vi
        .fn()
        .mockReturnValueOnce(previous.promise)
        .mockResolvedValueOnce(Response.json({ collections: [] }))
        .mockReturnValueOnce(guestLoad.promise)
        .mockResolvedValueOnce(Response.json({ collections: [] }))
        .mockResolvedValueOnce(
          Response.json({ recipes: [(await fenceResponse(recipe).json()).recipe] })
        )
        .mockResolvedValueOnce(Response.json({ collections: [] }));
      vi.stubGlobal('fetch', fetch);
      const service = runInInjectionContext(injector, () => new PersistenceService());
      const settled = vi.fn();
      void service.firstSyncSettled.then(settled);
      await flush();
      currentUser.set(null);
      generation.set(2);
      if (order !== 'batched switch') await flush();
      currentUser.set({
        id: 'guest',
        name: 'Guest',
        authProvider: 'guest',
        isGuest: true,
        cookbooks: [],
        savedRecipes: [],
      });
      generation.set(3);
      await flush();
      expect(fetch).toHaveBeenCalledTimes(4);
      const finishGuest = async () => {
        guestLoad.resolve(Response.json({ recipes: [] }));
        await flush();
      };
      if (order !== 'guest still loading') await finishGuest();
      previous.resolve(
        order === 'late failure'
          ? new Response(null, { status: 503 })
          : Response.json({ recipes: [] })
      );
      await flush();
      await vi.advanceTimersByTimeAsync(2500);
      if (order === 'guest still loading') {
        expect(settled).not.toHaveBeenCalled();
        await finishGuest();
      }
      expect(service.publishStateSync()).toBe('synced');
      expect(settled).toHaveBeenCalledOnce();
      currentUser.update((user) =>
        upsertSavedRecipe(user!, { ...recipe, personalNotes: 'guest edit' })
      );
      await flush();
      expect(currentUser()?.savedRecipes[0]?.personalNotes).toBe('guest edit');
      expect(fetch).toHaveBeenCalledTimes(4);
      expect(hydrate).toHaveBeenCalledOnce();
      injector.destroy();
    }
  );

  function sharedStorage() {
    const values = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        get length() {
          return values.size;
        },
        key: (index: number) => [...values.keys()][index] ?? null,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
    });
    return values;
  }

  it('a fresh tab fences a publish even before the sending tab detects a disconnect', async () => {
    const storage = sharedStorage();
    const first = setup();
    const response = deferredResponse();
    first.fetch.mockResolvedValueOnce(fenceResponse(recipe)).mockReturnValueOnce(response.promise);
    const publishing = first.publish();
    await vi.waitFor(() => expect(first.fetch).toHaveBeenCalledTimes(2));
    const second = setup();
    second.fetch.mockResolvedValueOnce(fenceResponse(recipe));
    const status = await second.service.readRecipePublication(recipe.id);
    response.resolve(new Response(null, { status: 412 }));
    await publishing;
    expect(second.fetch).toHaveBeenCalledExactlyOnceWith(`${path}-fence`, expect.anything());
    expect(status?.is_public).toBe(false);
    expect(storage.size).toBe(0);
  });

  it('does not send a publication if its recovery marker cannot be stored', async () => {
    sharedStorage();
    vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('Quota');
    });
    const { fetch, publish } = setup();
    fetch.mockResolvedValueOnce(fenceResponse(recipe));
    expect(await publish()).toMatchObject({ ok: false, unconfirmed: true });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(`${path}-fence`, expect.anything());
  });

  it('keeps another account’s pending publish isolated until the owner rechecks it', async () => {
    const storage = sharedStorage();
    const first = setup();
    first.fetch.mockResolvedValueOnce(fenceResponse(recipe)).mockRejectedValueOnce(new Error());
    await first.publish();
    const second = setup();
    second.auth.currentUser().id = 'other';
    second.fetch.mockResolvedValueOnce(Response.json((await fenceResponse(recipe).json()).recipe));
    await second.service.readRecipePublication(recipe.id);
    expect(second.fetch).toHaveBeenCalledExactlyOnceWith('/api/recipes/a%3Fb', expect.anything());
    expect(storage.size).toBe(1);
    const reload = setup();
    reload.fetch.mockResolvedValueOnce(fenceResponse({ ...recipe, is_public: true }));
    expect(await reload.service.readRecipePublication(recipe.id)).toMatchObject({
      is_public: true,
    });
    expect(storage.size).toBe(0);
  });

  it('reconciles a committed ordinary deletion on reload without resending DELETE', async () => {
    const storage = sharedStorage();
    const first = setup();
    first.fetch.mockResolvedValueOnce(fenceResponse(recipe)).mockRejectedValueOnce(new Error());
    expect((await first.service.deleteRecipe(recipe.id)).ok).toBe(false);
    const { service, fetch, auth } = setup();
    fetch
      .mockResolvedValueOnce(Response.json({ recipes: [] }))
      .mockResolvedValueOnce(Response.json({ collections: [] }))
      .mockResolvedValueOnce(fenceResponse(null, true));
    await service.loadFromApi(0);
    expect(auth.currentUser().savedRecipes).toEqual([]);
    expect(auth.currentUser().deletedRecipes?.[0].recipe).toEqual(recipe);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/recipes',
      '/api/collections',
      `${path}-fence`,
    ]);
    expect(storage.size).toBe(0);
  });

  it('keeps a failed restore in the same account’s bin but not another account’s session', async () => {
    const { auth, service, fetch } = setup();
    auth.deleteRecipe(recipe.id);
    fetch.mockRejectedValueOnce(new Error());
    expect((await service.restoreRecipe(recipe.id)).ok).toBe(false);
    const cached = serializeSafeSessionUser(auth.currentUser());
    const restart = (user_id: string) =>
      buildAuthenticatedUserFromCheck({ user_id, email: 'test@example.invalid' }, cached);
    expect(restart('owner').deletedRecipes?.[0].recipe).toEqual(recipe);
    expect(restart('other').deletedRecipes ?? []).toEqual([]);
  });

  it('does not duplicate a hydrated restore and recovers cookbook membership', () => {
    const { auth } = setup();
    auth.currentUser().cookbooks = [
      { id: 'c', name: 'c', description: '', recipeIds: [recipe.id] },
    ];
    auth.deleteRecipe(recipe.id);
    const fresh = { ...recipe, personalNotes: 'newer' };
    auth.hydrate([fresh]);
    auth.restoreRecipe(recipe.id);
    expect(auth.currentUser().savedRecipes).toEqual([fresh]);
    expect(auth.currentUser().deletedRecipes).toEqual([]);
    expect(auth.currentUser().cookbooks[0].recipeIds).toEqual([recipe.id]);
  });

  it('blocks permanent deletion and empty-bin during a restore and after a lost reply', async () => {
    sharedStorage();
    const { auth, service, fetch } = setup();
    auth.deleteRecipe(recipe.id);
    const response = deferredResponse();
    fetch.mockResolvedValueOnce(fenceResponse(null, true)).mockReturnValueOnce(response.promise);
    const restoring = service.restoreRecipe(recipe.id);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await service.permanentlyDeleteRecipe(recipe.id);
    await service.emptyRecycleBin();
    response.resolve(new Response(null, { status: 502 }));
    expect((await restoring).ok).toBe(false);
    expect(auth.permanentlyDeleteRecipe).not.toHaveBeenCalled();
    expect(auth.emptyRecycleBin).not.toHaveBeenCalled();
    const next = setup();
    next.auth.deleteRecipe(recipe.id);
    await next.service.permanentlyDeleteRecipe(recipe.id);
    await next.service.emptyRecycleBin();
    expect(next.auth.permanentlyDeleteRecipe).not.toHaveBeenCalled();
    expect(next.auth.emptyRecycleBin).not.toHaveBeenCalled();
    next.fetch.mockResolvedValueOnce(fenceResponse(recipe));
    expect(await next.service.restoreRecipe(recipe.id)).toEqual({ ok: true });
    next.auth.deleteRecipe(recipe.id);
    expect(await next.service.permanentlyDeleteRecipe(recipe.id)).toBe(true);
  });

  it('releases a bin entry after failed preparation without sending the restore', async () => {
    const storage = sharedStorage();
    const { auth, service, fetch } = setup();
    auth.deleteRecipe(recipe.id);
    const prepare = deferredResponse();
    fetch.mockReturnValueOnce(prepare.promise);
    const restoring = service.restoreRecipe(recipe.id);
    const next = setup();
    next.auth.deleteRecipe(recipe.id);
    expect(await next.service.emptyRecycleBin()).toBe(false);
    prepare.resolve(new Response(null, { status: 503 }));
    expect((await restoring).ok).toBe(false);
    expect(storage.size).toBe(0);
    expect(await next.service.emptyRecycleBin()).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('prepares even a new row and sends the matching id and single-use revision, not publication fields', async () => {
    const { service, fetch } = setup();
    const revision = crypto.randomUUID();
    fetch
      .mockResolvedValueOnce(fenceResponse(null, false, revision))
      .mockResolvedValueOnce(Response.json(recipe, { status: 201 }));
    expect(await service.saveRecipeDetailed({ ...recipe, slug: 'old' })).toEqual({ ok: true });
    expect(fetch.mock.calls).toEqual([
      [
        `${path}-fence`,
        expect.objectContaining({
          method: 'POST',
          body: '{}',
          credentials: 'include',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
        }),
      ],
      [
        path,
        expect.objectContaining({
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', 'X-Recipe-Revision': revision },
        }),
      ],
    ]);
    expect(JSON.parse(fetch.mock.calls[1][1]!.body as string)).toEqual({
      id: recipe.id,
      name: recipe.name,
      origin: recipe.origin,
    });
  });

  it.each([404, 405, 412, 428])('never retries or falls back on HTTP %s', async (status) => {
    const { fetch, publish } = setup();
    if (status >= 412) fetch.mockResolvedValueOnce(fenceResponse(recipe));
    fetch.mockResolvedValueOnce(new Response(null, { status }));
    expect((await publish()).ok).toBe(false);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(
      status >= 412 ? [`${path}-fence`, path] : [`${path}-fence`]
    );
  });

  it.each([true, false])(
    'never sends DELETE when preparation finds no row (joint: %s)',
    async (joint) => {
      const { fetch, service, auth } = setup();
      fetch.mockResolvedValueOnce(fenceResponse(null));
      const result = joint
        ? await service.deleteRecipeAndFeedback(recipe.id, 17)
        : await service.deleteRecipe(recipe.id);
      expect(result.ok).toBe(false);
      expect(fetch).toHaveBeenCalledExactlyOnceWith(`${path}-fence`, expect.anything());
      expect(auth.currentUser().savedRecipes).toEqual([recipe]);
    }
  );

  it('moves a confirmed tombstone to the bin after a lost DELETE response, without repeating the mutation', async () => {
    const { fetch, service, auth } = setup();
    fetch
      .mockResolvedValueOnce(fenceResponse(recipe))
      .mockRejectedValueOnce(new TypeError('disconnected'))
      .mockResolvedValueOnce(fenceResponse(null, true));
    expect((await service.deleteRecipe(recipe.id)).ok).toBe(false);
    expect(auth.currentUser().savedRecipes).toEqual([recipe]);
    expect(await service.deleteRecipe(recipe.id)).toEqual({ ok: true });
    expect(auth.currentUser().savedRecipes).toEqual([]);
    expect(auth.currentUser().deletedRecipes?.[0].recipe).toEqual(recipe);
    expect((await service.saveRecipeDetailed(recipe)).ok).toBe(false);
    expect(auth.currentUser().savedRecipes).toEqual([]);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${path}-fence`, path, `${path}-fence`]);
  });

  it('can remove a guest-only copy after confirmed absence, never on a missing protocol', async () => {
    const { auth, service, fetch } = setup();
    auth.currentUser().isGuest = true;
    fetch
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(fenceResponse(null));
    expect((await service.deleteRecipe(recipe.id)).ok).toBe(false);
    expect(auth.currentUser().savedRecipes).toEqual([recipe]);
    expect((await service.deleteRecipe(recipe.id)).ok).toBe(true);
    expect(auth.currentUser().savedRecipes).toEqual([]);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${path}-fence`, `${path}-fence`]);
  });

  it.each(['restore', 'keep', 'joint', 'recheck'] as const)(
    'does not apply a previous session’s recovery to a renewed session (%s)',
    async (action) => {
      const { auth, service, fetch, renew } = setup();
      const pending = deferredResponse();
      fetch.mockReturnValueOnce(pending.promise);
      if (action === 'restore') auth.deleteRecipe(recipe.id);
      const actions = {
        restore: () => service.restoreRecipe(recipe.id),
        keep: () => service.deleteRecipe(recipe.id),
        joint: () => service.deleteRecipeAndFeedback(recipe.id, 17),
        recheck: () => service.checkSavedCopy(recipe.id),
      };
      const result = actions[action]();
      renew();
      const before = auth.currentUser();
      pending.resolve(action === 'restore' ? fenceResponse(recipe) : fenceResponse(null, true));
      await result;
      expect(auth.currentUser()).toBe(before);
      expect(fetch).toHaveBeenCalledOnce();
    }
  );

  it('will not show a stale GET during recovery after a gateway error on DELETE', async () => {
    const { fetch, service } = setup();
    fetch
      .mockResolvedValueOnce(fenceResponse(recipe))
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(fenceResponse(null, true));
    expect((await service.deleteRecipe(recipe.id)).ok).toBe(false);
    expect(await service.readRecipePublication(recipe.id)).toBeNull();
    expect(fetch).toHaveBeenLastCalledWith(
      `${path}-fence`,
      expect.objectContaining({ method: 'POST' })
    );
  });

  it.each([
    () => fenceResponse(null),
    () => fenceResponse(null, true),
    () => fenceResponse({ ...recipe, id: 'wrong' }),
    () => fenceResponse({ ...recipe, is_public: true }),
    () => fenceResponse({ ...recipe, slug: 'different' }),
    () => fenceResponse({ ...recipe, origin: 'manual' }),
    () => Response.json({ deleted: false, recipe }),
  ])(
    'rejects an unavailable or changed publication before sending the toggle (%#)',
    async (response) => {
      const { fetch, publish } = setup();
      fetch.mockResolvedValueOnce(response());
      expect((await publish()).ok).toBe(false);
      expect(fetch).toHaveBeenCalledExactlyOnceWith(`${path}-fence`, expect.anything());
    }
  );

  it.each([true, false])(
    'only an explicit restore can revive an absent row (tombstone: %s)',
    async (deleted) => {
      const { fetch, service, auth } = setup();
      if (deleted) {
        fetch.mockResolvedValueOnce(fenceResponse(null, true));
        expect((await service.saveRecipeDetailed(recipe)).ok).toBe(false);
        expect(fetch).toHaveBeenCalledOnce();
      }
      auth.deleteRecipe(recipe.id);
      const revision = crypto.randomUUID();
      fetch
        .mockResolvedValueOnce(fenceResponse(null, deleted, revision))
        .mockResolvedValueOnce(Response.json(recipe, { status: 201 }));
      await service.restoreRecipe(recipe.id);
      expect(fetch).toHaveBeenLastCalledWith(
        path,
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'X-Recipe-Revision': revision,
            'X-Recipe-Restore': '1',
          }),
        })
      );
      expect(auth.currentUser().savedRecipes).toEqual([recipe]);
    }
  );

  it.each(['expired', 'renewed'])(
    'never mutates after a delayed preparation when %s',
    async (reason) => {
      vi.useFakeTimers();
      const { fetch, service, renew, auth } = setup();
      const prepare = deferredResponse();
      fetch.mockReturnValueOnce(prepare.promise);
      const pending = service.saveRecipeDetailed(recipe);
      if (reason === 'renewed') renew();
      else {
        await vi.advanceTimersByTimeAsync(15_001);
        expect(await pending).toMatchObject({ ok: false, unconfirmed: true });
      }
      prepare.resolve(fenceResponse(recipe));
      expect((await pending).ok).toBe(false);
      await vi.runAllTimersAsync();
      expect(fetch).toHaveBeenCalledOnce();
      if (reason === 'renewed') expect(auth.currentUser().savedRecipes).toEqual([]);
    }
  );

  it('keeps the recycle bin intact on a dropped restore and recovers an already restored row without overwriting it', async () => {
    const { fetch, service, auth } = setup();
    auth.deleteRecipe(recipe.id);
    const fresh = { ...recipe, personalNotes: 'from another tab' };
    fetch
      .mockResolvedValueOnce(fenceResponse(null, true))
      .mockRejectedValueOnce(new TypeError('reply lost'))
      .mockResolvedValueOnce(fenceResponse(fresh));
    expect(await service.restoreRecipe(recipe.id)).toMatchObject({ ok: false, unconfirmed: true });
    expect(auth.currentUser().savedRecipes).toEqual([]);
    expect(await service.restoreRecipe(recipe.id)).toEqual({ ok: true });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${path}-fence`, path, `${path}-fence`]);
    expect(auth.currentUser().savedRecipes).toEqual([{ ...fresh, is_canonical: false }]);
    expect(auth.currentUser().deletedRecipes).toEqual([]);
  });

  it('ignores the late response body of a timed-out POST, even after a newer save', async () => {
    vi.useFakeTimers();
    const { fetch, service, auth, publish } = setup();
    const response = Response.json({});
    let finish!: (value: unknown) => void;
    const body = new Promise((resolve) => (finish = resolve));
    vi.spyOn(response, 'json').mockReturnValue(body);
    fetch
      .mockResolvedValueOnce(fenceResponse(recipe))
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(fenceResponse(recipe))
      .mockResolvedValueOnce(Response.json(recipe));
    const pending = publish();
    await vi.advanceTimersByTimeAsync(15_001);
    expect(await pending).toMatchObject({ ok: false, unconfirmed: true });
    const next = { ...recipe, personalNotes: 'later' };
    expect((await service.saveRecipeDetailed(next)).ok).toBe(true);
    finish({ ...recipe, is_public: true, slug: 'late' });
    await vi.runAllTimersAsync();
    expect(auth.currentUser().savedRecipes).toEqual([next]);
  });

  it('uses a barrier, not a stale GET, when a disconnected publish could still commit', async () => {
    const { fetch, service, publish } = setup();
    const published = { ...recipe, is_public: true, slug: 'bread' };
    fetch
      .mockResolvedValueOnce(fenceResponse(recipe))
      .mockRejectedValueOnce(new TypeError('reply lost'))
      .mockRejectedValueOnce(new TypeError('still offline'))
      .mockResolvedValueOnce(fenceResponse(published))
      .mockResolvedValueOnce(fenceResponse(published))
      .mockResolvedValueOnce(Response.json(recipe, { status: 201 }));
    expect(await publish()).toMatchObject({ ok: false, unconfirmed: true });
    expect(await service.readRecipePublication(recipe.id)).toBeNull();
    expect(await service.readRecipePublication(recipe.id)).toMatchObject({
      is_public: true,
      slug: 'bread',
    });
    expect(
      (
        await service.saveRecipeDetailed({
          ...published,
          is_public: false,
          [PUBLICATION_CHANGE]: true,
        })
      ).ok
    ).toBe(true);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      `${path}-fence`,
      path,
      `${path}-fence`,
      `${path}-fence`,
      `${path}-fence`,
      path,
    ]);
  });

  it.each([true, false])(
    'bounds a stalled DELETE and fences it out before new edits (joint: %s)',
    async (joint) => {
      vi.useFakeTimers();
      const { fetch, service, auth } = setup();
      const deletion = deferredResponse();
      const before = crypto.randomUUID();
      const after = crypto.randomUUID();
      fetch
        .mockResolvedValueOnce(fenceResponse(recipe, false, before))
        .mockReturnValueOnce(deletion.promise)
        .mockResolvedValueOnce(fenceResponse(recipe, false, after))
        .mockResolvedValueOnce(Response.json(recipe));
      const pending = joint
        ? service.deleteRecipeAndFeedback(recipe.id, 17)
        : service.deleteRecipe(recipe.id);
      await vi.advanceTimersByTimeAsync(30_001);
      expect(await pending).toMatchObject(
        joint
          ? { ok: false, reason: 'unconfirmed' }
          : { ok: false, message: expect.stringMatching(/confirm/i) }
      );
      const next = { ...recipe, personalNotes: 'later' };
      expect((await service.saveRecipeDetailed(next)).ok).toBe(true);
      deletion.resolve(Response.json({}));
      await vi.runAllTimersAsync();
      expect(auth.currentUser().savedRecipes).toEqual([next]);
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        `${path}-fence`,
        path + (joint ? '?delete_feedback=true&expected_feedback_id=17' : ''),
        `${path}-fence`,
        path,
      ]);
      expect(fetch.mock.calls[1][1]?.headers).toEqual({
        'Content-Type': 'application/json',
        'X-Recipe-Revision': before,
      });
      expect(fetch.mock.calls[3][1]?.headers).toEqual({
        'Content-Type': 'application/json',
        'X-Recipe-Revision': after,
      });
    }
  );

  it('fences out a disconnected HTTP publish after a retry and confirmed unpublish', async () => {
    const request = globalThis.fetch;
    const { fetch, service, publish } = setup();
    let active: string | null = null;
    let stored = recipe;
    let delayed!: () => boolean;
    const server = createServer(async (req, res) => {
      let json = '';
      for await (const chunk of req) json += chunk;
      res.setHeader('Content-Type', 'application/json');
      if (req.url === `${path}-fence`) {
        active = crypto.randomUUID();
        res.end(await fenceResponse(stored, false, active).text());
        return;
      }
      const commit = () => {
        if (!active || req.headers['x-recipe-revision'] !== active) return false;
        active = null;
        stored = { ...stored, ...JSON.parse(json) };
        return true;
      };
      if (!delayed) {
        delayed = commit;
        res.destroy();
        return;
      }
      res.writeHead(commit() ? 201 : 412).end(JSON.stringify(stored));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected a loopback port');
      fetch.mockImplementation((url, init) =>
        request(`http://127.0.0.1:${address.port}${url}`, init)
      );
      expect(await publish()).toMatchObject({ ok: false, unconfirmed: true });
      expect(await service.readRecipePublication(recipe.id)).toMatchObject({ is_public: false });
      expect(await publish()).toEqual({ ok: true });
      expect(stored.is_public).toBe(true);
      expect(await service.saveRecipeDetailed({ ...recipe, [PUBLICATION_CHANGE]: true })).toEqual({
        ok: true,
      });
      expect(delayed()).toBe(false);
      expect(stored.is_public).toBe(false);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });
});
