import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import {
    comment,
    defineObject,
    field,
    nested,
    presence,
    presentable,
    reaction,
    revision,
    tag,
    tagging,
} from "@destack/object";
import { defineScenario } from "@destack/scenario";
import type { ObjectReference } from "@destack/sync";
import {
    For,
    type JSX,
    Outlet,
    PanelOutlet,
    Show,
    useClient,
    useLink,
    useQuery,
} from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { AsyncBoundary } from "../boundary/index.ts";
import { FrameContext } from "../frame/context.ts";
import { ObjectChildren, ObjectChildrenHeader } from "../object-children/index.ts";
import { ObjectHeader } from "../object-header/index.ts";
import { Page, PageMain } from "../page/index.ts";
import { Shell, ShellContent, ShellEnd } from "../shell/index.ts";
import { Stack } from "../stack/index.ts";
import { InspectorPanel } from "./index.ts";

/** A trip made of legs. */
const trip = defineObject(
    {
        name: "trip",
        plural: "trips",
        icon: "map",
        title: t`${plural(argument("count"), { one: "trip", other: "trips" })}`,
        scope: [principal.space],
        retention: "history",
        fields: {
            /** Where it goes. */
            title: field.string().labeled(t.context("label")`title`),
            /** How many people come along. */
            people: field.number().labeled(t.context("label")`people`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        attachments: [
            presence.attach({ by: "read" }),
            comment.attach({ by: "write" }),
            tagging.attach({ by: "write" }),
        ],
        traits: [
            nested({
                in: "self",
                optional: true,
                add: "write",
                move: "write",
                title: t`${plural(argument("count"), { one: "leg", other: "legs" })}`,
            }),
            presentable({ card: ["people"] }),
        ],
    },
    (method) => ({
        create: method.create({ title: t.context("action")`New trip` }),
        update: method.update(),
    }),
);

/** The route of the trips. */
const listRoute = defineRoute("/", {
    collection: trip,
    component: async () => ({ default: Trips }),
});

/** The route of one trip. */
const tripRoute = defineRoute("/trips/:trip", {
    parameters: { trip },
    component: async () => ({ default: TripPage }),
});

/** The trips' view, with the inspector beside its page. */
const trips = defineView({
    name: "trips",
    title: t.context("title")`Trips`,
    objects: [trip, presence, comment, reaction, revision, tagging, tag],
    routes: [listRoute, tripRoute],
    panels: [
        {
            name: "inspector",
            title: t.context("title")`Inspector`,
            region: "end",
            component: async () => ({ default: () => <InspectorPanel /> }),
        },
    ],
    component: async () => ({ default: Trips }),
});

/** The trips' routes and panel, loaded. */
await trips.preload();

/** Open two trips while their home does not answer: only the legs and reactions wait. */
export const inspectorPanelWaiting = defineScenario({
    of: trips,
    interaction: viewInteraction,
    name: "waiting",
    parameters: {},
    render: () => <Mounted />,
    when: [
        { call: "trip.create", as: "owner", input: { title: "Lisbon", people: 2 } },
        {
            call: "trip.create",
            as: "owner",
            input: { title: "Oslo", people: 5 },
            bind: "oslo",
        },
        {
            call: "comment.create",
            as: "owner",
            input: { parent: "$oslo.reference", body: [{ text: "Book the train" }] },
        },
        { partition: ["device", "example"] },
        {
            click: { role: "link", name: "Lisbon" },
            then: [
                {
                    texts: { role: "heading", within: { css: "[data-slot=shell-content]" } },
                    is: ["Lisbon"],
                },
            ],
        },
        { click: { role: "link", name: "Trips" } },
        {
            click: { role: "link", name: "Oslo" },
            then: [
                {
                    texts: { role: "heading", within: { css: "[data-slot=shell-content]" } },
                    is: ["Oslo"],
                },
                {
                    value: { role: "spinbutton", within: { css: "[data-slot=shell-end]" } },
                    is: "5",
                },
                {
                    texts: { role: "listitem", within: { css: "[data-slot=shell-content]" } },
                    is: ["Book the train"],
                },
                {
                    texts: { css: "[data-slot=shell-content]" },
                    is: ["TripsOsloBook the train"],
                },
                { texts: { css: "[data-slot=shell-end]" }, is: ["OsloTripPeopleAdd"] },
                { count: { css: "[data-slot=page-header] [data-slot=loading]" }, is: 1 },
                { count: { css: "[data-slot=loading] > [data-slot=skeleton-text]" }, is: 1 },
                { count: { css: "[data-slot=loading]" }, is: 2 },
            ],
        },
        {
            heal: ["device", "example"],
            then: [
                { count: { css: "[data-slot=loading]" }, is: 0 },
                {
                    texts: { css: "[data-slot=shell-content]" },
                    is: ["TripsOsloBook the train"],
                },
                {
                    texts: { css: "[data-slot=shell-end]" },
                    is: ["OsloTripPeopleActivityExamplenowBook the trainAddTags"],
                },
            ],
        },
    ],
});

/** Render the routes and the inspector in one document, as an app mounted in Home. */
function Mounted(): JSX.Element {
    return (
        <FrameContext value={trips}>
            <Shell layout={{ sizes: {}, folded: [], mode: "all" }} onLayoutChange={() => undefined}>
                <ShellContent>
                    <Outlet view={trips} />
                </ShellContent>
                <ShellEnd aria-label="Inspector">
                    <PanelOutlet view={trips} name="inspector" />
                </ShellEnd>
            </Shell>
        </FrameContext>
    );
}

/** List the trips that are no legs. */
function Trips(): JSX.Element {
    // follow them
    const client = useClient({ trip, comment });
    const link = useLink(trips);
    const rows = useQuery(() => client.trip.findMany({ where: { parent: { isNull: true } } }));

    // bring every comment to the device
    const comments = useQuery(() => client.comment.findMany());

    return (
        <>
            <p>{comments().length}</p>
            <For each={rows()} keyed={(row) => row.id}>
                {(row) => (
                    <a
                        {...link({
                            route: tripRoute,
                            parameters: { trip: trip.reference(row().scope, row().id) },
                        })}
                    >
                        {row().title}
                    </a>
                )}
            </For>
        </>
    );
}

/** Render a trip's page: the way back, its title and its legs. */
function TripPage(properties: {
    /** The trip the address names. */
    readonly parameters: { readonly trip: ObjectReference };
}): JSX.Element {
    // follow the trip and its legs
    const client = useClient({ trip });
    const link = useLink(trips);
    const id = () => trip.identifier(properties.parameters.trip.id);
    const found = useQuery(() => client.trip.get({ id: id() }));
    const legs = useQuery(() => client.trip.findMany({ where: { parent: { id: id() } } }));

    return (
        <>
            <a {...link({ route: listRoute, parameters: {} })}>Trips</a>
            <Page>
                <PageMain>
                    <Stack space="8">
                        <ObjectHeader object={trip} row={found()} />
                        <AsyncBoundary>
                            <Comments id={id()} />
                        </AsyncBoundary>
                        <ObjectChildren object={trip} row={found()}>
                            <Show when={legs().length > 0}>
                                <ObjectChildrenHeader rows={legs()} />
                            </Show>
                        </ObjectChildren>
                    </Stack>
                </PageMain>
            </Page>
        </>
    );
}

/** List the comments on a trip. */
function Comments(properties: {
    /** The trip's id. */
    readonly id: string;
}): JSX.Element {
    const client = useClient({ comment });
    const comments = useQuery(() =>
        client.comment.findMany({ where: { parent: { id: properties.id } } }),
    );

    return (
        <ul>
            <For each={comments()} keyed={(row) => row.id}>
                {(row) => (
                    <li>
                        {row()
                            .body.map((span) => ("text" in span ? span.text : ""))
                            .join("")}
                    </li>
                )}
            </For>
        </ul>
    );
}
