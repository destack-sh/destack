import { relation, WILDCARD } from "@destack/access";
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
        descriptions: { export: t`names and addresses` },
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
            title: {
                ...t.context("label")`${argument("things")}, including ${argument("covered")}`,
                values: { things: things.title, covered: t`names and addresses` },
            },
            actions: ["export"],
            asks: [],
            limits: [t`Through ${"print"}`],
        },
    ]);
});

/** Write the access to everything as one entry narrows it. */
function write(entry: object): string {
    const access = AccessPresentation.of({ permission: "*", ...entry }, () => undefined);

    return AccessPresentation.write(access, SOURCE);
}

test("write full access by its level", () => {
    expect([{}, { mode: "approval" }, { objectId: "ada" }].map(write)).toEqual([
        "Full access",
        "Everything you have access to: Full access (Asks first)",
        "Everything you have access to: Full access (One item)",
    ]);
});

/** List what some actions do with things. */
function phrases(title: AccessPresentation["title"], ...actions: string[]) {
    return AccessPresentation.phrases({ title, actions, asks: [], limits: [] });
}

test("write what an app wants to do", () => {
    // describe levels, single actions, an unknown one, an ability and everything
    const contacts = { ...contact.title, values: { count: 2 } };
    const wanted = [
        ...phrases(contacts, "read"),
        ...phrases(contacts, "read", "comment", "write"),
        ...phrases(contacts, "read", "delete"),
        ...phrases(contacts, "export"),
        ...phrases(contacts, "translate"),
        ...phrases(t.context("label")`your screen`, "wake"),
        ...phrases("example.com"),
        ...phrases(t.context("label")`everything you have access to`, WILDCARD),
    ];

    expect(wanted.map((each) => SOURCE.list([each]))).toEqual([
        "view contacts",
        "edit contacts",
        "view contacts",
        "delete contacts",
        "export contacts",
        "use contacts (translate)",
        "leave your screen on",
        "use example.com",
        "manage everything you have access to",
    ]);
});
