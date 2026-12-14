import type { JsonCondition } from "@destack/db";
import { Locale, Localization, type Message, t } from "@destack/locale";
import { ActionInput, type ActionType, ObjectFilter } from "@destack/object";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { createSignal, flush } from "@destack/view";
import { render, stubPopovers } from "@destack/view/test";
import {
    Filter,
    FilterControl,
    type FilterSet,
    matchesFilter,
    FilterGroup,
    FilterMenu,
} from "./index.ts";

/** The states of a task. */
const STATES = [
    { value: "open", title: t.context("option")`Open` },
    { value: "done", title: t.context("option")`Done` },
];

/** The fields of a task. */
const FILTERS = [
    filterOf("title", t.context("label")`Title`, { kind: "text", form: "plain" }),
    filterOf("state", t.context("label")`State`, {
        kind: "choice",
        choices: STATES,
        machine: undefined,
    }),
    filterOf("estimate", t.context("label")`Estimate`, { kind: "number" }),
    filterOf("due", t.context("label")`Due`, {
        kind: "time",
        unit: "millisecond",
        precision: "minute",
    }),
    filterOf("isPinned", t.context("label")`Pinned`, { kind: "boolean" }),
];

/** List a set's rules: each field, its operator and its values, sets as lists. */
function rulesOf(set: FilterSet): unknown[] {
    return set.items.map((item) =>
        item.kind === "rule"
            ? [item.field, item.comparison, ...item.values]
            : item.kind === "set"
              ? { [item.match]: rulesOf(item) }
              : item.where,
    );
}

/** English. */
const ENGLISH = Localization.of(Locale.parse("en"), [], { timeZone: "UTC" });

/** Read a condition's rules: each field, its operator and its values, sets as lists. */
function read(where: JsonCondition): unknown {
    const root = new FilterControl({ filters: FILTERS, value: where }).root();

    return root.match === "OR" ? { OR: rulesOf(root) } : rulesOf(root);
}

test("read written conditions", () => {
    expect([
        read({}),
        read({ state: "open", title: { ilike: "%book%" } }),
        read({ AND: [{ estimate: { gte: 1, lte: 3 } }, { state: { in: ["open", "done"] } }] }),
        read({ due: { gte: 5 }, isPinned: true }),
        read({ estimate: { gt: 1, lt: 3 } }),
        read({ OR: [{ state: { ne: "done" } }, { title: { isNull: true } }] }),
        read({ title: { ilike: "a%b" }, author: { name: "Ada" } }),
        read({ title: { ilike: "%50\\%%" } }),
    ]).toEqual([
        [],
        [
            ["state", "is", "open"],
            ["title", "contains", "book"],
        ],
        [
            ["estimate", "between", 1, 3],
            ["state", "is", "open", "done"],
        ],
        [
            ["due", "since", 5],
            ["isPinned", "is", true],
        ],
        [
            ["estimate", "above", 1],
            ["estimate", "below", 3],
        ],
        {
            OR: [
                ["state", "is-not", "done"],
                ["title", "is-empty"],
            ],
        },
        [{ title: { ilike: "a%b" } }, { author: { name: "Ada" } }],
        [["title", "contains", "50%"]],
    ]);
});

test("write edited conditions", () => {
    const given: JsonCondition[] = [];
    const [where, setWhere] = createSignal<JsonCondition>({ author: { name: "Ada" } });
    const control = new FilterControl({
        filters: FILTERS,
        get value() {
            return where();
        },
        onValueChange: (next) => {
            given.push(next);
            setWhere(next);
        },
    });
    const rule = () => {
        flush();
        const last = present(control.root().items.at(-1), "the last condition");
        if (last.kind !== "rule") {
            throw new TypeError("the last condition is not of one field");
        }

        return last;
    };
    const added = control.add("state");
    const unfinished = [given.length, rule().values, rule().id === added];
    control.set(rule(), ["open"]);
    control.set(rule(), ["open", "done"]);
    const comparisons = control.comparisons("state");
    control.compare(rule(), present(comparisons[1], "is not"));
    control.compare(rule(), present(comparisons[2], "is empty"));
    control.remove(rule().id);
    flush();
    control.clear();

    expect([unfinished, given]).toEqual([
        [0, [], true],
        [
            { AND: [{ author: { name: "Ada" } }, { state: "open" }] },
            { AND: [{ author: { name: "Ada" } }, { state: { in: ["open", "done"] } }] },
            {
                AND: [
                    { author: { name: "Ada" } },
                    { state: { OR: [{ notIn: ["open", "done"] }, { isNull: true }] } },
                ],
            },
            { AND: [{ author: { name: "Ada" } }, { state: { isNull: true } }] },
            { author: { name: "Ada" } },
            {},
        ],
    ]);
});

test("read back every comparison it writes", () => {
    const values: Readonly<Record<string, readonly (string | number | boolean)[]>> = {
        title: ["50%_"],
        state: ["open", "done"],
        estimate: [1, 3],
        due: ["this-week"],
        isPinned: [true],
    };
    const lost = FILTERS.map(({ input }) => input.name).flatMap((field) => {
        const control = new FilterControl({ filters: FILTERS });

        return control.comparisons(field).flatMap((comparison) => {
            const given = field === "due" && comparison.arity === "one" ? [5] : values[field];
            const count = { none: 0, one: 1, span: 1, range: 2, many: 2 }[comparison.arity];
            const wanted =
                field === "due" && comparison.arity === "range"
                    ? [1, 2]
                    : (given ?? []).slice(0, count);
            const written = comparison.write(wanted);
            const back = written === undefined ? undefined : comparison.read(written);

            return JSON.stringify(back) === JSON.stringify(wanted)
                ? []
                : [`${field} ${comparison.name}`];
        });
    });

    expect(lost).toEqual([]);
});

test("match rows like the engine", () => {
    const moment = { now: Date.UTC(2026, 10, 25, 12), timeZone: "UTC" };
    const control = new FilterControl({ filters: FILTERS });
    const within = present(control.comparisons("due")[0], "within");
    const due = (span: string): JsonCondition => ({ due: present(within.write([span]), span) });
    const row = { title: "Book", state: "open", due: Date.UTC(2026, 10, 26, 8) };

    expect([
        matchesFilter({ state: "open" }, row, moment),
        matchesFilter({ title: { ilike: "%OO%" } }, row, moment),
        matchesFilter({ OR: [{ state: "done" }, { title: "Pack" }] }, row, moment),
        matchesFilter({ state: { OR: [{ ne: "done" }, { isNull: true }] } }, {}, moment),
        matchesFilter(due("today"), row, moment),
        matchesFilter(due("tomorrow"), row, moment),
        matchesFilter(due("this-week"), row, moment),
    ]).toEqual([true, true, false, true, false, true, true]);
});

test("show conditions in words", () => {
    stubPopovers();
    const given: JsonCondition[] = [];
    const { container } = render(() => (
        <Filter
            filters={FILTERS}
            defaultValue={{ state: { in: ["open", "done"] }, estimate: { gte: 2 } }}
            onValueChange={(where) => void given.push(where)}
        />
    ));
    const shown = () =>
        [...container.querySelectorAll("[data-slot=filter-item]")].map((item) =>
            ["field", "operator", "value"].map(
                (part) => item.querySelector(`[data-slot=filter-${part}]`)?.textContent,
            ),
        );
    const before = shown();
    container.querySelector<HTMLElement>("[data-slot=filter-remove]")?.click();
    flush();
    const after = shown();
    container.querySelector<HTMLElement>("[data-slot=filter-clear]")?.click();
    flush();

    expect([before, after, shown(), given]).toEqual([
        [
            ["State", "is any of", "Open or Done"],
            ["Estimate", "is at least", "2"],
        ],
        [["Estimate", "is at least", "2"]],
        [],
        [{ estimate: { gte: 2 } }, {}],
    ]);
});

test("group conditions", () => {
    stubPopovers();
    const given: JsonCondition[] = [];
    const { container } = render(() => (
        <Filter
            filters={FILTERS}
            defaultValue={{
                AND: [{ estimate: 2 }, { OR: [{ state: "open" }, { isPinned: true }] }],
            }}
            onValueChange={(where) => void given.push(where)}
        >
            <FilterGroup />
            <FilterMenu />
        </Filter>
    ));
    const [root] = container.querySelectorAll("[data-slot=filter-group]");
    const words = [...(root?.querySelectorAll("[data-slot=filter-match]") ?? [])].map(
        (each) => each.textContent,
    );
    const count = container.querySelector("[data-slot=filter-menu]")?.textContent;
    root?.querySelector<HTMLElement>("button[data-slot=filter-match]")?.click();
    flush();

    expect([words, count, given]).toEqual([
        ["Where", "and", "Where", "or"],
        "3 filters",
        [{ OR: [{ estimate: 2 }, { OR: [{ state: "open" }, { isPinned: true }] }] }],
    ]);
});

test("pick one value of a field as a facet", () => {
    const given: JsonCondition[] = [];
    const [where, setWhere] = createSignal<JsonCondition>({
        AND: [{ estimate: 2 }, { state: { in: ["open", "done"] } }],
    });
    const control = new FilterControl({
        filters: FILTERS,
        get value() {
            return where();
        },
        onValueChange: (next) => {
            given.push(next);
            setWhere(next);
        },
    });
    const step = (pick: () => void) => {
        pick();
        flush();

        return [control.picked("state"), control.without("state")];
    };

    // several values pick none, and each pick replaces the field's own rule alone
    expect([
        [control.picked("state"), control.without("state")],
        step(() => control.pick("state", "done")),
        step(() => control.pick("state", null)),
        step(() => control.pick("state", undefined)),
        given,
    ]).toEqual([
        [undefined, { estimate: 2 }],
        ["done", { estimate: 2 }],
        [null, { estimate: 2 }],
        [undefined, { estimate: 2 }],
        [
            { AND: [{ estimate: 2 }, { state: "done" }] },
            { AND: [{ estimate: 2 }, { state: { isNull: true } }] },
            { estimate: 2 },
        ],
    ]);
});

test("read only what a pick writes as picked", () => {
    const control = new FilterControl({
        filters: FILTERS,
        defaultValue: { state: { OR: [{ ne: "done" }, { isNull: true }] } },
    });
    const excluded = control.picked("state");
    control.pick("state", "open");
    flush();

    // read a rule excluding a value as no pick, which a pick replaces
    expect([excluded, control.picked("state"), rulesOf(control.root())]).toEqual([
        undefined,
        "open",
        [["state", "is", "open"]],
    ]);
});

test("pick a value beside conditions of which any holds", () => {
    const control = new FilterControl({
        filters: FILTERS,
        defaultValue: { OR: [{ state: "open" }, { estimate: 2 }] },
    });
    control.pick("state", "done");
    flush();

    // leave the alternatives whole, the pick beside them
    expect([control.picked("state"), rulesOf(control.root()), control.without("state")]).toEqual([
        "done",
        [
            {
                OR: [
                    ["state", "is", "open"],
                    ["estimate", "is", 2],
                ],
            },
            ["state", "is", "done"],
        ],
        { OR: [{ state: "open" }, { estimate: 2 }] },
    ]);
});

test("offer spans and choices", () => {
    const control = new FilterControl({ filters: FILTERS });
    const id = control.add("state", ["done"]);
    flush();
    const set = control.addSet();
    flush();
    control.add("estimate", [2], set);
    flush();

    expect([
        control.suggestions("state", ENGLISH).map(({ title }) => title),
        control.suggestions("due", ENGLISH).length,
        control.suggestions("title", ENGLISH),
        rulesOf(control.root()),
        control.root().items[0]?.id === id,
    ]).toEqual([
        ["Open", "Done"],
        10,
        [],
        [["state", "is", "done"], { OR: [["estimate", "is", 2]] }],
        true,
    ]);
});

test("resolve the objects a condition names", async () => {
    // find people by their identifiers, answering with references as a page's search does
    const searched: unknown[] = [];
    const ada = {
        packageId: "package-01996ab0-0000-7000-8000-000000000001",
        type: "person",
        scope: "space-1",
        id: "ada",
    };
    const person = filterOf("owner", t.context("label")`Owner`, {
        kind: "object",
        types: [],
        source: "picked",
        where: undefined,
        within: undefined,
        under: undefined,
    });
    const control = new FilterControl(
        { filters: [person], defaultValue: { owner: { id: "ada" } } },
        async (value) => {
            searched.push(value.where);

            return [{ value: ada, title: "Ada" }];
        },
    );
    control.resolve("owner", ["ada"]);
    await Promise.resolve();
    flush();

    // name the person by identifier once found, and find no one twice
    control.resolve("owner", ["ada"]);
    expect([control.choices("owner", ENGLISH), searched]).toEqual([
        [{ value: "ada", title: "Ada" }],
        [{ id: { in: ["ada"] } }],
    ]);
});

/** Filter a task's field by what it holds. */
function filterOf(name: string, label: Message, type: ActionType): ObjectFilter {
    return new ObjectFilter(new ActionInput({ name, label, presence: "optional", type }));
}
