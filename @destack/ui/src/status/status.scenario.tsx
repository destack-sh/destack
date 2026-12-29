import { DeclarationReference } from "@destack/package/declare";
import { defineScenario } from "@destack/scenario";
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

/** The panel of a sync whose home refused two changes. */
export const statusPanel = defineScenario({
    of: StatusPanel,
    name: "panel",
    render: () => (
        <Popover open>
            <PopoverContent>
                <StatusPanel
                    entry={{
                        status: DeclarationReference.of(sync),
                        title: "Sync",
                        content: {
                            text: "2 changes not saved",
                            tone: "danger",
                            rows: [
                                {
                                    text: "Could not rename page",
                                    detail: `Deleted, or no longer shared with you. “${LONG_TEXT}”`,
                                    actions: ACTIONS,
                                },
                                {
                                    text: "Could not create setting",
                                    detail: "Not found",
                                    actions: ACTIONS,
                                },
                            ],
                        },
                    }}
                    onRun={() => {}}
                />
            </PopoverContent>
        </Popover>
    ),
});

/** The panel of a sync whose home keeps failing on a change, with what a person can do. */
export const statusFailing = defineScenario({
    of: StatusPanel,
    name: "failing",
    render: () => (
        <Popover open>
            <PopoverContent>
                <StatusPanel
                    entry={{
                        status: DeclarationReference.of(sync),
                        title: "Sync",
                        content: {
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
                        },
                    }}
                    onRun={() => {}}
                />
            </PopoverContent>
        </Popover>
    ),
});

/** The panel of a sync behind its home, with why. */
export const statusBehind = defineScenario({
    of: StatusPanel,
    name: "behind",
    render: () => (
        <Popover open>
            <PopoverContent>
                <StatusPanel
                    entry={{
                        status: DeclarationReference.of(sync),
                        title: "Sync",
                        content: {
                            text: "Not up to date",
                            tone: "warning",
                            rows: [
                                {
                                    text: "Could not load new changes",
                                    detail: "Not available right now",
                                    actions: [],
                                },
                            ],
                        },
                    }}
                    onRun={() => {}}
                />
            </PopoverContent>
        </Popover>
    ),
});
