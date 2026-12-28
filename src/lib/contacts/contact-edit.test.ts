import { describe, expect, it } from "vitest";
import type { Contact } from "@/types";
import { checkContactEdit } from "./contact-edit";

const contact = { id: "c", name: "Asha", phone: "919876543210", email: null } as unknown as Contact;
const same = { name: "Asha", phone: "919876543210", email: "", company: "" };

describe("checkContactEdit", () => {
  it("writes only what changed", () => {
    expect(checkContactEdit(contact, same)).toEqual({ error: null, changes: {} });
    expect(checkContactEdit(contact, { ...same, name: " Asha K ", company: "Acme" })).toEqual({
      error: null,
      changes: { name: "Asha K", company: "Acme" },
    });
  });

  it("clears a field that was emptied", () => {
    expect(checkContactEdit(contact, { ...same, name: " " }).changes).toEqual({ name: null });
  });

  it("requires a country code only for a changed number", () => {
    expect(checkContactEdit(contact, { ...same, phone: "9876543211" }).error).toBe("phone-country-code");
    expect(checkContactEdit(contact, { ...same, phone: "+919876543211" }).changes).toEqual({
      phone: "+919876543211",
    });
  });

  it("does not let a number be removed, but allows contacts that never had one", () => {
    expect(checkContactEdit(contact, { ...same, phone: "" }).error).toBe("phone-required");
    const noPhone = { ...contact, phone: "" };
    expect(checkContactEdit(noPhone, { ...same, phone: "", name: "New" })).toEqual({
      error: null,
      changes: { name: "New" },
    });
  });
});
