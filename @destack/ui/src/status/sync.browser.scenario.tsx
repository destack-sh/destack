import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { For, type JSX, Show, useClient, useQuery, useStatuses } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { note, WIKI_CALLS, wiki } from "../test/wiki.ts";
import { Icon } from "../icon/index.ts";
import { Rail, RailContent, RailItem, RailStatus, RailTile } from "../rail/index.ts";
import { StatusPanel } from "./status.tsx";
import { SyncStatus } from "./sync.tsx";

/** The height of the scenario's page: its frame's size container. */
const VIEWPORT_HEIGHT = "100cqh";

/** The styles of the scenario: the space's rail beside its notes. */
const styles = style.create({
    window: {
        display: "flex",
        blockSize: VIEWPORT_HEIGHT,
    },
});

/** A rename made offline, applied on the device and waiting for the space's home. */
export const syncEditOffline = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "editOffline",
    parameters: {},
    render: () => <Notes />,
    when: [
        ...WIKI_CALLS,
        { isolate: "device" },
        {
            click: { role: "button", name: "Rename Deploys" },
            then: [{ count: { text: "Rename Deploys!" }, is: 1 }],
        },
        { click: { role: "button", name: "Offline" } },
    ],
    then: [{ count: { text: "1 change to sync" }, is: 1 }],
});

/** A rename made offline of a note deleted meanwhile, refused once the device is back. */
export const syncRefuseRename = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "refuseRename",
    from: syncEditOffline,
    parameters: {},
    when: [{ call: "note.delete", as: "owner", input: { id: "$deploys" } }, { rejoin: "device" }],
    then: [{ count: { role: "button", name: "Could not edit note" }, is: 1 }],
});

/** Discard a refused change from the sync status's panel on the tile. */
export const syncDiscardRefusal = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "discardRefusal",
    from: syncRefuseRename,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Could not edit note" },
            then: [{ count: { text: "Deleted, or no longer shared with you. “Deploys!”" }, is: 1 }],
        },
        { click: { role: "button", name: "Discard" } },
    ],
    then: [
        { count: { role: "button", name: "Could not edit note" }, is: 0 },
        { count: { css: "[data-slot=rail-status]" }, is: 0 },
    ],
});

/** Copy a refused change's text, then send it again, which its home refuses once more. */
export const syncRetryRefusal = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "retryRefusal",
    from: syncRefuseRename,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Could not edit note" },
            then: [{ count: { text: "Deleted, or no longer shared with you. “Deploys!”" }, is: 1 }],
        },
        { click: { role: "button", name: "Copy text" } },
        { click: { role: "button", name: "Try again" } },
        { wait: 500 },
    ],
    then: [{ count: { role: "button", name: "Could not edit note" }, is: 1 }],
});

/** Render the space's notes, each renamed on a click, beside the space's tile and its statuses. */
function Notes(): JSX.Element {
    // read the view's statuses, and the notes by title
    const statuses = useStatuses();
    const client = useClient({ note });
    const notes = useQuery(() => client.note.findMany({ orderBy: { title: "desc" } }));

    return (
        <div {...style.attrs(styles.window)}>
            {/* Space's tile, its statuses on its corner */}
            <Rail aria-label="Spaces">
                <RailContent>
                    <RailTile>
                        <RailItem aria-label="Notes">
                            <Icon icon="notebook" />
                        </RailItem>
                        <Show when={statuses.entries().length > 0}>
                            <RailStatus entries={statuses.entries()}>
                                <For each={statuses.entries()}>
                                    {(entry) => <StatusPanel entry={entry} onRun={statuses.run} />}
                                </For>
                            </RailStatus>
                        </Show>
                    </RailTile>
                </RailContent>
            </Rail>

            {/* Notes */}
            <ul>
                <For each={notes()}>
                    {(each) => (
                        <li>
                            <button
                                type="button"
                                onClick={() =>
                                    void client.note.update({
                                        id: each.id,
                                        title: `${each.title}!`,
                                    })
                                }
                            >
                                Rename {each.title}
                            </button>
                        </li>
                    )}
                </For>
            </ul>

            {/* Sync */}
            <SyncStatus />
        </div>
    );
}
