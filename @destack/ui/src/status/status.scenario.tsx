import { DeclarationReference } from "@destack/package/declare";
import { defineScenario } from "@destack/scenario";
import { Cluster } from "../cluster/index.ts";
import { Popover, PopoverContent } from "../popover/index.ts";
import { StatusMark, StatusPanel } from "./status.tsx";
import { discardChange, dismissRefusal, retryChanges, sync } from "./sync.tsx";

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
                                    detail: "Not found",
                                    dismiss: dismissRefusal.reference,
                                },
                                {
                                    text: "Could not create setting",
                                    detail: "Not found",
                                    dismiss: dismissRefusal.reference,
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
                                    detail: "The server has a problem. Your change is kept on this device.",
                                    actions: [
                                        { title: "Try again", action: retryChanges.reference },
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
