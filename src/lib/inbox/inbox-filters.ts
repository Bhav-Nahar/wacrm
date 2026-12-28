import { startOfDay, subDays } from "date-fns";
import type { Conversation } from "@/types";

/** Whose chats. */
export type InboxScope = "mine" | "all" | "unassigned";

/** Which of those chats. */
export type InboxView =
  | "open"
  | "pending"
  | "awaiting"
  | "unread"
  | "closed"
  | "all"
  | "sla"
  | "expiring"
  | "bot";

export interface InboxSelection {
  scope: InboxScope;
  view: InboxView;
}

export type InboxSectionId = InboxScope | "sla" | "more";

const STANDARD_VIEWS: InboxView[] = ["open", "pending", "awaiting", "unread", "closed", "all"];
const SCOPES: InboxScope[] = ["mine", "unassigned", "all"];

const standard = (scope: InboxScope): InboxSelection[] =>
  STANDARD_VIEWS.map((view) => ({ scope, view }));

export const INBOX_SECTIONS: { id: InboxSectionId; items: InboxSelection[] }[] = [
  { id: "all", items: standard("all") },
  { id: "mine", items: standard("mine") },
  { id: "sla", items: SCOPES.map((scope) => ({ scope, view: "sla" })) },
  { id: "unassigned", items: standard("unassigned") },
  {
    id: "more",
    items: [
      { scope: "all", view: "expiring" },
      { scope: "all", view: "bot" },
    ],
  },
];

export function selectionKey({ scope, view }: InboxSelection): string {
  return `${scope}:${view}`;
}

export function sectionOf(selection: InboxSelection): InboxSectionId {
  if (selection.view === "sla") return "sla";
  if (selection.view === "expiring" || selection.view === "bot") return "more";
  return selection.scope;
}

/** `/inbox?filter=` values, as linked from the dashboard and old bookmarks. */
const URL_FILTERS: Record<string, InboxSelection> = {
  unread: { scope: "all", view: "unread" },
  waiting: { scope: "all", view: "awaiting" },
  unassigned: { scope: "unassigned", view: "open" },
  expiring: { scope: "all", view: "expiring" },
  mine: { scope: "mine", view: "all" },
  bot: { scope: "all", view: "bot" },
  open: { scope: "all", view: "open" },
  pending: { scope: "all", view: "pending" },
  closed: { scope: "all", view: "closed" },
  sla: { scope: "all", view: "sla" },
};

export function parseInboxFilter(raw: string | null | undefined): InboxSelection {
  return raw && Object.hasOwn(URL_FILTERS, raw)
    ? URL_FILTERS[raw]
    : { scope: "all", view: "all" };
}

const WINDOW_MS = 24 * 60 * 60 * 1000;
const EXPIRING_WITHIN_MS = 2 * 60 * 60 * 1000;

export function isAwaitingReply(c: Conversation): boolean {
  if (c.status === "closed" || !c.last_inbound_at) return false;
  if (!c.last_reply_at) return true;
  return new Date(c.last_reply_at).getTime() < new Date(c.last_inbound_at).getTime();
}

export function isWindowClosing(c: Conversation, now: number): boolean {
  if (!isAwaitingReply(c) || !c.last_inbound_at) return false;
  const closesAt = new Date(c.last_inbound_at).getTime() + WINDOW_MS;
  return closesAt > now && closesAt - now <= EXPIRING_WITHIN_MS;
}

/**
 * Identifies one stretch of waiting: it starts after a given reply, so the
 * first unanswered message cannot change while this key stays the same.
 */
export function awaitingKey(c: Conversation): string {
  return `${c.id}|${c.last_reply_at ?? ""}`;
}

export interface InboxContext {
  now: number;
  /** Null until auth resolves; "mine" is then honestly empty. */
  userId: string | null;
  /** First unanswered customer message, by `awaitingKey`. */
  awaitingSince: ReadonlyMap<string, string>;
  /** The account's reply target, or null when it could not be read. */
  slaMinutes: number | null;
}

/**
 * When the customer started waiting. `last_inbound_at` is only the fallback:
 * it moves with every message, so a customer who keeps asking would look
 * like they had just arrived.
 */
export function waitingSince(c: Conversation, ctx: InboxContext): number | null {
  if (!isAwaitingReply(c)) return null;
  const since = ctx.awaitingSince.get(awaitingKey(c)) ?? c.last_inbound_at;
  return since ? new Date(since).getTime() : null;
}

export function isSlaBreached(c: Conversation, ctx: InboxContext): boolean {
  if (ctx.slaMinutes === null) return false;
  const since = waitingSince(c, ctx);
  return since !== null && ctx.now - since > ctx.slaMinutes * 60_000;
}

export function matchesSelection(
  c: Conversation,
  { scope, view }: InboxSelection,
  ctx: InboxContext,
): boolean {
  if (scope === "mine" && (!ctx.userId || c.assigned_agent_id !== ctx.userId)) return false;
  if (scope === "unassigned" && c.assigned_agent_id) return false;
  switch (view) {
    case "all":
      return true;
    case "unread":
      return c.unread_count > 0;
    case "awaiting":
      return isAwaitingReply(c);
    case "sla":
      return isSlaBreached(c, ctx);
    case "expiring":
      return isWindowClosing(c, ctx.now);
    case "bot":
      return Boolean(c.bot_active);
    default:
      return c.status === view;
  }
}

export function countSelections(
  conversations: Conversation[],
  ctx: InboxContext,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { items } of INBOX_SECTIONS) {
    for (const item of items) {
      counts[selectionKey(item)] = conversations.filter((c) =>
        matchesSelection(c, item, ctx),
      ).length;
    }
  }
  return counts;
}

export type InboxSort = "newest" | "waiting";

/** Queues that exist to be worked through start with the longest wait. */
export function defaultSort(view: InboxView): InboxSort {
  return view === "awaiting" || view === "sla" || view === "expiring" ? "waiting" : "newest";
}

export function sortConversations(
  conversations: Conversation[],
  sort: InboxSort,
  ctx: InboxContext,
): Conversation[] {
  const lastMessage = (c: Conversation) =>
    c.last_message_at ? new Date(c.last_message_at).getTime() : 0;
  return [...conversations].sort((a, b) => {
    if (sort === "waiting") {
      const wa = waitingSince(a, ctx) ?? Infinity;
      const wb = waitingSince(b, ctx) ?? Infinity;
      if (wa !== wb) return wa < wb ? -1 : 1;
    }
    return lastMessage(b) - lastMessage(a);
  });
}

export const DATE_RANGES = ["today", "yesterday", "last7", "last30"] as const;
export type InboxDateRange = (typeof DATE_RANGES)[number];

/** By last message, in the viewer's own time zone. */
export function matchesDateRange(c: Conversation, range: InboxDateRange, now: number): boolean {
  if (!c.last_message_at) return false;
  const at = new Date(c.last_message_at).getTime();
  const today = startOfDay(now);
  switch (range) {
    case "today":
      return at >= today.getTime();
    case "yesterday":
      return at >= subDays(today, 1).getTime() && at < today.getTime();
    case "last7":
      return at >= subDays(today, 6).getTime();
    case "last30":
      return at >= subDays(today, 29).getTime();
  }
}
