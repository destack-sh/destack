import type { JsonCondition } from "@destack/db";
import { Locale, Localization, type Message, t } from "@destack/locale";
import { ActionInput, type ActionType, Comparison, FilterField } from "@destack/object";
import { expect, test } from "@destack/test";
import { flush } from "@destack/view";
import { ObjectFilterState } from "./state.ts";
import { ObjectFilterText } from "./text.ts";

/** The states of a task. */
const STATES = [
    { value: "open", title: t.context("option")`Open` },
    { value: "in-review", title: t.context("option")`In review` },
    { value: "done", title: t.context("option")`Done` },
];

/** The fields of a task, and its searched text. */
const FILTERS = [
    filterOf("title", t.context("label")`Title`, { kind: "text", form: "plain" }),
    filterOf("state", t.context("label")`State`, {
        kind: "choice",
        choices: STATES,
        machine: undefined,
    }),
    filterOf("estimate", t.context("label")`Estimate`, { kind: "number" }),
    new FilterField(
        new ActionInput({
            name: "SEARCH",
            label: t.context("label")`text`,
            presence: "optional",
            type: { kind: "text", form: "plain" },
        }),
        [Comparison.search],
    ),
];

/** English. */
const ENGLISH = Localization.of(Locale.parse("en"), [], { timeZone: "UTC" });

/** Read text as the condition it writes, and print that condition back as text. */
function written(text: string): { readonly where: JsonCondition; readonly printed: string } {
    let where: JsonCondition = {};
    const filter = new ObjectFilterState({
        filters: FILTERS,
        onValueChange: (value) => {
            where = value;
        },
    });
    const form = new ObjectFilterText(filter, ENGLISH);
    filter.edit(filter.read(form.read(text).where));
    flush();

    return { where, printed: form.print() };
}

test("read and print filter text", () => {
    expect([
        written("state:open,done"),
        written('-state:"in review" estimate:>3'),
        written("estimate:2..5 no:title"),
        written("ship the book"),
    ]).toEqual([
        { where: { state: { in: ["open", "done"] } }, printed: "state:open,done" },
        {
            where: {
                AND: [
                    { state: { OR: [{ ne: "in-review" }, { isNull: true }] } },
                    { estimate: { gt: 3 } },
                ],
            },
            printed: "-state:in-review estimate:>3",
        },
        {
            where: { AND: [{ estimate: { gte: 2, lte: 5 } }, { title: { isNull: true } }] },
            printed: "estimate:2..5 no:title",
        },
        { where: { SEARCH: "ship the book" }, printed: "ship the book" },
    ]);
});

test("mark keys, operators, values and words that read as no condition", () => {
    // read an unknown key and a value the field does not offer
    const filter = new ObjectFilterState({ filters: FILTERS });
    const reading = new ObjectFilterText(filter, ENGLISH).read(
        "colour:red state:lost estimate:3 estimate:>2 state:",
    );

    // expect a key without values yet to read as a condition still being chosen
    expect(reading.tokens.map((token) => token.kind)).toEqual([
        "invalid",
        "invalid",
        "invalid",
        "invalid",
        "key",
        "value",
        "key",
        "operator",
        "value",
        "key",
        "value",
    ]);
});

test("complete keys and values", () => {
    // complete a key, then a state after one already written
    const filter = new ObjectFilterState({ filters: FILTERS });
    const form = new ObjectFilterText(filter, ENGLISH);
    const keys = form.complete("st", 2);
    const values = form.complete("state:open,d", 12);

    expect({
        keys: keys.choices.map((choice) => choice.text),
        values: values.choices.map((choice) => choice.text),
        span: [values.start, values.end],
    }).toEqual({ keys: ["state:"], values: ["state:open,done"], span: [0, 12] });
});

/** Build a filter on a field. */
function filterOf(name: string, label: Message, type: ActionType): FilterField {
    return new FilterField(new ActionInput({ name, label, presence: "optional", type }));
}
