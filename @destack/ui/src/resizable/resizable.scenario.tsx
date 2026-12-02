import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import {
    resizablePanelGroupNotebookCollapsed,
    resizablePanelGroupNotebookSplit,
} from "./resizable.example.tsx";
import { ResizablePanelGroup } from "./resizable.tsx";

/** Move a splitter with the arrow keys, Home and End. */
export const resizablePanelGroupMoveWithKeys = defineScenario({
    of: ResizablePanelGroup,
    interaction: viewInteraction,
    name: "moveWithKeys",
    description: t`Move a splitter by a step with the arrow keys and to its limits with Home and End.`,
    from: resizablePanelGroupNotebookSplit,
    parameters: {},
    when: [
        {
            focus: { role: "separator", name: "Resize the notebook list" },
            then: [
                {
                    attribute: "aria-valuenow",
                    of: { role: "separator", name: "Resize the notebook list" },
                    is: "30",
                },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                {
                    attribute: "aria-valuenow",
                    of: { role: "separator", name: "Resize the notebook list" },
                    is: "40",
                },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                {
                    attribute: "aria-valuenow",
                    of: { role: "separator", name: "Resize the notebook list" },
                    is: "50",
                },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                {
                    attribute: "aria-valuenow",
                    of: { role: "separator", name: "Resize the notebook list" },
                    is: "50",
                },
            ],
        },
        {
            press: "Home",
            then: [
                {
                    attribute: "aria-valuenow",
                    of: { role: "separator", name: "Resize the notebook list" },
                    is: "20",
                },
            ],
        },
        {
            press: "End",
            then: [
                {
                    attribute: "aria-valuenow",
                    of: { role: "separator", name: "Resize the notebook list" },
                    is: "50",
                },
            ],
        },
    ],
});

/** Collapse a collapsible panel with Enter and restore it. */
export const resizablePanelGroupCollapseWithEnter = defineScenario({
    of: ResizablePanelGroup,
    interaction: viewInteraction,
    name: "collapseWithEnter",
    description: t`Collapse a collapsible panel with Enter on its splitter and restore it to its smallest share.`,
    from: resizablePanelGroupNotebookCollapsed,
    parameters: {},
    when: [
        {
            focus: { role: "separator", name: "Resize the notebook list" },
            then: [
                {
                    attribute: "aria-valuenow",
                    of: { role: "separator", name: "Resize the notebook list" },
                    is: "0",
                },
            ],
        },
        {
            press: "Enter",
            then: [
                {
                    attribute: "aria-valuenow",
                    of: { role: "separator", name: "Resize the notebook list" },
                    is: "20",
                },
            ],
        },
        {
            press: "Enter",
            then: [
                {
                    attribute: "aria-valuenow",
                    of: { role: "separator", name: "Resize the notebook list" },
                    is: "0",
                },
            ],
        },
    ],
});
