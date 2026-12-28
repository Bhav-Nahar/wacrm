"use client";

import { useState, useEffect, useCallback } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { canSendMessages } from "@/lib/auth/roles";
import { cn } from "@/lib/utils";
import type { Contact, Deal, ContactNote, Tag } from "@/types";
import {
  Phone,
  Mail,
  Copy,
  Check,
  Tag as TagIcon,
  DollarSign,
  Pencil,
  Plus,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ContactCustomFields } from "@/components/inbox/contact-custom-fields";
import { ContactEditForm } from "@/components/inbox/contact-edit-form";
import { format } from "date-fns";
import { useLocale, useTranslations } from "next-intl";
import { getDateLocale } from "@/i18n/date-locale";
import { formatPhoneForDisplay } from "@/lib/whatsapp/phone-utils";
import { contactHandle } from "@/lib/whatsapp/wa-identity";
import { addContactTag, deleteContactTag } from "@/lib/contacts/tag-api";

interface ContactSidebarProps {
  contact: Contact | null;
  onContactUpdated: (contactId: string, changes: Partial<Contact>) => void;
}

type PanelTab = "details" | "notes";

export function ContactSidebar({ contact, onContactUpdated }: ContactSidebarProps) {
  // Kept here so the chosen tab survives moving between chats.
  const [tab, setTab] = useState<PanelTab>("details");

  // Render nothing until a conversation is picked. This panel used to show its
  // own "Select a conversation" line, which put the same sentence on screen
  // twice — once properly centred in the thread pane, once stranded in a
  // narrow empty column beside it. With the panel gone the thread's empty
  // state gets the full width and reads as one deliberate screen.
  if (!contact) return null;

  // Keyed, so a half-written note or edit can never be saved to the next
  // customer, nor a slow response show one customer's data under another.
  return (
    <ContactPanel
      key={contact.id}
      contact={contact}
      onContactUpdated={onContactUpdated}
      tab={tab}
      onTabChange={setTab}
    />
  );
}

interface ContactPanelProps {
  contact: Contact;
  onContactUpdated: ContactSidebarProps["onContactUpdated"];
  tab: PanelTab;
  onTabChange: (tab: PanelTab) => void;
}

function ContactPanel({ contact, onContactUpdated, tab, onTabChange }: ContactPanelProps) {
  const contactId = contact.id;
  const tSidebar = useTranslations("Inbox.sidebar");
  const tContact = useTranslations("Contacts.detailView");
  const dateLocale = getDateLocale(useLocale());

  const { accountId, accountRole } = useAuth();
  const canEdit = accountRole ? canSendMessages(accountRole) : false;
  const [editing, setEditing] = useState(false);
  // Names by user id, for who wrote each note. Null until loaded.
  const [authors, setAuthors] = useState<Map<string, string> | null>(null);
  const [copied, setCopied] = useState(false);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [notes, setNotes] = useState<ContactNote[]>([]);
  const [tags, setTags] = useState<(Tag & { contact_tag_id: string })[]>([]);
  const [allTags, setAllTags] = useState<Tag[]>([]);
  const [savingTags, setSavingTags] = useState(false);
  const [newNote, setNewNote] = useState("");
  const [addingNote, setAddingNote] = useState(false);

  const fetchContactData = useCallback(async () => {
    const supabase = createClient();

    // Fetch deals, notes, and tags in parallel
    const [dealsRes, notesRes, tagsRes, allTagsRes] = await Promise.all([
      supabase
        .from("deals")
        .select("*, stage:pipeline_stages(*)")
        .eq("contact_id", contactId)
        .order("created_at", { ascending: false }),
      supabase
        .from("contact_notes")
        .select("*")
        .eq("contact_id", contactId)
        .order("created_at", { ascending: false }),
      supabase
        .from("contact_tags")
        .select("id, tag_id, tags(*)")
        .eq("contact_id", contactId),
      supabase.from("tags").select("*").order("name"),
    ]);

    if (dealsRes.data) setDeals(dealsRes.data);
    if (notesRes.data) setNotes(notesRes.data);
    if (allTagsRes.data) setAllTags(allTagsRes.data as Tag[]);
    if (tagsRes.data) {
      const mapped = tagsRes.data
        .filter((ct: Record<string, unknown>) => ct.tags)
        .map((ct: Record<string, unknown>) => ({
          ...(ct.tags as Tag),
          contact_tag_id: ct.id as string,
        }));
      setTags(mapped);
      return mapped;
    }
  }, [contactId]);

  // Load on contact change. setContactData/setTags run inside async
  // Supabase callbacks, not synchronously in the effect body.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchContactData();
  }, [fetchContactData]);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    void createClient()
      .from("profiles")
      .select("user_id, full_name")
      .eq("account_id", accountId)
      .then(({ data }) => {
        if (!cancelled && data) {
          setAuthors(new Map(data.map((p) => [p.user_id, p.full_name])));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  const handleToggleTag = useCallback(async (tagId: string) => {
    if (savingTags) return;
    const assignedTag = tags.find((tag) => tag.id === tagId);
    setSavingTags(true);
    try {
      if (assignedTag) await deleteContactTag(contactId, tagId);
      else await addContactTag(contactId, tagId);
      const updated = await fetchContactData();
      // The chat list shows and filters by these too.
      if (updated) onContactUpdated(contactId, { tags: updated });
    } catch (error) {
      console.error("Failed to update contact tags from inbox:", error);
      toast.error(
        error instanceof Error ? error.message : tSidebar("tagUpdateFailed"),
      );
    } finally {
      setSavingTags(false);
    }
  }, [contactId, fetchContactData, onContactUpdated, savingTags, tags, tSidebar]);

  const handleCopyPhone = useCallback(async () => {
    // Copies whatever the row displays — a BSUID-only contact has no
    // phone number to copy, but its @username still identifies them.
    const handle = contactHandle(contact);
    if (!handle) return;
    await navigator.clipboard.writeText(handle);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    // Dep is the whole `contact` object (not `contact?.phone`) so the
    // React Compiler's inference agrees with the manual dep list —
    // fixes the `preserve-manual-memoization` lint error.
  }, [contact]);

  const handleAddNote = useCallback(async () => {
    if (!newNote.trim() || !accountId) return;
    setAddingNote(true);

    const supabase = createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const user = session?.user;

    const { data, error } = await supabase
      .from("contact_notes")
      .insert({
        contact_id: contactId,
        account_id: accountId,
        user_id: user?.id,
        note_text: newNote.trim(),
      })
      .select()
      .single();

    if (!error && data) {
      setNotes((prev) => [data, ...prev]);
      setNewNote("");
    } else {
      console.error("Failed to add note:", error?.message);
      toast.error(tContact("toastNoteAddFailed"));
    }
    setAddingNote(false);
  }, [contactId, newNote, accountId, tContact]);

  const displayName = contact.name || contactHandle(contact);
  const initials = displayName.charAt(0).toUpperCase();

  return (
    <Tabs
      value={tab}
      onValueChange={(value) => onTabChange(value as PanelTab)}
      className="h-full w-70 gap-0 border-l border-border bg-card"
    >
      <div className="shrink-0 border-b border-border px-4 py-3">
        <TabsList className="w-full">
          <TabsTrigger value="details">{tSidebar("details")}</TabsTrigger>
          <TabsTrigger value="notes">
            {tSidebar("notes")}
            {notes.length > 0 && (
              <span className="text-xs tabular-nums text-muted-foreground">{notes.length}</span>
            )}
          </TabsTrigger>
        </TabsList>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        {/* Both stay mounted, so switching tabs keeps unsaved typing. */}
        <TabsContent value="details" keepMounted className="p-4">
          {editing ? (
            <ContactEditForm
              contact={contact}
              onSaved={(changes) => {
                setEditing(false);
                onContactUpdated(contactId, changes);
              }}
              onCancel={() => setEditing(false)}
            />
          ) : (
            <>
              {/* Contact Info */}
              <div className="relative flex flex-col items-center text-center">
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => setEditing(true)}
                    aria-label={tSidebar("editContact")}
                    title={tSidebar("editContact")}
                    className="absolute top-0 right-0 inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
                <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted text-lg font-semibold text-foreground">
                  {contact.avatar_url ? (
                    <img
                      src={contact.avatar_url}
                      alt={displayName}
                      className="h-16 w-16 rounded-full object-cover"
                    />
                  ) : (
                    initials
                  )}
                </div>
                <h3 className="mt-3 text-sm font-semibold text-foreground">
                  {displayName}
                </h3>
                {contact.company && (
                  <p className="text-xs text-muted-foreground">{contact.company}</p>
                )}
              </div>

              {/* Phone */}
              <div className="mt-4 space-y-2">
                <button
                  onClick={handleCopyPhone}
                  style={{ cursor: "pointer" }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted"
                >
                  <Phone className="h-4 w-4 text-muted-foreground" />
                  <span className="flex-1 text-left">
                    {contact.phone?.trim()
                      ? formatPhoneForDisplay(contact.phone)
                      : contactHandle(contact)}
                  </span>
                  {copied ? (
                    <Check className="h-3 w-3 text-primary" />
                  ) : (
                    <Copy className="h-3 w-3 text-muted-foreground" />
                  )}
                </button>

                {contact.email && (
                  <div className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground">
                    <Mail className="h-4 w-4 text-muted-foreground" />
                    <span className="truncate">{contact.email}</span>
                  </div>
                )}
              </div>
            </>
          )}

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          <ContactCustomFields contactId={contactId} canEdit={canEdit} />

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Tags */}
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                <TagIcon className="h-3 w-3" />
                {tSidebar("tags")}
              </div>
              {canEdit && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    disabled={savingTags}
                    style={{ cursor: savingTags ? "not-allowed" : "pointer" }}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/10 disabled:opacity-50"
                  >
                    <Plus className="h-3 w-3" />
                    {tSidebar("addTags")}
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56 border-border bg-popover">
                    <DropdownMenuGroup>
                      <DropdownMenuLabel className="text-xs text-muted-foreground">
                        {tSidebar("availableTags")}
                      </DropdownMenuLabel>
                      {allTags.length === 0 ? (
                        <DropdownMenuItem disabled className="text-xs text-muted-foreground">
                          {tSidebar("noAvailableTags")}
                        </DropdownMenuItem>
                      ) : (
                        allTags.map((tag) => (
                          <DropdownMenuCheckboxItem
                            key={tag.id}
                            checked={tags.some((assigned) => assigned.id === tag.id)}
                            onCheckedChange={() => void handleToggleTag(tag.id)}
                            disabled={savingTags}
                            style={{ cursor: savingTags ? "default" : "pointer" }}
                            className="text-sm text-popover-foreground"
                          >
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: tag.color }}
                            />
                            <span className="truncate">{tag.name}</span>
                          </DropdownMenuCheckboxItem>
                        ))
                      )}
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              {tags.length === 0 ? (
                <p className="px-1 text-xs text-muted-foreground">{tSidebar("noTags")}</p>
              ) : (
                tags.map((tag) => (
                  <span
                    key={tag.contact_tag_id}
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium"
                    style={{
                      backgroundColor: `${tag.color}20`,
                      color: tag.color,
                    }}
                  >
                    <span>{tag.name}</span>
                    {canEdit && (
                      <button
                        type="button"
                        aria-label={tSidebar("removeTag", { tag: tag.name })}
                        title={tSidebar("removeTag", { tag: tag.name })}
                        onClick={() => void handleToggleTag(tag.id)}
                        disabled={savingTags}
                        style={{ cursor: savingTags ? "default" : "pointer" }}
                        className="rounded-full opacity-70 transition-opacity hover:opacity-100 disabled:opacity-40"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </span>
                ))
              )}
            </div>
          </div>

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Active Deals */}
          <div>
            <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <DollarSign className="h-3 w-3" />
              {tSidebar("deals")}
            </div>
            <div className="mt-2 space-y-2">
              {deals.length === 0 ? (
                <p className="px-1 text-xs text-muted-foreground">{tSidebar("noDeals")}</p>
              ) : (
                deals.map((deal) => (
                  <div
                    key={deal.id}
                    className="rounded-lg bg-muted px-3 py-2"
                  >
                    <p className="text-sm font-medium text-foreground">
                      {deal.title}
                    </p>
                    <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
                      <span>
                        {deal.currency ?? "$"}
                        {deal.value.toLocaleString()}
                      </span>
                      {deal.stage && (
                        <span
                          className="rounded-full px-1.5 py-0.5 text-[10px]"
                          style={{
                            backgroundColor: `${deal.stage.color}20`,
                            color: deal.stage.color,
                          }}
                        >
                          {deal.stage.name}
                        </span>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </TabsContent>

        <TabsContent value="notes" keepMounted className="p-4">
          {canEdit && (
            <div className="mb-4 space-y-2">
              <Textarea
                value={newNote}
                onChange={(e) => setNewNote(e.target.value)}
                placeholder={tSidebar("addNotePlaceholder")}
                aria-label={tSidebar("addNotePlaceholder")}
                rows={3}
                className="resize-none"
              />
              <Button
                size="sm"
                className="w-full"
                onClick={handleAddNote}
                disabled={!newNote.trim() || addingNote}
              >
                <Plus className="size-3.5" />
                {tContact("notesTab.save")}
              </Button>
            </div>
          )}
          {notes.length === 0 ? (
            <p className="text-center text-xs text-muted-foreground">
              {tContact("notesTab.noNotes")}
            </p>
          ) : (
            <ul className="space-y-2">
              {notes.map((note) => (
                <li key={note.id} className="rounded-lg bg-muted px-3 py-2">
                  <p className="text-sm break-words whitespace-pre-wrap text-foreground">
                    {note.note_text}
                  </p>
                  <p className="mt-1.5 text-[11px] text-muted-foreground">
                    {authors && (
                      <span className="font-medium">
                        {authors.get(note.user_id) || tSidebar("formerTeammate")}
                        {" · "}
                      </span>
                    )}
                    {format(new Date(note.created_at), "PP HH:mm", { locale: dateLocale })}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </TabsContent>
      </ScrollArea>
    </Tabs>
  );
}
