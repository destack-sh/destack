import { Role } from "@destack/access";
import { defineScenario } from "@destack/scenario";
import { For, type JSX, Show, useClient, useQuery } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { article, wiki } from "../test/wiki.ts";
import { Toaster } from "../toast/index.ts";
import { toggleFavorite } from "@destack/object";
import { copyLink } from "@destack/view/frame";
import { ActionButton, ActionMenuButton } from "../action/index.ts";
import { Header, HeaderActions } from "../header/index.ts";
import { ObjectEdited } from "../object-header/index.ts";
import { ObjectShareButton } from "./object-share.tsx";

/** An article shared with Ada as editor. */
export const objectShareRoles = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "roles",
    parameters: {},
    render: () => (
        <Toaster>
            <Shared />
        </Toaster>
    ),
    when: [
        { call: "article.create", as: "owner", input: { title: "Roadmap" }, bind: "roadmap" },
        {
            call: "relationship.create",
            as: "owner",
            input: {
                object: "$roadmap.reference",
                role: Role.EDITOR,
                subject: "@ada",
            },
        },
        {
            click: { role: "button", name: "Share" },
            then: [
                { focused: {}, is: "Person" },
                { count: { role: "button", name: "Can edit" }, is: 1 },
                { count: { role: "button", name: "Only people with access" }, is: 1 },
                {
                    count: { role: "button", name: "Copy link", within: { role: "dialog" } },
                    is: 1,
                },
            ],
        },
    ],
});

/** A shared article. */
export const objectShareLink = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "link",
    parameters: {},
    render: () => (
        <Toaster>
            <Shared />
        </Toaster>
    ),
    when: [
        { call: "article.create", as: "owner", input: { title: "Roadmap" }, bind: "roadmap" },
        {
            call: "relationship.create",
            as: "owner",
            input: {
                object: "$roadmap.reference",
                role: Role.VIEWER,
                subject: {
                    packageId: "package-01a0c80b-614e-739e-a21a-66fd749e17ca",
                    type: "anyone",
                    scope: "*",
                    id: "*",
                },
                isLink: true,
            },
        },
        {
            call: "relationship.create",
            as: "owner",
            input: {
                object: "$roadmap.reference",
                role: Role.EDITOR,
                subject: {
                    packageId: "package-01a0c80b-614e-739e-a21a-66fd749e17ca",
                    type: "contact",
                    scope: "universe",
                    id: "email:bob@example.test",
                },
            },
        },
        {
            click: { role: "button", name: "Share" },
            then: [
                { count: { role: "button", name: "Anyone with the link" }, is: 1 },
                { count: { text: "bob@example.test" }, is: 1 },
                { count: { text: "Not opened yet" }, is: 1 },
                { count: { role: "button", name: "Copy link", within: { role: "dialog" } }, is: 1 },
            ],
        },
        {
            click: { role: "button", name: "Copy link", within: { role: "dialog" } },
            then: [{ count: { text: "Link copied" }, is: 1 }],
        },
        {
            click: { role: "button", name: "Can view" },
            then: [{ count: { role: "menuitem", name: "Reset link" }, is: 1 }],
        },
        {
            click: { role: "menuitem", name: "Reset link" },
            then: [{ count: { role: "button", name: "Anyone with the link" }, is: 1 }],
        },
    ],
});

/** Invite someone by email, who views by default. */
export const objectShareInvite = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "invite",
    from: objectShareRoles,
    parameters: {},
    when: [
        {
            fill: { role: "combobox" },
            value: "nobody",
            then: [
                { count: { role: "option" }, is: 1 },
                { count: { role: "option", name: "Enter a person or an email" }, is: 1 },
            ],
        },
        { fill: { role: "combobox" }, value: "grace@example.test" },
        {
            press: "Enter",
            then: [{ count: { role: "button", name: "Can view" }, is: 1 }],
        },
        { press: "Escape", then: [{ count: { role: "dialog" }, is: 0 }] },
    ],
});

/** Change Ada's role through its menu. */
export const objectShareChange = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "change",
    from: objectShareRoles,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Can edit" },
            then: [
                { count: { role: "menuitemradio" }, is: 3 },
                { count: { role: "menuitem", name: "Remove access" }, is: 1 },
            ],
        },
        {
            click: { role: "menuitemradio", name: "Can view" },
            then: [{ count: { role: "button", name: "Can view" }, is: 1 }],
        },
    ],
});

/** Make the article private to the people listed on it. */
export const objectSharePrivate = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "private",
    from: objectShareRoles,
    parameters: {},
    when: [
        {
            click: {
                role: "button",
                name: "Everyone in Example",
                within: { role: "dialog" },
            },
            then: [{ count: { role: "menuitemradio" }, is: 2 }],
        },
        {
            click: { role: "menuitemradio", name: "Only people listed here" },
            then: [
                {
                    count: {
                        role: "button",
                        name: "Only people listed here",
                        within: { role: "dialog" },
                    },
                    is: 1,
                },
            ],
        },
    ],
});

/** Open a menu again, and another before its answers arrive. */
export const objectShareAgain = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "again",
    parameters: {},
    render: () => (
        <Toaster>
            <SharedAll />
        </Toaster>
    ),
    when: [
        { call: "article.create", as: "owner", input: { title: "Roadmap" }, bind: "roadmap" },
        {
            call: "relationship.create",
            as: "owner",
            input: { object: "$roadmap.reference", role: Role.EDITOR, subject: "@ada" },
        },
        { call: "article.create", as: "owner", input: { title: "Budget" } },

        // open the first menu, and once more without the home
        {
            click: { role: "button", name: "Share", nth: 0 },
            then: [{ count: { role: "button", name: "Can edit" }, is: 1 }],
        },
        { press: "Escape", then: [{ count: { role: "dialog" }, is: 0 }] },
        { partition: ["device", "example"] },
        {
            click: { role: "button", name: "Share", nth: 0 },
            then: [
                { focused: {}, is: "Person" },
                { count: { role: "button", name: "Can edit" }, is: 1 },
            ],
        },
        { press: "Escape", then: [{ count: { role: "dialog" }, is: 0 }] },

        // open the other one, whose answers come once the home is back
        { click: { role: "button", name: "Share", nth: 1 } },
        { wait: 1000, then: [{ count: { role: "heading", name: "Who has access" }, is: 0 }] },
        {
            heal: ["device", "example"],
            then: [{ count: { role: "heading", name: "Who has access" }, is: 1 }],
        },
    ],
});

/** Render the header corner of the space's first article: edited, share, link, star and more. */
function Shared(): JSX.Element {
    // read the articles
    const client = useClient({ article });
    const articles = useQuery(() => client.article.findMany());

    return (
        <Show when={articles()[0]}>
            {(row) => (
                <Header>
                    <HeaderActions>
                        <ObjectEdited row={row()} />
                        <ObjectShareButton object={article} row={row()} />
                        <ActionButton action={copyLink} variant="ghost" size="sm" isIconOnly />
                        <ActionButton
                            action={toggleFavorite}
                            variant="ghost"
                            size="sm"
                            isIconOnly
                        />
                        <ActionMenuButton />
                    </HeaderActions>
                </Header>
            )}
        </Show>
    );
}

/** Render the Share button of each article. */
function SharedAll(): JSX.Element {
    const client = useClient({ article });
    const articles = useQuery(() => client.article.findMany({ orderBy: { createdAt: "asc" } }));

    return (
        <For each={articles()} keyed={(row) => row.id}>
            {(row) => (
                <Header>
                    <HeaderActions>
                        <ObjectShareButton object={article} row={row()} />
                    </HeaderActions>
                </Header>
            )}
        </For>
    );
}
