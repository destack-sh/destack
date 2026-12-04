import { t } from "@destack/locale";
import { defineInteraction, defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { expect, test } from "vitest";
import { Matrix } from "./matrix.ts";

/** The globals of a page: its theme and width. */
const PageGlobals = schema.object({
    theme: schema
        .object({
            name: schema.string().exactOptional(),
            appearance: schema.string().exactOptional(),
        })
        .exactOptional(),
    width: schema.number().exactOptional(),
});

/** The interaction of pages: waiting, reading the title, at a theme and width. */
const pageInteraction = defineInteraction<
    { readonly wait: Record<string, never> },
    { readonly read: "title" },
    schema.Infer<typeof PageGlobals>
>({
    name: "page",
    step: schema.object({ wait: schema.object({}) }),
    observation: schema.object({ read: schema.literal("title") }),
    globals: PageGlobals,
});

/** A page. */
interface Page {
    /** Its title. */
    title: string;
}

/** Open a page. */
function createPage(): Page {
    return { title: "start" };
}

/** A page at a phone's width. */
export const phonePage = defineScenario({
    of: createPage,
    interaction: pageInteraction,
    name: "phone",
    description: t`A page at a phone's width.`,
    globals: { width: 320, theme: { appearance: "light" } },
    when: [],
});

/** Two themes by two appearances. */
const matrix = new Matrix([
    { path: "theme.name", values: ["destack", "enceladus"] },
    { path: "theme.appearance", values: ["light", "dark"] },
]);

test("cross axes into cells, the first slowest", () => {
    expect(matrix.cells()).toEqual([
        { name: "destack-light", values: { "theme.name": "destack", "theme.appearance": "light" } },
        { name: "destack-dark", values: { "theme.name": "destack", "theme.appearance": "dark" } },
        {
            name: "enceladus-light",
            values: { "theme.name": "enceladus", "theme.appearance": "light" },
        },
        {
            name: "enceladus-dark",
            values: { "theme.name": "enceladus", "theme.appearance": "dark" },
        },
    ]);
    expect(new Matrix([]).cells()).toEqual([]);
});

test("set each cell's values over a scenario's globals", () => {
    // the cell's values replace the scenario's own, and its other globals stay
    const globals = matrix.scenarios(phonePage).map((each) => each.scenario.globals);
    expect(globals).toEqual([
        { width: 320, theme: { name: "destack", appearance: "light" } },
        { width: 320, theme: { name: "destack", appearance: "dark" } },
        { width: 320, theme: { name: "enceladus", appearance: "light" } },
        { width: 320, theme: { name: "enceladus", appearance: "dark" } },
    ]);
    expect(new Matrix([]).scenarios(phonePage)).toEqual([]);
});

test("find a scenario's cell by its globals", () => {
    const names = matrix.scenarios(phonePage).map((each) => matrix.cellOf(each.scenario)?.name);
    expect(names).toEqual(["destack-light", "destack-dark", "enceladus-light", "enceladus-dark"]);
    expect(new Matrix([]).cellOf(phonePage)).toBeUndefined();
});
