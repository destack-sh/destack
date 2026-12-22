import { PermissionReference, Role } from "@destack/access";
import { ObjectError } from "@destack/object/error";
import { defineScenario } from "@destack/scenario";
import { type JSX, Show, untrack, useClient, useQuery } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { Header, HeaderActions } from "../header/index.ts";
import { ObjectShareButton } from "../object-share/index.ts";
import { article, wiki } from "../test/wiki.ts";
import { Toaster } from "../toast/index.ts";
import { ViewStateRoot } from "../view-state/index.ts";
import { ObjectViewOnly } from "./object-request.tsx";

/** An article only its owner reads. */
const ROADMAP = article.identifier("article-01996ab0-0000-7000-8000-0000000000aa");

/** Open an article one cannot see, with a way to ask for it. */
export const objectRequestDenied = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "denied",
    parameters: {},
    render: () => (
        <Toaster>
            <Opened />
        </Toaster>
    ),
    when: [
        {
            call: "article.create",
            as: "owner",
            input: { id: ROADMAP, title: "Roadmap" },
            then: [
                { count: { role: "button", name: "Request access" }, is: 1 },
                { count: { text: "Roadmap" }, is: 0 },
            ],
        },
    ],
});

/** Open an article one only views, with a way to ask to edit it. */
export const objectRequestEdit = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "edit",
    parameters: {},
    render: () => (
        <Toaster>
            <Viewed />
        </Toaster>
    ),
    when: [
        { call: "article.create", as: "owner", input: { id: ROADMAP, title: "Roadmap" } },
        {
            click: { role: "button", name: "View only" },
            then: [{ count: { role: "button", name: "Ask to edit" }, is: 1 }],
        },
    ],
});

/** Answer Ada's request for an article in its Share panel. */
export const objectRequestShare = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "share",
    parameters: {},
    render: () => (
        <Toaster>
            <Sharing />
        </Toaster>
    ),
    when: [
        { call: "article.create", input: { id: ROADMAP, title: "Roadmap" } },
        {
            call: "accessRequest.create",
            as: "ada",
            input: {
                object: { packageId: article.package.id, type: article.name, id: ROADMAP },
                role: Role.VIEWER,
                note: "For the launch",
            },
        },
        {
            click: { role: "button", name: "Share" },
            then: [
                { count: { role: "button", name: "Approve" }, is: 1 },
                { count: { role: "button", name: "Reject" }, is: 1 },
            ],
        },
    ],
});

/** Open the article as its home refuses it, once it exists. */
function Opened(): JSX.Element {
    const client = useClient({ article });
    const articles = useQuery(() => client.article.findMany());

    return (
        <Show when={articles()[0]}>
            {(row) => (
                <ViewStateRoot>
                    <Refused scope={row().scope} />
                </ViewStateRoot>
            )}
        </Show>
    );
}

/** Fail as the home of an article one cannot read. */
function Refused(properties: { readonly scope: string }): JSX.Element {
    const target = article.reference(
        untrack(() => properties.scope),
        ROADMAP,
    );
    throw ObjectError.of(
        "PERMISSION_DENIED",
        `article '${ROADMAP}' is forbidden: you cannot read`,
        { data: PermissionReference.denial(article.permission("read"), target) },
    );
}

/** Render the share menu of one's own article. */
function Sharing(): JSX.Element {
    const client = useClient({ article });
    const articles = useQuery(() => client.article.findMany());

    return (
        <Show when={articles()[0]}>
            {(row) => <ObjectShareButton object={article} row={row()} />}
        </Show>
    );
}

/** Render the header of an article for a person who only views it. */
function Viewed(): JSX.Element {
    const client = useClient({ article });
    const articles = useQuery(() => client.article.findMany());

    return (
        <Show when={articles()[0]}>
            {(row) => (
                <Header>
                    <HeaderActions>
                        <ObjectViewOnly
                            object={article.reference(row().scope, row().id)}
                            isCommenter={false}
                        />
                    </HeaderActions>
                </Header>
            )}
        </Show>
    );
}
