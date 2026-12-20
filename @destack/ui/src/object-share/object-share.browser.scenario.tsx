import { defineScenario } from "@destack/scenario";
import { type JSX, Show, useClient, useQuery } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { article, wiki } from "../../tests/fixture/wiki.ts";
import { ObjectShareButton } from "./object-share.tsx";

/** An article its owner shares with Ada, who may edit it. */
export const objectShareRoles = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "roles",
    parameters: {},
    render: () => <Shared />,
    when: [
        { call: "article.create", as: "owner", input: { title: "Roadmap" }, bind: "roadmap" },
        {
            call: "article.grant",
            as: "owner",
            input: { id: "$roadmap", relation: "editor", subject: "@ada" },
        },
        {
            click: { role: "button", name: "Share" },
            then: [{ count: { role: "button", name: "Can edit" }, is: 1 }],
        },
    ],
});

/** Change Ada's role through its menu, which lists the roles and the removal. */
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

/** Render the share menu's button for the space's first article. */
function Shared(): JSX.Element {
    // read the articles
    const client = useClient({ article });
    const articles = useQuery(() => client.article.findMany());

    return (
        <Show when={articles()[0]}>
            {(row) => <ObjectShareButton object={article} row={row()} />}
        </Show>
    );
}
