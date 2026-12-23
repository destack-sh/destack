import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, type FindResult, Layout, presentable } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { type JSX, LayoutCatalog, LayoutQuery, Outlet, useClient } from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { FrameContext } from "../frame/context.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { ObjectLayoutContent } from "../object-layout/status.tsx";
import { InspectorList } from "./list.tsx";

/** A chore someone does. */
const chore = defineObject(
    {
        name: "chore",
        plural: "chores",
        icon: "square-check",
        title: t`${plural(argument("count"), { one: "chore", other: "chores" })}`,
        scope: [principal.space],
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
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [
            presentable({
                properties: ["status"],
                layouts: [
                    Layout.of({
                        name: "list",
                        title: t.context("title")`All chores`,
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
    objects: [chore],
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

/** Count the chores a page lists by their status, and filter the list by one. */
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
            then: [
                { count: { text: "All chores" }, is: 1 },
                { texts: VALUES, is: ["Open2", "Done1"] },
            ],
        },
        {
            click: { role: "button", name: "Open 2" },
            then: [{ count: { css: "[data-slot=inspector] [aria-current=true]" }, is: 1 }],
        },
    ],
});

/** Refuse opening a chore, which has no page here. */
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
                <InspectorList />
            </FrameContext>
        </ObjectNavigationContext>
    );
}
