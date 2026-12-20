import { Place, template } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { For, type JSX, placeAt, Show, useClient, useQuery } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { note, WIKI_CALLS, wiki } from "../../tests/fixture/wiki.ts";
import { Cluster } from "../cluster/index.ts";
import { Stack } from "../stack/index.ts";
import { Toaster } from "../toast/index.ts";
import { ActionButton } from "./action-button.tsx";
import { ActionDialog } from "./action-dialog.tsx";
import { ActionMenuButton } from "./action-menu.tsx";

/** Two notes, each to duplicate or save as a template, and a new note. */
export const actionNotes = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "noteActions",
    parameters: {},
    render: () => (
        <Toaster>
            <Notes />
        </Toaster>
    ),
    when: WIKI_CALLS,
    then: [{ texts: { css: "[data-title]" }, is: ["Deploys", "Incidents"] }],
});

/** Duplicate a note beside it. */
export const actionDuplicate = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "duplicate",
    from: actionNotes,
    parameters: {},
    when: [{ click: { role: "button", name: "Duplicate Incidents" } }],
    then: [
        { texts: { css: "[data-title]" }, is: ["Deploys", "Incidents", "Incidents"] },
        { logs: { name: "destack.action.started" }, count: 1 },
    ],
});

/** Open a new note under the route's top, its title first and its template as a chip. */
export const actionCreateOpen = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "createOpen",
    from: actionNotes,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "New note" },
            then: [
                { focused: {}, is: "Title" },
                { texts: { css: "[data-slot=action-chips] button" }, is: ["Template"] },
                { count: { role: "button", name: "Cancel" }, is: 0 },
            ],
        },
    ],
});

/** Save a note as a template, then make it the default. */
export const actionCreateFromDefaultTemplate = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "createFromDefaultTemplate",
    from: actionNotes,
    parameters: {},
    when: [
        { click: { role: "button", name: "Save Incidents as template" } },
        { fill: { role: "textbox", name: "Title" }, value: "Incident report" },
        {
            press: "Enter",
            then: [
                { texts: { css: "[data-title]" }, is: ["Deploys", "Incidents", "Incident report"] },
            ],
        },
        { click: { role: "button", name: "Use Incident report as default" } },
    ],
    then: [
        {
            texts: { css: "[data-title]" },
            is: ["Deploys", "Incidents", "Incident report · default"],
        },
    ],
});

/** Create a note from the default template, which the form starts at. */
export const actionCreateFromTemplate = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "createFromTemplate",
    from: actionCreateFromDefaultTemplate,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "New note" },
            then: [{ count: { role: "button", name: "Incident report" }, is: 1 }],
        },
        { fill: { role: "textbox", name: "Title" }, value: "Outage on Friday" },
        { press: "Enter" },
    ],
    then: [
        {
            texts: { css: "[data-title]" },
            is: ["Deploys", "Incidents", "Outage on Friday", "Incident report · default"],
        },
    ],
});

/** Show a new note's command while Option is held. */
export const actionCommandForm = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "commandForm",
    from: actionNotes,
    parameters: {},
    when: [
        { click: { role: "button", name: "New note" } },
        {
            fill: { role: "textbox", name: "Title" },
            value: "Plan Ada's trip",
            then: [{ count: { css: "[data-slot=command-line]" }, is: 0 }],
        },
        {
            keyDown: "Alt",
            then: [
                {
                    text: { css: "[data-slot=command-line] code" },
                    is: "destack note create --title 'Plan Ada'\\''s trip'",
                },
            ],
        },
        { keyUp: "Alt" },
    ],
    then: [{ count: { css: "[data-slot=command-line]" }, is: 0 }],
});

/** Mark each action of a note's menu as a command to copy while Option is held. */
export const actionCommandMenu = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "commandMenu",
    from: actionNotes,
    parameters: {},
    when: [
        { click: { role: "button", name: "More for Incidents" } },
        {
            keyDown: "Alt",
            then: [{ count: { css: "[role=menu] [data-slot=menu-choice]" }, is: 4 }],
        },
        { keyUp: "Alt", then: [{ count: { css: "[role=menu] [data-slot=menu-choice]" }, is: 0 }] },
    ],
});

/** Render the space's notes and templates, with their actions and a new note. */
function Notes(): JSX.Element {
    // read the notes and templates by title
    const client = useClient({ note, template });
    const notes = useQuery(() => client.note.findMany({ orderBy: { title: "asc" } }));
    const templates = useQuery(() => client.template.findMany({ orderBy: { title: "asc" } }));

    return (
        <Stack>
            {/* Notes, each to duplicate or save as a template */}
            <ul>
                <For each={notes()}>
                    {(each) => {
                        const target = note.reference(each.scope, each.id);

                        return (
                            <li ref={placeAt(() => Place.selected([target]))}>
                                <Cluster>
                                    <span data-title>{each.title}</span>
                                    <ActionButton
                                        action={note.action("copy")}
                                        aria-label={`Duplicate ${each.title}`}
                                        variant="ghost"
                                    />
                                    <ActionButton
                                        action={note.action("saveTemplate")}
                                        aria-label={`Save ${each.title} as template`}
                                        variant="ghost"
                                    />
                                    <ActionMenuButton aria-label={`More for ${each.title}`} />
                                </Cluster>
                            </li>
                        );
                    }}
                </For>

                {/* Templates, each to make the default */}
                <For each={templates()}>
                    {(each) => (
                        <li
                            ref={placeAt(() =>
                                Place.selected([template.reference(each.scope, each.id)]),
                            )}
                        >
                            <Cluster>
                                <span data-title>
                                    {each.title}
                                    {each.isDefault ? " · default" : ""}
                                </span>
                                <ActionButton
                                    action={template.action("setDefault")}
                                    aria-label={`Use ${each.title} as default`}
                                    variant="ghost"
                                />
                            </Cluster>
                        </li>
                    )}
                </For>
            </ul>

            {/* A new note */}
            <Show when={note.creation()}>
                {(creation) => <ActionButton action={creation()} variant="outline" />}
            </Show>
            <ActionDialog />
        </Stack>
    );
}
