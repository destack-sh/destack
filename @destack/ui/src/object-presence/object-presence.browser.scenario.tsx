import { principal, Role } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, presence, shareable } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import { type JSX, Show, useClient, useQuery } from "@destack/view";
import { defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { Header, HeaderActions } from "../header/index.ts";
import { ObjectPresence } from "./object-presence.tsx";

/** A draft its owner shares by role, which shows who has it open. */
const draft = defineObject(
    {
        name: "draft",
        plural: "drafts",
        title: t`${plural(argument("count"), { one: "draft", other: "drafts" })}`,
        scope: [principal.space],
        fields: {
            /** What the draft is about. */
            title: field.string(schema.string().max(200)).labeled(t.context("label")`title`),
        },
        attachments: [presence.attach({ by: "read" })],
        traits: [shareable({ isPublic: true })],
    },
    (method) => ({ create: method.create() }),
);

/** A view of drafts, whose scenarios render who has the first one open. */
const drafts = defineView({
    name: "drafts",
    title: t.context("title")`Drafts`,
    objects: [draft, presence],
    component: () => import("../test/root.tsx"),
});

/** A draft nobody else has open. */
export const objectPresenceNone = defineScenario({
    of: drafts,
    interaction: viewInteraction,
    name: "none",
    parameters: {},
    render: () => <Present />,
    when: [
        {
            call: "draft.create",
            as: "owner",
            input: { title: "Roadmap" },
            bind: "roadmap",
            then: [{ count: { css: "[data-slot=avatar-group]" }, is: 0 }],
        },
    ],
});

/** Ada editing the draft, ringed in her hue, with what she does on hover. */
export const objectPresenceOne = defineScenario({
    of: drafts,
    interaction: viewInteraction,
    name: "one",
    from: objectPresenceNone,
    parameters: {},
    when: [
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
            call: "presence.set",
            as: "ada",
            input: { parent: "$roadmap.reference", status: "editing", writerId: "ada-tab" },
            then: [{ count: { css: "[data-slot=avatar-group] [data-slot=avatar]" }, is: 1 }],
        },
        { pointerMove: { css: "[data-slot=avatar-group]" } },
        {
            // read what Ada does once the tooltip's delay passes
            wait: 800,
            then: [{ count: { text: "Editing", within: { role: "tooltip" } }, is: 1 }],
        },
    ],
});

/** Five people on the draft, the fifth counted, one away and dimmed. */
export const objectPresenceSeveral = defineScenario({
    of: drafts,
    interaction: viewInteraction,
    name: "several",
    from: objectPresenceNone,
    parameters: {},
    when: [
        ...(["ada", "grace", "alan", "edsger", "barbara"] as const).flatMap((name, index) => [
            {
                call: "relationship.create",
                as: "owner",
                input: {
                    object: "$roadmap.reference",
                    role: Role.EDITOR,
                    subject: `@${name}`,
                },
            },
            {
                call: "presence.set",
                as: name,
                input: {
                    parent: "$roadmap.reference",
                    status: index === 1 ? "idle" : "viewing",
                    writerId: `${name}-tab`,
                },
            },
        ]),
        {
            pointerMove: { css: "[data-slot=avatar-group]" },
            then: [
                { count: { css: "[data-slot=avatar-group] [data-slot=avatar]" }, is: 4 },
                { texts: { css: "[data-slot=avatar-group-count]" }, is: ["+1"] },
            ],
        },
        {
            // read everyone in the tooltip once its delay passes
            wait: 800,
            then: [{ count: { text: "Away", within: { role: "tooltip" } }, is: 1 }],
        },
    ],
});

/** Render the people on the space's first draft in a header's corner. */
function Present(): JSX.Element {
    // read the drafts
    const client = useClient({ draft });
    const rows = useQuery(() => client.draft.findMany());

    return (
        <Show when={rows()[0]}>
            {(row) => (
                <Header>
                    <HeaderActions>
                        <ObjectPresence reference={draft.reference(row().scope, row().id)} />
                    </HeaderActions>
                </Header>
            )}
        </Show>
    );
}
