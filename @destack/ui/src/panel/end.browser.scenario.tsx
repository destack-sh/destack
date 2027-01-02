import { principal, Role } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import {
    defineObject,
    field,
    Layout,
    nested,
    orderable,
    presence,
    presentable,
    shareable,
} from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { schema } from "@destack/schema";
import type { JSX } from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { FrameContext } from "../frame/context.ts";
import { PanelMenuLayouts, PanelMenuListing } from "./listing.tsx";
import { PanelListings, PanelNavigation } from "./navigation.tsx";
import { PanelMenuTree } from "./tree.tsx";

/** A draft, nested under another draft. */
const draft = defineObject(
    {
        name: "draft",
        plural: "drafts",
        icon: "file-text",
        title: t`${plural(argument("count"), { one: "draft", other: "drafts" })}`,
        scope: [principal.space],
        fields: {
            /** The draft's title. */
            title: field.string(schema.string().max(200)).labeled(t.context("label")`title`),
        },
        attachments: [presence.attach({ by: "read" })],
        traits: [
            nested({ in: "self", optional: true, add: "write", move: "write" }),
            orderable(),
            presentable({
                layouts: [
                    Layout.of({
                        name: "all",
                        title: "All drafts",
                        badge: {},
                        display: { kind: "list" },
                    }),
                    Layout.of({
                        name: "untitled",
                        title: "Untitled",
                        badge: { where: { title: "" }, isUrgent: true },
                        display: { kind: "list" },
                    }),
                    Layout.of({
                        name: "table",
                        title: "Table",
                        display: { kind: "table" },
                    }),
                ],
            }),
            shareable({ isPublic: true }),
        ],
    },
    (method) => ({ create: method.create({ permission: "write" }) }),
);

/** The drafts' view. */
const drafts = defineView({
    name: "drafts",
    title: t.context("title")`Drafts`,
    objects: [draft, presence],
    routes: [
        defineRoute("/drafts", {
            collection: draft,
            component: async () => ({ default: () => null }),
        }),
        defineRoute("/drafts/:draft", {
            parameters: { draft },
            component: async () => ({ default: () => null }),
        }),
    ],
    component: () => import("../test/root.tsx"),
});

/** The faces in the sidebar. */
const FACES = { css: "[data-slot=panel-menu-end] [data-slot=avatar]" } as const;

/** The badges in the sidebar. */
const BADGES = { css: "[data-slot=counter-badge]" } as const;

/** Show the people on a draft and on the closed ones around it. */
export const panelMenuEnd = defineScenario({
    of: drafts,
    interaction: viewInteraction,
    name: "people",
    parameters: {},
    // link nothing, as no frame around opens objects
    render: () => (
        <ObjectNavigationContext
            value={{
                link: () => undefined,
                open: () => undefined,
                enter: () => undefined,
                show: () => undefined,
            }}
        >
            <Drafts />
        </ObjectNavigationContext>
    ),
    when: [
        { call: "draft.create", as: "owner", input: { title: "Launch" }, bind: "launch" },
        {
            call: "draft.create",
            as: "owner",
            input: { title: "Sign-in copy", parent: "$launch.reference" },
            bind: "copy",
        },
        {
            call: "draft.create",
            as: "owner",
            input: { title: "Buttons", parent: "$copy.reference" },
            bind: "buttons",
        },
        { call: "draft.create", as: "owner", input: { title: "Groceries" }, bind: "groceries" },
        ...(["ada", "grace"] as const).map((name) => ({
            call: "relationship.create",
            as: "owner" as const,
            input: { object: "$launch.reference", role: Role.EDITOR, subject: `@${name}` },
        })),
        {
            call: "presence.set",
            as: "ada",
            input: { parent: "$buttons.reference", status: "editing", writerId: "ada-tab" },
        },
        {
            call: "presence.set",
            as: "ada",
            input: {
                parent: "$launch.reference",
                status: "viewing",
                writerId: "ada-tab",
                party: "other",
            },
        },
        {
            call: "presence.set",
            as: "grace",
            input: { parent: "$launch.reference", status: "viewing", writerId: "grace-tab" },
            then: [{ count: FACES, is: 2 }],
        },

        // open the draft around it
        { focus: { role: "treeitem", name: "Launch" } },
        {
            press: "ArrowRight",
            then: [
                {
                    count: { ...FACES, within: { role: "treeitem", name: "Sign-in copy" } },
                    is: 1,
                },
            ],
        },

        // open the one inside, and close the one around both
        { focus: { role: "treeitem", name: "Sign-in copy" } },
        {
            press: "ArrowRight",
            then: [{ count: { ...FACES, within: { role: "treeitem", name: "Buttons" } }, is: 1 }],
        },
        { focus: { role: "treeitem", name: "Launch" } },
        {
            press: "ArrowLeft",
            then: [{ count: { ...FACES, within: { role: "treeitem", name: "Launch" } }, is: 2 }],
        },

        // list a draft created meanwhile
        {
            call: "draft.create",
            as: "owner",
            input: { title: "Weekly notes" },
            then: [{ count: { role: "treeitem", name: "Weekly notes" }, is: 1 }],
        },
    ],
});

/** Count the drafts of each layout, and mark the urgent one. */
export const panelMenuLayouts = defineScenario({
    of: drafts,
    interaction: viewInteraction,
    name: "layouts",
    parameters: {},
    render: () => (
        <FrameContext value={drafts}>
            <PanelNavigation>
                <PanelMenuLayouts types={[draft]} />
            </PanelNavigation>
        </FrameContext>
    ),
    when: [
        // count both drafts, and the one without a title as urgent
        { call: "draft.create", as: "owner", input: { title: "Launch" } },
        {
            call: "draft.create",
            as: "owner",
            input: { title: "" },
            then: [
                { count: { role: "link", name: "All drafts 2" }, is: 1 },
                { count: { role: "link", name: "Untitled 1" }, is: 1 },
                { count: BADGES, is: 1 },
            ],
        },
    ],
});

/** Render the drafts' sidebar. */
function Drafts(): JSX.Element {
    return (
        <FrameContext value={drafts}>
            <PanelNavigation>
                <PanelListings>
                    <PanelMenuListing type={draft}>
                        <PanelMenuTree />
                    </PanelMenuListing>
                </PanelListings>
            </PanelNavigation>
        </FrameContext>
    );
}
