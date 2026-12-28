"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { awaitingKey, isAwaitingReply } from "@/lib/inbox/inbox-filters";
import type { Conversation } from "@/types";

// Each conversation adds ~120 characters to the request URL.
const CHUNK_SIZE = 40;

/** PostgREST `or` filter: each chat's customer messages since its last reply. */
export function unansweredFilter(conversations: Conversation[]): string {
  return conversations
    .map((c) =>
      c.last_reply_at
        ? `and(conversation_id.eq.${c.id},created_at.gt."${c.last_reply_at}")`
        : `conversation_id.eq.${c.id}`,
    )
    .join(",");
}

/**
 * The first unanswered customer message of every waiting chat, by
 * `awaitingKey`. Each stretch of waiting is looked up once; until it
 * arrives (or if it fails) callers fall back to the last inbound message.
 */
export function useAwaitingSince(conversations: Conversation[]): ReadonlyMap<string, string> {
  const [since, setSince] = useState<ReadonlyMap<string, string>>(() => new Map());
  const requestedRef = useRef(new Set<string>());

  useEffect(() => {
    const requested = requestedRef.current;
    const missing = conversations.filter(
      (c) => isAwaitingReply(c) && !requested.has(awaitingKey(c)),
    );
    if (missing.length === 0) return;
    for (const c of missing) requested.add(awaitingKey(c));

    const supabase = createClient();
    void (async () => {
      for (let i = 0; i < missing.length; i += CHUNK_SIZE) {
        const chunk = missing.slice(i, i + CHUNK_SIZE);
        const { data, error } = await supabase
          .from("messages")
          .select("conversation_id, created_at")
          .eq("sender_type", "customer")
          .or(unansweredFilter(chunk))
          .order("created_at", { ascending: true });
        if (error) {
          console.error("[inbox] waiting-since lookup failed:", error.message);
          // Retried the next time the list changes.
          for (const c of missing.slice(i)) requested.delete(awaitingKey(c));
          return;
        }
        const first = new Map<string, string>();
        for (const m of data ?? []) {
          if (!first.has(m.conversation_id)) first.set(m.conversation_id, m.created_at);
        }
        setSince((prev) => {
          const next = new Map(prev);
          for (const c of chunk) {
            const at = first.get(c.id);
            if (at) next.set(awaitingKey(c), at);
          }
          return next;
        });
      }
    })();
  }, [conversations]);

  return since;
}
