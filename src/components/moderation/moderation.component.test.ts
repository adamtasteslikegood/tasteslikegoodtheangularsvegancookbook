/**
 * KAN-356 (R13) — which actions a moderation row offers, and its state line.
 */
import '@angular/compiler';
import {
  Injector,
  runInInjectionContext,
  signal,
  ɵChangeDetectionScheduler,
  ɵEffectScheduler,
} from '@angular/core';
import { describe, expect, it, vi } from 'vitest';
import { ModerationComponent, rowActions, rowStateLine } from './moderation.component';
import { AuthService } from '../../services/auth.service';
import { FeedbackService, type ModerationRow } from '../../services/feedback.service';
import type { User } from '../../auth.types';

const row = (fields: Partial<ModerationRow> = {}): ModerationRow => ({
  id: 1,
  stars: 4,
  note: null,
  note_status: null,
  entry_hidden: false,
  created_at: '2026-10-13T09:00:00',
  hidden_at: null,
  deleted_at: null,
  recipe: { id: 'pub-1', name: 'Thai Peanut Noodles', slug: 'thai', is_public: true },
  user: {
    name: 'Sam',
    email: 'sam@example.com',
    created_at: null,
    account_new: false,
    feedback_trusted: false,
    is_author: false,
  },
  ...fields,
});

const names = (r: ModerationRow) => rowActions(r).map((a) => a.action);

const moderator = (id = 'mod-1') =>
  ({ id, name: 'Mod', isGuest: false, authProvider: 'google' }) as User;

/**
 * Builds the component against local fakes. The effect scheduler is a no-op,
 * so a test calls `syncSession()` to play the effect's part, and can look at
 * the page between a session change and that effect.
 */
const create = (feedback: Record<string, unknown>, initialUser: User | null = moderator()) => {
  const user = signal<User | null>(initialUser);
  const sessionGeneration = signal(1);
  const authLoading = signal(false);
  const injector = Injector.create({
    providers: [
      { provide: AuthService, useValue: { currentUser: user, sessionGeneration, authLoading } },
      { provide: FeedbackService, useValue: feedback },
      { provide: ɵChangeDetectionScheduler, useValue: { notify: () => {}, runningTick: false } },
      {
        provide: ɵEffectScheduler,
        useValue: { add: () => {}, schedule: () => {}, remove: () => {}, flush: () => {} },
      },
    ],
  });
  const component = runInInjectionContext(injector, () => new ModerationComponent());
  return { component, user, sessionGeneration, authLoading, injector };
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

const emptyLists = { held: [], published_without_review: [], hidden_and_deleted: [] };

describe('moderation lookup after reload', () => {
  it('pages approved and stars-only rows and uses the existing hide actions', async () => {
    const stars = row({ id: 2 });
    const approved = row({ note: 'A tested note', note_status: 'approved' });
    const feedback = {
      moderationLists: vi.fn().mockResolvedValue({
        kind: 'ok',
        lists: { held: [], published_without_review: [], hidden_and_deleted: [] },
      }),
      moderationLookup: vi
        .fn()
        .mockResolvedValueOnce({ kind: 'ok', page: { entries: [stars], next_before: 2 } })
        .mockResolvedValueOnce({ kind: 'error' })
        .mockResolvedValueOnce({ kind: 'ok', page: { entries: [approved], next_before: null } }),
      moderate: vi
        .fn()
        .mockResolvedValueOnce({ ok: true, row: { ...stars, entry_hidden: true } })
        .mockResolvedValueOnce({ ok: true, row: { ...approved, note_status: 'hidden' } }),
    };
    const { component } = create(feedback);
    await component.reload();
    expect(component.lists()?.held).toEqual([]);
    await component.lookUp(' thai ');
    expect(feedback.moderationLookup).toHaveBeenCalledWith('thai', null);
    expect(names(component.lookupPage()!.entries[0])).toEqual(['hide-entry']);
    await component.run(component.lookupPage()!.entries[0], 'hide-entry');
    expect(feedback.moderate).toHaveBeenCalledWith(2, 'hide-entry');
    expect(component.lookupPage()?.entries[0].entry_hidden).toBe(true);

    await component.lookUp(component.lookupSlug(), component.lookupPage()!.next_before);
    expect(feedback.moderationLookup).toHaveBeenLastCalledWith('thai', 2);
    expect(component.lookupStatus()).toBe('ready');
    expect(component.lookupPageError()).toBe(true);
    expect(component.lookupPage()).toEqual({
      entries: [{ ...stars, entry_hidden: true }],
      next_before: 2,
    });

    await component.lookUp(component.lookupSlug(), component.lookupPage()!.next_before);
    expect(feedback.moderationLookup).toHaveBeenLastCalledWith('thai', 2);
    expect(component.lookupPageError()).toBe(false);
    expect(component.lookupPage()?.entries.map((entry) => entry.id)).toEqual([2, 1]);
    expect(component.lookupPage()?.next_before).toBeNull();
    expect(names(component.lookupPage()!.entries[1])).toEqual(['hide-note', 'hide-entry']);
    await component.run(component.lookupPage()!.entries[1], 'hide-note');
    expect(feedback.moderate).toHaveBeenCalledWith(1, 'hide-note');
    expect(component.lookupPage()?.entries[1].note_status).toBe('hidden');
  });
});

type Change = 'account' | 'same-account renewal' | 'sign-out' | 'guest';
const changes: Change[] = ['account', 'same-account renewal', 'sign-out', 'guest'];

const applyChange = (
  change: Change,
  user: ReturnType<typeof create>['user'],
  sessionGeneration: ReturnType<typeof create>['sessionGeneration']
) => {
  if (change === 'account') user.set(moderator('mod-2'));
  if (change === 'sign-out') user.set(null);
  if (change === 'guest') user.set({ id: 'g-1', isGuest: true, authProvider: 'guest' } as User);
  sessionGeneration.update((n) => n + 1);
  if (change === 'same-account renewal') user.set(moderator());
};

describe('moderation session boundary', () => {
  const held = row({ id: 7, note: 'old account note', note_status: 'held' });
  const oldLists = { held: [held], published_without_review: [], hidden_and_deleted: [] };

  const loaded = async (feedback: Record<string, unknown> = {}) => {
    const made = create({
      moderationLists: vi.fn().mockResolvedValue({ kind: 'ok', lists: oldLists }),
      moderationLookup: vi.fn().mockResolvedValue({
        kind: 'ok',
        page: { entries: [held], next_before: 7 },
      }),
      moderate: vi.fn().mockResolvedValue({ ok: false, message: 'Nope.' }),
      ...feedback,
    });
    made.component.syncSession();
    await settle();
    expect(made.component.view()).toBe('ready');
    return made;
  };

  it.each(changes)('hides lists, lookup, results and flags at once after %s', async (change) => {
    const { component, user, sessionGeneration } = await loaded();
    await component.lookUp('thai');
    await component.run(held, 'approve');
    component.confirming.set(7);
    expect(component.results()[7]).toBe('Nope.');

    applyChange(change, user, sessionGeneration);
    // Before the effect runs, nothing from the old session is on the page.
    expect(component.view()).toBe('loading');

    component.syncSession();
    expect(component.lists()).toBeNull();
    expect(component.lookupPage()).toBeNull();
    expect(component.lookupStatus()).toBe('idle');
    expect(component.lookupSlug()).toBe('');
    expect(component.lookupPageError()).toBe(false);
    expect(component.results()).toEqual({});
    expect(component.confirming()).toBeNull();
    expect(component.busy()).toBeNull();
  });

  it.each(changes)('drops a list load that lands after %s', async (change) => {
    const first = deferred<unknown>();
    const lists = vi.fn().mockReturnValueOnce(first.promise);
    const { component, user, sessionGeneration } = create({ moderationLists: lists });
    component.syncSession();
    applyChange(change, user, sessionGeneration);
    lists.mockResolvedValueOnce({ kind: 'ok', lists: emptyLists });
    component.syncSession();
    first.resolve({ kind: 'ok', lists: oldLists });
    await settle();

    expect(component.lists()?.held ?? []).toEqual([]);
    if (change === 'account' || change === 'same-account renewal') {
      expect(component.view()).toBe('ready');
    } else {
      expect(component.view()).toBe('refused');
    }
  });

  it('drops a list load that lands after the page was left', async () => {
    const first = deferred<unknown>();
    const { component, injector } = create({ moderationLists: () => first.promise });
    component.syncSession();
    (injector as unknown as { destroy(): void }).destroy();
    first.resolve({ kind: 'ok', lists: oldLists });
    await settle();
    expect(component.lists()).toBeNull();
  });

  it.each(changes)('drops a lookup that lands after %s', async (change) => {
    const pending = deferred<unknown>();
    const { component, user, sessionGeneration } = await loaded({
      moderationLookup: () => pending.promise,
    });
    const looking = component.lookUp('thai');
    applyChange(change, user, sessionGeneration);
    component.syncSession();
    pending.resolve({ kind: 'ok', page: { entries: [held], next_before: null } });
    await looking;

    expect(component.lookupPage()).toBeNull();
    expect(component.lookupStatus()).toBe('idle');
    expect(component.lookupSlug()).toBe('');
  });

  it.each(changes)('drops an older-feedback page that fails after %s', async (change) => {
    const older = deferred<unknown>();
    const lookup = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'ok', page: { entries: [held], next_before: 7 } })
      .mockReturnValueOnce(older.promise);
    const { component, user, sessionGeneration } = await loaded({ moderationLookup: lookup });
    await component.lookUp('thai');
    const paging = component.lookUp('thai', 7);
    applyChange(change, user, sessionGeneration);
    component.syncSession();
    older.resolve({ kind: 'error' });
    await paging;

    expect(component.lookupPage()).toBeNull();
    expect(component.lookupPageError()).toBe(false);
    expect(component.lookupStatus()).toBe('idle');
  });

  it('lets the new session look up while the old lookup is still out', async () => {
    const old = deferred<unknown>();
    const lookup = vi
      .fn()
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ kind: 'ok', page: { entries: [], next_before: null } });
    const { component, user, sessionGeneration } = await loaded({ moderationLookup: lookup });
    void component.lookUp('thai');
    applyChange('account', user, sessionGeneration);
    component.syncSession();
    await settle();
    await component.lookUp('curry');
    old.resolve({ kind: 'ok', page: { entries: [held], next_before: 7 } });
    await settle();

    expect(lookup).toHaveBeenLastCalledWith('curry', null);
    expect(component.lookupSlug()).toBe('curry');
    expect(component.lookupPage()).toEqual({ entries: [], next_before: null });
  });

  it.each(changes)('drops an action result that lands after %s', async (change) => {
    const pending = deferred<unknown>();
    const { component, user, sessionGeneration } = await loaded({
      moderate: () => pending.promise,
    });
    await component.lookUp('thai');
    const acting = component.run(held, 'approve');
    expect(component.busy()).toBe(7);
    applyChange(change, user, sessionGeneration);
    component.syncSession();
    pending.resolve({ ok: true, row: { ...held, note_status: 'approved' } });
    await acting;

    expect(component.results()).toEqual({});
    expect(component.lookupPage()).toBeNull();
    expect(component.lists()?.held.some((r) => r.note_status === 'approved') ?? false).toBe(false);
  });

  it('does not let an old action clear a newer action as it finishes', async () => {
    const old = deferred<unknown>();
    const fresh = deferred<unknown>();
    const moderate = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const { component, user, sessionGeneration } = await loaded({ moderate });
    void component.run(held, 'approve');
    applyChange('account', user, sessionGeneration);
    component.syncSession();
    await settle();
    expect(component.busy()).toBeNull();

    const newer = row({ id: 9, note: 'x', note_status: 'held' });
    const acting = component.run(newer, 'reject');
    expect(component.busy()).toBe(9);
    old.resolve({ ok: false, message: 'Old.' });
    await settle();
    expect(component.busy()).toBe(9);
    expect(component.results()).toEqual({});

    fresh.resolve({ ok: false, message: 'Newer.' });
    await acting;
    expect(component.busy()).toBeNull();
    expect(component.results()).toEqual({ 9: 'Newer.' });
  });

  it.each([
    ['nobody', null],
    ['a guest', { id: 'g-1', isGuest: true, authProvider: 'guest' } as User],
  ])('shows the refusal to %s without asking the server', async (_who, who) => {
    const lists = vi.fn();
    const { component } = create({ moderationLists: lists }, who);
    component.syncSession();
    await settle();
    expect(lists).not.toHaveBeenCalled();
    expect(component.view()).toBe('refused');
  });

  it('waits for the startup auth check before loading', async () => {
    const lists = vi.fn().mockResolvedValue({ kind: 'ok', lists: emptyLists });
    const { component, authLoading } = create({ moderationLists: lists });
    authLoading.set(true);
    component.syncSession();
    await settle();
    expect(lists).not.toHaveBeenCalled();
    expect(component.view()).toBe('loading');

    authLoading.set(false);
    component.syncSession();
    await settle();
    expect(lists).toHaveBeenCalledTimes(1);
    expect(component.view()).toBe('ready');
  });

  it('still shows a server refusal to a signed-in account', async () => {
    const { component } = create({
      moderationLists: vi.fn().mockResolvedValue({ kind: 'refused' }),
    });
    component.syncSession();
    await settle();
    expect(component.view()).toBe('refused');
    expect(component.lists()).toBeNull();
  });
});

describe('rowActions', () => {
  it('offers approve, reject and hide for a held note', () => {
    expect(names(row({ note: 'x', note_status: 'held' }))).toEqual([
      'approve',
      'reject',
      'hide-entry',
    ]);
  });

  it('offers hide note and hide entry for a published note', () => {
    expect(names(row({ note: 'x', note_status: 'published' }))).toEqual([
      'hide-note',
      'hide-entry',
    ]);
    expect(names(row({ note: 'x', note_status: 'approved' }))).toEqual(['hide-note', 'hide-entry']);
  });

  it('offers only hide entry for stars without a note', () => {
    expect(names(row())).toEqual(['hide-entry']);
  });

  it('offers show again for a hidden entry or a hidden note', () => {
    expect(names(row({ entry_hidden: true }))).toEqual(['show-again']);
    expect(names(row({ note: 'x', note_status: 'hidden' }))).toEqual(['show-again']);
  });

  it('never acts on an entry the cook deleted', () => {
    expect(rowActions(row({ deleted_at: '2026-10-14T10:00:00', note_status: 'held' }))).toEqual([]);
  });

  it('asks before hiding a whole entry, and only then', () => {
    for (const a of rowActions(row({ note: 'x', note_status: 'held' }))) {
      expect(!!a.confirm).toBe(a.action === 'hide-entry');
    }
  });
});

describe('rowStateLine', () => {
  it('names a cook deletion first', () => {
    expect(rowStateLine(row({ deleted_at: '2026-10-12T10:00:00', entry_hidden: true }))).toMatch(
      /^deleted by the cook 1[12] October$/
    );
  });

  it('says what was hidden, with the day when known', () => {
    expect(rowStateLine(row({ entry_hidden: true, hidden_at: '2026-10-12T12:00:00' }))).toMatch(
      /^entry hidden 1[12] October$/
    );
    expect(rowStateLine(row({ note: 'x', note_status: 'hidden' }))).toBe('note hidden');
  });

  it('is empty for a visible entry', () => {
    expect(rowStateLine(row())).toBeNull();
  });
});
