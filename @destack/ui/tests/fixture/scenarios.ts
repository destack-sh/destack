import { Scenario } from "@destack/scenario";
import { Component } from "@destack/view/declare";
import type { JSX } from "@destack/view";
import { DIRECTORIES } from "./components.ts";

/** The components that draw on a canvas, which the test's page has none of. */
const CANVAS = "chart";

/** The component directories the package exports, canvases left out. */
const DRAWN = DIRECTORIES.filter((name) => !name.startsWith(CANVAS));

/** The scenarios of every component the package exports. */
export const SCENARIOS: readonly (readonly [
    string,
    Scenario<unknown, unknown, unknown, unknown, JSX.Element>,
])[] = (
    await Promise.all(
        DRAWN.map(async (name) => {
            // read the component's module as its exports
            const module: unknown = await import(`../../src/${name}/${name}.scenario.tsx`);

            return Object.entries(module ?? {})
                .filter(
                    (
                        entry,
                    ): entry is [
                        string,
                        Scenario<unknown, unknown, unknown, unknown, JSX.Element>,
                    ] => isRendering(entry[1]),
                )
                .map(([exported, scenario]) => [exported, scenario] as const);
        }),
    )
).flat();

/** The components the package declares, by their exported names. */
export const COMPONENTS: readonly (readonly [string, Component])[] = (
    await Promise.all(
        DRAWN.map(async (name) => {
            // read the component's module as its exports
            const module: unknown = await import(`../../src/${name}/index.ts`);

            return Object.entries(module ?? {}).filter((entry): entry is [string, Component] =>
                Component.is(entry[1]),
            );
        }),
    )
).flat();

/** Report whether a scenario continues another and renders exactly what that one renders. */
export function isRepeat(scenario: Scenario): boolean {
    // compare the render and the properties its set steps leave, its start's first
    const { from } = scenario;

    return (
        from !== undefined &&
        scenario.render === from.render &&
        JSON.stringify(Scenario.properties(scenario)) === JSON.stringify(Scenario.properties(from))
    );
}

/** Report whether an export is a scenario. */
function isRendering(
    value: unknown,
): value is Scenario<unknown, unknown, unknown, unknown, JSX.Element> {
    return (
        typeof value === "object" &&
        value !== null &&
        "kind" in value &&
        value.kind === "scenario" &&
        "render" in value
    );
}
