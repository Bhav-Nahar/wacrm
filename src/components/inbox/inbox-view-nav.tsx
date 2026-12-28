"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import {
  ChevronDown,
  ListFilter,
  MessagesSquare,
  PanelLeftClose,
  TimerOff,
  UserRound,
  UserRoundX,
  type LucideIcon,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  INBOX_SECTIONS,
  sectionOf,
  selectionKey,
  type InboxSectionId,
  type InboxSelection,
} from "@/lib/inbox/inbox-filters";
import { cn } from "@/lib/utils";

const SECTION_ICONS: Record<InboxSectionId, LucideIcon> = {
  all: MessagesSquare,
  mine: UserRound,
  sla: TimerOff,
  unassigned: UserRoundX,
  more: ListFilter,
};

interface InboxViewProps {
  selection: InboxSelection;
  onSelect: (selection: InboxSelection) => void;
  counts: Record<string, number>;
  /** False when the account's reply target could not be read. */
  showSla: boolean;
}

function useViewLabels() {
  const t = useTranslations("Inbox.views");
  return {
    t,
    section: (id: InboxSectionId) => t(`section.${id}`),
    // Inside "SLA breached" the entries differ by whose chats they are.
    item: ({ scope, view }: InboxSelection) =>
      view === "sla" ? t(`section.${scope}`) : t(`view.${view}`),
  };
}

const visibleSections = (showSla: boolean) =>
  INBOX_SECTIONS.filter((s) => s.id !== "sla" || showSla);

/** Column of views beside the conversation list, for wide screens. */
export function InboxViewNav({
  selection,
  onSelect,
  counts,
  showSla,
  onCollapse,
  className,
}: InboxViewProps & { onCollapse: () => void; className?: string }) {
  const { t, section, item } = useViewLabels();
  const [expanded, setExpanded] = useState<ReadonlySet<InboxSectionId>>(
    () => new Set<InboxSectionId>(["mine", sectionOf(selection)]),
  );
  const selectedKey = selectionKey(selection);

  const toggle = (id: InboxSectionId) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <nav
      aria-label={t("title")}
      className={cn("h-full w-44 shrink-0 flex-col border-r border-border bg-card", className)}
    >
      <div className="flex items-center justify-between border-b border-border px-3 py-3">
        <h2 className="text-sm font-semibold text-foreground">{t("title")}</h2>
        <button
          type="button"
          onClick={onCollapse}
          aria-label={t("hide")}
          title={t("hide")}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <PanelLeftClose className="h-4 w-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {visibleSections(showSla).map(({ id, items }) => {
          const Icon = SECTION_ICONS[id];
          const isOpen = expanded.has(id);
          const breached = id === "sla" ? counts["all:sla"] : 0;
          return (
            <div key={id} className="border-b border-border">
              <button
                type="button"
                onClick={() => toggle(id)}
                aria-expanded={isOpen}
                className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs font-medium text-foreground hover:bg-muted/50"
              >
                <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{section(id)}</span>
                {breached > 0 && <CountBadge count={breached} tone="alert" />}
                <ChevronDown
                  className={cn(
                    "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform",
                    isOpen && "rotate-180",
                  )}
                />
              </button>
              {isOpen && (
                <ul className="pb-1">
                  {items.map((entry) => {
                    const key = selectionKey(entry);
                    const isSelected = key === selectedKey;
                    return (
                      <li key={key}>
                        <button
                          type="button"
                          onClick={() => onSelect(entry)}
                          aria-current={isSelected ? "true" : undefined}
                          className={cn(
                            "flex w-full items-center gap-2 py-1.5 pr-3 pl-9 text-left text-xs",
                            isSelected
                              ? "bg-primary/10 font-medium text-primary"
                              : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                          )}
                        >
                          <span className="min-w-0 flex-1 truncate">{item(entry)}</span>
                          <CountBadge
                            count={counts[key] ?? 0}
                            tone={isSelected ? "selected" : "muted"}
                          />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </nav>
  );
}

/** The same views as a menu, for when the column is hidden or cannot fit. */
export function InboxViewMenu({
  selection,
  onSelect,
  counts,
  showSla,
  className,
}: InboxViewProps & { className?: string }) {
  const { section, item } = useViewLabels();
  const selectedKey = selectionKey(selection);
  const isSla = selection.view === "sla";
  const prefix = isSla ? section("sla") : section(selection.scope);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          "inline-flex h-7 max-w-full items-center gap-1 rounded-md px-2 text-xs font-medium text-foreground hover:bg-muted",
          className,
        )}
      >
        <span className="truncate">{`${prefix} · ${item(selection)}`}</span>
        <ChevronDown className="h-3 w-3 shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 w-56 border-border bg-popover">
        {visibleSections(showSla).map(({ id, items }) => (
          <DropdownMenuGroup key={id}>
            <DropdownMenuLabel>{section(id)}</DropdownMenuLabel>
            {items.map((entry) => {
              const key = selectionKey(entry);
              return (
                <DropdownMenuItem
                  key={key}
                  onClick={() => onSelect(entry)}
                  className={cn(
                    "text-sm",
                    key === selectedKey ? "text-primary" : "text-popover-foreground",
                  )}
                >
                  <span className="flex-1 truncate">{item(entry)}</span>
                  <CountBadge count={counts[key] ?? 0} tone="muted" />
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CountBadge({ count, tone }: { count: number; tone: "muted" | "selected" | "alert" }) {
  if (count === 0) return null;
  return (
    <span
      className={cn(
        "flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-[10px] font-semibold tabular-nums",
        tone === "muted" && "bg-muted text-muted-foreground",
        tone === "selected" && "bg-primary text-primary-foreground",
        tone === "alert" && "bg-red-100 text-red-700 dark:bg-red-500/20 dark:text-red-300",
      )}
    >
      {count}
    </span>
  );
}
