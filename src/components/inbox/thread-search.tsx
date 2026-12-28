"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, ChevronUp, Loader2, Search, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { MESSAGE_SEARCH_LIMIT, searchMessages } from "@/lib/inbox/message-history";
import type { Message } from "@/types";

const DEBOUNCE_MS = 300;

type SearchHit = Pick<Message, "id" | "created_at">;

interface ThreadSearchProps {
  conversationId: string;
  /** The hit to show in the thread, or null when there is none. */
  onHit: (hit: SearchHit | null) => void;
  /** True while the thread loads history to reach the hit. */
  loadingHit: boolean;
  onClose: () => void;
}

/** Mount with `key={conversationId}`: a search belongs to one chat. */
export function ThreadSearch({ conversationId, onHit, loadingHit, onClose }: ThreadSearchProps) {
  const t = useTranslations("Inbox.threadSearch");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [index, setIndex] = useState(0);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Only the latest search may report back.
  const runRef = useRef(0);

  useEffect(
    () => () => {
      runRef.current += 1;
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  async function runSearch(term: string, run: number) {
    try {
      const found = await searchMessages(createClient(), conversationId, term);
      if (run !== runRef.current) return;
      setHits(found);
      onHit(found[0] ?? null);
    } catch (error) {
      if (run !== runRef.current) return;
      console.error("[inbox] message search failed:", error);
      setFailed(true);
    }
    setSearching(false);
  }

  function handleChange(value: string) {
    setQuery(value);
    setHits(null);
    setIndex(0);
    setFailed(false);
    onHit(null);
    if (timerRef.current) clearTimeout(timerRef.current);
    const run = ++runRef.current;
    const term = value.trim();
    setSearching(term !== "");
    if (term) timerRef.current = setTimeout(() => void runSearch(term, run), DEBOUNCE_MS);
  }

  const count = hits?.length ?? 0;

  function step(by: number) {
    if (!hits || count === 0) return;
    const next = (index + by + count) % count;
    setIndex(next);
    onHit(hits[next]);
  }

  const status = failed
    ? t("failed")
    : !hits
      ? ""
      : count === 0
        ? t("noResults")
        : t("position", {
            current: index + 1,
            total: count >= MESSAGE_SEARCH_LIMIT ? `${count}+` : String(count),
          });

  const buttonClass =
    "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40";

  return (
    <div role="search" className="flex items-center gap-2 border-b border-border bg-card px-3 py-2 sm:px-4">
      <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
      <input
        autoFocus
        value={query}
        onChange={(e) => handleChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
        placeholder={t("placeholder")}
        aria-label={t("placeholder")}
        className="h-7 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
      />
      {(searching || loadingHit) && (
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" />
      )}
      <span aria-live="polite" className="shrink-0 text-xs tabular-nums text-muted-foreground">
        {status}
      </span>
      <button
        type="button"
        onClick={() => step(1)}
        disabled={count < 2}
        aria-label={t("older")}
        title={t("older")}
        className={buttonClass}
      >
        <ChevronUp className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={() => step(-1)}
        disabled={count < 2}
        aria-label={t("newer")}
        title={t("newer")}
        className={buttonClass}
      >
        <ChevronDown className="h-4 w-4" />
      </button>
      <button type="button" onClick={onClose} aria-label={t("close")} title={t("close")} className={buttonClass}>
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
