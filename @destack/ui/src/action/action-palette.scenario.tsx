import { t } from "@destack/locale";
import { defineAction } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { createSignal, type JSX, onCleanup, useActions } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { ActionPalette } from "./action-palette.tsx";

/** Count up by one, from anywhere on the page. */
const bump = defineAction({
    name: "bump",
    title: t.context("action")`Bump`,
    icon: "circle",
    keybinding: "mod+j",
    focus: "any",
});

/** A count the bump action raises, and the palette that runs it. */
function Bumper(): JSX.Element {
    // raise the count on each bump
    const [count, setCount] = createSignal(0);
    const actions = useActions();
    onCleanup(actions.handle(bump, { run: () => void setCount((current) => current + 1) }));

    return (
        <>
            <output>Bumped {count()}</output>
            <ActionPalette uses={[]} onUsesChange={() => {}} title="Bumper" />
        </>
    );
}

/** A page with a count and a palette of its actions. */
export const actionPaletteBumper = defineScenario({
    of: ActionPalette,
    name: "bumper",
    description: t`A page with a count and a palette of its actions.`,
    render: () => <Bumper />,
});

/** Run an action through the palette, by its title. */
export const actionPaletteRun = defineScenario({
    of: ActionPalette,
    interaction: viewInteraction,
    name: "run",
    description: t`Run an action through the palette, by its title.`,
    from: actionPaletteBumper,
    globals: { action: "palette" },
    parameters: {},
    when: [{ run: "bump", then: [{ text: { css: "output" }, is: "Bumped 1" }] }],
});

/** Run an action by its key, as a browser presses it. */
export const actionPaletteRunByKey = defineScenario({
    of: ActionPalette,
    interaction: viewInteraction,
    name: "runByKey",
    description: t`Run an action by its key, as a browser presses it.`,
    from: actionPaletteBumper,
    globals: { action: "key" },
    parameters: {},
    when: [{ run: "bump", then: [{ text: { css: "output" }, is: "Bumped 1" }] }],
});

/** Run an action through the palette, as a browser opens it and types. */
export const actionPaletteRunInPalette = defineScenario({
    of: ActionPalette,
    interaction: viewInteraction,
    name: "runInPalette",
    description: t`Run an action through the palette, as a browser opens it and types.`,
    from: actionPaletteBumper,
    globals: { action: "palette" },
    parameters: {},
    when: [{ run: "bump", then: [{ text: { css: "output" }, is: "Bumped 1" }] }],
});
