import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { User } from '../auth.types';
import type { Recipe } from '../recipe.types';
import { PersistenceService, PUBLICATION_CHANGE } from './persistence.service';
import { fenceResponse } from './recipe-write.test-helpers';
import {
  restoreDeletedRecipe,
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
  };
  const service: PersistenceService = Object.assign(Object.create(PersistenceService.prototype), {
    auth,
    recipeSaves: new Map(),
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
