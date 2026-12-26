import { SYNCED_CONDITION } from "@destack/bridge/object";
import { DEPLOYED_CONDITION } from "@destack/installation/object";
import { SYNCED } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { type JSX, onCleanup, Outlet } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import {
    CONNECTED_BRIDGE,
    EXPIRED_BRIDGE,
    feed,
    FEEDS,
    feedSource,
    LONG_BRIDGE,
    reader,
} from "../test/feed.ts";

/** The package of the installed bridge. */
const BRIDGE = "package-01a29d3d-60cf-7055-8653-4898ee74b0a1";

/** The button that opens the dialog, titled by it. */
const OPEN = { role: "button", name: "Connect a feed" } as const;

/** The dialog. */
const DIALOG = { role: "dialog", name: "Connect a feed" } as const;

/** Offer the parent of the entries, then tell a space without a bridge to add one. */
export const sourceWithoutBridge = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceWithoutBridge",
    parameters: {},
    render: () => <Outlet view={reader} />,
    when: [
        { wait: 0, then: [{ count: { text: "No feeds" }, is: 1 }] },
        {
            click: OPEN,
            then: [
                {
                    count: { text: "First add the app of your provider.", within: DIALOG },
                    is: 1,
                },
            ],
        },
    ],
});

/** Offer the sign-in at a provider without an account. */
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

/** Tick the only feed of an account, and leave the choice among several to the person. */
export const sourceAccounts = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceAccounts",
    parameters: {},
    render: () => <Outlet view={reader} />,
    when: [
        ...bridge(CONNECTED_BRIDGE),
        {
            click: OPEN,
            then: [
                { count: { role: "checkbox", within: DIALOG }, is: 3 },
                { count: { css: "[role=checkbox][aria-checked=true]", within: DIALOG }, is: 1 },
                { count: { text: "ada@example.org", within: DIALOG }, is: 1 },
                { count: { text: "team@example.org", within: DIALOG }, is: 1 },
                { count: { role: "button", name: "Add feed" }, is: 1 },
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

/** Offer a new sign-in for an account that the provider refuses. */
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
                { count: { role: "alert", within: DIALOG }, is: 1 },
                { count: { role: "button", name: "Sign in", within: DIALOG }, is: 1 },
            ],
        },
    ],
});

/** Tell that an account has more feeds than the dialog shows. */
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
                { count: { role: "checkbox", within: DIALOG }, is: 2 },
                { count: { text: "Only the first 2 show.", within: DIALOG }, is: 1 },
            ],
        },
    ],
});

/** Tell once that an account needs a new sign-in, for the two feeds that it fills. */
export const sourceUnauthorized = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceUnauthorized",
    parameters: {},
    render: () => <Outlet view={reader} />,
    when: [...bridge(CONNECTED_BRIDGE), ...refused("news"), ...refused("releases")],
    then: [
        { count: { text: "team@example.org needs a new sign-in." }, is: 1 },
        { count: { role: "button", name: "Sign in" }, is: 1 },
    ],
});

/** Follow two feeds, tell how far each is, and mark them in the dialog. */
export const sourceFollow = defineScenario({
    of: reader,
    interaction: viewInteraction,
    name: "sourceFollow",
    from: sourceAccounts,
    parameters: {},
    when: [
        { click: { role: "checkbox", name: "News" } },
        {
            click: { role: "button", name: "Add 2 feeds" },
            then: [
                { count: DIALOG, is: 0 },
                { count: { text: "Reading ada@example.org: 240 items so far" }, is: 1 },
                { count: { text: "Reading News: 240 items so far" }, is: 1 },
                { count: { text: "No entries" }, is: 1 },
                { count: OPEN, is: 0 },
            ],
        },
    ],
});

/** Follow a feed whose account refuses the bridge. */
function refused(address: string) {
    return [
        { call: "feed.create", as: "owner", input: { name: address }, bind: address },
        {
            call: "source.follow",
            as: "owner",
            input: {
                definition: feedSource.reference,
                collection: { ...FEEDS, packageId: BRIDGE },
                address,
                parent: {
                    packageId: feed.package.id,
                    type: feed.name,
                    scope: `$${address}.scope`,
                    id: `$${address}`,
                },
            },
            bind: `${address}Source`,
        },
        {
            call: "source.observe",
            input: {
                id: `$${address}Source`,
                observedGeneration: `$${address}Source.generation`,
                condition: SYNCED_CONDITION,
                fields: { title: "team@example.org" },
                decision: { status: "false", reason: "Unauthorized", message: "" },
            },
        },
    ] as const;
}

/** Install a bridge as Home shows it. */
function bridge(name: string) {
    return [
        {
            call: "installation.create",
            as: "owner",
            input: {
                packageId: BRIDGE,
                name,
                source: { kind: "channel", channel: "latest" },
                trust: "untrusted",
            },
            bind: "bridge",
        },
        {
            call: "installation.observe",
            input: {
                id: "$bridge",
                observedGeneration: "$bridge.generation",
                condition: DEPLOYED_CONDITION,
                fields: {
                    title: "Google",
                    icon: { icon: "logo/google" },
                    color: "blue",
                    view: null,
                },
                decision: { status: "true", reason: SYNCED, message: "" },
            },
        },
    ] as const;
}
