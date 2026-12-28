import { parseInternationalPhone } from "@/lib/whatsapp/phone-utils";
import type { Contact } from "@/types";

export interface ContactEditValues {
  name: string;
  phone: string;
  email: string;
  company: string;
}

export interface ContactEditResult {
  error: "phone-required" | "phone-country-code" | null;
  /** Only what differs, so an edit never overwrites a teammate's other one. */
  changes: Partial<Record<keyof ContactEditValues, string | null>>;
}

/**
 * Same phone rules as the contacts page: a changed number needs `+` and a
 * country code, an unchanged one is left alone (inbound messages store
 * digits only). A contact WhatsApp identified without a number may stay so.
 */
export function checkContactEdit(contact: Contact, values: ContactEditValues): ContactEditResult {
  const changes: ContactEditResult["changes"] = {};
  for (const field of ["name", "email", "company"] as const) {
    const next = values[field].trim();
    if (next !== (contact[field] ?? "")) changes[field] = next || null;
  }

  const phone = values.phone.trim();
  if (phone !== (contact.phone ?? "")) {
    if (!phone) return { error: "phone-required", changes: {} };
    if (!parseInternationalPhone(phone)) return { error: "phone-country-code", changes: {} };
    changes.phone = phone;
  }
  return { error: null, changes };
}
