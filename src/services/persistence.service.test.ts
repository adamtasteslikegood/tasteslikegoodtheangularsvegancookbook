import { describe, expect, it, vi } from 'vitest';
import {
  interpretMembershipResponse,
  interpretSaveResponse,
  PersistenceService,
  PUBLICATION_CHANGE,
  recipeWithServerIdentity,
  shouldUndoOptimisticSave,
  shouldWriteCookbookMembership,
} from './persistence.service';
import type { Recipe } from '../recipe.types';
import type { User } from '../auth.types';
import { upsertSavedRecipe } from './user-library.store';
import { fenceResponse } from './recipe-write.test-helpers';

describe('recipe save responses', () => {
  const recipe = { id: 'r1', slug: 'bread', is_public: false, personalNotes: 'first' } as Recipe;

  it.each([true, false])(
    'does not send publication fields on an ordinary save after a refused toggle to %s',
    async (target) => {
      let user = { id: 'u', savedRecipes: [{ ...recipe, is_public: !target }] } as User;
      const post = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 500 }))
        .mockResolvedValueOnce(Response.json({ is_public: !target }));
      const service = Object.assign(Object.create(PersistenceService.prototype), {
        auth: {
          currentUser: () => user,
          sessionGeneration: () => 0,
          saveRecipe: (r: Recipe) => (user = upsertSavedRecipe(user, r)),
        },
        recipeSaves: new Map(),
        _fetch: (path: string, init: RequestInit) =>
          path.endsWith('/write-fence')
            ? fenceResponse({ ...recipe, is_public: !target })
            : post(path, init),
      }) as PersistenceService;
      const optimistic = { ...recipe, is_public: target };
      const toggle = service.saveRecipeDetailed({ ...optimistic, [PUBLICATION_CHANGE]: true });
      const notes = service.saveRecipeDetailed({ ...optimistic, personalNotes: 'new' });
      expect((await toggle).ok).toBe(false);
      expect((await notes).ok).toBe(true);
      expect(JSON.parse(post.mock.calls[0][1].body).is_public).toBe(target);
      const body = JSON.parse(post.mock.calls[1][1].body);
      expect(body).not.toHaveProperty('is_public');
      expect(body).not.toHaveProperty('slug');
      expect(user.savedRecipes[0]).toMatchObject({ is_public: !target, personalNotes: 'new' });
    }
  );

  async function setup(nextReply = Response.json({ slug: 'new' })) {
    let user = { id: 'owner', savedRecipes: [recipe] } as User;
    let generation = 0;
    let respond!: (res: Response) => void;
    const reply = new Promise<Response>((resolve) => (respond = resolve));
    const auth = {
      currentUser: () => user,
      sessionGeneration: () => generation,
      saveRecipe: (row: Recipe) => (user = upsertSavedRecipe(user, row)),
    };
    const post = vi.fn().mockReturnValueOnce(reply).mockResolvedValue(nextReply);
    const service = Object.assign(Object.create(PersistenceService.prototype), {
      auth,
      recipeSaves: new Map(),
      _fetch: (path: string, init: RequestInit) =>
        path.endsWith('/write-fence') ? fenceResponse(recipe) : post(path, init),
    }) as PersistenceService;
    const save = service.saveRecipeDetailed(recipe);
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
    return {
      auth,
      service,
      replace: (id: string, savedRecipes: Recipe[]) => {
        generation++;
        user = { ...user, id, savedRecipes };
      },
      async finish() {
        respond(Response.json({ slug: null, is_public: false }));
        await save;
        return user.savedRecipes;
      },
    };
  }

  it.each(['other', 'owner'])('ignores replies in a replacement session for %s', async (id) => {
    const { replace, finish } = await setup();
    const saved = id === 'owner' ? [{ ...recipe, personalNotes: 'fresh session' }] : [];
    replace(id, saved);
    expect(await finish()).toEqual(saved);
  });

  it('does not reinsert a removed recipe', async () => {
    const { auth, finish } = await setup();
    auth.currentUser().savedRecipes = [];
    expect(await finish()).toEqual([]);
  });

  it('applies server identity to the latest saved recipe without replacing edits', async () => {
    const { auth, finish } = await setup();
    auth.saveRecipe({ ...recipe, personalNotes: 'later' });
    expect(await finish()).toEqual([{ ...recipe, slug: undefined, personalNotes: 'later' }]);
  });

  it('does not undo a newer completed save when an older one finishes', async () => {
    const { service, auth, finish } = await setup();
    const newer = service.saveRecipeDetailed({ ...recipe, personalNotes: 'later' });
    await finish();
    expect((await newer).ok).toBe(true);
    expect(auth.currentUser().savedRecipes).toEqual([
      { ...recipe, slug: 'new', personalNotes: 'later' },
    ]);
  });

  it('retains the last successful identity and local edits when the newer save fails', async () => {
    const { service, auth, finish } = await setup(new Response(null, { status: 500 }));
    const newer = service.saveRecipeDetailed({ ...recipe, personalNotes: 'later' });
    await finish();
    expect((await newer).ok).toBe(false);
    expect(auth.currentUser().savedRecipes).toEqual([
      { ...recipe, slug: undefined, personalNotes: 'later' },
    ]);
  });

  async function delayedPost(fail = false) {
    const published = { ...recipe, is_public: true };
    let user = { id: 'owner', savedRecipes: [published] } as User;
    let generation = 0;
    let release!: () => void;
    const delay = new Promise<void>((done) => (release = done));
    const stored = new Map<string, Recipe>([[published.id, published]]);
    let inFlight = false;
    const post = vi.fn(async (_url: string, init: RequestInit) => {
      const row = JSON.parse(init.body as string) as Recipe;
      if (row.personalNotes === 'pending') {
        inFlight = true;
        await delay;
        inFlight = false;
        if (fail) throw new Error('offline');
      }
      const saved = { ...stored.get(row.id), ...row };
      stored.set(row.id, saved);
      return Response.json(saved);
    });
    const service = Object.assign(Object.create(PersistenceService.prototype), {
      auth: {
        currentUser: () => user,
        sessionGeneration: () => generation,
        saveRecipe: (row: Recipe) => (user = upsertSavedRecipe(user, row)),
      },
      recipeSaves: new Map(),
      _fetch: (path: string, init: RequestInit) => {
        if (!path.endsWith('/write-fence')) return post(path, init);
        const id = path.split('/')[3];
        if (id === published.id && inFlight) return new Response(null, { status: 503 });
        return fenceResponse(stored.get(id) ?? null);
      },
    }) as PersistenceService;
    const notes = service.saveRecipeDetailed({ ...published, personalNotes: 'pending' });
    const unpublish = service.saveRecipeDetailed({
      ...published,
      [PUBLICATION_CHANGE]: true,
      is_public: false,
      personalNotes: 'latest',
    });
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
    return {
      release,
      post,
      service,
      stored,
      notes,
      unpublish,
      current: () => user,
      switchTo(id: string) {
        generation++;
        user = { ...user, id, savedRecipes: [] };
      },
    };
  }

  it('keeps a confirmed unpublish last on the server and in the library', async () => {
    const { release, notes, unpublish, stored, current, post } = await delayedPost();
    expect(post).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([notes, unpublish]);
    expect(post).toHaveBeenCalledTimes(2);
    expect(stored.get(recipe.id)).toMatchObject({ is_public: false, personalNotes: 'latest' });
    expect(current().savedRecipes[0]).toEqual(stored.get(recipe.id));
  });

  it('continues to unpublish after an earlier save rejects', async () => {
    const { release, notes, unpublish, stored, current } = await delayedPost(true);
    release();
    expect((await notes).ok).toBe(false);
    expect((await unpublish).ok).toBe(true);
    expect(stored.get(recipe.id)?.is_public).toBe(false);
    expect(current().savedRecipes[0]).toEqual(stored.get(recipe.id));
  });

  it.each(['other', 'owner'])('does not send a queued save in a new session for %s', async (id) => {
    const { release, notes, unpublish, post, current, switchTo } = await delayedPost();
    switchTo(id);
    release();
    await Promise.all([notes, unpublish]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(current().savedRecipes).toEqual([]);
  });

  it('does not delay saves for another recipe', async () => {
    const { release, notes, unpublish, service, stored } = await delayedPost();
    await service.saveRecipeDetailed({ ...recipe, id: 'r2' });
    expect(stored.has('r2')).toBe(true);
    release();
    await Promise.all([notes, unpublish]);
  });

  it('does not allow a delete to overtake outstanding saves', async () => {
    const { service, notes, unpublish, release, post } = await delayedPost();
    expect((await service.deleteRecipe(recipe.id)).ok).toBe(false);
    expect((await service.deleteRecipeAndFeedback(recipe.id, 1)).ok).toBe(false);
    expect(post).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([notes, unpublish]);
  });

  it('bounds the wait without sending an expired queued action or unlocking the original POST', async () => {
    vi.useFakeTimers();
    try {
      const { service, notes, unpublish, release, post } = await delayedPost();
      await vi.advanceTimersByTimeAsync(15001);
      expect(await notes).toMatchObject({ ok: false, refusal: 'sync', unconfirmed: true });
      expect(await unpublish).toMatchObject({ ok: false, refusal: 'sync' });
      expect(await service.readRecipePublication(recipe.id)).toBeNull();
      expect((await service.saveRecipeDetailed(recipe)).ok).toBe(false);
      expect((await service.deleteRecipe(recipe.id)).ok).toBe(false);
      release();
      await vi.runAllTimersAsync();
      expect(post).toHaveBeenCalledTimes(1);
      expect((await service.saveRecipeDetailed(recipe)).ok).toBe(true);
      expect(post).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([true, false])(
    'rejects overlapping saves until deletion settles, then permits explicit restore (with feedback: %s)',
    async (joint) => {
      let user = { id: 'owner', savedRecipes: [recipe] } as User;
      let release!: () => void;
      const delay = new Promise<void>((done) => (release = done));
      const request = vi
        .fn()
        .mockReturnValueOnce(delay.then(() => new Response(null, { status: 200 })))
        .mockResolvedValueOnce(Response.json(recipe));
      const auth = {
        currentUser: () => user,
        sessionGeneration: () => 0,
        saveRecipe: vi.fn(),
        deleteRecipe: () => {
          user = {
            ...user,
            savedRecipes: [],
            deletedRecipes: [{ recipe, deletedAt: new Date().toISOString() }],
          } as User;
        },
        restoreRecipe: () => {
          user = { ...user, savedRecipes: [recipe], deletedRecipes: [] };
        },
      };
      const service = Object.assign(Object.create(PersistenceService.prototype), {
        auth,
        recipeSaves: new Map(),
        _fetch: (path: string, init: RequestInit) =>
          path.endsWith('/write-fence')
            ? fenceResponse(user.savedRecipes[0] ?? null, !user.savedRecipes.length)
            : request(path, init),
      }) as PersistenceService;
      const deletion = joint
        ? service.deleteRecipeAndFeedback(recipe.id, 1)
        : service.deleteRecipe(recipe.id);
      expect((await service.saveRecipeDetailed(recipe)).ok).toBe(false);
      expect(auth.saveRecipe).not.toHaveBeenCalled();
      release();
      expect((await deletion).ok).toBe(true);
      expect(user.savedRecipes).toEqual([]);
      expect(request).toHaveBeenCalledTimes(1);
      await service.restoreRecipe(recipe.id);
      expect(request).toHaveBeenCalledTimes(2);
      expect(request.mock.calls[1][1].method).toBe('POST');
      expect(user.savedRecipes).toEqual([recipe]);
    }
  );
});

/**
 * KAN-155 — a 409 from POST /api/recipes is a REFUSAL, not a success.
 *
 * This file exists because of a single line that was correct when written and
 * silently became wrong:
 *
 *     if (!res.ok && res.status !== 409) { ...return false }
 *
 * The comment above it said "the current API never returns 409 (it upserts
 * instead of conflicting)", and while that held, letting 409 fall through to
 * `return true` was harmless. Then the ownership refusal moved from 500 to 409
 * (Backend #256) and the same line began reporting a rejected write as a
 * successful one — leaving the optimistic `is_public: true` on screen over a row
 * the server never stored. The user is told they published something they did
 * not.
 *
 * Nothing in the frontend changed to cause that. It broke because a downstream
 * contract moved, which is exactly the kind of break a unit test has to catch:
 * the type checker cannot see an HTTP status.
 */
describe('interpretSaveResponse (KAN-155)', () => {
  const res = (status: number, body: unknown) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });

  it('reports a 409 as a refusal, not a success', async () => {
    // The core regression. If this ever returns null (= "continue, it worked"),
    // the publish toggle stays on over a row the server refused to write.
    const outcome = await interpretSaveResponse(
      res(409, { error: 'refused', code: 'OWNERSHIP_OTHER_ACCOUNT' })
    );

    expect(outcome).not.toBeNull();
    expect(outcome?.ok).toBe(false);
  });

  it('surfaces the server code so the UI can pick the right message', async () => {
    for (const code of [
      'OWNERSHIP_OTHER_ACCOUNT',
      'OWNERSHIP_OTHER_GUEST_SESSION',
      'OWNERSHIP_ORPHANED_GUEST_ROW',
    ]) {
      const outcome = await interpretSaveResponse(res(409, { code }));
      expect(outcome?.refusal, code).toBe(code);
    }
  });

  it('recognises RECIPE_ALREADY_SAVED as a duplicate, not an ownership refusal', async () => {
    // KAN-241: before this fix, RECIPE_ALREADY_SAVED fell through to the generic
    // 'ownership' bucket, which toasted the wrong message and left a ghost in
    // localStorage. The code must map to 'duplicate' so the caller can clean up.
    const outcome = await interpretSaveResponse(
      res(409, { error: 'You already have this recipe saved.', code: 'RECIPE_ALREADY_SAVED' })
    );

    expect(outcome).toEqual({ ok: false, refusal: 'duplicate' });
  });

  it('degrades a 409 with no code to a generic ownership refusal', async () => {
    // A Backend older than the three-code split still answers a bare 409. It is
    // still a refusal — the absence of a code must never read as success.
    const outcome = await interpretSaveResponse(res(409, { error: 'refused' }));

    expect(outcome).toEqual({ ok: false, refusal: 'ownership' });
  });

  it('degrades an unrecognised 409 code to a generic ownership refusal', async () => {
    // A code from a Backend newer than this build.
    const outcome = await interpretSaveResponse(res(409, { code: 'OWNERSHIP_SOMETHING_FUTURE' }));

    expect(outcome).toEqual({ ok: false, refusal: 'ownership' });
  });

  it('treats a 409 with an unparseable body as a refusal, not a crash', async () => {
    const outcome = await interpretSaveResponse({
      ok: false,
      status: 409,
      json: async () => {
        throw new SyntaxError('not json');
      },
    });

    expect(outcome).toEqual({ ok: false, refusal: 'ownership' });
  });

  it('never reports an ownership refusal as a sync failure', async () => {
    // Would put the connection message back on a permission decision — the
    // original KAN-155 complaint.
    const outcome = await interpretSaveResponse(res(409, { code: 'OWNERSHIP_OTHER_ACCOUNT' }));

    expect(outcome?.refusal).not.toBe('sync');
  });

  it('still reports a non-409 server error as a sync failure', async () => {
    expect(await interpretSaveResponse(res(500, { error: 'boom' }))).toEqual({
      ok: false,
      refusal: 'sync',
    });
    expect(await interpretSaveResponse(res(400, { error: 'bad slug' }))).toEqual({
      ok: false,
      refusal: 'sync',
    });
  });

  // KAN-330: while the publish audit runs, Express answers every recipe write
  // with a 503 that names itself. That one is a pause, not a broken network;
  // any other 503 (an outage) keeps the connection advice.
  it('recognises the recipe write pause by its code', async () => {
    expect(
      await interpretSaveResponse(
        res(503, { error: 'Recipes are read-only for a few minutes.', code: 'RECIPE_WRITE_PAUSE' })
      )
    ).toEqual({ ok: false, refusal: 'paused' });
  });

  it('keeps a bare 503 as a sync failure', async () => {
    expect(await interpretSaveResponse(res(503, { error: 'upstream unavailable' }))).toEqual({
      ok: false,
      refusal: 'sync',
    });
    expect(
      await interpretSaveResponse({
        ok: false,
        status: 503,
        json: async () => {
          throw new SyntaxError('not json');
        },
      })
    ).toEqual({ ok: false, refusal: 'sync' });
  });

  it('returns null on success so the caller continues to the slug mirror-back', async () => {
    // KAN-149 (#3262): the server mints the slug and the caller must adopt it.
    // Short-circuiting a 201 here would silently break the View link.
    expect(await interpretSaveResponse(res(201, { id: 'r1', slug: 'vegan-cornbread' }))).toBeNull();
    expect(await interpretSaveResponse(res(200, { id: 'r1' }))).toBeNull();
  });
});

describe('recipeWithServerIdentity (KAN-265/KAN-289)', () => {
  const recipe = {
    id: 'guest-copy',
    name: 'Cornbread',
    description: '',
    prepTime: 10,
    cookTime: 20,
    servings: 4,
    ingredients: {},
    instructions: [],
    slug: 'old-slug',
  };

  it('mirrors the server slug and stable source id', () => {
    expect(
      recipeWithServerIdentity(recipe, {
        slug: 'server-slug',
        source_recipe_id: 'source-uuid-1',
      })
    ).toMatchObject({
      slug: 'server-slug',
      sourceRecipeId: 'source-uuid-1',
    });
  });

  it('clears a legacy self-source when the server clears the owned slug', () => {
    const response = { slug: null, is_public: false };
    const selfLinked = { ...recipe, sourceSlug: recipe.slug, is_public: true };
    expect(recipeWithServerIdentity(selfLinked, response)).toMatchObject({
      slug: undefined,
      sourceSlug: undefined,
      is_public: false,
    });
    expect(
      recipeWithServerIdentity({ ...selfLinked, sourceRecipeId: 'source-uuid' }, response)
        .sourceSlug
    ).toBe(recipe.slug);
  });

  it('clears a stale source id when the server returns null', () => {
    expect(
      recipeWithServerIdentity(
        { ...recipe, sourceRecipeId: 'deleted-source' },
        { source_recipe_id: null }
      ).sourceRecipeId
    ).toBeUndefined();
  });

  it('adopts first_published_at after the first publish', () => {
    const firstPublishedAt = '2026-09-28T18:20:00';

    expect(
      recipeWithServerIdentity(
        { ...recipe, is_public: true, first_published_at: null },
        { slug: 'server-slug', first_published_at: firstPublishedAt }
      )
    ).toMatchObject({
      slug: 'server-slug',
      first_published_at: firstPublishedAt,
    });
  });

  it('ignores malformed response identity fields', () => {
    expect(
      recipeWithServerIdentity(recipe, {
        slug: 42,
        source_recipe_id: { bad: true },
        origin: 'forged',
        is_public: 'yes',
      })
    ).toBe(recipe);
  });

  // KAN-330: the server decides both. A new row asked to be public comes back
  // private, and the toggle must show that; a finished generation comes back
  // labelled `generated`, which is what enables the toggle at all.
  it('mirrors the server origin and publish state', () => {
    expect(
      recipeWithServerIdentity(
        { ...recipe, is_public: true },
        { id: 'guest-copy', origin: 'generated', is_public: false }
      )
    ).toMatchObject({ origin: 'generated', is_public: false });
  });

  it('clears a client-side origin label the server did not keep', () => {
    expect(
      recipeWithServerIdentity({ ...recipe, origin: 'generated' }, { origin: null }).origin
    ).toBeUndefined();
  });
});

// KAN-330: adding to a cookbook first saves the recipe, then posts the
// membership. When the save never landed (connection, write pause) the
// membership would reference a row the server does not have.
//
// KAN-333: a duplicate refusal does not mean the server has THIS id. It means
// another row with the same source identity exists under its own server id, so
// posting a membership for this id points at a recipe that was never stored.
describe('shouldWriteCookbookMembership', () => {
  it('writes only after a save that landed', () => {
    expect(shouldWriteCookbookMembership({ ok: true })).toBe(true);
    expect(shouldWriteCookbookMembership({ ok: true, alreadySaved: true })).toBe(true);
  });

  it('skips when the server may not hold this id', () => {
    expect(shouldWriteCookbookMembership({ ok: false, refusal: 'duplicate' })).toBe(false);
    expect(shouldWriteCookbookMembership({ ok: false, refusal: 'sync' })).toBe(false);
    expect(shouldWriteCookbookMembership({ ok: false, refusal: 'paused' })).toBe(false);
    expect(shouldWriteCookbookMembership({ ok: false, refusal: 'ownership' })).toBe(false);
  });
});

// KAN-333: the membership request's answer used to be ignored, so a refused
// or failed write still closed the cookbook modal as if it had stuck.
describe('interpretMembershipResponse (KAN-333)', () => {
  it('reports a stored membership change as ok', () => {
    expect(interpretMembershipResponse({ ok: true, status: 201 })).toEqual({ ok: true });
    expect(interpretMembershipResponse({ ok: true, status: 204 })).toEqual({ ok: true });
  });

  // The Backend answers a removal of a recipe that is not in the cookbook
  // with 200; its only 404 is "cookbook not found in the caller's scope"
  // (collections_api_bp.remove_recipe_from_collection), e.g. a lapsed session.
  // That removal did not happen, so it must not read as done.
  it('reports a removal the server answered 404 as unsynced', () => {
    expect(interpretMembershipResponse({ ok: false, status: 404 })).toEqual({
      ok: false,
      refusal: 'sync',
    });
  });

  it('reports any other answer, or none, as unsynced', () => {
    for (const res of [{ ok: false, status: 404 }, { ok: false, status: 500 }, null]) {
      expect(interpretMembershipResponse(res)).toEqual({ ok: false, refusal: 'sync' });
    }
    expect(interpretMembershipResponse({ ok: false, status: 503 })).toEqual({
      ok: false,
      refusal: 'sync',
    });
    expect(interpretMembershipResponse(null)).toEqual({ ok: false, refusal: 'sync' });
  });
});

/**
 * The ghost-cleanup undo must fire ONLY for a ghost.
 *
 * saveRecipeDetailed removes the local row when the server answers 409
 * duplicate. That is correct for SsrEntryService, the one caller that mints a
 * fresh UUID before saving. Every other caller passes an id that is already a
 * real local row, and for those the same line deletes the user's recipe.
 *
 * saveNotes() (recipe-view.base.ts) is the reachable case: it re-saves an
 * existing recipe, ignores the return value, closes the editor and reports
 * success. A duplicate 409 there is reachable whenever the local id has
 * diverged from the server's — which is exactly the state this cleanup leaves
 * behind until the next hydrate. The failure is therefore self-perpetuating:
 * the cleanup creates the divergence that makes the next notes edit destructive.
 */
describe('shouldUndoOptimisticSave (KAN-241)', () => {
  it('undoes the write for a ghost — a duplicate on an id that was not already saved', () => {
    // The SsrEntryService path: buildSavedRecipeFromPublic minted a fresh UUID,
    // the optimistic write added a row nothing else references, and the server
    // refused it as a duplicate. That row must go.
    expect(shouldUndoOptimisticSave('duplicate', false)).toBe(true);
  });

  it('does NOT undo when the id was already a saved row', () => {
    // The saveNotes() path, and the one that makes this a data-loss bug rather
    // than a tidiness question: the row is the user's real recipe, and the only
    // thing that happened is that the server refused a duplicate write.
    // Removing it deletes their recipe while saveNotes closes the editor and
    // reports success.
    expect(shouldUndoOptimisticSave('duplicate', true)).toBe(false);
  });

  it('never undoes for a non-duplicate refusal, saved or not', () => {
    // Ownership refusals are KAN-155 territory with their own lifecycle, and a
    // sync failure must leave the offline-first local row alone — that row is
    // the whole point of writing localStorage first.
    for (const refusal of ['ownership', 'sync', undefined] as const) {
      expect(shouldUndoOptimisticSave(refusal, false), `${refusal}/new`).toBe(false);
      expect(shouldUndoOptimisticSave(refusal, true), `${refusal}/existing`).toBe(false);
    }
  });
});

// KAN-333 / pr-gate R1-3: a cookbook change the server did not take used to
// stay on screen, so reopening the dialog saw it as made and saving again
// sent nothing. The constructor needs change-detection wiring this setup
// lacks (see interpretSaveResponse), so the methods run on a bare instance.
describe('cookbook membership changes the server does not take (KAN-333)', () => {
  type Book = { id: string; recipeIds: string[] };
  const recipe = { id: 'r1', name: 'Cornbread' } as Recipe;

  type Answer = { ok: boolean; status: number } | 'throw' | (() => Promise<unknown>);
  const setup = (recipeIds: string[], answer: Answer) => {
    let books: Book[] = [{ id: 'cb1', recipeIds: [...recipeIds] }];
    const user = () => ({ cookbooks: books }) as unknown as User;
    // AuthService matches a recipe to a saved one by id or by name, and the
    // cookbook then holds the saved recipe's id.
    const cookbookRecipeIdFor = (r: Recipe) => (r.name === 'Saved twin' ? 'existing' : r.id);
    const auth = {
      currentUser: () => user(),
      cookbookRecipeIdFor,
      addRecipeToCookbook: (id: string, r: Recipe) => {
        const rid = cookbookRecipeIdFor(r);
        books = books.map((b) =>
          b.id === id && !b.recipeIds.includes(rid) ? { ...b, recipeIds: [...b.recipeIds, rid] } : b
        );
      },
      removeRecipeFromCookbook: (id: string, rid: string) => {
        books = books.map((b) =>
          b.id === id ? { ...b, recipeIds: b.recipeIds.filter((x) => x !== rid) } : b
        );
      },
      setCookbookMembership: (id: string, rid: string, present: boolean) => {
        books = books.map((b) => {
          if (b.id !== id) return b;
          const without = b.recipeIds.filter((x) => x !== rid);
          return { ...b, recipeIds: present ? [...without, rid] : without };
        });
      },
    };
    const fetch = vi.fn(() =>
      typeof answer === 'function'
        ? answer()
        : answer === 'throw'
          ? Promise.reject(new Error('offline'))
          : Promise.resolve(answer)
    );
    const service = Object.assign(Object.create(PersistenceService.prototype), {
      auth,
      _fetch: fetch,
      _apiSaveRecipe: vi.fn().mockResolvedValue({ ok: true }),
      // Field initializers do not run on a bare instance.
      _membership: new Map(),
      _membershipOpSeq: 0,
    }) as PersistenceService;
    return { service, fetch, ids: () => books[0].recipeIds };
  };

  it('puts the cookbook back when an add fails, so saving again sends the request', async () => {
    const { service, fetch, ids } = setup([], { ok: false, status: 500 });
    expect((await service.addRecipeToCookbook('cb1', recipe)).ok).toBe(false);
    expect(ids()).toEqual([]);

    await service.addRecipeToCookbook('cb1', recipe);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('puts the cookbook back when a removal does not reach the server', async () => {
    const { service, ids } = setup(['r0', 'r1'], 'throw');
    expect((await service.removeRecipeFromCookbook('cb1', 'r1')).ok).toBe(false);
    expect(ids()).toEqual(['r0', 'r1']);
  });

  // pr-gate R3: the dialog can reopen while a request is pending. Undoing a
  // failure must touch only that recipe, and never a newer change to it.
  const later = () => {
    let settle!: (v: unknown) => void;
    const promise = new Promise((resolve) => (settle = resolve));
    return { promise, settle };
  };

  it('undoes only the failed recipe, keeping one added meanwhile', async () => {
    const slow = later();
    const answers = [() => slow.promise, () => Promise.resolve({ ok: true, status: 201 })];
    const { service, ids } = setup([], () => answers.shift()!());
    const first = service.addRecipeToCookbook('cb1', recipe);
    await vi.waitFor(() => expect(ids()).toEqual(['r1']));
    await service.addRecipeToCookbook('cb1', { id: 'r2', name: 'Chili' } as Recipe);
    slow.settle({ ok: false, status: 500 });
    await first;
    expect(ids()).toEqual(['r2']);
  });

  it('does not undo a failure that a newer change to the same recipe overtook', async () => {
    const slow = later();
    const answers = [
      () => slow.promise,
      () => Promise.resolve({ ok: true, status: 200 }),
      () => Promise.resolve({ ok: true, status: 201 }),
    ];
    const { service, ids } = setup([], () => answers.shift()!());
    const first = service.addRecipeToCookbook('cb1', recipe);
    await vi.waitFor(() => expect(ids()).toEqual(['r1']));
    await service.removeRecipeFromCookbook('cb1', 'r1');
    await service.addRecipeToCookbook('cb1', recipe);
    slow.settle({ ok: false, status: 500 });
    await first;
    expect(ids()).toEqual(['r1']);
  });

  it('leaves a recipe out when an add and then its removal both fail', async () => {
    const slowAdd = later();
    const slowRemove = later();
    const answers = [() => slowAdd.promise, () => slowRemove.promise];
    const { service, ids } = setup([], () => answers.shift()!());
    const adding = service.addRecipeToCookbook('cb1', recipe);
    await vi.waitFor(() => expect(ids()).toEqual(['r1']));
    const removing = service.removeRecipeFromCookbook('cb1', 'r1');
    slowAdd.settle({ ok: false, status: 500 });
    slowRemove.settle({ ok: false, status: 500 });
    await Promise.all([adding, removing]);
    expect(ids()).toEqual([]);
  });

  it('undoes the id the cookbook holds when the recipe matched a saved one by name', async () => {
    const { service, ids } = setup([], { ok: false, status: 500 });
    await service.addRecipeToCookbook('cb1', { id: 'new', name: 'Saved twin' } as Recipe);
    expect(ids()).toEqual([]);
  });

  it('keeps a change the server took', async () => {
    const { service, ids } = setup([], { ok: true, status: 201 });
    expect((await service.addRecipeToCookbook('cb1', recipe)).ok).toBe(true);
    expect(ids()).toEqual(['r1']);
  });
});
