import { Search } from "@destack/db";
import { presentable } from "../trait/presentable.ts";
import { defineIcon } from "@destack/icon/declare";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { through } from "@destack/access";
import { defineObject, field } from "../index.ts";
import { space } from "../test/space.ts";
import { Choice } from "./choice.ts";

test("compare choices by value, looks and icon reference", () => {
    // draw two choices with one package icon, read again, and one with another icon
    const bar = defineIcon({ name: "bar", drawing: { body: '<rect width="3" height="9"/>' } });
    const again = { package: bar.package, name: bar.name };
    const low = { value: 1, title: "Low", icon: { icon: bar }, color: "green" } as const;
    const lowAgain = { value: 1, title: "Low", icon: { icon: again }, color: "green" } as const;
    const lowEmoji = { value: 1, title: "Low", icon: { emoji: "🌱" }, color: "green" } as const;
    const lowBell = { value: 1, title: "Low", icon: { icon: "fill/bell" } } as const;

    // expect only the choices that look the same to be the same
    expect([
        Choice.isSame(low, lowAgain),
        Choice.isSame(low, lowEmoji),
        Choice.isSame(lowEmoji, { ...lowEmoji }),
        Choice.isSame(lowBell, { ...lowBell, title: "Lower" }),
    ]).toEqual([true, false, true, false]);
});

test("reuse the earlier choices that look the same", () => {
    // list two choices, then the same two read again beside a third
    const low = { value: 1, title: "Low" };
    const high = { value: 3, title: "High" };
    const earlier = [low, high];
    const reused = Choice.reuse(earlier, [{ ...low }, { value: 2, title: "Medium" }, { ...high }]);

    // expect the earlier list for the same choices, else the earlier objects beside the new one
    expect([
        Choice.reuse(earlier, [{ ...low }, { ...high }]) === earlier,
        reused[0] === low,
        reused[2] === high,
        reused,
    ]).toEqual([true, true, true, [low, { value: 2, title: "Medium" }, high]]);
});

test("read a search's hit with the title of its type", () => {
    // find a note, titled by its type in the source locale
    const note = defineObject({
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: space,
        fields: { title: field.string() },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "read") },
        },
        traits: [presentable({})],
    });
    const reference = note.reference("space-1", "note-1");
    const row = { id: "note-1", scope: "space-1", title: "Groceries" };
    const context = {
        subject: undefined,
        scope: "space-1",
        installation: undefined,
        moment: { now: 0, timeZone: "UTC" },
    };
    const source = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" });
    const hit = { reference, row, relevance: 1, excerpt: [{ text: "Oat milk" }] };

    expect(Choice.hit(note, hit, context, source)).toEqual({
        value: reference,
        title: "Groceries",
        icon: undefined,
        color: undefined,
        description: undefined,
        card: {},
        isUntitled: false,
        excerpt: [{ text: "Oat milk" }],
        typeTitle: "Note",
        typePlural: "Notes",
    });
});

test("tell a choice found by its title or another name from one found by its text", () => {
    // find an incident page by its title, its key, its text, and a word neither shows
    const text = [{ text: "Anything that breaks the product." }];
    const incidents = { value: 1, title: "Incidents", identifier: "PAGE-7", excerpt: text };
    const isNamed = (words: string) => Choice.isNamed(incidents, Search.of(words));

    // expect only the text's own word to leave it unnamed
    expect({
        title: isNamed("incid"),
        key: isNamed("page-7"),
        text: isNamed("breaks"),
        alias: isNamed("outage"),
        untexted: Choice.isNamed({ value: 1, title: "Incidents" }, Search.of("outage")),
    }).toEqual({ title: true, key: true, text: false, alias: true, untexted: true });
});
