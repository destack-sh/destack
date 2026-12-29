import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, presentable, RICH_TEXT } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import type { ObjectReference } from "@destack/sync";
import {
    For,
    type JSX,
    Outlet,
    PanelOutlet,
    useClient,
    useLink,
    useQuery,
    ViewContent,
} from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { FrameContext } from "../frame/context.ts";
import { FrameRoot } from "../frame/index.ts";
import { InspectorPanel } from "../inspector/index.ts";
import { Shell, ShellContent, ShellEnd } from "../shell/index.ts";
import { ObjectText } from "./index.ts";

/** A guide to a city. */
const guide = defineObject(
    {
        name: "guide",
        plural: "guides",
        icon: "map",
        title: t`${plural(argument("count"), { one: "guide", other: "guides" })}`,
        scope: [principal.space],
        fields: {
            /** The city. */
            title: field.string().labeled(t.context("label")`title`),
            /** What to see. */
            summary: field.text(RICH_TEXT).labeled(t.context("label")`summary`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [presentable({})],
    },
    (method) => ({ create: method.create({ permission: "write" }), update: method.update() }),
);

/** The route of the guides. */
const listRoute = defineRoute("/", {
    collection: guide,
    component: async () => ({ default: Guides }),
});

/** The route of one guide. */
const guideRoute = defineRoute("/guides/:guide", {
    parameters: { guide },
    component: async () => ({ default: GuidePage }),
});

/** The guides' view, with the text of the open guide in its panel. */
const guides = defineView({
    name: "guides",
    title: t.context("title")`Trips`,
    objects: [guide],
    routes: [listRoute, guideRoute],
    panels: [
        {
            name: "inspector",
            title: t.context("title")`Inspector`,
            region: "end",
            component: async () => ({ default: GuideInspector }),
        },
    ],
    component: async () => ({ default: () => <FrameRoot view={guides} /> }),
});

/** The guides' root, its routes and panel loaded. */
await guides.preload();

/** Link each guide, and create one. */
function Guides(): JSX.Element {
    // follow the guides
    const client = useClient({ guide });
    const link = useLink(guides);
    const rows = useQuery(() => client.guide.findMany());

    return (
        <>
            <button type="button" onClick={() => void client.guide.create({ title: "Bergen" })}>
                New
            </button>
            <For each={rows()} keyed={(row) => row.id}>
                {(row) => (
                    <a
                        {...link({
                            route: guideRoute,
                            parameters: { guide: guide.reference(row().scope, row().id) },
                        })}
                    >
                        {row().title}
                    </a>
                )}
            </For>
        </>
    );
}

/** Render a guide's title and the way back. */
function GuidePage(properties: {
    /** The guide the address names. */
    readonly parameters: { readonly guide: ObjectReference };
}): JSX.Element {
    // follow the guide
    const client = useClient({ guide });
    const link = useLink(guides);
    const found = useQuery(() =>
        client.guide.get({ id: guide.identifier(properties.parameters.guide.id) }),
    );

    return (
        <>
            <a {...link({ route: listRoute, parameters: {} })}>Guides</a>
            <h1>{found().title}</h1>
        </>
    );
}

/** Render the text of the open guide. */
function GuideInspector(): JSX.Element {
    return (
        <InspectorPanel>
            {(open) => (
                <For each={open()} keyed={(each) => each.id}>
                    {(each) => (
                        <ObjectText
                            object={guide}
                            scope={each().scope}
                            id={each().id}
                            field="summary"
                            placeholder="Add a text"
                        />
                    )}
                </For>
            )}
        </InspectorPanel>
    );
}

/** Render the route and the panel in one document, as an app mounted in Home. */
function Mounted(): JSX.Element {
    return (
        <FrameContext value={guides}>
            <Shell layout={{ sizes: {}, folded: [], mode: "all" }} onLayoutChange={() => undefined}>
                <ShellContent>
                    <Outlet view={guides} />
                </ShellContent>
                <ShellEnd aria-label="Inspector">
                    <PanelOutlet view={guides} name="inspector" />
                </ShellEnd>
            </Shell>
        </FrameContext>
    );
}

/** Open guides offline: two never opened, one with a text and one without, and a new one. */
function offline(panel: { readonly css: string } | { readonly frame: string }) {
    // read the panel's title and text
    const texts = { css: "[data-slot=prose]", within: panel } as const;
    const loading = { count: { css: "[data-slot=loading]", within: panel }, is: 0 } as const;
    const back = { click: { role: "link", name: "Guides" } } as const;

    return [
        { call: "guide.create", as: "owner", input: { title: "Lisbon" } },
        { call: "guide.create", as: "owner", input: { title: "Oslo" } },
        {
            call: "guide.create",
            as: "owner",
            input: { title: "Porto", summary: [{ text: "Harbour" }] },
        },
        { click: { role: "link", name: "Lisbon" } },
        { isolate: "device" },
        { wait: 6000 },
        back,

        // open an empty text
        {
            click: { role: "link", name: "Oslo" },
            then: [
                { texts: { css: "h1" }, is: ["Oslo"] },
                { count: { role: "link", name: "Lisbon" }, is: 0 },
                { texts, is: ["Oslo", ""] },
                loading,
            ],
        },
        back,

        // open a text that came with the list
        {
            click: { role: "link", name: "Porto" },
            then: [{ texts, is: ["Porto", "Harbour"] }, loading],
        },
        back,

        // open the empty text of a new guide
        { click: { role: "button", name: "New" } },
        {
            click: { role: "link", name: "Bergen" },
            then: [{ texts, is: ["Bergen", ""] }, loading],
        },
    ] as const;
}

/** Open guides without a connection in an app mounted in Home. */
export const objectTextOffline = defineScenario({
    of: guides,
    interaction: viewInteraction,
    name: "offline",
    layout: "fullscreen",
    render: () => <Mounted />,
    when: offline({ css: "[data-slot=shell-end]" }),
});

/** Open guides without a connection beside a framed inspector. */
export const objectTextOfflineFramed = defineScenario({
    of: guides,
    interaction: viewInteraction,
    name: "offlineFramed",
    layout: "fullscreen",
    render: () => <ViewContent view={guides} />,
    when: offline({ frame: "Inspector" }),
});
