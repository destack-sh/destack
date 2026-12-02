import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import {
    commandControlledHighlight,
    commandNoteCommands,
    commandSearchDetail,
    commandTaskActions,
} from "./command.example.tsx";
import { Command } from "./command.tsx";

/** Move a command list's highlight with the arrow keys and choose with Enter. */
export const commandMoveHighlightWithArrowKeys = defineScenario({
    of: Command,
    interaction: viewInteraction,
    name: "moveHighlightWithArrowKeys",
    description: t`Move the highlight with the arrow keys past disabled options, stopping at the ends, and choose with Enter.`,
    from: commandNoteCommands,
    parameters: {},
    when: [
        {
            focus: { role: "combobox" },
            then: [
                { name: { role: "option", selected: true }, is: "New note" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { name: { role: "option", selected: true }, is: "Delete note" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { name: { role: "option", selected: true }, is: "Appearance" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { name: { role: "option", selected: true }, is: "Appearance" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "ArrowUp",
            then: [
                { name: { role: "option", selected: true }, is: "Delete note" },
                { text: { role: "status" }, is: "" },
            ],
        },
        {
            press: "Enter",
            then: [
                { name: { role: "option", selected: true }, is: "Delete note" },
                { text: { role: "status" }, is: "Delete note" },
            ],
        },
    ],
});

/** Follow a highlight its owner controls. */
export const commandFollowControlledHighlight = defineScenario({
    of: Command,
    interaction: viewInteraction,
    name: "followControlledHighlight",
    description: t`Follow a controlled highlight and report the value the arrow keys move to.`,
    from: commandControlledHighlight,
    parameters: {},
    when: [
        {
            press: "ArrowUp",
            target: { role: "combobox" },
            then: [
                { name: { role: "option", selected: true }, is: "Appearance" },
                { text: { role: "status" }, is: "New note" },
            ],
        },
        {
            set: { value: "New note" },
            then: [
                { name: { role: "option", selected: true }, is: "New note" },
                { text: { role: "status" }, is: "New note" },
            ],
        },
    ],
});

/** Jump to the first and last options with Home and End. */
export const commandJumpToEnds = defineScenario({
    of: Command,
    interaction: viewInteraction,
    name: "jumpToEnds",
    description: t`Move the highlight to the last enabled option with End and back to the first with Home.`,
    from: commandNoteCommands,
    parameters: {},
    when: [
        {
            focus: { role: "combobox" },
            then: [{ name: { role: "option", selected: true }, is: "New note" }],
        },
        { press: "End", then: [{ name: { role: "option", selected: true }, is: "Appearance" }] },
        { press: "Home", then: [{ name: { role: "option", selected: true }, is: "New note" }] },
    ],
});

/** The chip of an open page. */
const pageChip = { css: "[data-slot=command-page-chip]" };

/** Open a page from an option, leave it with Backspace, and run a choice on another. */
export const commandOpenAndLeavePage = defineScenario({
    of: Command,
    interaction: viewInteraction,
    name: "openAndLeavePage",
    description: t`Open a page from an option, leave it with Backspace, and run a choice on it.`,
    from: commandTaskActions,
    parameters: {},
    when: [
        { focus: { role: "combobox" }, then: [{ count: pageChip, is: 0 }] },
        {
            press: "Enter",
            then: [
                { count: pageChip, is: 1 },
                { visible: { role: "option", name: "Ada Lovelace" }, is: true },
            ],
        },
        {
            press: "Backspace",
            then: [
                { count: pageChip, is: 0 },
                { visible: { role: "option", name: "Ada Lovelace" }, is: false },
            ],
        },
        { press: "Enter" },
        { press: "ArrowDown" },
        {
            press: "Enter",
            then: [
                { count: pageChip, is: 0 },
                { visible: { text: "Assigned to Jonas Weber" }, is: true },
            ],
        },
    ],
});

/** The detail beside a search's entries. */
const detail = { css: "[data-slot=command-detail] h3" };

/** Show the highlighted entry's detail beside the search's entries as the highlight moves. */
export const commandDetailFollowsHighlight = defineScenario({
    of: Command,
    interaction: viewInteraction,
    name: "detailFollowsHighlight",
    description: t`Show the highlighted entry's detail beside the search's entries as the highlight moves.`,
    from: commandSearchDetail,
    parameters: {},
    when: [
        { focus: { role: "combobox" }, then: [{ name: detail, is: "Trip to Lisbon" }] },
        { press: "ArrowDown", then: [{ name: detail, is: "Launch" }] },
    ],
});
