"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2, TextCursorInput } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { planCustomValueWrites } from "@/lib/contacts/custom-value-writes";
import { createClient } from "@/lib/supabase/client";
import type { CustomField } from "@/types";

interface ContactCustomFieldsProps {
  contactId: string;
  canEdit: boolean;
}

/** Mount with `key={contactId}`: drafts belong to one contact. */
export function ContactCustomFields({ contactId, canEdit }: ContactCustomFieldsProps) {
  const t = useTranslations("Contacts.detailView");
  // Null until both loads succeed: editing over values we failed to read
  // would hide what is already saved.
  const [fields, setFields] = useState<CustomField[] | null>(null);
  const [saved, setSaved] = useState<Record<string, string>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const supabase = createClient();
    void Promise.all([
      supabase.from("custom_fields").select("*").order("field_name"),
      supabase
        .from("contact_custom_values")
        .select("custom_field_id, value")
        .eq("contact_id", contactId),
    ]).then(([fieldsRes, valuesRes]) => {
      if (cancelled) return;
      const error = fieldsRes.error ?? valuesRes.error;
      if (error) {
        console.error("[inbox] custom fields failed to load:", error.message);
        return;
      }
      setSaved(
        Object.fromEntries(
          (valuesRes.data ?? []).map((v) => [v.custom_field_id, v.value ?? ""]),
        ),
      );
      setFields(fieldsRes.data ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, [contactId]);

  if (!fields) return null;

  const changed = Object.fromEntries(
    Object.entries(drafts).filter(([id, value]) => value.trim() !== (saved[id] ?? "")),
  );
  const hasChanges = Object.keys(changed).length > 0;

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!hasChanges || saving) return;
    setSaving(true);
    const supabase = createClient();
    const { upserts, clearedFieldIds } = planCustomValueWrites(contactId, changed);
    try {
      if (upserts.length > 0) {
        const { error } = await supabase
          .from("contact_custom_values")
          .upsert(upserts, { onConflict: "contact_id,custom_field_id" });
        if (error) throw error;
      }
      if (clearedFieldIds.length > 0) {
        const { error } = await supabase
          .from("contact_custom_values")
          .delete()
          .eq("contact_id", contactId)
          .in("custom_field_id", clearedFieldIds);
        if (error) throw error;
      }
      setSaved((prev) => ({
        ...prev,
        ...Object.fromEntries(Object.entries(changed).map(([id, v]) => [id, v.trim()])),
      }));
      toast.success(t("toastCustomFieldsSaved"));
    } catch (error) {
      console.error("[inbox] custom fields failed to save:", error);
      toast.error(t("toastCustomFieldsFailed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSave}>
      <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        <TextCursorInput className="h-3 w-3" />
        {t("customFields")}
      </div>
      {fields.length === 0 ? (
        <p className="mt-2 px-1 text-xs text-muted-foreground">{t("noCustomFields")}</p>
      ) : (
        <div className="mt-2 space-y-2 px-1">
          {fields.map((field) => (
            <div key={field.id} className="space-y-1">
              <Label
                htmlFor={`custom-${field.id}`}
                className="text-xs font-normal text-muted-foreground"
              >
                {field.field_name}
              </Label>
              <Input
                id={`custom-${field.id}`}
                value={drafts[field.id] ?? saved[field.id] ?? ""}
                onChange={(e) =>
                  setDrafts((prev) => ({ ...prev, [field.id]: e.target.value }))
                }
                disabled={!canEdit || saving}
                placeholder={
                  canEdit ? t("enterCustomField", { name: field.field_name }) : undefined
                }
              />
            </div>
          ))}
          {hasChanges && (
            <Button type="submit" size="sm" disabled={saving} className="w-full">
              {saving && <Loader2 className="size-3.5 animate-spin" />}
              {t("saveCustomFieldsBtn")}
            </Button>
          )}
        </div>
      )}
    </form>
  );
}
