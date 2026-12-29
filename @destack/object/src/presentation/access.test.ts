import { relation } from "@destack/access";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { defineObject } from "../index.ts";
import { space } from "../test/space.ts";
import { AccessPresentation } from "./access.ts";

/** English without marks around arguments. */
const SOURCE = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC", bidiIsolation: "none" });

/** Contacts whose export says what it covers. */
const contact = defineObject({
    name: "contact",
    plural: "contacts",
    title: t`${plural(argument("count"), { one: "contact", other: "contacts" })}`,
    icon: "users",
    scope: space,
    access: {
        permissions: {
            read: relation("owner"),
            write: relation("owner"),
            export: relation("owner"),
        },
        descriptions: { export: t`Names and addresses` },
    },
});

test("merge the access to the same things", () => {
    // read at once, write and delete on approval, read on approval too, and write one until later
    const describe = (name: "read" | "write" | "export", entry: object = {}) =>
        AccessPresentation.of({ permission: contact.permission(name), ...entry }, () => contact);
    const merged = AccessPresentation.merge([
        describe("read"),
        describe("write", { mode: "approval" }),
        describe("read", { mode: "approval" }),
        describe("write", { objectId: "ada", until: 5 }),
        describe("export", { method: "print" }),
    ]);

    const things = { title: { ...contact.title, values: { count: 2 } }, icon: "users" };
    expect(merged).toEqual([
        { ...things, actions: ["read", "write"], asks: ["write"], limits: [] },
        {
            ...things,
            actions: ["write"],
            asks: [],
            limits: [t.context("label")`One item`],
            until: 5,
        },
        {
            ...things,
            actions: ["export"],
            asks: [],
            limits: [t`Names and addresses`, t`Through ${"print"}`],
        },
    ]);
});

/** Write the access to everything as one entry narrows it. */
function written(entry: object): string {
    const access = AccessPresentation.of({ permission: "*", ...entry }, () => undefined);

    return AccessPresentation.write(access, SOURCE);
}

test("write the whole access by its level, and what narrows it", () => {
    expect([{}, { mode: "approval" }, { objectId: "ada" }].map(written)).toEqual([
        "Full access",
        "Everything you have access to: Full access (Asks first)",
        "Everything you have access to: Full access (One item)",
    ]);
});
