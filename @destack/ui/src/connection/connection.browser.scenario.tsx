import { ACCOUNT_DEFINITION, AUTHORIZED_CONDITION, connection } from "@destack/connection/object";
import { SYNCED } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { For, type JSX, useClient, useQuery } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { ActionDialog } from "../action/index.ts";
import { ItemGroup } from "../item/index.ts";
import { wiki } from "../test/wiki.ts";
import {
    Connection,
    ConnectionActions,
    ConnectionContent,
    ConnectionDescription,
    ConnectionTitle,
} from "./connection.tsx";

/** The accounts of a person: one that works, one without a sign-in and one that fails. */
const ACCOUNTS = [
    { name: "ada", status: "true", reason: SYNCED },
    { name: "team", status: "unknown", reason: "Expired" },
    { name: "office", status: "false", reason: "Failing" },
] as const;

/** Connect the accounts at Google. */
const CONNECTED = connected(ACCOUNTS);

/** Show accounts with their provider, their use and what keeps them from working. */
export const connectionAccounts = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "connections",
    parameters: {},
    render: () => <Accounts />,
    when: CONNECTED,
    then: [
        { count: { role: "listitem" }, is: 3 },
        { count: { text: "ada@example.org" }, is: 1 },
        { count: { text: "Google · Calendar in @ada" }, is: 1 },
        { count: { text: "Signed out" }, is: 1 },
        { count: { text: "Not responding. Retrying…" }, is: 1 },
        { count: { role: "button", name: "Sign in" }, is: 1 },
        { count: { role: "button", name: "More actions" }, is: 3 },
    ],
});

/** Show the accounts on a phone. */
export const connectionPhone = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "connectionsPhone",
    from: connectionAccounts,
    globals: { device: "phone" },
    parameters: {},
    then: [{ count: { role: "listitem" }, is: 3 }],
});

/** Disconnect an account after a question, its row then removing without actions. */
export const connectionDisconnect = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "disconnectAccount",
    parameters: {},
    render: () => <Accounts />,
    when: [
        ...connected(ACCOUNTS.slice(0, 1)),
        {
            click: { role: "button", name: "More actions" },
            then: [{ count: { role: "menuitem", name: "Disconnect" }, is: 1 }],
        },
        {
            click: { role: "menuitem", name: "Disconnect" },
            then: [
                { count: { role: "alertdialog", name: "Disconnect “ada@example.org”?" }, is: 1 },
            ],
        },
        {
            click: { role: "button", name: "Disconnect", within: { role: "alertdialog" } },
            then: [
                { count: { role: "alertdialog" }, is: 0 },
                { count: { text: "Google · Removing…" }, is: 1 },
                { count: { role: "button" }, is: 0 },
            ],
        },
    ],
});

/** Render the person's accounts as a list. */
function Accounts(): JSX.Element {
    // read them by name
    const client = useClient({ connection }, { scope: "account" });
    const accounts = useQuery(() => client.connection.findMany({ orderBy: { name: "asc" } }));

    return (
        <>
            <ItemGroup variant="inset">
                <For each={accounts()} keyed={(each) => each.id}>
                    {(account) => (
                        <Connection connection={account()}>
                            <ConnectionContent>
                                <ConnectionTitle />
                                <ConnectionDescription>Calendar in @ada</ConnectionDescription>
                            </ConnectionContent>
                            <ConnectionActions />
                        </Connection>
                    )}
                </For>
            </ItemGroup>

            {/* The question before a removal */}
            <ActionDialog />
        </>
    );
}

/** Connect some accounts at Google. */
function connected(accounts: readonly (typeof ACCOUNTS)[number][]) {
    return [
        {
            call: "integration.create",
            input: {
                title: "Google",
                icon: { icon: "logo/google" },
                issuer: { kind: "server", url: "https://accounts.google.com" },
                endpoints: { isIssuerReturned: false },
                clientId: "client",
                authentication: "none",
                redirectUris: [],
            },
            bind: "google",
        },
        ...accounts.flatMap(({ name, status, reason }) => [
            {
                call: "connection.create",
                as: "owner",
                input: {
                    name,
                    definitionPackageId: connection.package.id,
                    definitionVersion: "2026.12.0",
                    definitionName: ACCOUNT_DEFINITION,
                    spec: {
                        resource: "https://www.googleapis.com/calendar/v3",
                        scopes: [],
                        protocol: { kind: "authorization-code" },
                    },
                    integration: "$google.reference",
                },
                bind: name,
            },
            {
                call: "connection.observe",
                input: {
                    id: `$${name}`,
                    observedGeneration: `$${name}.generation`,
                    condition: AUTHORIZED_CONDITION,
                    decision: { status, reason, message: "" },
                    fields: { subject: name, title: `${name}@example.org`, storedAt: 0 },
                },
            },
        ]),
    ];
}
