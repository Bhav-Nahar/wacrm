import { describe, expect, it } from "vitest";
import type { Conversation } from "@/types";
import {
  awaitingKey,
  countSelections,
  defaultSort,
  isAwaitingReply,
  isSlaBreached,
  isWindowClosing,
  matchesDateRange,
  matchesSelection,
  parseInboxFilter,
  sectionOf,
  sortConversations,
  type InboxContext,
  type InboxScope,
  type InboxView,
} from "./inbox-filters";

const NOW = Date.parse("2026-10-16T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function conv(id: string, patch: Partial<Conversation> = {}): Conversation {
  return {
    id,
    user_id: "u",
    contact_id: `c-${id}`,
    status: "open",
    unread_count: 0,
    created_at: ago(2000),
    updated_at: ago(1),
    ...patch,
  };
}

function ctx(patch: Partial<InboxContext> = {}): InboxContext {
  return { now: NOW, userId: "me", awaitingSince: new Map(), slaMinutes: 5, ...patch };
}

describe("parseInboxFilter", () => {
  it("keeps the dashboard's links pointing at the same chats", () => {
    expect(parseInboxFilter("waiting")).toEqual({ scope: "all", view: "awaiting" });
    expect(parseInboxFilter("unassigned")).toEqual({ scope: "unassigned", view: "open" });
    expect(parseInboxFilter("expiring")).toEqual({ scope: "all", view: "expiring" });
  });

  it("falls back to everything", () => {
    for (const raw of ["bogus", "toString", "", null]) {
      expect(parseInboxFilter(raw)).toEqual({ scope: "all", view: "all" });
    }
  });
});

describe("isAwaitingReply", () => {
  it("is true when the customer spoke last", () => {
    expect(isAwaitingReply(conv("a", { last_inbound_at: ago(10) }))).toBe(true);
    expect(isAwaitingReply(conv("b", { last_inbound_at: ago(10), last_reply_at: ago(20) }))).toBe(true);
  });

  it("is false once someone replied, or the chat is closed", () => {
    expect(isAwaitingReply(conv("a", { last_inbound_at: ago(20), last_reply_at: ago(10) }))).toBe(false);
    expect(isAwaitingReply(conv("b", { status: "closed", last_inbound_at: ago(10) }))).toBe(false);
    expect(isAwaitingReply(conv("c"))).toBe(false);
  });

  it("does not use unread_count, which resets when anyone opens the chat", () => {
    expect(isAwaitingReply(conv("a", { unread_count: 3 }))).toBe(false);
    expect(isAwaitingReply(conv("b", { unread_count: 0, last_inbound_at: ago(5) }))).toBe(true);
  });
});

describe("isWindowClosing", () => {
  it("flags waiting chats whose 24 h window ends within 2 h", () => {
    expect(isWindowClosing(conv("a", { last_inbound_at: ago(23 * 60) }), NOW)).toBe(true);
    expect(isWindowClosing(conv("b", { last_inbound_at: ago(20 * 60) }), NOW)).toBe(false);
    expect(isWindowClosing(conv("c", { last_inbound_at: ago(25 * 60) }), NOW)).toBe(false);
  });

  it("ignores chats that already got a reply", () => {
    expect(
      isWindowClosing(conv("a", { last_inbound_at: ago(23 * 60), last_reply_at: ago(60) }), NOW),
    ).toBe(false);
  });
});

describe("views", () => {
  const list = [
    conv("mine-open", { assigned_agent_id: "me", last_inbound_at: ago(3) }),
    conv("mine-closed", { assigned_agent_id: "me", status: "closed", unread_count: 1 }),
    conv("theirs", { assigned_agent_id: "other", last_inbound_at: ago(60) }),
    conv("free-open", { last_inbound_at: ago(90), last_reply_at: ago(30), bot_active: true }),
    conv("free-pending", { status: "pending" }),
  ];
  const ids = (scope: InboxScope, view: InboxView, c = ctx()) =>
    list.filter((x) => matchesSelection(x, { scope, view }, c)).map((x) => x.id);

  it("combines whose chats with which chats", () => {
    expect(ids("mine", "open")).toEqual(["mine-open"]);
    expect(ids("mine", "closed")).toEqual(["mine-closed"]);
    expect(ids("mine", "unread")).toEqual(["mine-closed"]);
    expect(ids("unassigned", "open")).toEqual(["free-open"]);
    expect(ids("unassigned", "all")).toEqual(["free-open", "free-pending"]);
    expect(ids("all", "awaiting")).toEqual(["mine-open", "theirs"]);
    expect(ids("all", "bot")).toEqual(["free-open"]);
  });

  it("shows nothing as mine until we know who is signed in", () => {
    expect(ids("mine", "all", ctx({ userId: null }))).toEqual([]);
  });

  it("counts what each view would list", () => {
    const counts = countSelections(list, ctx());
    expect(counts["mine:open"]).toBe(1);
    expect(counts["all:all"]).toBe(5);
    expect(counts["all:sla"]).toBe(1);
    expect(counts["mine:sla"]).toBe(0);
  });

  it("files each view under the section that lists it", () => {
    expect(sectionOf({ scope: "mine", view: "sla" })).toBe("sla");
    expect(sectionOf({ scope: "all", view: "bot" })).toBe("more");
    expect(sectionOf({ scope: "unassigned", view: "open" })).toBe("unassigned");
  });
});

describe("isSlaBreached", () => {
  it("starts once the wait is longer than the reply target", () => {
    expect(isSlaBreached(conv("a", { last_inbound_at: ago(5) }), ctx())).toBe(false);
    expect(isSlaBreached(conv("a", { last_inbound_at: ago(6) }), ctx())).toBe(true);
    expect(isSlaBreached(conv("a", { last_inbound_at: ago(6) }), ctx({ slaMinutes: null }))).toBe(false);
  });

  it("counts from the first unanswered message, not the latest", () => {
    const c = conv("a", { last_inbound_at: ago(1), last_reply_at: ago(100) });
    expect(isSlaBreached(c, ctx())).toBe(false);
    const awaitingSince = new Map([[awaitingKey(c), ago(40)]]);
    expect(isSlaBreached(c, ctx({ awaitingSince }))).toBe(true);
  });

  it("clears on reply, and does not reuse the old start for the next wait", () => {
    const before = conv("a", { last_inbound_at: ago(40) });
    const awaitingSince = new Map([[awaitingKey(before), ago(40)]]);
    const replied = { ...before, last_reply_at: ago(10) };
    expect(isSlaBreached(replied, ctx({ awaitingSince }))).toBe(false);
    expect(isSlaBreached({ ...replied, last_inbound_at: ago(2) }, ctx({ awaitingSince }))).toBe(false);
  });
});

describe("sortConversations", () => {
  const list = [
    conv("answered", { last_message_at: ago(1), last_inbound_at: ago(9), last_reply_at: ago(1) }),
    conv("recent", { last_message_at: ago(5), last_inbound_at: ago(5) }),
    conv("never"),
    conv("old", { last_message_at: ago(90), last_inbound_at: ago(90) }),
  ];

  it("sorts by newest message or longest wait, without touching the input", () => {
    const before = list.map((c) => c.id);
    expect(sortConversations(list, "newest", ctx()).map((c) => c.id)).toEqual(["answered", "recent", "old", "never"]);
    expect(sortConversations(list, "waiting", ctx()).map((c) => c.id)).toEqual(["old", "recent", "answered", "never"]);
    expect(list.map((c) => c.id)).toEqual(before);
  });

  it("starts work queues with the longest wait", () => {
    expect(defaultSort("awaiting")).toBe("waiting");
    expect(defaultSort("sla")).toBe("waiting");
    expect(defaultSort("open")).toBe("newest");
  });
});

describe("matchesDateRange", () => {
  // Local-time dates: day boundaries follow the viewer's clock.
  const now = new Date(2026, 9, 16, 12).getTime();
  const at = (day: number, hour: number) =>
    conv("a", { last_message_at: new Date(2026, 9, day, hour).toISOString() });

  it("uses whole local days", () => {
    expect(matchesDateRange(at(16, 0), "today", now)).toBe(true);
    expect(matchesDateRange(at(15, 23), "today", now)).toBe(false);
    expect(matchesDateRange(at(15, 23), "yesterday", now)).toBe(true);
    expect(matchesDateRange(at(16, 0), "yesterday", now)).toBe(false);
    expect(matchesDateRange(at(10, 0), "last7", now)).toBe(true);
    expect(matchesDateRange(at(9, 23), "last7", now)).toBe(false);
    expect(matchesDateRange(conv("a"), "last30", now)).toBe(false);
  });
});
