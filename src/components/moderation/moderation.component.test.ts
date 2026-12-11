/**
 * KAN-356 (R13) — which actions a moderation row offers, and its state line.
 */
import '@angular/compiler';
import { Injector, runInInjectionContext } from '@angular/core';
import { describe, expect, it, vi } from 'vitest';
import { ModerationComponent, rowActions, rowStateLine } from './moderation.component';
import { FeedbackService, type ModerationRow } from '../../services/feedback.service';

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
    const injector = Injector.create({
      providers: [{ provide: FeedbackService, useValue: feedback }],
    });
    const component = runInInjectionContext(injector, () => new ModerationComponent());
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
