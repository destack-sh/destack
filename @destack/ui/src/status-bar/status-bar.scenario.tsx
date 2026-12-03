import sortAscendingIcon from "@destack/icon/phosphor/sort-ascending";
import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { For, type JSX, StatusItem } from "@destack/view";
import { Icon } from "../icon/index.ts";
import { StatusBarEntry } from "./entry.tsx";
import {
    StatusBar,
    StatusBarButton,
    StatusBarGroup,
    StatusBarItem,
    StatusBarMenu,
} from "./status-bar.tsx";

/** The height of the scenario's page: its frame's size container. */
const VIEWPORT_HEIGHT = "100cqh";

/** The size of a status's icon, ring and spinner: a little above the bar's text. */
const MARK_SIZE = "14px";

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
        content: { text: "Offline · 3 changes waiting", icon: "cloud-slash", tone: "warning" },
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
].map((item) => StatusItem.parse(item));

/** Render a space's bar: Home's statuses at the start, a list's at the end. */
function SpaceBar(properties: { readonly isNarrow: boolean }): JSX.Element {
    return (
        <div {...style.attrs(styles.window, properties.isNarrow && styles.narrow)}>
            <StatusBar aria-label="Status">
                {/* Home's statuses, each drawn from its item */}
                <StatusBarGroup>
                    <For each={STATUSES}>
                        {(item) => <StatusBarEntry item={item} onRun={() => {}} />}
                    </For>
                </StatusBarGroup>

                {/* The list's statuses, then the menu of what does not fit */}
                <StatusBarGroup align="end">
                    <StatusBarItem priority={20}>3 of 12 selected</StatusBarItem>
                    <StatusBarButton priority={10}>
                        <Icon icon={sortAscendingIcon} size={MARK_SIZE} /> Priority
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
