import type { JsonCondition } from "@destack/db";
import { Locale, Localization, type Message, t } from "@destack/locale";
import { ActionInput, type ActionType, FilterField } from "@destack/object";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { createSignal, flush } from "@destack/view";
import { render, stubPopovers } from "@destack/view/test";
import {
    ObjectFilter,
    ObjectFilterState,
    type ObjectFilterSet,
    matchesFilter,
    ObjectFilterGroup,
    ObjectFilterMenu,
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
function rulesOf(set: ObjectFilterSet): unknown[] {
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
    const root = new ObjectFilterState({ filters: FILTERS, value: where }).root();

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
    const filter = new ObjectFilterState({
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
        const last = present(filter.root().items.at(-1), "the last condition");
        if (last.kind !== "rule") {
            throw new TypeError("the last condition is not of one field");
        }

        return last;
    };
    const added = filter.add("state");
    const unfinished = [given.length, rule().values, rule().id === added];
    filter.set(rule(), ["open"]);
    filter.set(rule(), ["open", "done"]);
    const comparisons = filter.comparisons("state");
    filter.compare(rule(), present(comparisons[1], "is not"));
    filter.compare(rule(), present(comparisons[2], "is empty"));
    filter.remove(rule().id);
    flush();
    filter.clear();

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
        const filter = new ObjectFilterState({ filters: FILTERS });

        return filter.comparisons(field).flatMap((comparison) => {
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
    const filter = new ObjectFilterState({ filters: FILTERS });
    const within = present(filter.comparisons("due")[0], "within");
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
        <ObjectFilter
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

test("keep a condition without a value", () => {
    // pass the written filter back as an address reads it
    const [value, setValue] = createSignal<JsonCondition>({ AND: [] });
    const filter = new ObjectFilterState({
        filters: FILTERS,
        get value() {
            return value();
        },
        onValueChange: (where) => setValue({ AND: [where] }),
    });
    const shown = () => {
        flush();

        return rulesOf(filter.root());
    };

    // add an empty field, then a finished condition
    filter.add("title");
    const alone = shown();
    filter.add("state", ["open"]);
    const beside = shown();

    // read another filter
    setValue({ estimate: 2 });
    expect([alone, beside, shown()]).toEqual([
        [["title", "contains"]],
        [
            ["title", "contains"],
            ["state", "is", "open"],
        ],
        [["estimate", "is", 2]],
    ]);
});

test("group conditions", () => {
    stubPopovers();
    const given: JsonCondition[] = [];
    const { container } = render(() => (
        <ObjectFilter
            filters={FILTERS}
            defaultValue={{
                AND: [{ estimate: 2 }, { OR: [{ state: "open" }, { isPinned: true }] }],
            }}
            onValueChange={(where) => void given.push(where)}
        >
            <ObjectFilterGroup />
            <ObjectFilterMenu />
        </ObjectFilter>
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

test("take and leave values of a field beside the other conditions", () => {
    // start with two values of the state
    const filter = new ObjectFilterState({
        filters: FILTERS,
        defaultValue: { AND: [{ estimate: 2 }, { state: { in: ["open", "done"] } }] },
    });
    const step = (change: () => void) => {
        change();
        flush();

        return [filter.choice("state"), filter.where()];
    };
    const without = filter.without("state");

    // remove one, leave it out, take the objects without a value, then a value in their place
    expect({
        without,
        steps: [
            step(() => {}),
            step(() => filter.toggleValues("state", ["done"])),
            step(() => filter.toggleValues("state", ["done"], true)),
            step(() => filter.toggleValues("state", [null])),
            step(() => filter.toggleValues("state", ["open"])),
            step(() => filter.toggleValues("state", ["open"])),
        ],
    }).toEqual({
        without: { estimate: 2 },
        steps: [
            [
                { values: ["open", "done"], isExcluded: false },
                { AND: [{ estimate: 2 }, { state: { in: ["open", "done"] } }] },
            ],
            [
                { values: ["open"], isExcluded: false },
                { AND: [{ estimate: 2 }, { state: "open" }] },
            ],
            [
                { values: ["done"], isExcluded: true },
                { AND: [{ estimate: 2 }, { state: { OR: [{ ne: "done" }, { isNull: true }] } }] },
            ],
            [
                { values: [null], isExcluded: false },
                { AND: [{ estimate: 2 }, { state: { isNull: true } }] },
            ],
            [
                { values: ["open"], isExcluded: false },
                { AND: [{ estimate: 2 }, { state: "open" }] },
            ],
            [undefined, { estimate: 2 }],
        ],
    });
});

test("choose the values of a boolean, which leaves none out but the missing one", () => {
    const filter = new ObjectFilterState({ filters: FILTERS });
    filter.toggleValues("isPinned", [null]);
    flush();

    expect([
        filter.where(),
        [true, false, null].map((value) => filter.isExcludable("isPinned", [value])),
        ["open", null].map((value) => filter.isExcludable("state", [value])),
    ]).toEqual([{ isPinned: { isNull: true } }, [false, false, true], [true, true]]);
});

test("take a value beside conditions of which any holds", () => {
    const filter = new ObjectFilterState({
        filters: FILTERS,
        defaultValue: { OR: [{ state: "open" }, { estimate: 2 }] },
    });
    filter.toggleValues("state", ["done"]);
    flush();

    // leave the alternatives whole, the value beside them
    expect([filter.choice("state"), rulesOf(filter.root()), filter.without("state")]).toEqual([
        { values: ["done"], isExcluded: false },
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

test("toggle a condition beside the others", () => {
    // start with a title and one part of the condition
    const open = { due: { lt: 5 }, state: { notIn: ["done"] } };
    const filter = new ObjectFilterState({
        filters: FILTERS,
        defaultValue: { title: { ilike: "%book%" }, due: { lt: 5 } },
    });
    const shown = () => {
        flush();

        return [filter.has(open), rulesOf(filter.root()), filter.beside(open)];
    };
    const before = shown();

    // add the part it lacks, then remove both
    filter.toggle(open);
    const on = shown();
    filter.toggle(open);

    const title = ["title", "contains", "book"];
    const beside = { title: { ilike: "%book%" } };
    expect([before, on, shown()]).toEqual([
        [false, [title, ["due", "before", 5]], beside],
        [true, [title, ["due", "before", 5], ["state", "is-not", "done"]], beside],
        [false, [title], beside],
    ]);

    // keep a filter of any condition as one condition beside it
    const either = new ObjectFilterState({
        filters: FILTERS,
        defaultValue: { OR: [{ state: "open" }, { estimate: 2 }] },
    });
    either.toggle({ isPinned: true });
    flush();
    expect(rulesOf(either.root())).toEqual([
        {
            OR: [
                ["state", "is", "open"],
                ["estimate", "is", 2],
            ],
        },
        ["isPinned", "is", true],
    ]);
});

test("offer spans and choices", () => {
    const filter = new ObjectFilterState({ filters: FILTERS });
    const id = filter.add("state", ["done"]);
    flush();
    const set = filter.addSet();
    flush();
    filter.add("estimate", [2], set);
    flush();

    expect([
        filter.suggestions("state", ENGLISH).map(({ title }) => title),
        filter.suggestions("due", ENGLISH).length,
        filter.suggestions("title", ENGLISH),
        rulesOf(filter.root()),
        filter.root().items[0]?.id === id,
    ]).toEqual([
        ["Open", "Done"],
        11,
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
        isSeveral: false,
        typesByChoice: undefined,
        under: undefined,
        initial: undefined,
        permission: undefined,
    });
    const filter = new ObjectFilterState(
        { filters: [person], defaultValue: { owner: { id: "ada" } } },
        async (value) => {
            searched.push(value.where);

            return [{ value: ada, title: "Ada" }];
        },
    );
    filter.resolve("owner", ["ada"]);
    await Promise.resolve();
    flush();

    // name the person by identifier once found, and find no one twice
    filter.resolve("owner", ["ada"]);
    expect([filter.choices("owner", ENGLISH), searched]).toEqual([
        [{ value: "ada", title: "Ada" }],
        [{ id: { in: ["ada"] } }],
    ]);
});

/** Filter a task's field by what it holds. */
function filterOf(name: string, label: Message, type: ActionType): FilterField {
    return new FilterField(new ActionInput({ name, label, presence: "optional", type }));
}
