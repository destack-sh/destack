import { Localization, SOURCE_LOCALE, t } from "@destack/locale";
import { expect, test } from "@destack/test";
import type { AccessPresentation, Deletion } from "./access.ts";
import { ApprovalChange } from "./change.ts";

/** English without marks around arguments. */
const SOURCE = Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC", bidiIsolation: "none" });

/** Create access to read some things. */
function reading(title: string, until?: number): AccessPresentation {
    const end = until === undefined ? {} : { until };

    return { title, actions: ["read"], asks: [], limits: [], ...end };
}

/** Four kinds of things to read. */
const FOUR = ["contacts", "events", "files", "notes"].map((title) => reading(title));

/** A whole kind of things, and some values of a field. */
const DELETIONS: readonly Deletion[] = [
    { title: t`mailboxes`, isPartial: false },
    { title: t`events`, field: t`place`, isPartial: false },
    { title: t`notes`, field: t`size`, isPartial: true },
    { title: t`files`, isPartial: true },
];

/** Write changes in English. */
function write(
    access: readonly AccessPresentation[],
    deletions: readonly Deletion[] = [],
    options: Parameters<typeof ApprovalChange.write>[2] = {},
): string {
    return ApprovalChange.write(
        { access: [...access], deletions: [...deletions] },
        SOURCE,
        options,
    );
}

test("write access and deletions as a sentence", () => {
    // combine access, deletions and ends
    const contacts = reading("contacts");

    // write the end as the platform does
    const end = SOURCE.date(0, { dateStyle: "medium", timeStyle: "short" });

    expect([
        write([]),
        write([contacts]),
        write([contacts], [], { by: "Ada" }),
        write(FOUR),
        write(FOUR, [], { limit: 3 }),
        write([], DELETIONS),
        write([contacts], DELETIONS.slice(0, 1)),
        write([reading("contacts", 0), reading("events", 0)]),
        write([contacts, reading("events", 0)]),
    ]).toEqual([
        "",
        "Wants to view contacts",
        "Ada wants to view contacts",
        "Wants to view contacts, view events, view files, and view notes",
        "Wants to view contacts, view events, view files, and 1 more",
        "Deletes mailboxes, place of events, some values of size in notes, and some files",
        "Deletes mailboxes and wants to view contacts",
        `Wants to view contacts and view events until ${end}`,
        `Wants to view contacts and view events until ${end}`,
    ]);
});
