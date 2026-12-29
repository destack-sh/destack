import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, type FindResult, Layout, presentable } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import {
    createSignal,
    type JSX,
    LayoutCatalog,
    LayoutQuery,
    Show,
    useClient,
    useQuery,
    ViewContent,
} from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { FrameHeader, FrameRoot } from "../frame/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import { ObjectLayoutContent } from "../object-layout/status.tsx";
import { ObjectLayoutDisplay } from "../object-layout/index.ts";
import { InspectorEmpty, InspectorField, InspectorFieldGroup, InspectorPanel } from "./index.ts";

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
            /** How the plan draws it. */
            look: field
                .struct({
                    /** The width of its bar. */
                    width: field
                        .number()
                        .labeled(t.context("label")`Width`)
                        .default(30),
                    /** The color of its bar. */
                    color: field
                        .enum({
                            red: { title: t.context("label")`Red`, color: "red" },
                            blue: { title: t.context("label")`Blue`, color: "blue" },
                        })
                        .labeled(t.context("label")`Color`)
                        .default("red"),
                })
                .labeled(t.context("title")`Appearance`)
                .default({ width: 30, color: "red" }),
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
    // read the chores for the list and the plan
    const client = useClient({ chore });
    const query = new LayoutQuery<FindResult<typeof chore, typeof chore>>(client.chore, {
        catalog: new LayoutCatalog(chore),
        within: {},
    });
    const rows = useQuery(() => client.chore.findMany());

    return (
        <ObjectNavigationContext
            value={{ link: () => undefined, open: refuse, enter: refuse, show: refuse }}
        >
            <FrameHeader>Chores</FrameHeader>
            <p data-slot="plan">
                {rows()
                    .map(({ look }) => `${look.width} ${look.color}`)
                    .join(", ")}
            </p>
            <ObjectLayoutContent query={query}>
                <ObjectLayoutDisplay query={query} />
            </ObjectLayoutContent>
        </ObjectNavigationContext>
    );
}

/** Render the inspector of chores, telling whether it ever drew its fallback. */
function ChoreInspector(): JSX.Element {
    const [isDrawn, setDrawn] = createSignal(false, { ownedWrite: true });
    const Fallback = () => {
        setDrawn(true);

        return <InspectorEmpty />;
    };

    return (
        <>
            <InspectorPanel fallback={<Fallback />}>
                {() => (
                    <InspectorFieldGroup>
                        <InspectorField object={chore} name="look" member="width" />
                        <InspectorField object={chore} name="look" member="color" />
                    </InspectorFieldGroup>
                )}
            </InspectorPanel>
            <Show when={isDrawn()}>
                <output data-slot="fallback" />
            </Show>
        </>
    );
}

/** The chores' view, with the inspector beside its list. */
const chores = defineView({
    name: "chores",
    title: t.context("title")`Chores`,
    objects: [chore],
    routes: [
        defineRoute("/", { collection: chore, component: async () => ({ default: Chores }) }),
        defineRoute("/plan", {
            collection: chore,
            component: async () => ({ default: () => <FrameHeader>Plan</FrameHeader> }),
        }),
    ],
    panels: [
        {
            name: "inspector",
            title: t.context("title")`Inspector`,
            region: "end",
            component: async () => ({ default: ChoreInspector }),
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

/** The mark of an inspector that drew its fallback, even for a moment. */
const FALLBACK = { css: "[data-slot=fallback]", within: { frame: "Inspector" } } as const;

/** Leave the inspector as the person has it while a chore is selected and not. */
export const inspectorPanelFold = defineScenario({
    of: chores,
    interaction: viewInteraction,
    name: "fold",
    layout: "fullscreen",
    render: () => <ViewContent view={chores} />,
    when: [
        { call: "chore.create", as: "owner", input: { title: "Sweep" } },
        {
            pointerMove: { text: "Sweep" },
            then: [
                { count: FOLDED, is: 0 },
                { count: { css: "[data-slot=header]", within: { frame: "Inspector" } }, is: 1 },
                { count: FALLBACK, is: 0 },
            ],
        },
        { click: SWEEP, then: [{ count: FOLDED, is: 0 }] },
        { click: SWEEP, then: [{ count: FOLDED, is: 0 }] },
        {
            press: "ControlOrMeta+Alt+b",
            then: [
                { count: FOLDED, is: 1 },
                { count: TOGGLE, is: 1 },
            ],
        },
        { click: SWEEP, then: [{ count: FOLDED, is: 1 }] },
        { click: TOGGLE, then: [{ count: FOLDED, is: 0 }] },
        { press: "ControlOrMeta+Alt+b", then: [{ count: FOLDED, is: 1 }] },
    ],
});

/** Show the inspector's fallback beside a page that lists the chores its own way. */
export const inspectorPanelFallback = defineScenario({
    of: chores,
    interaction: viewInteraction,
    name: "fallback",
    layout: "fullscreen",
    render: () => <ViewContent view={chores} />,
    when: [
        {
            set: { path: "/plan" },
            then: [
                { count: { text: "Nothing selected", within: { frame: "Inspector" } }, is: 1 },
                { count: FALLBACK, is: 1 },
            ],
        },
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

/** The looks the page shows. */
const PLAN = { css: "[data-slot=plan]" } as const;

/** Show the color under the pointer on the page. */
export const inspectorPanelPreview = defineScenario({
    of: chores,
    interaction: viewInteraction,
    name: "preview",
    layout: "fullscreen",
    render: () => <ViewContent view={chores} />,
    when: [
        { call: "chore.create", as: "owner", input: { title: "Sweep" } },
        { click: SWEEP, then: [{ texts: PLAN, is: ["30 red"] }] },
        { click: { role: "button", name: "Color", within: { frame: "Inspector" } } },
        {
            pointerMove: { role: "radio", name: "Blue", within: { frame: "Inspector" } },
            then: [{ texts: PLAN, is: ["30 blue"] }],
        },
        {
            pointerMove: { css: "[data-slot=inspector]", within: { frame: "Inspector" } },
            then: [{ texts: PLAN, is: ["30 red"] }],
        },
        {
            click: { role: "radio", name: "Blue", within: { frame: "Inspector" } },
            then: [{ texts: PLAN, is: ["30 blue"] }],
        },
    ],
});

/** Find the mark a person drags to change the width. */
const MARK = {
    css: "[data-slot=number-field] [data-slot=tooltip-trigger]",
    within: { frame: "Inspector" },
} as const;

/** Show the dragged number on the page. */
export const inspectorPanelDrag = defineScenario({
    of: chores,
    interaction: viewInteraction,
    name: "drag",
    layout: "fullscreen",
    render: () => <ViewContent view={chores} />,
    when: [
        { call: "chore.create", as: "owner", input: { title: "Sweep" } },
        { click: SWEEP, then: [{ texts: PLAN, is: ["30 red"] }] },
        { pointerMove: MARK, position: { x: 4, y: 8 } },
        { pointerDown: {} },
        {
            pointerMove: MARK,
            position: { x: 24, y: 8 },
            then: [{ texts: PLAN, is: ["40 red"] }],
        },
        {
            pointerMove: MARK,
            position: { x: 104, y: 8 },
            then: [{ texts: PLAN, is: ["80 red"] }],
        },
        {
            pointerMove: MARK,
            position: { x: 84, y: 8 },
            then: [{ texts: PLAN, is: ["70 red"] }],
        },
        { pointerUp: {}, then: [{ texts: PLAN, is: ["70 red"] }] },
    ],
});
