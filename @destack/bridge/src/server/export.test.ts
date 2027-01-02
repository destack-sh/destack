import { expect, test } from "@destack/test";
import { record } from "../object/record.ts";
import { source } from "../object/source.ts";
import { SourceExport } from "./export.ts";

/** The time of the file. */
const NOW = 5_000;

test("start sources again in a file", () => {
    // read an active, an ended, and a public source
    const state = { watch: { id: "watch" }, listing: {}, count: 2, wokenAt: 1, prunedAt: 1 };
    const active = { id: "active", loanId: "loan", cursor: "next", dueAt: 1, ...state };
    const ended = { id: "ended", loanId: "loan", cursor: null, dueAt: null, endedAt: 2 };
    const open = { id: "public", loanId: null, address: "https://example.org/calendar" };
    const rows = [active, ended, open];

    // start the active one at once, and leave out the public one
    const file = new SourceExport(rows, NOW);
    const cleared = {
        watch: null,
        listing: null,
        count: null,
        wokenAt: null,
        refilledAt: null,
        prunedAt: null,
    };
    expect(rows.map((row) => file.row(source.table, row))).toEqual([
        { ...active, ...cleared, dueAt: NOW },
        { ...ended, ...cleared, dueAt: null },
        undefined,
    ]);
});

test("refuse unsent changes in a file", () => {
    // read a sent and two unsent records, and one of a public source
    const sent = { id: "sent", sourceId: "active", plannedAt: null, changedAt: null };
    const created = { ...sent, id: "created", plannedAt: 1, progress: { attempts: 1 } };
    const changed = { ...sent, id: "changed", changedAt: 1 };
    const other = { ...sent, id: "other", sourceId: "public" };
    const rows = [sent, created, changed, other];

    // refuse the unsent ones, and leave out the record of the missing source
    const sources = [
        { id: "active", loanId: "loan" },
        { id: "public", loanId: null },
    ];
    const file = new SourceExport(sources, NOW);
    const refused = {
        plannedAt: null,
        changedAt: null,
        progress: null,
        refusedAt: NOW,
        refusedReason: "disconnected",
        refusedValues: null,
    };
    expect(rows.map((row) => file.row(record.table, row))).toEqual([
        sent,
        { ...created, ...refused },
        { ...changed, ...refused },
        undefined,
    ]);
});
