import { SYNCED_CONDITION } from "@destack/bridge/object";
import { DEPLOYED_CONDITION } from "@destack/installation/object";
import { SYNCED } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { present } from "@destack/schema";
import { type JSX, onCleanup, Outlet } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { ActionButton } from "../action/index.ts";
import {
    ALONE_BRIDGE,
    AWAY_BRIDGE,
    connectCalendar,
    CONNECTED_BRIDGE,
    EMPTY_BRIDGE,
    EVENTS,
    EXPIRED_BRIDGE,
    calendar,
    CALENDARS,
    calendarSource,
    connectedSource,
    LAST_BRIDGE,
    LONG_BRIDGE,
    ODD_BRIDGE,
    PUBLIC_ADDRESS,
    PUBLIC_BRIDGE,
    reader,
} from "../test/calendar.ts";
import { ConnectionDialogAccounts } from "./accounts.tsx";
import { ConnectionDialog } from "./dialog.tsx";

/** The package of the installed bridge. */
const BRIDGE = "package-01a29d3d-60cf-7055-8653-4898ee74b0a1";

/** The package of the bridge that reads public addresses. */
const LINK_BRIDGE = "package-01a29d3d-60cf-7055-8653-4898ee74b0a2";

/** The button that opens the dialog, titled by it. */
const OPEN = { role: "button", name: "Connect a calendar" } as const;

/** The dialog. */
const DIALOG = { role: "dialog", name: "Connect a calendar" } as const;

/** The field for a public address. */
const ADDRESS = { role: "textbox", name: "Calendar link", within: DIALOG } as const;

/** The button that follows the address. */
const ADD = { role: "button", name: "Add", within: DIALOG } as const;

/** What is wrong with the address. */
const ALERT = { role: "alert", within: DIALOG } as const;

/** Show the parent of the events, then the bridge that a space without one can add. */
export const sourceWithoutBridge = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceWithoutBridge",
    parameters: {},
    render: () => <Outlet view={reader} />,
    when: [
        { wait: 0, then: [{ count: { text: "No calendars yet" }, is: 1 }] },
        {
            click: OPEN,
            then: [
                { count: { role: "button", name: "Google", within: DIALOG }, is: 1 },
                { count: { text: "Calendars and email.", within: DIALOG }, is: 1 },
                { count: { role: "alert", within: DIALOG }, is: 0 },
            ],
        },
    ],
});

/** Wait while Home adds the bridge in a window of its own. */
export const sourceBridge = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceBridge",
    parameters: {},
    render: () => <ReaderWithWindow />,
    when: [
        { wait: 0, then: [{ count: { text: "No calendars yet" }, is: 1 }] },
        { click: OPEN, then: [{ count: DIALOG, is: 1 }] },
        {
            click: { role: "button", name: "Google", within: DIALOG },
            then: [
                { count: { text: "Continue in the other window.", within: DIALOG }, is: 1 },
                { count: { text: "Calendars and email.", within: DIALOG }, is: 0 },
            ],
        },
    ],
});

/** Link to the apps of Home without a bridge to add. */
export const sourceBridgesEmpty = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceBridgesEmpty",
    parameters: {},
    render: () => <Outlet view={reader} />,
    when: [
        ...bridge(LAST_BRIDGE),
        {
            click: OPEN,
            then: [{ count: { text: "Add your provider’s app first.", within: DIALOG }, is: 1 }],
        },
    ],
});

/** Follow a public address beside a bridge to add, after two refused ones. */
export const sourceAddress = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceAddress",
    parameters: {},
    render: () => <Outlet view={reader} />,
    when: [
        ...bridge(PUBLIC_BRIDGE),
        {
            click: OPEN,
            then: [
                { count: ADDRESS, is: 1 },
                { count: { role: "button", name: "Google", within: DIALOG }, is: 1 },
                { focused: {}, is: "Calendar link" },
            ],
        },
        { fill: ADDRESS, value: "http://school.example.org" },
        {
            click: ADD,
            then: [{ text: ALERT, is: "Enter a link that starts with https://." }],
        },
        { fill: ADDRESS, value: "example.org/about" },
        {
            click: ADD,
            then: [{ text: ALERT, is: "example.org sent something Destack cannot read." }],
        },
        { fill: ADDRESS, value: PUBLIC_ADDRESS, then: [{ count: ALERT, is: 0 }] },
        {
            click: ADD,
            then: [
                { count: DIALOG, is: 0 },
                { count: { text: `Reading ${PUBLIC_ADDRESS}: 240 items so far` }, is: 1 },
            ],
        },
    ],
});

/** Show a failed read of the bridges and read them again. */
export const sourceBridgesUnread = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceBridgesUnread",
    parameters: {},
    render: () => <Outlet view={reader} />,
    when: [
        ...bridge(ALONE_BRIDGE),
        {
            click: OPEN,
            then: [
                { count: { text: "Cannot read what you can add.", within: DIALOG }, is: 1 },
                { count: { role: "button", name: "Try again", within: DIALOG }, is: 1 },
                { count: { text: "Add your provider’s app first.", within: DIALOG }, is: 0 },
            ],
        },
    ],
});

/** Show the sign-in at a provider without an account. */
export const sourceWithoutAccount = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceWithoutAccount",
    parameters: {},
    render: () => <Outlet view={reader} />,
    when: [
        ...bridge("empty"),
        {
            click: OPEN,
            then: [
                { count: { role: "button", name: "Google", within: DIALOG }, is: 1 },
                { count: { role: "checkbox", within: DIALOG }, is: 0 },
            ],
        },
    ],
});

/** Open the dialog by an action without a method. */
export const sourceAction = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceAction",
    parameters: {},
    render: () => (
        <>
            <ActionButton action={connectCalendar} />
            <ConnectionDialog definition={connectedSource}>
                <ConnectionDialogAccounts />
            </ConnectionDialog>
        </>
    ),
    when: [
        {
            click: OPEN,
            then: [{ count: { role: "button", name: "Google", within: DIALOG }, is: 1 }],
        },
    ],
});

/** Render the reader with a window of another origin for each sign-in. */
function ReaderWithWindow(): JSX.Element {
    // answer each opening with the frame, whose origin is opaque
    const open = window.open.bind(window);
    onCleanup(() => {
        window.open = open;
    });

    return (
        <>
            <iframe
                title="Sign-in"
                src="data:text/html,"
                hidden
                ref={(frame) => {
                    window.open = () => frame.contentWindow;
                }}
            />
            <Outlet view={reader} />
        </>
    );
}

/** Render the reader as inside a frame, in a browser that blocks each window. */
function ReaderWithoutWindow(): JSX.Element {
    // refuse each opening
    const open = window.open.bind(window);
    window.open = () => null;

    // restore the browser's own window and parent
    const parent = present(
        Object.getOwnPropertyDescriptor(window, "parent"),
        "the parent of the window",
    );
    onCleanup(() => {
        window.open = open;
        Object.defineProperty(window, "parent", parent);
    });

    return (
        <>
            <iframe
                title="Parent"
                src="data:text/html,"
                hidden
                ref={(frame) => {
                    Object.defineProperty(window, "parent", {
                        configurable: true,
                        get: () => frame.contentWindow,
                    });
                }}
            />
            <Outlet view={reader} />
        </>
    );
}

/** Wait for a sign-in in a window of another origin. */
export const sourceSignIn = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceSignIn",
    parameters: {},
    render: () => <ReaderWithWindow />,
    when: [
        ...bridge("empty"),
        { click: OPEN, then: [{ count: DIALOG, is: 1 }] },
        {
            click: { role: "button", name: "Google", within: DIALOG },
            then: [{ count: { role: "status", within: DIALOG }, is: 1 }],
        },
    ],
});

/** Select the only calendar of an account. */
export const sourceAccounts = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceAccounts",
    parameters: {},
    render: () => <Outlet view={reader} />,
    when: [
        ...bridge(CONNECTED_BRIDGE),
        ...bridge(PUBLIC_BRIDGE),
        {
            click: OPEN,
            then: [
                { count: { role: "checkbox", within: DIALOG }, is: 3 },
                { count: { css: "[role=checkbox][aria-checked=true]", within: DIALOG }, is: 1 },
                { count: { text: "ada@example.org", within: DIALOG }, is: 1 },
                { count: { text: "team@example.org", within: DIALOG }, is: 1 },
                { count: { role: "button", name: "Another Google account" }, is: 1 },
                { count: ADDRESS, is: 1 },
                { count: { role: "button", name: "Add calendar" }, is: 1 },
            ],
        },
    ],
});

/** Show the accounts on a phone. */
export const sourceAccountsPhone = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceAccountsPhone",
    from: sourceAccounts,
    globals: { device: "phone" },
    parameters: {},
    then: [{ count: { role: "checkbox", within: DIALOG }, is: 3 }],
});

/** Show a new sign-in for an account that the provider refuses. */
export const sourceExpired = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceExpired",
    parameters: {},
    render: () => <Outlet view={reader} />,
    when: [
        ...bridge(EXPIRED_BRIDGE),
        {
            click: OPEN,
            then: [
                { count: { text: "old@example.org", within: DIALOG }, is: 1 },
                { count: { text: "Signed out", within: DIALOG }, is: 1 },
                { count: { role: "button", name: "Sign in", within: DIALOG }, is: 1 },
            ],
        },
    ],
});

/** Tell that an account has more calendars than the dialog shows. */
export const sourceLong = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceLong",
    parameters: {},
    render: () => <Outlet view={reader} />,
    when: [
        ...bridge(LONG_BRIDGE),
        {
            click: OPEN,
            then: [
                { count: { role: "checkbox", within: DIALOG }, is: 30 },
                { count: { text: "Only the first 30 show.", within: DIALOG }, is: 1 },
            ],
        },
    ],
});

/** Show an account without calendars. */
export const sourceEmpty = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceEmpty",
    parameters: {},
    render: () => <Outlet view={reader} />,
    when: [
        ...bridge(EMPTY_BRIDGE),
        {
            click: OPEN,
            then: [{ count: { text: "Nothing to add in this account.", within: DIALOG }, is: 1 }],
        },
    ],
});

/** Show to ask a provider again that does not answer. */
export const sourceUnreachable = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceUnreachable",
    parameters: {},
    render: () => <Outlet view={reader} />,
    when: [
        ...bridge(AWAY_BRIDGE),
        {
            click: OPEN,
            then: [
                { count: { text: "Cannot reach Google.", within: DIALOG }, is: 1 },
                { count: { role: "button", name: "Try again", within: DIALOG }, is: 1 },
            ],
        },
    ],
});

/** Tell that an account cannot be read. */
export const sourceInvalid = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceInvalid",
    parameters: {},
    render: () => <Outlet view={reader} />,
    when: [
        ...bridge(ODD_BRIDGE),
        {
            click: OPEN,
            then: [
                {
                    count: {
                        text: "Google sent something Destack cannot read.",
                        within: DIALOG,
                    },
                    is: 1,
                },
                { count: { role: "button", name: "Try again", within: DIALOG }, is: 1 },
            ],
        },
    ],
});

/** Tell that the browser blocked the window of a sign-in. */
export const sourceBlocked = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceBlocked",
    parameters: {},
    render: () => <ReaderWithoutWindow />,
    when: [
        ...bridge("empty"),
        { click: OPEN, then: [{ count: DIALOG, is: 1 }] },
        {
            click: { role: "button", name: "Google", within: DIALOG },
            then: [{ count: { text: "Your browser blocked the window.", within: DIALOG }, is: 1 }],
        },
    ],
});

/** Tell that the browser blocked the window of a new sign-in. */
export const sourceExpiredBlocked = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceExpiredBlocked",
    parameters: {},
    render: () => <ReaderWithoutWindow />,
    when: [
        ...bridge(EXPIRED_BRIDGE),
        { click: OPEN, then: [{ count: DIALOG, is: 1 }] },
        {
            click: { role: "button", name: "Sign in", within: DIALOG },
            then: [{ count: { text: "Your browser blocked the window.", within: DIALOG }, is: 1 }],
        },
    ],
});

/** Tell once that an account needs a new sign-in, for the two calendars that it fills. */
export const sourceUnauthorized = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceUnauthorized",
    parameters: {},
    render: () => <Outlet view={reader} />,
    when: [...bridge(CONNECTED_BRIDGE), ...refused("work"), ...refused("releases")],
    then: [
        { count: { text: "team@example.org needs a new sign-in." }, is: 1 },
        { count: { role: "button", name: "Sign in" }, is: 1 },
    ],
});

/** Follow two calendars in the dialog. */
export const sourceFollow = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceFollow",
    from: sourceAccounts,
    parameters: {},
    when: [
        { click: { role: "checkbox", name: "Work" } },
        {
            click: { role: "button", name: "Add 2 calendars" },
            then: [
                { count: DIALOG, is: 0 },
                { count: { text: "Reading ada@example.org: 240 items so far" }, is: 1 },
                { count: { text: "Reading Work: 240 items so far" }, is: 1 },
                { count: { text: "No events yet" }, is: 0 },
                { count: OPEN, is: 0 },
            ],
        },
    ],
});

/** Show a calendar again whose account the person connected again. */
export const sourceReturning = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceReturning",
    parameters: {},
    render: () => <Outlet view={reader} />,
    when: [
        ...bridge(CONNECTED_BRIDGE),
        { click: OPEN, then: [{ count: { role: "checkbox", within: DIALOG }, is: 3 }] },
        ...refused("work", "Work", EVENTS),
        { wait: 0, then: [{ count: { text: "Added", within: DIALOG }, is: 0 }] },
        {
            click: { role: "checkbox", name: "Holidays" },
            then: [{ count: { role: "button", name: "Add 2 calendars" }, is: 1 }],
        },
        {
            click: { role: "checkbox", name: "Work" },
            then: [{ count: { role: "button", name: "Add 3 calendars" }, is: 1 }],
        },
    ],
});

/** Follow a calendar whose account refuses the bridge. */
function refused(name: string, address = name, collection = { ...CALENDARS, packageId: BRIDGE }) {
    return [
        { call: "calendar.create", as: "owner", input: { name: address }, bind: name },
        {
            call: "source.follow",
            as: "owner",
            input: {
                definition: calendarSource.reference,
                collection,
                address,
                parent: {
                    packageId: calendar.package.id,
                    type: calendar.name,
                    scope: `$${name}.scope`,
                    id: `$${name}`,
                },
            },
            bind: `${name}Source`,
        },
        {
            call: "source.observe",
            input: {
                id: `$${name}Source`,
                observedGeneration: `$${name}Source.generation`,
                condition: SYNCED_CONDITION,
                fields: { title: "team@example.org" },
                decision: { status: "false", reason: "Unauthorized", message: "" },
            },
        },
    ] as const;
}

/** Install a bridge as Home shows it. */
function bridge(name: string) {
    // find the bridge of public addresses
    const { packageId, title, icon } =
        name === PUBLIC_BRIDGE
            ? { packageId: LINK_BRIDGE, title: "Calendar link", icon: "calendar-sync" }
            : { packageId: BRIDGE, title: "Google", icon: "logo/google" };

    return [
        {
            call: "installation.create",
            as: "owner",
            input: {
                packageId,
                name,
                source: { kind: "channel", channel: "latest" },
                trust: "untrusted",
            },
            bind: name,
        },
        {
            call: "installation.observe",
            input: {
                id: `$${name}`,
                observedGeneration: `$${name}.generation`,
                condition: DEPLOYED_CONDITION,
                fields: {
                    title,
                    icon: { icon },
                    color: "blue",
                    view: null,
                },
                decision: { status: "true", reason: SYNCED, message: "" },
            },
        },
    ] as const;
}
