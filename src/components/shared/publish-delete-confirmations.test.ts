/**
 * KAN-289 — confirmation before a recipe's public page goes away.
 *
 * Adam's decision (2026-09-28, GH tasteslikegood.com#287), after the zucchini
 * poppers page was stranded: the SPA dropped the recipe from the kitchen before
 * the server answered, so a still-public row lost the toggle that unpublishes it.
 *
 *  - Unpublish: a dialog with an "Unpublish this recipe anyway" checkbox.
 *  - Delete a published recipe: refused, message only, no shortcut.
 *  - Delete a once-published recipe: irreversible warning, type the slug.
 *  - Delete a never-published recipe: the ordinary recycle-bin confirmation.
 *  - Nothing leaves the kitchen until the server agreed to the DELETE.
 */
import '@angular/compiler';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { ElementRef } from '@angular/core';
import {
  DELETE_CANONICAL_LOCK_REFUSAL,
  DELETE_PUBLISHED_REFUSAL,
  DELETE_SYNC_FAILURE,
  PersistenceService,
  interpretDeleteResponse,
} from '../../services/persistence.service';
import {
  KitchenComponent,
  deleteModeFor,
  retiringConfirmationText,
} from '../kitchen/kitchen.component';
import { hasEverBeenPublished, recipeFromRow, type RecipeRow } from '../../utils/recipe-row';
import type { Recipe } from '../../recipe.types';
import { fenceResponse } from '../../services/recipe-write.test-helpers';
import { DialogFocusDirective } from './dialog-focus.directive';

const recipe = (over: Partial<Recipe> = {}): Recipe =>
  ({ id: 'r1', name: 'Vegan Zucchini Poppers', ...over }) as Recipe;

const res = (status: number, body?: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => {
    if (body === undefined) throw new SyntaxError('no body');
    return body;
  },
});

describe('interpretDeleteResponse', () => {
  it('lets the local delete proceed on success', async () => {
    expect(await interpretDeleteResponse(res(200, {}))).toEqual({ ok: true });
  });

  it('treats 404 as already gone server-side', async () => {
    expect(await interpretDeleteResponse(res(404, { error: 'Recipe not found' }))).toEqual({
      ok: true,
    });
  });

  it('reports the KAN-288 409 as a refusal carrying the server text', async () => {
    const outcome = await interpretDeleteResponse(res(409, { error: 'Unpublish it first.' }));
    expect(outcome).toEqual({ ok: false, message: 'Unpublish it first.' });
  });

  it('falls back to the client refusal text when the 409 has no body', async () => {
    expect(await interpretDeleteResponse(res(409))).toEqual({
      ok: false,
      message: DELETE_PUBLISHED_REFUSAL,
    });
  });

  it('falls back to a non-retry refusal when the 400 canonical lock has no JSON body', async () => {
    // KAN-291: "check your connection and try again" invited a retry that can
    // never succeed; the lock is a deliberate refusal like the 409.
    const outcome = await interpretDeleteResponse(res(400));
    expect(outcome).toEqual({ ok: false, message: DELETE_CANONICAL_LOCK_REFUSAL });
    expect(DELETE_CANONICAL_LOCK_REFUSAL).not.toMatch(/connection|try again/i);
  });

  it('never reads a server error as success', async () => {
    for (const status of [401, 403, 500, 502]) {
      expect(await interpretDeleteResponse(res(status, {})), String(status)).toEqual({
        ok: false,
        message: DELETE_SYNC_FAILURE,
      });
    }
  });
});

describe('PersistenceService.deleteRecipe ordering', () => {
  // The real service registers an effect() in its constructor, so call the
  // method against a minimal `this` instead (same reason as interpretSaveResponse).
  const run = (fetchImpl: () => Promise<unknown>) => {
    const auth = {
      currentUser: () => ({ id: 'u1', savedRecipes: [] }),
      deleteRecipe: vi.fn(),
      sessionGeneration: () => 0,
    };
    const self = Object.assign(Object.create(PersistenceService.prototype), {
      auth,
      _fetch: vi.fn(fetchImpl).mockResolvedValueOnce(fenceResponse(recipe())),
    });
    const call = PersistenceService.prototype.deleteRecipe.call(
      self as unknown as PersistenceService,
      'r1'
    );
    return { auth, self, call };
  };

  it('keeps the recipe (and its cookbook membership) when the server refuses', async () => {
    const { auth, call } = run(async () => res(409, { error: 'published' }));
    expect(await call).toEqual({ ok: false, message: 'published' });
    expect(auth.deleteRecipe).not.toHaveBeenCalled();
  });

  it('keeps the recipe when the request never reaches the server', async () => {
    const { auth, call } = run(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await call).toEqual({ ok: false, message: DELETE_SYNC_FAILURE });
    expect(auth.deleteRecipe).not.toHaveBeenCalled();
  });

  it('moves the recipe to the recycle bin only after the server deleted it', async () => {
    const { auth, self, call } = run(async () => res(200, {}));
    expect(await call).toEqual({ ok: true });
    expect(self._fetch).toHaveBeenCalledWith('/api/recipes/r1/write', {
      method: 'DELETE',
      redirect: 'error',
      signal: expect.any(AbortSignal),
      headers: { 'X-Recipe-Revision': expect.any(String) },
    });
    expect(auth.deleteRecipe).toHaveBeenCalledWith('r1');
  });
});

describe('deleteModeFor', () => {
  it('refuses a published recipe', () => {
    expect(deleteModeFor(recipe({ is_public: true, slug: 'vegan-zucchini-poppers' }))).toBe(
      'published'
    );
  });

  it('asks for the irreversible confirmation once a recipe has been published', () => {
    expect(
      deleteModeFor(
        recipe({
          is_public: false,
          slug: 'vegan-zucchini-poppers',
          first_published_at: '2026-08-12T10:00:00',
        })
      )
    ).toBe('retiring');
  });

  it('uses the recycle bin confirmation for a never-published recipe', () => {
    expect(deleteModeFor(recipe({ first_published_at: null }))).toBe('bin');
    expect(deleteModeFor(recipe({ first_published_at: null, slug_reserved: false }))).toBe('bin');
  });

  it('asks for the irreversible confirmation when the slug is reserved (KAN-291)', () => {
    // A KAN-288 owner marker: never published, but the delete makes it permanent.
    expect(
      deleteModeFor(recipe({ slug: 'draft-slug', first_published_at: null, slug_reserved: true }))
    ).toBe('retiring');
  });

  it('asks for the slug, or the name when a published recipe somehow has none', () => {
    expect(retiringConfirmationText(recipe({ slug: 'vegan-zucchini-poppers' }))).toBe(
      'vegan-zucchini-poppers'
    );
    expect(retiringConfirmationText(recipe({ first_published_at: '2026-08-12' }))).toBe(
      'Vegan Zucchini Poppers'
    );
  });
});

describe('KitchenComponent pending delete', () => {
  it('does not dismiss a delete that the server may already complete', () => {
    const showDeleteConfirmation = { set: vi.fn() };
    const recipeToDelete = { set: vi.fn() };
    const deleteConfirmationTyped = { set: vi.fn() };
    const deleteError = { set: vi.fn() };

    KitchenComponent.prototype.cancelDeleteRecipe.call({
      deleteInFlight: () => true,
      showDeleteConfirmation,
      recipeToDelete,
      deleteConfirmationTyped,
      deleteError,
    } as unknown as KitchenComponent);

    expect(showDeleteConfirmation.set).not.toHaveBeenCalled();
    expect(recipeToDelete.set).not.toHaveBeenCalled();
  });
});

describe('DialogFocusDirective', () => {
  it('focuses the dialog, traps Tab, and restores the opener', async () => {
    const document = { activeElement: null as unknown };
    const focusable = () => {
      const element = {
        isConnected: true,
        focus: vi.fn(() => {
          document.activeElement = element;
        }),
      };
      return element;
    };
    const opener = focusable();
    const first = focusable();
    const last = focusable();
    document.activeElement = opener;

    const host = {
      querySelector: vi.fn(() => first),
      querySelectorAll: vi.fn(() => [first, last]),
      contains: vi.fn((element: unknown) => element === first || element === last),
      focus: vi.fn(),
    };
    const directive = new DialogFocusDirective(
      new ElementRef(host as unknown as HTMLElement),
      document as unknown as Document
    );

    directive.ngAfterViewInit();
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(first.focus).toHaveBeenCalledOnce();

    document.activeElement = last;
    const tab = {
      key: 'Tab',
      shiftKey: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent;
    directive.onKeydown(tab);
    expect(tab.preventDefault).toHaveBeenCalledOnce();
    expect(first.focus).toHaveBeenCalledTimes(2);

    directive.ngOnDestroy();
    expect(opener.focus).toHaveBeenCalledOnce();
  });
});

describe('hasEverBeenPublished', () => {
  it('trusts first_published_at when the Backend sends it', () => {
    expect(hasEverBeenPublished({ first_published_at: '2026-08-12' })).toBe(true);
    // A private row can carry an unvalidated payload slug; the column wins.
    expect(hasEverBeenPublished({ first_published_at: null, slug: 'x' })).toBe(false);
  });

  it('falls back to slug or public flag on a Backend predating the column', () => {
    expect(hasEverBeenPublished({ slug: 'vegan-zucchini-poppers' })).toBe(true);
    expect(hasEverBeenPublished({ is_public: true })).toBe(true);
    expect(hasEverBeenPublished({})).toBe(false);
  });

  it('comes through recipeFromRow from the row, not the blob', () => {
    const row = {
      id: 'r1',
      data: recipe(),
      slug: 'vegan-zucchini-poppers',
      is_public: false,
      is_canonical: false,
      first_published_at: '2026-08-12T10:00:00',
    } as RecipeRow;
    expect(recipeFromRow(row).first_published_at).toBe('2026-08-12T10:00:00');

    const { first_published_at: _omit, ...legacy } = row;
    void _omit;
    expect('first_published_at' in recipeFromRow(legacy as RecipeRow)).toBe(false);
  });

  it('carries slug_reserved from the row, and leaves it unset when absent', () => {
    const row = {
      id: 'r1',
      data: recipe(),
      slug: 'draft-slug',
      is_public: false,
      is_canonical: false,
      first_published_at: null,
      slug_reserved: true,
    } as RecipeRow;
    expect(recipeFromRow(row).slug_reserved).toBe(true);

    const { slug_reserved: _omit, ...legacy } = row;
    void _omit;
    expect('slug_reserved' in recipeFromRow(legacy as RecipeRow)).toBe(false);
  });
});

describe('dialog templates', () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

  it('renders the unpublish dialog on every surface with a publish toggle', () => {
    for (const rel of [
      '../generator/generator.component.html',
      '../recipe-detail/recipe-detail.component.html',
    ]) {
      const html = read(rel);
      expect(html, rel).toMatch(
        /<app-unpublish-confirm[\s\S]*\(confirmed\)="confirmUnpublish\(\)"/
      );
      expect(html, rel).toMatch(/\(cancelled\)="cancelUnpublish\(\)"/);
    }
  });

  it('keeps Unpublish disabled until the checkbox is ticked', () => {
    const src = read('./unpublish-confirm.component.ts');
    expect(src).toContain('Unpublish this recipe anyway');
    expect(src).toMatch(
      /\(click\)="!checkingPublication\(\) && confirmed\.emit\(\)"\s+\[disabled\]="!acknowledged\(\)"/
    );
  });

  it('traps and restores focus for both new dialogs', () => {
    const unpublish = read('./unpublish-confirm.component.ts');
    const kitchen = read('../kitchen/kitchen.component.html');
    expect(unpublish).toContain('appDialogFocus');
    expect(unpublish).toContain('data-dialog-initial-focus');
    expect(kitchen).toContain('appDialogFocus');
    expect(kitchen).toContain('data-dialog-initial-focus');
  });

  it('offers no shortcut from the published-delete refusal', () => {
    const html = read('../kitchen/kitchen.component.html');
    const published = html.slice(
      html.indexOf("@case ('published')"),
      html.indexOf("@case ('retiring')")
    );
    expect(published).toContain('Unpublish');
    expect(published).not.toMatch(/<a\b|routerLink|togglePublic|\(click\)/);
    expect(html).toContain('This action is NOT reversible.');
    expect(html).toMatch(/\[disabled\]="!canConfirmDelete\(\)"/);
  });
});
