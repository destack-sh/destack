import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import {
    authored,
    defineObject,
    field,
    type FindResult,
    Layout,
    presentable,
    revision,
    tag,
    tagging,
    tracked,
} from "@destack/object";
import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { type JSX, LayoutCatalog, LayoutQuery, Outlet, useClient } from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { FrameContext } from "../frame/context.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { ObjectLayoutContent } from "../object-layout/status.tsx";
import { Section } from "../section/index.ts";
import { InspectorList } from "./list.tsx";

/** The styles of the page. */
const styles = style.create({
    // take a side panel's width
    panel: { width: "15rem" },
});

/** A chore someone does. */
const chore = defineObject(
    {
        name: "chore",
        plural: "chores",
        icon: "square-check",
        title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
        scope: [principal.space],
        attachments: [tagging.attach({ by: "write", label: t.context("label")`tags` })],
        fields: {
            /** What to do. */
            title: field.string().labeled(t.context("label")`title`),
            /** How far it is. */
            status: field
                .enum({
                    open: { title: t.context("option")`Open` },
                    done: { title: t.context("option")`Done` },
                })
                .labeled(t.context("label")`status`),
            /** When it starts. */
            start: field
                .date()
                .optional()
                .labeled(t.context("label")`start`),
            /** When it is due. */
            due: field
                .date()
                .optional()
                .labeled(t.context("label")`due`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [
            authored({ by: "write" }),
            tracked({ by: "write" }),
            presentable({
                properties: ["status", "start", "due"],
                layouts: [
                    Layout.of({
                        name: "list",
                        title: t.context("title")`All chores`,
                        display: { kind: "list" },
                        fields: ["status"],
                    }),
                    Layout.of({
                        name: "blocked",
                        title: t.context("title")`All chores`,
                        where: { blockers: { text: "Rain" } },
                        display: { kind: "list" },
                        fields: ["status"],
                    }),
                ],
            }),
        ],
    },
    (method) => ({ create: method.create({ permission: "write" }) }),
);

/** The chores' view. */
const chores = defineView({
    name: "chores",
    title: t.context("title")`Chores`,
    objects: [chore, tag, tagging, revision],
    routes: [
        defineRoute("/chores", {
            collection: chore,
            component: async () => ({ default: Chores }),
        }),
    ],
    component: () => import("../test/root.tsx"),
});

/** The values of the status with how many chores have each. */
const VALUES = { css: "[data-slot=item]", within: { css: "[data-slot=inspector]" } } as const;

/** The changes of the chores. */
const CHANGES = { role: "listitem", within: { role: "list", name: "Activity" } } as const;

/** Count the chores a page lists by status and tag, and filter the list by one. */
export const inspectorList = defineScenario({
    of: chores,
    interaction: viewInteraction,
    name: "list",
    parameters: {},
    render: () => <Outlet view={chores} />,
    when: [
        { call: "chore.create", as: "owner", input: { title: "Sweep", status: "open" } },
        { call: "chore.create", as: "owner", input: { title: "Water plants", status: "open" } },
        {
            call: "chore.create",
            as: "owner",
            input: { title: "Take out glass", status: "done" },
        },
        { call: "tag.create", as: "owner", input: { name: "Home", color: "blue" }, bind: "home" },
        {
            call: "chore.create",
            as: "owner",
            input: { title: "Mop", status: "open", taggings: [{ id: "$home.id" }] },
            then: [
                { texts: VALUES, is: ["Open3", "Done1", "Home1"] },
                {
                    texts: CHANGES,
                    is: ["Examplecreated 4 choresnowMopTake out glassWater plants1 more"],
                },
            ],
        },
        {
            click: { role: "button", name: "1 more" },
            then: [
                {
                    texts: CHANGES,
                    is: ["Examplecreated 4 choresnowMopTake out glassWater plantsSweepShow less"],
                },
            ],
        },
        {
            click: { role: "button", name: "Open 3" },
            then: [{ count: { css: "[data-slot=inspector] [aria-current=true]" }, is: 1 }],
        },
    ],
});

/** Create a chore while the changes are open, more often than the list has room for. */
export const inspectorListArrival = defineScenario({
    of: chores,
    interaction: viewInteraction,
    name: "arrival",
    from: inspectorList,
    parameters: {},
    when: [
        ...["Dust", "Iron", "Rake", "Bake", "Cook", "Shop", "Fold", "Weed"].map((title) => ({
            call: "chore.create" as const,
            as: "owner" as const,
            input: { title, status: "open" },
        })),
        {
            call: "chore.create",
            as: "owner",
            input: { title: "Paint", status: "open" },
            then: [{ count: { role: "button", name: "Show less" }, is: 1 }],
        },
    ],
});

/** Show a line beside a list without chores, until the first one. */
export const inspectorListEmpty = defineScenario({
    of: chores,
    interaction: viewInteraction,
    name: "empty",
    parameters: {},
    render: () => <Outlet view={chores} />,
    when: [
        { wait: 100, then: [{ count: { text: "Nothing selected" }, is: 1 }] },
        {
            call: "chore.create",
            as: "owner",
            input: { title: "Buy milk", status: "open" },
            then: [{ count: { text: "Nothing selected" }, is: 0 }],
        },
    ],
});

/** Show an empty inspector beside equal chores. */
export const inspectorListNone = defineScenario({
    of: chores,
    interaction: viewInteraction,
    name: "none",
    parameters: {},
    render: () => <Outlet view={chores} />,
    when: [
        {
            call: "chore.create",
            as: "owner",
            input: { title: "Buy milk", status: "open" },
            then: [{ count: { css: "[data-slot=facet]" }, is: 0 }],
        },
    ],
});

/** Leave out the counts of chores that a section of the page lists. */
export const inspectorListSection = defineScenario({
    of: chores,
    interaction: viewInteraction,
    name: "section",
    parameters: {},
    render: () => (
        <Section>
            <Outlet view={chores} />
        </Section>
    ),
    when: [
        { call: "chore.create", as: "owner", input: { title: "Sweep", status: "open" } },
        {
            call: "chore.create",
            as: "owner",
            input: { title: "Mop", status: "done" },
            then: [{ count: { css: "[data-slot=facet]" }, is: 0 }],
        },
    ],
});

/** Show one failure beside a list that the view cannot read. */
export const inspectorListFailed = defineScenario({
    of: chores,
    interaction: viewInteraction,
    name: "failed",
    parameters: {},
    render: () => <Outlet view={chores} />,
    when: [
        { call: "chore.create", as: "owner", input: { title: "Sweep", status: "open" } },
        {
            set: { path: "/chores", query: { layout: "blocked" } },
            then: [
                {
                    texts: { css: "[data-slot=inspector] [role=alert]" },
                    is: ["Not available right now"],
                },
            ],
        },
    ],
});

/** Refuse to open a chore. */
function refuse(): never {
    throw new TypeError("the chores open no objects");
}

/** Render the chores as a page does, beside the inspector reading their list. */
function Chores(): JSX.Element {
    const client = useClient({ chore });
    const query = new LayoutQuery<FindResult<typeof chore, typeof chore>>(client.chore, {
        catalog: new LayoutCatalog(chore),
        within: {},
    });

    return (
        <ObjectNavigationContext
            value={{ link: () => undefined, open: refuse, enter: refuse, show: refuse }}
        >
            <FrameContext value={chores}>
                <ObjectLayoutContent query={query}>{null}</ObjectLayoutContent>
                <aside {...style.attrs(styles.panel)}>
                    <InspectorList />
                </aside>
            </FrameContext>
        </ObjectNavigationContext>
    );
}
