import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, type FindResult, Layout, presentable } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { type JSX, LayoutCatalog, LayoutQuery, useClient, ViewContent } from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { FrameHeader, FrameRoot } from "../frame/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { ObjectLayoutContent } from "../object-layout/status.tsx";
import { ObjectLayoutDisplay } from "../object-layout/index.ts";
import { InspectorPanel } from "./inspector.tsx";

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
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [
            presentable({
                icon: true,
                layouts: [
                    Layout.of({
                        name: "list",
                        title: t.context("title")`Chores`,
                        display: { kind: "list" },
                    }),
                ],
            }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
    }),
);

/** Refuse to open a chore. */
function refuse(): never {
    throw new TypeError("the chores open no objects");
}

/** Render the chores as a page does. */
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
            <FrameHeader>Chores</FrameHeader>
            <ObjectLayoutContent query={query}>
                <ObjectLayoutDisplay query={query} />
            </ObjectLayoutContent>
        </ObjectNavigationContext>
    );
}

/** The chores' view, with the inspector beside its list. */
const chores = defineView({
    name: "chores",
    title: t.context("title")`Chores`,
    objects: [chore],
    routes: [defineRoute("/", { collection: chore, component: async () => ({ default: Chores }) })],
    panels: [
        {
            name: "inspector",
            title: t.context("title")`Inspector`,
            region: "end",
            component: async () => ({ default: () => <InspectorPanel /> }),
        },
    ],
    component: async () => ({ default: () => <FrameRoot view={chores} /> }),
});

/** The chores' root, its route and panel loaded. */
await chores.preload();

/** The end region while it is folded. */
const FOLDED = { css: "[data-slot=shell-end][inert]" } as const;

/** The button that opens the end region. */
const TOGGLE = { role: "button", name: "Toggle inspector" } as const;

/** The header of the inspector. */
const HEADER = {
    css: "[data-slot=header]",
    within: { frame: "Inspector" },
} as const;

/** The box that selects a chore. */
const SWEEP = { role: "checkbox", name: "Sweep" } as const;

/** Open the folded inspector for a selection. */
export const inspectorPanelFold = defineScenario({
    of: chores,
    interaction: viewInteraction,
    name: "fold",
    layout: "fullscreen",
    render: () => <ViewContent view={chores} />,
    when: [
        { call: "chore.create", as: "owner", input: { title: "Sweep" } },
        { pointerMove: { text: "Sweep" }, then: [{ count: FOLDED, is: 1 }] },
        { click: SWEEP, then: [{ count: FOLDED, is: 0 }] },
        { click: SWEEP, then: [{ count: FOLDED, is: 0 }] },
    ],
});

/** Open the empty inspector by its button, and fold it again. */
export const inspectorPanelOpen = defineScenario({
    of: chores,
    interaction: viewInteraction,
    name: "open",
    layout: "fullscreen",
    render: () => <ViewContent view={chores} />,
    when: [
        { call: "chore.create", as: "owner", input: { title: "Sweep" } },
        { click: TOGGLE, then: [{ count: FOLDED, is: 0 }] },
        { press: "ControlOrMeta+Alt+b", then: [{ count: FOLDED, is: 1 }] },
    ],
});

/** Change the title and the icon of the selected chore in the inspector's header. */
export const inspectorPanelEdit = defineScenario({
    of: chores,
    interaction: viewInteraction,
    name: "edit",
    layout: "fullscreen",
    render: () => <ViewContent view={chores} />,
    when: [
        {
            call: "chore.create",
            as: "owner",
            input: { title: "Sweep", icon: { icon: "square-check" } },
        },
        { click: SWEEP },
        {
            fill: { role: "textbox", name: "Title", within: HEADER },
            value: "Mop",
        },
        {
            press: "Enter",
            then: [{ count: { role: "checkbox", name: "Mop" }, is: 1 }],
        },
        {
            click: { role: "button", name: "Change icon", within: HEADER },
            then: [{ count: { role: "dialog", within: { frame: "Inspector" } }, is: 1 }],
        },
    ],
});
