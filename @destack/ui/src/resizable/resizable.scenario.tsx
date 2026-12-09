import * as style from "@destack/style";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { text } from "@destack/theme/text";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "./resizable.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The styles of the split: a framed pair of panes with room around their text. */
const styles = style.create({
    split: {
        height: "20rem",
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius[4],
        overflow: "hidden",
    },
    fixed: {
        width: "800px",
        maxWidth: "100%",
    },
    pane: {
        height: "100%",
        padding: space[4],
    },
    list: {
        backgroundColor: color.muted,
    },
    note: {
        margin: 0,
        color: color.mutedForeground,
    },
});

/** A notebook list beside the open note, the person choosing the split. */
export const resizablePanelGroupNotebookSplit = defineScenario({
    of: ResizablePanelGroup,
    name: "notebookSplit",
    description: t`A notebook list beside the open note, the person choosing the split.`,
    layout: "padded",
    render: (properties) => (
        <ResizablePanelGroup {...properties} xstyle={styles.split}>
            <ResizablePanel defaultSize={30} minSize={20} maxSize={50}>
                <div {...style.attrs(text.sm, styles.pane, styles.list)}>Notebooks</div>
            </ResizablePanel>
            <ResizableHandle withHandle aria-label="Resize the notebook list" />
            <ResizablePanel>
                <div {...style.attrs(text.sm, styles.pane)}>
                    <p {...style.attrs(styles.note)}>Trip to Lisbon</p>
                </div>
            </ResizablePanel>
        </ResizablePanelGroup>
    ),
    when: [
        {
            set: {
                direction: "horizontal",
            },
        },
    ],
});

/** A notebook list collapsed beside the open note. */
export const resizablePanelGroupNotebookCollapsed = defineScenario({
    of: ResizablePanelGroup,
    name: "notebookCollapsed",
    description: t`A notebook list collapsed beside the open note.`,
    layout: "padded",
    render: (properties) => (
        <ResizablePanelGroup {...properties} xstyle={styles.split}>
            <ResizablePanel defaultSize={0} minSize={20} maxSize={50} collapsible>
                <div {...style.attrs(text.sm, styles.pane, styles.list)}>Notebooks</div>
            </ResizablePanel>
            <ResizableHandle withHandle aria-label="Resize the notebook list" />
            <ResizablePanel>
                <div {...style.attrs(text.sm, styles.pane)}>
                    <p {...style.attrs(styles.note)}>Trip to Lisbon</p>
                </div>
            </ResizablePanel>
        </ResizablePanelGroup>
    ),
    when: [
        {
            set: { direction: "horizontal" },
        },
    ],
});

/** An inbox beside the open message in an 800px split, its list between 240 and 480 pixels. */
export const resizablePanelGroupInboxSplit = defineScenario({
    of: ResizablePanelGroup,
    name: "inboxSplit",
    description: t`An inbox beside the open message, its list between 240 and 480 pixels.`,
    layout: "padded",
    render: (properties) => (
        <ResizablePanelGroup {...properties} xstyle={[styles.split, styles.fixed]}>
            <ResizablePanel defaultSize={40} minSize="240px" maxSize="480px">
                <div {...style.attrs(text.sm, styles.pane, styles.list)}>Inbox</div>
            </ResizablePanel>
            <ResizableHandle withHandle aria-label="Resize the inbox" />
            <ResizablePanel>
                <div {...style.attrs(text.sm, styles.pane)}>
                    <p {...style.attrs(styles.note)}>Booking for Saturday</p>
                </div>
            </ResizablePanel>
        </ResizablePanelGroup>
    ),
    when: [
        {
            set: {
                direction: "horizontal",
            },
        },
    ],
});

/** A notebook list beside the open note, the divider between them set on its own. */
export const resizableHandleDefault = defineScenario({
    of: ResizableHandle,
    name: "default",
    description: t`A notebook list beside the open note, the divider between them set on its own.`,
    layout: "padded",
    render: (properties) => (
        <ResizablePanelGroup xstyle={styles.split}>
            <ResizablePanel defaultSize={30}>
                <div {...style.attrs(text.sm, styles.pane, styles.list)}>Notebooks</div>
            </ResizablePanel>
            <ResizableHandle aria-label="Resize the notebook list" {...properties} />
            <ResizablePanel>
                <div {...style.attrs(text.sm, styles.pane)}>
                    <p {...style.attrs(styles.note)}>Trip to Lisbon</p>
                </div>
            </ResizablePanel>
        </ResizablePanelGroup>
    ),
});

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

/** The splitter after the inbox. */
const splitter = { role: "separator", name: "Resize the inbox" } as const;

/** The group, which stays while its splitter moves. */
const group = { css: "[data-slot=resizable-panel-group]" };

/** Move a splitter to pixel limits: 240 and 480 pixels of an 800 pixel group. */
export const resizablePanelGroupMoveToPixelLimits = defineScenario({
    of: ResizablePanelGroup,
    interaction: viewInteraction,
    name: "moveToPixelLimits",
    description: t`Move a splitter with Home and End to its panel's limits in pixels.`,
    from: resizablePanelGroupInboxSplit,
    parameters: {},
    when: [{ focus: splitter }, { press: "Home" }, { press: "End" }],
});

/** Drag a splitter from beside its line. */
export const resizablePanelGroupDragBeside = defineScenario({
    of: ResizablePanelGroup,
    interaction: viewInteraction,
    name: "dragBeside",
    description: t`Drag a splitter from a few pixels beside its line.`,
    from: resizablePanelGroupInboxSplit,
    globals: { locale: "en-US" },
    parameters: {},
    when: [
        { pointerMove: group, position: { x: 324, y: 100 } },
        { pointerDown: {} },
        { pointerMove: group, position: { x: 404, y: 100 } },
        { pointerUp: {} },
    ],
});

/** Drag a splitter right to left. */
export const resizablePanelGroupDragRightToLeft = defineScenario({
    of: ResizablePanelGroup,
    interaction: viewInteraction,
    name: "dragRightToLeft",
    description: t`Drag a splitter to the left to widen the panel at the right.`,
    from: resizablePanelGroupInboxSplit,
    globals: { locale: "ar-EG" },
    parameters: {},
    when: [
        { pointerMove: group, position: { x: 476, y: 100 } },
        { pointerDown: {} },
        { pointerMove: group, position: { x: 396, y: 100 } },
        { pointerUp: {} },
    ],
});
