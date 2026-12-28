"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  CONVERSATION_SELECT,
  isWaitingOnUs,
  matchesContactFilters,
  normalizeConversations,
} from "@/lib/inbox/conversations";
import {
  DATE_RANGES,
  countSelections,
  defaultSort,
  isSlaBreached,
  matchesDateRange,
  matchesSelection,
  sortConversations,
  waitingSince,
  type InboxContext,
  type InboxDateRange,
  type InboxSelection,
  type InboxSort,
} from "@/lib/inbox/inbox-filters";
import { useAwaitingSince } from "@/hooks/use-awaiting-since";
import { InboxViewMenu, InboxViewNav } from "@/components/inbox/inbox-view-nav";
import { cn } from "@/lib/utils";
import type { Conversation, ConversationStatus, Profile, Tag } from "@/types";
import {
  ArrowUpDown,
  Bot,
  ChevronDown,
  Clock,
  PanelLeftOpen,
  Search,
  SquarePen,
  X,
  type LucideIcon,
} from "lucide-react";
import { formatDistanceToNow, formatDistanceToNowStrict } from "date-fns";
import { useAuth } from "@/hooks/use-auth";
import { useLocale, useTranslations } from "next-intl";
import { getDateLocale } from "@/i18n/date-locale";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { GatedButton } from "@/components/ui/gated-button";
import { useCan } from "@/hooks/use-can";

interface ConversationListProps {
  activeConversationId: string | null;
  onSelect: (conversation: Conversation) => void;
  conversations: Conversation[];
  onConversationsLoaded: (conversations: Conversation[]) => void;
  /**
   * Increment to force the fetch effect below to refire. The parent
   * bumps this on realtime reconnect / tab visibility → visible so the
   * list catches up on any events sent while the WS was disconnected
   * or the tab was throttled. Optional so existing callers keep working.
   */
  resyncToken?: number;
  /**
   * Close the active conversation — bound to the `e` shortcut. Optional:
   * without it the key is simply inert.
   */
  onCloseActive?: () => void;
  initialSelection?: InboxSelection;
  onNewConversation?: () => void;
}

const STATUS_COLORS: Record<ConversationStatus, string> = {
  open: "bg-primary",
  pending: "bg-amber-500",
  closed: "bg-muted-foreground",
};

// Remembers whether the views column is shown (device-scoped).
const NAV_STORAGE_KEY = "wacrm:inbox:views-open";

// Below this width the views column would squeeze the thread, so the menu
// stands in for it. Written out in full for Tailwind to find them.
const NAV_FITS = {
  showNav: "hidden min-[87.5rem]:flex",
  showButton: "hidden min-[87.5rem]:inline-flex",
  hideMenu: "min-[87.5rem]:hidden",
  narrowList: "min-[87.5rem]:w-72",
};

// More would push the rows apart; the rest are counted as "+2".
const MAX_ROW_TAGS = 2;

const EVERYTHING: InboxSelection = { scope: "all", view: "all" };

export function ConversationList({
  activeConversationId,
  onSelect,
  conversations,
  onConversationsLoaded,
  resyncToken = 0,
  onCloseActive,
  initialSelection = EVERYTHING,
  onNewConversation,
}: ConversationListProps) {
  const t = useTranslations("Inbox.conversationList");
  const { user, accountId } = useAuth();
  const userId = user?.id ?? null;
  const tGate = useTranslations("GatedButton");
  const canSend = useCan("send-messages");

  const [search, setSearch] = useState("");
  const [selection, setSelection] = useState<InboxSelection>(initialSelection);
  // Null follows the view's own default order.
  const [sortChoice, setSortChoice] = useState<InboxSort | null>(null);
  const sort = sortChoice ?? defaultSort(selection.view);
  const [members, setMembers] = useState<Pick<Profile, "user_id" | "full_name">[]>([]);
  const [selectedMember, setSelectedMember] = useState<string | null>(null);
  const [dateRange, setDateRange] = useState<InboxDateRange | null>(null);
  const [slaMinutes, setSlaMinutes] = useState<number | null>(null);
  const awaitingSince = useAwaitingSince(conversations);

  // Starts open to match the server render; reconciled after mount.
  const [navOpen, setNavOpen] = useState(true);
  useEffect(() => {
    try {
      const stored = localStorage.getItem(NAV_STORAGE_KEY);
      // One-time hydration-safe read, not a cascade.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (stored !== null) setNavOpen(stored === "true");
    } catch {
      // localStorage can throw in private-browsing / sandboxed contexts.
    }
  }, []);
  const changeNavOpen = useCallback((open: boolean) => {
    setNavOpen(open);
    try {
      localStorage.setItem(NAV_STORAGE_KEY, String(open));
    } catch {
      // Persistence is best-effort.
    }
  }, []);

  const handleSelectView = useCallback((next: InboxSelection) => {
    setSelection(next);
    setSortChoice(null);
    // "Assigned to X" contradicts My chats and Unassigned.
    if (next.scope !== "all") setSelectedMember(null);
  }, []);

  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const [loading, setLoading] = useState(true);
  // Contact-based filters (issue #272). Tags use OR logic (a conversation
  // matches if its contact carries any selected tag), consistent with
  // Broadcast audience filtering. Company is an exact match on the field.
  const [tags, setTags] = useState<Tag[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [selectedCompany, setSelectedCompany] = useState<string | null>(null);

  // Keep the latest callback in a ref so the fetch effect below can
  // have a stable, empty-dep identity. Previously the fetch useCallback
  // depended on `onConversationsLoaded`, which depends on the parent's
  // `deepLinkConvId` — so every URL change (including one the parent
  // triggered via router.replace after a click) caused a fresh
  // conversations fetch. That extra refetch was the trigger for the
  // deep-link auto-select running a second time and wiping the active
  // thread's messages.
  // Mutation lives in an effect (not render) per React 19's refs rule;
  // the fetch runs once on mount so it's fine to read the slightly
  // older value — the very next render updates the ref for any
  // subsequent async completion.
  const onConversationsLoadedRef = useRef(onConversationsLoaded);
  useEffect(() => {
    onConversationsLoadedRef.current = onConversationsLoaded;
  });

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;

    (async () => {
      const { data, error } = await supabase
        .from("conversations")
        .select(CONVERSATION_SELECT)
        .order("last_message_at", { ascending: false });

      if (cancelled) return;

      if (error) {
        // Supabase errors have non-enumerable properties — log fields explicitly
        console.error("Failed to fetch conversations:", {
          message: error.message,
          details: error.details,
          hint: error.hint,
          code: error.code,
        });
        setLoading(false);
        return;
      }

      onConversationsLoadedRef.current(normalizeConversations(data ?? []));
      setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
    // `resyncToken` is included so the parent can force a refetch when
    // the realtime channel reconnects or the tab regains focus — catches
    // up on any events sent while the WS was disconnected or throttled.
  }, [resyncToken]);

  // Tag definitions for the filter picker — loaded once so labels/colours
  // stay stable regardless of which conversations happen to be loaded.
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    (async () => {
      const { data } = await supabase.from("tags").select("*").order("name");
      if (!cancelled && data) setTags(data as Tag[]);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!accountId) return;
    const supabase = createClient();
    let cancelled = false;
    void supabase
      .from("profiles")
      .select("user_id, full_name")
      .eq("account_id", accountId)
      .order("full_name")
      .then(({ data }) => {
        if (!cancelled && data) setMembers(data);
      });
    // Without a target there is nothing to breach, so the view stays hidden.
    void supabase
      .from("accounts")
      .select("reply_target_minutes")
      .eq("id", accountId)
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled) setSlaMinutes(data?.reply_target_minutes ?? null);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  // Company options are derived from the loaded conversations — there's no
  // separate companies table, and only companies with a live conversation
  // are worth offering as an inbox filter.
  const companies = useMemo(() => {
    const set = new Set<string>();
    for (const c of conversations) {
      const co = c.contact?.company?.trim();
      if (co) set.add(co);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [conversations]);

  const tagsById = useMemo(() => {
    const m = new Map<string, Tag>();
    for (const t of tags) m.set(t.id, t);
    return m;
  }, [tags]);

  const context: InboxContext = useMemo(
    () => ({ now, userId, awaitingSince, slaMinutes }),
    [now, userId, awaitingSince, slaMinutes],
  );
  const counts = useMemo(
    () => countSelections(conversations, context),
    [conversations, context],
  );

  const filtered = useMemo(() => {
    let result = conversations.filter((c) => matchesSelection(c, selection, context));

    if (selectedMember) {
      result = result.filter((c) => c.assigned_agent_id === selectedMember);
    }
    if (dateRange) {
      result = result.filter((c) => matchesDateRange(c, dateRange, context.now));
    }

    // Contact-based filters (tags via OR logic, exact company match).
    if (selectedTagIds.length > 0 || selectedCompany !== null) {
      result = result.filter((c) =>
        matchesContactFilters(c, {
          tagIds: selectedTagIds,
          company: selectedCompany,
        })
      );
    }

    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter((c) => {
        const name = c.contact?.name?.toLowerCase() ?? "";
        const phone = c.contact?.phone?.toLowerCase() ?? "";
        const lastMsg = c.last_message_text?.toLowerCase() ?? "";
        return name.includes(q) || phone.includes(q) || lastMsg.includes(q);
      });
    }

    return sortConversations(result, sort, context);
  }, [
    conversations,
    selection,
    context,
    sort,
    search,
    selectedTagIds,
    selectedCompany,
    selectedMember,
    dateRange,
  ]);

  const toggleTag = useCallback((id: string) => {
    setSelectedTagIds((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]
    );
  }, []);

  const clearContactFilters = useCallback(() => {
    setSelectedTagIds([]);
    setSelectedCompany(null);
  }, []);

  const hasContactFilters = selectedTagIds.length > 0 || selectedCompany !== null;

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(e.target.value);
    },
    []
  );

  const handleSelect = useCallback(
    (conv: Conversation) => {
      onSelect(conv);
    },
    [onSelect]
  );

  const searchRef = useRef<HTMLInputElement>(null);

  /**
   * Keyboard shortcuts: j / k walk the visible list, `/` jumps to
   * search, Escape leaves it, `e` closes the open thread. Bound on
   * window rather than the list container so they work no matter which
   * pane last had focus — with the usual guard so they never fire while
   * someone is typing a message.
   */
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      // An open dialog (template picker, media lightbox, confirm) owns
      // the keyboard — `e` there must not quietly close the thread
      // behind it.
      if (document.querySelector('[role="dialog"]')) return;

      const el = e.target as HTMLElement | null;
      const typing =
        !!el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.isContentEditable);

      if (e.key === "Escape" && el === searchRef.current) {
        searchRef.current?.blur();
        return;
      }
      if (typing) return;

      if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
        return;
      }

      if (e.key === "e") {
        onCloseActive?.();
        return;
      }

      if (e.key !== "j" && e.key !== "k") return;
      if (filtered.length === 0) return;
      e.preventDefault();

      const current = filtered.findIndex((c) => c.id === activeConversationId);
      // Nothing selected yet (or the selection is filtered out): j opens
      // the top of the list, k the bottom.
      const next =
        current === -1
          ? e.key === "j"
            ? 0
            : filtered.length - 1
          : Math.min(Math.max(current + (e.key === "j" ? 1 : -1), 0), filtered.length - 1);

      const target = filtered[next];
      if (!target || target.id === activeConversationId) return;
      onSelect(target);
      // Every row is rendered, so the element exists before the click
      // handler's state update lands — scroll it into view directly.
      document
        .getElementById(`conv-${target.id}`)
        ?.scrollIntoView({ block: "nearest" });
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [filtered, activeConversationId, onSelect, onCloseActive]);

  const memberName = members.find((m) => m.user_id === selectedMember)?.full_name;

  return (
    // w-full on mobile so the list occupies the whole viewport when it's
    // the single pane showing; fixed 320px on desktop where it shares the
    // row with the thread + contact sidebar.
    <>
    {navOpen && (
      <InboxViewNav
        selection={selection}
        onSelect={handleSelectView}
        counts={counts}
        showSla={slaMinutes !== null}
        onCollapse={() => changeNavOpen(false)}
        className={NAV_FITS.showNav}
      />
    )}
    <div
      className={cn(
        "flex h-full w-full flex-col border-r border-border bg-card lg:w-80",
        navOpen && NAV_FITS.narrowList,
      )}
    >
      {/* Search + Filter */}
      <div className="space-y-2 border-b border-border p-3">
        <div className="flex items-center gap-2">
          {!navOpen && (
            <button
              type="button"
              onClick={() => changeNavOpen(true)}
              aria-label={t("showViews")}
              title={t("showViews")}
              className={cn(
                "h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground",
                NAV_FITS.showButton,
              )}
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          )}
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              value={search}
              onChange={handleSearchChange}
              placeholder={t("searchPlaceholder")}
              className="border-border bg-muted pl-9 text-sm text-foreground placeholder-muted-foreground focus:border-primary/50"
            />
          </div>
          {onNewConversation && (
            <GatedButton
              variant="outline"
              size="icon"
              canAct={canSend}
              gateReason={tGate("reasons.sendMessages")}
              title={t("newMessage")}
              aria-label={t("newMessage")}
              onClick={onNewConversation}
              className="shrink-0"
            >
              <SquarePen className="h-4 w-4" />
            </GatedButton>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <InboxViewMenu
            selection={selection}
            onSelect={handleSelectView}
            counts={counts}
            showSla={slaMinutes !== null}
            className={cn(navOpen && NAV_FITS.hideMenu)}
          />

          <FilterMenu
            label={t(`sort.${sort}`)}
            icon={ArrowUpDown}
            active={sortChoice !== null}
            value={sort}
            options={[
              { value: "newest", label: t("sort.newest") },
              { value: "waiting", label: t("sort.waiting") },
            ]}
            onChange={setSortChoice}
          />

          {selection.scope === "all" && members.length > 1 && (
            <FilterMenu
              label={memberName ?? t("teamMember")}
              active={selectedMember !== null}
              value={selectedMember}
              options={[
                { value: null, label: t("anyMember") },
                ...members.map((m) => ({ value: m.user_id, label: m.full_name })),
              ]}
              onChange={setSelectedMember}
            />
          )}

          <FilterMenu
            label={dateRange ? t(`date.${dateRange}`) : t("date.label")}
            active={dateRange !== null}
            value={dateRange}
            options={[
              { value: null, label: t("date.any") },
              ...DATE_RANGES.map((r) => ({ value: r, label: t(`date.${r}`) })),
            ]}
            onChange={setDateRange}
          />

          {tags.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedTagIds.length > 0
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {t("tags")}
                {selectedTagIds.length > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                    {selectedTagIds.length}
                  </span>
                )}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                {tags.map((t) => (
                  <DropdownMenuCheckboxItem
                    key={t.id}
                    checked={selectedTagIds.includes(t.id)}
                    onCheckedChange={() => toggleTag(t.id)}
                    className="text-sm text-popover-foreground"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: t.color }}
                      />
                      <span className="truncate">{t.name}</span>
                    </span>
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {companies.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex max-w-40 items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedCompany
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span className="truncate">{selectedCompany ?? t("company")}</span>
                <ChevronDown className="h-3 w-3 shrink-0" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                <DropdownMenuItem
                  onClick={() => setSelectedCompany(null)}
                  className={cn(
                    "text-sm",
                    selectedCompany === null
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  {t("allCompanies")}
                </DropdownMenuItem>
                {companies.map((co) => (
                  <DropdownMenuItem
                    key={co}
                    onClick={() => setSelectedCompany(co)}
                    className={cn(
                      "text-sm",
                      selectedCompany === co
                        ? "text-primary"
                        : "text-popover-foreground"
                    )}
                  >
                    <span className="truncate">{co}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        {hasContactFilters && (
          <div className="flex flex-wrap items-center gap-1">
            {selectedTagIds.map((id) => {
              const tag = tagsById.get(id);
              return (
                <button
                  key={id}
                  onClick={() => toggleTag(id)}
                  className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: tag?.color ?? "var(--muted-foreground)" }}
                  />
                  <span className="max-w-24 truncate">{tag?.name ?? t("tags")}</span>
                  <X className="h-3 w-3" />
                </button>
              );
            })}
            {selectedCompany && (
              <button
                onClick={() => setSelectedCompany(null)}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
              >
                <span className="max-w-24 truncate">{selectedCompany}</span>
                <X className="h-3 w-3" />
              </button>
            )}
            <button
              onClick={clearContactFilters}
              className="px-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              {t("clearAll")}
            </button>
          </div>
        )}
      </div>

      {/* Conversation Items.
          `min-h-0` is load-bearing: a flex child defaults to
          min-height:auto, so without it this ScrollArea grows to fit
          every conversation instead of shrinking to the remaining
          space — the list then overflows and gets clipped by the
          parent's overflow-hidden with no scrollbar (issue #229). */}
      <ScrollArea className="min-h-0 flex-1">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <p className="text-sm text-muted-foreground">{t("noConversations")}</p>
          </div>
        ) : (
          <div className="flex flex-col">
            {filtered.map((conv) => (
              <ConversationItem
                key={conv.id}
                conversation={conv}
                isActive={conv.id === activeConversationId}
                onSelect={handleSelect}
                breachedSince={isSlaBreached(conv, context) ? waitingSince(conv, context) : null}
                t={t}
              />
            ))}
          </div>
        )}
      </ScrollArea>
    </div>
    </>
  );
}

interface FilterMenuProps<T extends string | null> {
  label: string;
  icon?: LucideIcon;
  /** Highlights the trigger when it narrows or reorders the list. */
  active: boolean;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}

function FilterMenu<T extends string | null>({
  label,
  icon: Icon,
  active,
  value,
  options,
  onChange,
}: FilterMenuProps<T>) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          "inline-flex h-7 max-w-40 items-center justify-center gap-1 rounded-md px-2 text-xs hover:bg-muted",
          active ? "text-primary" : "text-muted-foreground hover:text-foreground",
        )}
      >
        {Icon && <Icon className="h-3 w-3 shrink-0" />}
        <span className="truncate">{label}</span>
        <ChevronDown className="h-3 w-3 shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-64 w-52 border-border bg-popover">
        {options.map((o) => (
          <DropdownMenuItem
            key={o.value ?? "any"}
            onClick={() => onChange(o.value)}
            className={cn(
              "text-sm",
              o.value === value ? "text-primary" : "text-popover-foreground",
            )}
          >
            <span className="truncate">{o.label}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface ConversationItemProps {
  conversation: Conversation;
  isActive: boolean;
  onSelect: (conversation: Conversation) => void;
  /** When the wait started, for chats past the reply target. */
  breachedSince: number | null;
  t: ReturnType<typeof useTranslations>;
}

function ConversationItem({
  conversation,
  isActive,
  onSelect,
  breachedSince,
  t,
}: ConversationItemProps) {
  const dateLocale = getDateLocale(useLocale());
  const contact = conversation.contact;
  const displayName = contact?.name || contact?.phone || t("unknown");
  const initials = displayName.charAt(0).toUpperCase();

  const handleClick = useCallback(() => {
    onSelect(conversation);
  }, [onSelect, conversation]);

  const tags = contact?.tags ?? [];
  const hiddenTags = tags.slice(MAX_ROW_TAGS);

  const timeAgo = conversation.last_message_at
    ? formatDistanceToNow(new Date(conversation.last_message_at), {
        locale: dateLocale,
        addSuffix: false,
      })
    : "";

  // How long the customer has been waiting. Strict (no "about") because
  // this is the number an agent triages on.
  const waitingFor = breachedSince
    ? formatDistanceToNowStrict(breachedSince)
    : isWaitingOnUs(conversation) && conversation.last_message_at
      ? formatDistanceToNowStrict(new Date(conversation.last_message_at))
      : null;

  return (
    <button
      id={`conv-${conversation.id}`}
      onClick={handleClick}
      className={cn(
        "flex w-full items-start gap-3 px-3 py-3 text-left transition-colors hover:bg-muted/50",
        isActive && "border-l-2 border-primary bg-muted/70"
      )}
    >
      {/* Avatar */}
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium text-foreground">
        {contact?.avatar_url ? (
          <img
            src={contact.avatar_url}
            alt={displayName}
            className="h-10 w-10 rounded-full object-cover"
          />
        ) : (
          initials
        )}
      </div>

      {/* Content */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-foreground">
            {displayName}
          </span>
          <span className="shrink-0 text-[10px] text-muted-foreground">{timeAgo}</span>
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <p className="truncate text-xs text-muted-foreground">
            {conversation.last_message_text || t("noMessagesYet")}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            {/* Unanswered-since. Survives the thread being read, which
                unread_count does not — the forgotten-but-read thread is
                exactly the one worth surfacing. */}
            {waitingFor && (
              <span
                className={cn(
                  "flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide",
                  breachedSince
                    ? "bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-300"
                    : "bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300",
                )}
                title={t(breachedSince ? "slaBreachedSince" : "waitingSince", {
                  duration: waitingFor,
                })}
              >
                <Clock className="h-2.5 w-2.5" />
                {waitingFor}
              </span>
            )}
            {/* A live flow run means the bot is mid-conversation. Without
                this an agent can start typing over the top of it and the
                customer hears two voices. */}
            {conversation.bot_active && (
              <span
                className="flex items-center gap-0.5 rounded-full bg-violet-100 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-violet-700 dark:bg-violet-500/20 dark:text-violet-300"
                title={t("botHandling")}
              >
                <Bot className="h-2.5 w-2.5" />
                {t("botBadge")}
              </span>
            )}
            {conversation.unread_count > 0 && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                {conversation.unread_count}
              </span>
            )}
            <span
              className={cn(
                "h-2 w-2 rounded-full",
                STATUS_COLORS[conversation.status]
              )}
              title={conversation.status}
            />
          </div>
        </div>
        {tags.length > 0 && (
          <div className="mt-1 flex items-center gap-1">
            {tags.slice(0, MAX_ROW_TAGS).map((tag) => (
              <span
                key={tag.id}
                title={tag.name}
                className="max-w-24 truncate rounded-full px-1.5 py-0.5 text-[10px] font-medium"
                style={{ backgroundColor: `${tag.color}20`, color: tag.color }}
              >
                {tag.name}
              </span>
            ))}
            {hiddenTags.length > 0 && (
              <span
                className="text-[10px] text-muted-foreground"
                title={hiddenTags.map((tag) => tag.name).join(", ")}
              >
                +{hiddenTags.length}
              </span>
            )}
          </div>
        )}
      </div>
    </button>
  );
}
