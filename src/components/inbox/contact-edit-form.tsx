"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createClient } from "@/lib/supabase/client";
import { checkContactEdit, type ContactEditValues } from "@/lib/contacts/contact-edit";
import { isUniqueViolation } from "@/lib/contacts/dedupe";
import type { Contact } from "@/types";

const FIELDS = ["name", "phone", "email", "company"] as const;

interface ContactEditFormProps {
  contact: Contact;
  onSaved: (changes: Partial<Contact>) => void;
  onCancel: () => void;
}

export function ContactEditForm({ contact, onSaved, onCancel }: ContactEditFormProps) {
  const t = useTranslations("Inbox.sidebar");
  const tContact = useTranslations("Contacts.detailView");
  const [values, setValues] = useState<ContactEditValues>({
    name: contact.name ?? "",
    phone: contact.phone ?? "",
    email: contact.email ?? "",
    company: contact.company ?? "",
  });
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const { error: invalid, changes } = checkContactEdit(contact, values);
    if (invalid) {
      toast.error(
        invalid === "phone-required"
          ? tContact("toastPhoneRequired")
          : tContact("toastPhoneNeedsCountryCode"),
      );
      return;
    }
    if (Object.keys(changes).length === 0) {
      onCancel();
      return;
    }

    setSaving(true);
    // `.single()` turns a write RLS refused (zero rows) into an error.
    const { error } = await createClient()
      .from("contacts")
      .update({ ...changes, updated_at: new Date().toISOString() })
      .eq("id", contact.id)
      .select("id")
      .single();
    setSaving(false);

    if (error) {
      toast.error(
        isUniqueViolation(error) ? t("duplicatePhone") : tContact("toastUpdateFailed"),
      );
      return;
    }
    toast.success(tContact("toastUpdated"));
    onSaved(changes as Partial<Contact>);
  }

  return (
    <form
      onSubmit={handleSubmit}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        // The inbox also listens for Escape.
        e.stopPropagation();
        onCancel();
      }}
      className="space-y-3"
    >
      {FIELDS.map((field) => (
        <div key={field} className="space-y-1">
          <Label htmlFor={`contact-${field}`} className="text-xs text-muted-foreground">
            {tContact(field)}
          </Label>
          <Input
            id={`contact-${field}`}
            type={field === "email" ? "email" : field === "phone" ? "tel" : "text"}
            autoFocus={field === "name"}
            value={values[field]}
            onChange={(e) => setValues((prev) => ({ ...prev, [field]: e.target.value }))}
          />
        </div>
      ))}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={saving} className="flex-1">
          {saving && <Loader2 className="size-3.5 animate-spin" />}
          {tContact("saveChangesBtn")}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel} disabled={saving}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  );
}
