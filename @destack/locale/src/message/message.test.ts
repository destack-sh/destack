import { expect, test, refusal } from "@destack/test";
import { argument, Message, plural, select, t, verbatim } from "./message.ts";

/** The id of this package, whose modules the transform stamps. */
const LOCALE = "package-01a10754-6288-731f-a2ef-8b79479a427a";

test("escape MessageFormat 2", () => {
    const greeting = t`Hello ${"Ana"}, use {braces} and | bars`;
    expect([greeting.source, greeting.values]).toEqual([
        "Hello {$p0}, use \\{braces\\} and \\| bars",
        { p0: "Ana" },
    ]);
});

test("write plurals", () => {
    const archived = t`Archived ${plural(2, { other: "# notes", one: "# note", zero: "no notes" })}`;
    expect([archived.source.split("\n"), archived.values]).toEqual([
        [
            ".input {$p0 :number}",
            ".match $p0",
            "one {{Archived {$p0} note}}",
            "zero {{Archived no notes}}",
            "* {{Archived {$p0} notes}}",
        ],
        { p0: 2 },
    ]);
});

test("combine selectors", () => {
    const message = t`${select("woman", { woman: "She", other: "They" })} shared ${plural(1, { one: "# note", other: "# notes" })}`;
    expect(message.source.split("\n")).toEqual([
        ".input {$p0 :string}",
        ".input {$p1 :number}",
        ".match $p0 $p1",
        "woman one {{She shared {$p1} note}}",
        "woman * {{She shared {$p1} notes}}",
        "* one {{They shared {$p1} note}}",
        "* * {{They shared {$p1} notes}}",
    ]);
});

test("leave values to readers", () => {
    const shared = t`${argument("author")} shared ${plural(argument("count"), { one: "# note", other: "# notes" })} in ${"Trips"}`;
    expect([shared.source.split("\n"), shared.values]).toEqual([
        [
            ".input {$count :number}",
            ".match $count",
            "one {{{$author} shared {$count} note in {$p2}}}",
            "* {{{$author} shared {$count} notes in {$p2}}}",
        ],
        { p2: "Trips" },
    ]);

    // refuse an argument named like a positional placeholder
    expect(() => argument("p0")).toThrow(
        new TypeError("message argument 'p0' must be a camel case name and not a positional name"),
    );
});

test("identify by source and context", () => {
    expect([
        t`Archived ${"Trips"}`.id === t`Archived ${"Work"}`.id,
        t`Open`.id === t.context("action")`Open`.id,
        t.context("action")`Open`.id === t.context("action")`Open`.id,
    ]).toEqual([true, false, true]);
});

test("stamp the writing package", () => {
    expect([t`Open`.package, t.context("action")`Open`.package]).toEqual([LOCALE, LOCALE]);
});

test("require the module", async () => {
    // call the tag and the context directly, as an untransformed module would
    const strings = Object.assign(["Open"], { raw: ["Open"] });
    expect(await refusal(() => t(strings))).toEqual([
        "BAD_REQUEST",
        "DEFINITION_INVALID",
        "call 't' is invalid: the Destack module transform passed it no module",
    ]);
    expect(await refusal(() => t.context("action", undefined, undefined))).toEqual([
        "BAD_REQUEST",
        "DEFINITION_INVALID",
        "call 't.context' is invalid: the Destack module transform passed it no module",
    ]);
});

test("keep verbatim text", () => {
    expect(verbatim`Destack ${"2026.10.1"} on ${"macOS"}`).toBe("Destack 2026.10.1 on macOS");
});

test("keep values as JSON", () => {
    const stored = Message.parse(JSON.parse(JSON.stringify(t`Saved ${3} notes in ${"Trips"}`)));
    expect(stored.values).toEqual({ p0: 3, p1: "Trips" });
    expect(() => t`Saved at ${new Map()}`).toThrow(
        new TypeError("message value 'p0' is not a JSON value"),
    );
});
