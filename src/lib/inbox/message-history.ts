import type { SupabaseClient } from '@supabase/supabase-js';
import type { Message } from '@/types';
import { keysetFilter } from '@/lib/api/v1/pagination';

export function fetchOlderMessagePage(
  db: SupabaseClient,
  conversationId: string,
  oldest: Pick<Message, 'id' | 'created_at'>,
  limit: number
) {
  return db
    .from('messages')
    .select('*')
    .eq('conversation_id', conversationId)
    .or(keysetFilter({ createdAt: oldest.created_at, id: oldest.id })!)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit);
}

export const MESSAGE_SEARCH_LIMIT = 200;

/** `ilike` pattern matching the term literally: `50%` finds "50%". */
export function messageSearchPattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, '\\$&')}%`;
}

/** Messages of one conversation containing `term`, newest first. */
export async function searchMessages(
  db: SupabaseClient,
  conversationId: string,
  term: string
): Promise<Pick<Message, 'id' | 'created_at' | 'content_text'>[]> {
  const { data, error } = await db
    .from('messages')
    .select('id, created_at, content_text')
    .eq('conversation_id', conversationId)
    .ilike('content_text', messageSearchPattern(term))
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(MESSAGE_SEARCH_LIMIT);
  if (error) throw error;
  const rows = data ?? [];
  // PostgREST reads `*` as a wildcard and offers no way to escape it.
  return term.includes('*')
    ? rows.filter((m) => m.content_text?.toLowerCase().includes(term.toLowerCase()))
    : rows;
}
