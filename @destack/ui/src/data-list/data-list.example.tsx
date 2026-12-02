import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { DataList, DataListItem, DataListLabel, DataListValue } from "./data-list.tsx";

/** An error's details beside their labels, to read out to support. */
export const dataListErrorDetails = defineScenario({
    of: DataList,
    name: "errorDetails",
    description: t`An error's details beside their labels, to read out to support.`,
    render: (properties) => (
        <DataList {...properties}>
            <DataListItem>
                <DataListLabel>Code</DataListLabel>
                <DataListValue>500</DataListValue>
            </DataListItem>
            <DataListItem>
                <DataListLabel>Request</DataListLabel>
                <DataListValue>req_7f3a9c2e41b8</DataListValue>
            </DataListItem>
            <DataListItem>
                <DataListLabel>Time</DataListLabel>
                <DataListValue>23 Nov 2026, 14:02 UTC</DataListValue>
            </DataListItem>
        </DataList>
    ),
    when: [
        {
            set: {
                orientation: "horizontal",
            },
        },
    ],
});

/** A note's properties, each label above its value. */
export const dataListNoteProperties = defineScenario({
    of: DataList,
    name: "noteProperties",
    description: t`A note's properties, each label above its value.`,
    render: (properties) => (
        <DataList {...properties}>
            <DataListItem>
                <DataListLabel>Notebook</DataListLabel>
                <DataListValue>Launch</DataListValue>
            </DataListItem>
            <DataListItem>
                <DataListLabel>Edited</DataListLabel>
                <DataListValue>Yesterday by Ada</DataListValue>
            </DataListItem>
        </DataList>
    ),
    when: [
        {
            set: {
                orientation: "vertical",
            },
        },
    ],
});

/** A note's properties, its tags lined up on their own. */
export const dataListItemDefault = defineScenario({
    of: DataListItem,
    name: "default",
    description: t`A note's properties, its tags lined up on their own.`,
    render: (properties) => (
        <DataList>
            <DataListItem>
                <DataListLabel>Created</DataListLabel>
                <DataListValue>October 4</DataListValue>
            </DataListItem>
            <DataListItem {...properties}>
                <DataListLabel>Tags</DataListLabel>
                <DataListValue>
                    travel
                    <br />
                    lisbon
                </DataListValue>
            </DataListItem>
        </DataList>
    ),
});
