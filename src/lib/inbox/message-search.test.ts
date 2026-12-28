import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { messageSearchPattern, searchMessages } from './message-history';

function fakeDb(rows: { content_text: string }[]) {
  const calls: unknown[][] = [];
  const query = {
    select: () => query,
    eq: (...a: unknown[]) => (calls.push(['eq', ...a]), query),
    ilike: (...a: unknown[]) => (calls.push(['ilike', ...a]), query),
    order: () => query,
    limit: async () => ({ data: rows, error: null }),
  };
  return { db: { from: () => query } as unknown as SupabaseClient, calls };
}

describe('message search', () => {
  it('matches wildcard characters literally', () => {
    expect(messageSearchPattern('50% off_a\\b')).toBe('%50\\% off\\_a\\\\b%');
  });

  it('stays inside the conversation', async () => {
    const { db, calls } = fakeDb([{ content_text: 'Gold ring' }]);
    expect(await searchMessages(db, 'c1', 'gold')).toHaveLength(1);
    expect(calls).toEqual([
      ['eq', 'conversation_id', 'c1'],
      ['ilike', 'content_text', '%gold%'],
    ]);
  });

  it('drops rows that only matched because * is a wildcard', async () => {
    const { db } = fakeDb([{ content_text: '5*7 Inches' }, { content_text: '5 or 7 inches' }]);
    expect(await searchMessages(db, 'c1', '5*7 inches')).toEqual([{ content_text: '5*7 Inches' }]);
  });
});
