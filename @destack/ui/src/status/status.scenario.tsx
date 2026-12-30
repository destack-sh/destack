import { DeclarationReference } from "@destack/package/declare";
import { defineScenario } from "@destack/scenario";
import { type JSX, type StatusContent, StatusEntry } from "@destack/view";
import { Cluster } from "../cluster/index.ts";
import { Popover, PopoverContent } from "../popover/index.ts";
import { StatusMark, StatusPanel } from "./status.tsx";
import { copyChange, discardChange, retryChange, sync } from "./sync.tsx";

/** What a person can do with a refused change that has text. */
const ACTIONS = [
    { title: "Try again", action: retryChange.reference },
    { title: "Copy text", action: copyChange.reference },
    { title: "Discard", action: discardChange.reference, isDestructive: true },
];

/** A status's marks side by side: work under way, a share done, a warning and a failure. */
export const statusMarks = defineScenario({
    of: StatusMark,
    name: "marks",
    render: () => (
        <Cluster>
            <StatusMark icon={undefined} tone={undefined} progress="indeterminate" />
            <StatusMark icon={undefined} tone={undefined} progress={0.75} />
            <StatusMark icon="cloud-off" tone="warning" progress={undefined} />
            <StatusMark icon="triangle-exclamation-point" tone="danger" progress={undefined} />
        </Cluster>
    ),
});

/** The text of a change as long as two pages, which its row cuts. */
const LONG_TEXT = "The release goes out once the tests pass on every device. ".repeat(100).trim();

/** Open the panel of a sync, its content checked as the page's registry checks it. */
function Panel(properties: { readonly content: StatusContent }): JSX.Element {
    const entry = () =>
        StatusEntry.parse({
            status: DeclarationReference.of(sync),
            title: "Sync",
            content: properties.content,
        });

    return (
        <Popover open>
            <PopoverContent>
                <StatusPanel entry={entry()} onRun={() => {}} />
            </PopoverContent>
        </Popover>
    );
}

/** The panel of a sync whose home refused two changes. */
export const statusPanel = defineScenario({
    of: StatusPanel,
    name: "panel",
    render: () => (
        <Panel
            content={{
                text: "4 changes not saved",
                tone: "danger",
                rows: [
                    {
                        text: "Could not rename page",
                        detail: `Deleted, or no longer shared with you. “${LONG_TEXT}”`,
                        actions: ACTIONS,
                    },
                    {
                        text: "Could not create setting",
                        meta: "×3",
                        detail: "Not found",
                        actions: ACTIONS,
                    },
                ],
            }}
        />
    ),
});

/** The panel of a sync whose home keeps failing on a change, with what a person can do. */
export const statusFailing = defineScenario({
    of: StatusPanel,
    name: "failing",
    render: () => (
        <Panel
            content={{
                text: "3 changes not saved yet",
                tone: "warning",
                rows: [
                    {
                        text: "Could not rename page",
                        detail: "Could not save this yet. This device keeps your change.",
                        actions: [
                            { title: "Try again", action: retryChange.reference },
                            {
                                title: "Discard",
                                action: discardChange.reference,
                                isDestructive: true,
                            },
                        ],
                    },
                ],
            }}
        />
    ),
});

/** The panel of a sync that is not up to date. */
export const statusBehind = defineScenario({
    of: StatusPanel,
    name: "behind",
    render: () => (
        <Panel
            content={{
                text: "Not up to date",
                tone: "warning",
                rows: [
                    {
                        text: "Could not load new changes",
                        detail: "This comes back by itself.",
                    },
                ],
            }}
        />
    ),
});

/** The panel of a sync this computer is too old for, with what helps. */
export const statusOld = defineScenario({
    of: StatusPanel,
    name: "old",
    render: () => (
        <Panel
            content={{
                text: "This computer needs the latest version of Destack",
                tone: "warning",
                rows: [
                    {
                        text: "Choose “Check for Updates” in the Destack menu, or run “destack self update”.",
                    },
                ],
            }}
        />
    ),
});
