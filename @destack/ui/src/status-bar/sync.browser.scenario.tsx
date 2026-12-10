import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { For, type JSX, useClient, useQuery, useStatuses } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { note, WIKI_CALLS, wiki } from "../../tests/fixture/wiki.ts";
import { StatusBarEntry } from "./entry.tsx";
import { StatusBar, StatusBarGroup } from "./status-bar.tsx";
import { SyncStatus } from "./sync.tsx";

/** The height of the scenario's page: its frame's size container. */
const VIEWPORT_HEIGHT = "100cqh";

/** The styles of the scenario: the notes over a status bar at the window's foot. */
const styles = style.create({
    window: {
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        blockSize: VIEWPORT_HEIGHT,
    },
});

/** A rename made offline, applied on the device and waiting for the space's home. */
export const syncOffline = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "offline",
    description: t`A rename made offline, shown on the device and waiting to sync.`,
    parameters: {},
    render: () => <Notes />,
    when: [
        ...WIKI_CALLS,
        { isolate: "device" },
        { click: { role: "button", name: "Rename Deploys" } },
    ],
    then: [
        { count: { text: "Rename Deploys!" }, is: 1 },
        { count: { text: "Offline · 1 unsynced change" }, is: 1 },
    ],
});

/** A rename made offline of a note deleted meanwhile, refused once the device is back. */
export const syncRefused = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "refused",
    description: t`A rename made offline, refused once back since the note was deleted meanwhile.`,
    from: syncOffline,
    parameters: {},
    when: [{ call: "note.delete", as: "owner", input: { id: "$deploys" } }, { rejoin: "device" }],
    then: [{ count: { text: "1 change refused" }, is: 1 }],
});

/** Dismiss a refused change from the sync status's panel. */
export const syncDismissed = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "dismissed",
    description: t`A refused change dismissed from the sync status, leaving the space synced.`,
    from: syncRefused,
    parameters: {},
    when: [{ click: { text: "1 change refused" } }, { click: { text: "Change Note" } }],
    then: [
        { count: { text: "1 change refused" }, is: 0 },
        { count: { text: "Synced" }, is: 1 },
    ],
});

/** Render the space's notes, each renamed on a click, over the view's status bar. */
function Notes(): JSX.Element {
    // read the view's statuses, and the notes by title
    const statuses = useStatuses();
    const client = useClient({ note });
    const notes = useQuery(() => client.note.findMany({ orderBy: { title: "desc" } }));

    return (
        <div {...style.attrs(styles.window)}>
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

            {/* Status bar */}
            <StatusBar>
                <StatusBarGroup>
                    <For each={statuses.entries()}>
                        {(entry) => <StatusBarEntry entry={entry} onRun={statuses.run} />}
                    </For>
                </StatusBarGroup>
            </StatusBar>
        </div>
    );
}
