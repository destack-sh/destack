import arrowUpNarrowWideIcon from "@destack/icon/core/arrow-up-narrow-wide";
import * as style from "@destack/style";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { For, type JSX, StatusEntry } from "@destack/view";
import { Icon } from "../icon/index.ts";
import { StatusBarEntry } from "./entry.tsx";
import {
    StatusBar,
    StatusBarButton,
    StatusBarGroup,
    StatusBarItem,
    StatusBarMenu,
} from "./status-bar.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The height of the scenario's page: its frame's size container. */
const VIEWPORT_HEIGHT = "100cqh";

/** The size of a status's icon, ring and spinner: a tab's icon's. */
const MARK_SIZE = "16px";

/** The styles of the scenario: a window with the bar at its foot, as Home shows it. */
const styles = style.create({
    window: {
        display: "flex",
        flexDirection: "column",
        justifyContent: "flex-end",
        blockSize: VIEWPORT_HEIGHT,
    },
    narrow: {
        inlineSize: "320px",
    },
    mark: {
        display: "inline-flex",
        flexShrink: 0,
        inlineSize: MARK_SIZE,
        blockSize: MARK_SIZE,
    },
});

/** The package the scenario's statuses belong to. */
const PACKAGE_ID = "package-01a10b00-0000-7000-8000-000000000041";

/** Home's statuses: offline with changes waiting, two workflows running, an app installing. */
const STATUSES = [
    {
        status: { packageId: PACKAGE_ID, name: "sync" },
        title: "Sync",
        priority: 100,
        content: { text: "Offline · 3 changes waiting", icon: "cloud-off", tone: "warning" },
    },
    {
        status: { packageId: PACKAGE_ID, name: "workflows" },
        title: "Workflows",
        priority: 50,
        content: {
            text: "2 running",
            progress: "indeterminate",
            rows: [
                { text: "Import contacts", detail: "1,204 of 3,000 contacts", progress: 0.4 },
                { text: "Send invoices", detail: "Waiting for the payment provider" },
            ],
        },
    },
    {
        status: { packageId: PACKAGE_ID, name: "installs" },
        title: "Installs",
        priority: 40,
        content: { text: "Installing Chat…", progress: 0.75 },
    },
].map((entry) => StatusEntry.parse(entry));

/** Render a space's bar: Home's statuses at the start, a list's at the end. */
function SpaceBar(properties: { readonly isNarrow: boolean }): JSX.Element {
    return (
        <div {...style.attrs(styles.window, properties.isNarrow && styles.narrow)}>
            <StatusBar aria-label="Status">
                {/* Home's statuses, each drawn from its entry */}
                <StatusBarGroup>
                    <For each={STATUSES}>
                        {(entry) => <StatusBarEntry entry={entry} onRun={() => {}} />}
                    </For>
                </StatusBarGroup>

                {/* The list's statuses, then the menu of what does not fit */}
                <StatusBarGroup align="end">
                    <StatusBarItem priority={20}>3 of 12 selected</StatusBarItem>
                    <StatusBarButton priority={10}>
                        <Icon icon={arrowUpNarrowWideIcon} size={MARK_SIZE} /> Priority
                    </StatusBarButton>
                    <StatusBarMenu />
                </StatusBarGroup>
            </StatusBar>
        </div>
    );
}

/** A space offline with workflows running and an app installing, beside a list's selection. */
export const statusBarSpace = defineScenario({
    of: StatusBar,
    name: "space",
    description: t`A space offline with workflows running and an app installing, beside a list's selection.`,
    layout: "fullscreen",
    render: () => <SpaceBar isNarrow={false} />,
});

/** A narrow window, the lowest priorities in the menu at the end. */
export const statusBarNarrow = defineScenario({
    of: StatusBar,
    name: "narrow",
    description: t`A narrow window, the lowest priorities in the menu at the end.`,
    layout: "fullscreen",
    render: () => <SpaceBar isNarrow={true} />,
});

/** The menu of the statuses that do not fit. */
const MORE = { role: "button", name: "More" } as const;

/** Reach the bar's buttons by the keys, its other items only telling. */
export const statusBarFocus = defineScenario({
    of: StatusBar,
    interaction: viewInteraction,
    name: "focus",
    description: t`Reach the bar's buttons by the keys, its other items only telling.`,
    from: statusBarSpace,
    parameters: {},
    when: [
        {
            press: "Tab",
            then: [
                { count: { role: "button", name: "2 running" }, is: 1 },
                { count: { role: "button", name: "Priority" }, is: 1 },
                { visible: MORE, is: false },
                { count: { text: "Offline · 3 changes waiting" }, is: 1 },
            ],
        },
    ],
});

/** Open the workflows' panel, a row for each running workflow. */
export const statusBarPanel = defineScenario({
    of: StatusBar,
    interaction: viewInteraction,
    name: "panel",
    description: t`Open the workflows' panel, a row for each running workflow.`,
    from: statusBarSpace,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "2 running" },
            then: [
                { visible: { text: "Import contacts" }, is: true },
                { visible: { text: "Send invoices" }, is: true },
            ],
        },
    ],
});

/** Send the lowest priorities to the menu in a narrow window, and list them there. */
export const statusBarOverflow = defineScenario({
    of: StatusBar,
    interaction: viewInteraction,
    name: "overflow",
    description: t`Send the lowest priorities to the menu in a narrow window, and list them there.`,
    from: statusBarNarrow,
    parameters: {},
    when: [
        {
            click: MORE,
        },
    ],
});
