import { ModuleMetadata } from "@destack/package";
import { Duration, present } from "@destack/schema";
import { expect, test } from "@destack/test";
import type { Catalog } from "../message/catalog.ts";
import { argument, Message, plural, select, t } from "../message/message.ts";
import { Localization } from "./localization.ts";

/** The first strong isolate MessageFormat 2 places around a string value. */
const OPEN = String.fromCodePoint(0x2068);

/** The pop directional isolate closing a string value. */
const CLOSE = String.fromCodePoint(0x2069);

/** A fixed instant to measure relative times from. */
const NOW = Date.UTC(2026, 9, 4, 12);

/** One second in milliseconds. */
const SECOND = 1000;

/** One minute in milliseconds. */
const MINUTE = 60 * SECOND;

/** One hour in milliseconds. */
const HOUR = 60 * MINUTE;

/** One day in milliseconds. */
const DAY = 24 * HOUR;

/** A module of the notes package. */
const NOTES = ModuleMetadata.parse({
    package: {
        id: "package-01996ab0-0000-7000-8000-000000000001",
        name: "@example/notes",
        version: "2026.10.0",
    },
});

/** A module of the mail package. */
const MAIL = ModuleMetadata.parse({
    package: {
        id: "package-01996ab0-0000-7000-8000-000000000002",
        name: "@example/mail",
        version: "2026.10.0",
    },
});

/** Write the notes package's plural message about archiving notes into a notebook. */
function archived(count: number): Message {
    return t.withModule(
        NOTES,
    )`Archived ${plural(count, { one: "# note", other: "# notes" })} in ${"Trips"}`;
}

/** Write the message naming who replied, selected by gender. */
function replied(person: string): Message {
    return t`${select(person, { woman: "She", man: "He", other: "They" })} replied`;
}

/** The notes package's German catalog translating the archive message. */
const GERMAN: Catalog = {
    package: NOTES.package.id,
    locale: "de",
    messages: {
        [archived(1).id]: [
            ".input {$p0 :number}",
            ".match $p0",
            "one {{{$p0} Notiz in {$p1} archiviert}}",
            "* {{{$p0} Notizen in {$p1} archiviert}}",
        ].join("\n"),
    },
};

test("render the nearest translation", () => {
    expect([
        Localization.of("de-AT", [GERMAN], { timeZone: "UTC" }).render(archived(1)),
        Localization.of("de", [GERMAN], { timeZone: "UTC" }).render(archived(3)),
    ]).toEqual([
        `1 Notiz in ${OPEN}Trips${CLOSE} archiviert`,
        `3 Notizen in ${OPEN}Trips${CLOSE} archiviert`,
    ]);
});

test("render untranslated source", () => {
    expect([
        Localization.of("en-GB", [GERMAN], { timeZone: "UTC" }).render(archived(1)),
        Localization.of("fr", [GERMAN], { timeZone: "UTC" }).render(archived(2)),
        Localization.of("de", [GERMAN], { timeZone: "UTC" }).render(t.withModule(NOTES)`Saved`),
    ]).toEqual([
        `Archived 1 note in ${OPEN}Trips${CLOSE}`,
        `Archived 2 notes in ${OPEN}Trips${CLOSE}`,
        "Saved",
    ]);
});

test("render a person's text as written", () => {
    // show text a person wrote in every locale
    const german = Localization.of("de", [GERMAN], { timeZone: "UTC" });

    expect(german.render("Kundin {name}")).toBe("Kundin {name}");
});

test("translate per package", () => {
    // write "Close" in both packages, each translated differently into German
    const notes = t.withModule(NOTES)`Close`;
    const mail = t.withModule(MAIL)`Close`;
    const catalogs: Catalog[] = [
        { package: NOTES.package.id, locale: "de", messages: { [notes.id]: "Schließen" } },
        { package: MAIL.package.id, locale: "de", messages: { [mail.id]: "Zumachen" } },
    ];
    const german = Localization.of("de", catalogs, { timeZone: "UTC" });

    expect([notes.id === mail.id, german.render(notes), german.render(mail)]).toEqual([
        true,
        "Schließen",
        "Zumachen",
    ]);
});

test("render nested messages", () => {
    // write the mail package's action title around a label the notes package translates
    const label = t.withModule(NOTES)`Priority`;
    const title = t.withModule(MAIL)`Change ${argument("field")}`;
    const catalogs: Catalog[] = [
        { package: NOTES.package.id, locale: "de", messages: { [label.id]: "Priorität" } },
        { package: MAIL.package.id, locale: "de", messages: { [title.id]: "{$field} ändern" } },
    ];

    expect(
        Localization.of("de", catalogs, { timeZone: "UTC" }).render(title, { field: label }),
    ).toBe(`${OPEN}Priorität${CLOSE} ändern`);
});

test("render a translation's text around its argument places", () => {
    // place the arguments where the German sentence orders them, and the own values as text
    const changed = t.withModule(
        MAIL,
    )`changed ${argument("field")} in ${"Trips"} to ${argument("after")}`;
    const catalogs: Catalog[] = [
        {
            package: MAIL.package.id,
            locale: "de",
            messages: { [changed.id]: "hat {$field} in {$p1} auf {$after} geändert" },
        },
    ];

    expect(Localization.of("de", catalogs, { timeZone: "UTC" }).renderToParts(changed)).toEqual([
        { kind: "text", text: "hat " },
        { kind: "argument", name: "field" },
        { kind: "text", text: " in Trips auf " },
        { kind: "argument", name: "after" },
        { kind: "text", text: " geändert" },
    ]);
});

test("render a translation's message values as arguments with their text", () => {
    // write the label in its own language, as an argument the reader can style
    const label = t.withModule(NOTES)`Priority`;
    const title = t.withModule(MAIL)`Change ${argument("field")}`;
    const catalogs: Catalog[] = [
        { package: NOTES.package.id, locale: "de", messages: { [label.id]: "Priorität" } },
        { package: MAIL.package.id, locale: "de", messages: { [title.id]: "{$field} ändern" } },
    ];

    expect(
        Localization.of("de", catalogs, { timeZone: "UTC" }).renderToParts({
            ...title,
            values: { field: label },
        }),
    ).toEqual([
        { kind: "argument", name: "field", text: "Priorität" },
        { kind: "text", text: " ändern" },
    ]);
});

test("capitalize a nested message that starts the sentence", () => {
    // start the French success with the type, and the English one after its verb
    const task = t.withModule(NOTES)`${plural(argument("count"), { one: "task", other: "tasks" })}`;
    const created = t.withModule(MAIL)`${argument("objects")} created`;
    const create = t.withModule(MAIL)`Create ${argument("objects")}`;
    const catalogs: Catalog[] = [
        { package: NOTES.package.id, locale: "fr", messages: { [task.id]: "tâche" } },
        { package: MAIL.package.id, locale: "fr", messages: { [create.id]: "{$objects} à créer" } },
    ];
    const english = Localization.of("en", catalogs, { timeZone: "UTC" });
    const french = Localization.of("fr", catalogs, { timeZone: "UTC" });
    const objects = { ...task, values: { count: 1 } };
    const amount = { ...t.withModule(MAIL)`${argument("type")}`, values: { type: objects } };

    // capitalize the nested message alone, a person's text never, and isolate a phrase only among text
    expect([
        english.render(created, { objects }),
        english.render(create, { objects }),
        english.render(create, { objects: amount }),
        english.render(created, { objects: amount }),
        french.render(create, { objects }),
        english.render(created, { objects: "ada's list" }),
        english.render(t.withModule(MAIL)`${argument("type")}`, { type: objects }),
    ]).toEqual([
        `${OPEN}Task${CLOSE} created`,
        `Create ${OPEN}task${CLOSE}`,
        `Create ${OPEN}task${CLOSE}`,
        `${OPEN}Task${CLOSE} created`,
        `${OPEN}Tâche${CLOSE} à créer`,
        `${OPEN}ada's list${CLOSE} created`,
        "Task",
    ]);
});

test("render a package without a catalog in the source language", () => {
    // render a notes message with its catalogs, and a mail message without any
    const german = Localization.of("de", [GERMAN], { timeZone: "UTC" });
    const rendered = [german.render(archived(1)), german.render(t.withModule(MAIL)`Close`)];

    expect(rendered).toEqual([`1 Notiz in ${OPEN}Trips${CLOSE} archiviert`, "Close"]);
});

test("select variants", () => {
    const english = Localization.of("en", [], { timeZone: "UTC" });
    expect([
        english.render(replied("woman")),
        english.render(replied("man")),
        english.render(replied("someone")),
    ]).toEqual(["She replied", "He replied", "They replied"]);
});

test("format money", () => {
    const [english, german] = [
        Localization.of("en", [], { timeZone: "UTC" }),
        Localization.of("de", [], { timeZone: "UTC" }),
    ];
    expect([
        english.money(1200, "EUR"),
        german.money(1200, "EUR"),
        english.money(1200, "JPY"),
        english.money(1200, "KWD"),
        english.money(1200, "x-credits"),
        english.money(0, "USD"),
    ]).toEqual(["€12.00", "12,00 €", "¥1,200", "KWD 1.200", "1,200 credits", "$0.00"]);
});

test("format numbers and dates", () => {
    const [english, german] = [
        Localization.of("en", [], { timeZone: "UTC" }),
        Localization.of("de", [], { timeZone: "UTC" }),
    ];
    expect([
        english.number(1234.5),
        german.number(1234.5),
        english.date(NOW, { dateStyle: "long", timeZone: "UTC" }),
        german.date(NOW, { dateStyle: "long", timeZone: "UTC" }),
        english.dateRange(NOW, NOW + 3 * 24 * HOUR, { dateStyle: "medium", timeZone: "UTC" }),
        german.dateRange(NOW, NOW + 3 * 24 * HOUR, { dateStyle: "medium", timeZone: "UTC" }),
        english.partialDate("02-29"),
        german.partialDate("03-14"),
        german.partialDate("1988-03-14"),
        english.list(["notes", "tasks", "pages"]),
        german.list(["Notizen", "Aufgaben"]),
    ]).toEqual([
        "1,234.5",
        "1.234,5",
        "October 4, 2026",
        "4. Oktober 2026",
        "Oct 4 – 7, 2026",
        "04.–07.10.2026",
        "Feb 29",
        "14. März",
        "14.03.1988",
        "notes, tasks, and pages",
        "Notizen und Aufgaben",
    ]);
});

test("write instants in the localization's time zone", () => {
    // write an instant for Zurich, Tokyo and UTC
    const zurich = Localization.of("en", [], { timeZone: "Europe/Zurich" });
    const tokyo = Localization.of("en", [], { timeZone: "Asia/Tokyo" });
    const options = { timeStyle: "short", hourCycle: "h23" } as const;

    expect([
        zurich.timeZone,
        zurich.date(NOW, options),
        tokyo.date(NOW, options),
        tokyo.date(NOW, { ...options, timeZone: "UTC" }),
    ]).toEqual(["Europe/Zurich", "14:00", "21:00", "12:00"]);
});

test("write days relative to today", () => {
    const [english, german] = [
        Localization.of("en", [], { timeZone: "UTC" }),
        Localization.of("de", [], { timeZone: "UTC" }),
    ];

    expect([
        english.relativeDay("2026-10-01", "2026-10-01"),
        english.relativeDay("2026-10-02", "2026-10-01"),
        english.relativeDay("2026-09-30", "2026-10-01"),
        english.relativeDay("2026-10-04", "2026-10-01"),
        german.relativeDay("2026-10-02", "2026-10-01"),
    ]).toEqual(["today", "tomorrow", "yesterday", "in 3 days", "morgen"]);
});

test("write a near day in a word", () => {
    const english = Localization.of("en", [], { timeZone: "UTC" });
    const options = { day: "numeric", month: "short" } as const;

    expect([
        english.nearDay("2026-09-29", "2026-10-01", options),
        english.nearDay("2026-09-30", "2026-10-01", options),
        english.nearDay("2026-10-01", "2026-10-01", options),
        english.nearDay("2026-10-02", "2026-10-01", options),
        english.nearDay("2026-10-03", "2026-10-01", options),
    ]).toEqual(["Sep 29", "yesterday", "today", "tomorrow", "Oct 3"]);
});

test("write a count short", () => {
    const counts = [0, 999, 1240, 12_746, 1_249_000];
    const short = (tag: string) =>
        counts.map((count) =>
            Localization.of(tag, [], { timeZone: "UTC" }).count(count).replace("\u00a0", " "),
        );

    expect([short("en"), short("de"), short("es")]).toEqual([
        ["0", "999", "1.2K", "12.7K", "1.2M"],
        ["0", "999", "1240", "12.746", "1,2 Mio."],
        ["0", "999", "1,2 mil", "12,7 mil", "1,2 M"],
    ]);
});

/** Write a timestamp as a locale reads it at a moment. */
function write(tag: string, time: string, now: string, timeZone = "UTC"): string {
    return Localization.of(tag, [], { timeZone }).timestamp(Date.parse(time), Date.parse(now));
}

test("write a timestamp by its day", () => {
    const now = "2026-11-05T12:00:00Z";

    expect([
        write("en-GB", "2026-11-05T09:05:00Z", now),
        write("en-US", "2026-11-05T18:05:00Z", now).replace("\u202f", " "),
        // read the day in the reader's time zone
        write("en-GB", "2026-11-04T23:30:00Z", now, "Europe/Zurich"),
        // start the week where the locale does
        write("en-GB", "2026-11-02T09:00:00Z", now),
        write("en-GB", "2026-11-01T09:00:00Z", now),
        write("en-US", "2026-11-01T09:00:00Z", now),
        // write a time ahead alike
        write("en-GB", "2026-11-08T09:00:00Z", now),
        write("en-GB", "2026-11-09T09:00:00Z", now),
        // write the weekday across the new year
        write("en-GB", "2025-12-30T09:00:00Z", "2026-01-01T12:00:00Z"),
        write("en-GB", "2025-12-20T09:00:00Z", "2026-01-01T12:00:00Z"),
        write("de", "2026-09-12T09:00:00Z", now),
    ]).toEqual([
        "09:05",
        "6:05 PM",
        "00:30",
        "Mon",
        "1 Nov",
        "Sun",
        "Sun",
        "9 Nov",
        "Tue",
        "20 Dec 2025",
        "12. Sept.",
    ]);
});

test("format relative time", () => {
    const [english, german] = [
        Localization.of("en", [], { timeZone: "UTC" }),
        Localization.of("de", [], { timeZone: "UTC" }),
    ];
    expect([
        english.relative(NOW - 45_000, NOW, { precision: "minute" }),
        german.relative(NOW - 45_000, NOW, { precision: "minute" }),
        english.relative(NOW - 90_000, NOW, { precision: "minute" }),
        english.relative(NOW - HOUR + 1000, NOW),
        english.relative(NOW - 3 * 24 * HOUR, NOW),
        german.relative(NOW + 2 * HOUR, NOW),
        english.relative(NOW - 24 * HOUR, NOW),
        english.relative(NOW - 10_000, NOW),
        english.relative(NOW, NOW),
    ]).toEqual([
        "now",
        "jetzt",
        "1 min. ago",
        "1 hr. ago",
        "3 days ago",
        "in 2 Std.",
        "yesterday",
        "10 sec. ago",
        "now",
    ]);
});

test("format durations in two units", () => {
    const [english, german] = [
        Localization.of("en", [], { timeZone: "UTC" }),
        Localization.of("de", [], { timeZone: "UTC" }),
    ];
    expect([
        english.duration(0.25),
        english.duration(8.46),
        english.duration(85),
        english.duration(1500),
        german.duration(1500),
        english.duration(2 * HOUR),
        english.duration(HOUR + 29 * MINUTE + 50 * SECOND),
        english.duration(59 * MINUTE + 59.6 * SECOND),
        english.duration(9 * DAY + 3 * HOUR),
    ]).toEqual(["250μs", "8.5ms", "85ms", "1s 500ms", "1s 500ms", "2h", "1h 30m", "1h", "1w 2d"]);
});

test("read formatted durations back", () => {
    // format each length, then read it back in milliseconds
    const english = Localization.of("en", [], { timeZone: "UTC" });
    const lengths = [90 * MINUTE, DAY + 2 * HOUR, 45 * SECOND, 0];
    const written = lengths.map((length) => english.duration(length));
    const read = written.map((text) => Duration.milliseconds(present(Duration.read(text), text)));

    expect({ written, read }).toEqual({ written: ["1h 30m", "1d 2h", "45s", "0s"], read: lengths });
});

test("require arguments", () => {
    // render the notes' shared message for ada's two notes
    const shared = t.withModule(
        NOTES,
    )`${argument("author")} shared ${plural(argument("count"), { one: "# note", other: "# notes" })}`;
    const localization = Localization.of("en", [], { timeZone: "UTC" });
    expect(localization.render(shared, { author: "Ada", count: 2 })).toBe(
        `${OPEN}Ada${CLOSE} shared 2 notes`,
    );

    // refuse an untyped message whose reader leaves an argument out
    const untyped: Message = shared;
    expect(() => localization.render(untyped, { author: "Ada" })).toThrow(
        new TypeError("could not format message: 'Variable not available: $count'"),
    );
});

test("isolate opposing text", () => {
    const rendered = ["en", "de", "ar"].map((tag) =>
        Localization.of(tag, [], { timeZone: "UTC" }).render(t`Close`),
    );

    expect(rendered).toEqual(["Close", "Close", `${OPEN}Close${CLOSE}`]);
});

test("list messages as they read in a sentence", () => {
    // render a label inside an action's title, and among a list with a person's text
    const english = Localization.of("en", [], { timeZone: "UTC", bidiIsolation: "none" });
    const due = t`due date`;

    expect([
        english.render(t`Change ${argument("field")}`, { field: due }),
        english.list([due, t`owner`, "Ada"]),
    ]).toEqual(["Change due date", "due date, owner, and Ada"]);
});

test("render plain text without isolates", () => {
    // render a value and an opposing language's text, isolated by default and plain on request
    const message = t`Move to ${argument("state")}`;
    const texts = (["default", "none"] as const).flatMap((bidiIsolation) => [
        Localization.of("en", [], { timeZone: "UTC", bidiIsolation }).render(message, {
            state: "To do",
        }),
        Localization.of("ar", [], { timeZone: "UTC", bidiIsolation }).render(t`Close`),
    ]);

    expect(texts).toEqual([
        `Move to ${OPEN}To do${CLOSE}`,
        `${OPEN}Close${CLOSE}`,
        "Move to To do",
        "Close",
    ]);
});

test("capitalize the first character as the locale writes it", () => {
    // capitalize a letter with its marks, a Turkish dotted i, and nothing past the first
    expect(capitalized("en", "terms")).toBe("Terms");
    expect(capitalized("en", "API keys")).toBe("API keys");
    expect(capitalized("fr", "étapes")).toBe("Étapes");
    expect(capitalized("tr", "istanbul")).toBe("İstanbul");
    expect(capitalized("de", "Begriffe")).toBe("Begriffe");
    expect(capitalized("en", "👩🏽‍💻 team")).toBe("👩🏽‍💻 team");
    expect(capitalized("en", "")).toBe("");
});

test("write a phrase inside a sentence as the locale does", () => {
    // lower the first letter, and leave German nouns
    const phrases = [
        ["en", "Change drafts"],
        ["fr", "\u2068Écrire des brouillons\u2069"],
        ["tr", "İzle"],
        ["de", "Entwürfe ändern"],
        ["en", ""],
    ] as const;
    expect(
        phrases.map(([tag, text]) =>
            Localization.of(tag, [], { timeZone: "UTC" }).uncapitalize(text),
        ),
    ).toEqual([
        "change drafts",
        "\u2068écrire des brouillons\u2069",
        "izle",
        "Entwürfe ändern",
        "",
    ]);
});

/** Capitalize text in a locale with no catalogs. */
function capitalized(tag: string, text: string): string {
    return Localization.of(tag, [], { timeZone: "UTC" }).capitalize(text);
}
