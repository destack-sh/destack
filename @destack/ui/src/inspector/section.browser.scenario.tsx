import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { comment, defineObject, field, reaction, revision } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import type { ObjectReference } from "@destack/sync";
import {
    For,
    type JSX,
    onSettled,
    Outlet,
    PanelOutlet,
    useClient,
    useLink,
    useQuery,
} from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { FrameContext } from "../frame/context.ts";
import { Page, PageMain } from "../page/index.ts";
import { Shell, ShellContent, ShellEnd } from "../shell/index.ts";
import { InspectorPanel } from "./index.ts";

/** A trip people comment on. */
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
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        attachments: [comment.attach({ by: "write" })],
    },
    (method) => ({ create: method.create({ title: t.context("action")`New trip` }) }),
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

/** The trips' view, with the comments of a trip in its page and in the inspector. */
const trips = defineView({
    name: "trips",
    title: t.context("title")`Trips`,
    objects: [trip, comment, reaction, revision],
    routes: [listRoute, tripRoute],
    panels: [
        {
            name: "inspector",
            title: t.context("title")`Inspector`,
            region: "end",
            component: async () => ({
                default: () => (
                    <InspectorPanel>
                        {(objects) => (
                            <For each={objects()} keyed={false}>
                                {(each) => <Comments id={each().id} />}
                            </For>
                        )}
                    </InspectorPanel>
                ),
            }),
        },
    ],
    component: async () => ({ default: Trips }),
});

/** The trips' routes and panel, loaded. */
await trips.preload();

/** Expect the page and the inspector of a trip. */
const shows = (title: string) => ({ texts: { css: "h2" }, is: [title, title] });

/** Expect how many comments the page and the inspector show, and whether they are whole. */
const lists = (comments: string) => ({
    texts: { css: "[data-slot=comments]" },
    is: [comments, comments],
});

/** Expect no loading sign since the last forgotten one. */
const isCalm = { texts: { css: "[data-slot=seen]" }, is: [""] };

/** Open three trips without a boundary around their comments, while their home does not answer. */
export const inspectorPanelSection = defineScenario({
    of: trips,
    interaction: viewInteraction,
    name: "section",
    parameters: {},
    render: () => <Mounted />,
    when: [
        { call: "trip.create", as: "owner", input: { title: "Lisbon" } },
        { call: "trip.create", as: "owner", input: { title: "Oslo" } },
        { call: "trip.create", as: "owner", input: { title: "Porto" } },

        // open two trips, whose rows and comments the device then has
        { click: { role: "link", name: "Lisbon" }, then: [shows("Lisbon"), lists("0 complete")] },
        { click: { role: "link", name: "Oslo" }, then: [shows("Oslo"), lists("0 complete")] },

        // open a known one and an unknown one at once, neither with a loading sign
        { partition: ["device", "example"] },
        { click: { role: "button", name: "Forget" } },
        { click: { role: "link", name: "Lisbon" }, then: [shows("Lisbon"), isCalm] },
        {
            click: { role: "link", name: "Porto" },
            then: [shows("Porto"), lists("0 pending"), isCalm],
        },
        { click: { role: "link", name: "Oslo" }, then: [shows("Oslo"), isCalm] },

        // complete the unknown one once its home answers
        { click: { role: "link", name: "Porto" }, then: [shows("Porto"), lists("0 pending")] },
        { heal: ["device", "example"], then: [lists("0 complete"), isCalm] },
    ],
});

/** Render the routes and the inspector in one document, as an app mounted in Home. */
function Mounted(): JSX.Element {
    // mark each loading sign drawn from the second click on
    let seen: HTMLElement | undefined;
    const observer = new MutationObserver((records) => {
        for (const node of records.flatMap((record) => [...record.addedNodes])) {
            const isSign =
                node instanceof HTMLElement &&
                (node.matches("[data-slot=loading]") ||
                    node.querySelector("[data-slot=loading]") !== null);
            if (isSign) {
                const mark = document.createElement("i");
                mark.textContent = `${node.parentElement?.closest("[data-slot]")?.getAttribute("data-slot")} `;
                seen?.append(mark);
            }
        }
    });
    onSettled(() => {
        observer.observe(document.body, { childList: true, subtree: true });

        return () => observer.disconnect();
    });

    return (
        <FrameContext value={trips}>
            <button type="button" onClick={() => seen?.replaceChildren()}>
                Forget
            </button>
            <p data-slot="seen" ref={(element) => (seen = element)} />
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

/** Link each trip. */
function Trips(): JSX.Element {
    // follow the trips
    const client = useClient({ trip });
    const link = useLink(trips);
    const rows = useQuery(() => client.trip.findMany());

    return (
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
    );
}

/** Render a trip's page: the links, its title and its comments. */
function TripPage(properties: {
    /** The trip the address names. */
    readonly parameters: { readonly trip: ObjectReference };
}): JSX.Element {
    // follow the trip
    const client = useClient({ trip });
    const id = () => trip.identifier(properties.parameters.trip.id);
    const found = useQuery(() => client.trip.get({ id: id() }));

    return (
        <>
            <Trips />
            <h2>{found().title}</h2>
            <Page>
                <PageMain>
                    <Comments id={id()} />
                </PageMain>
            </Page>
        </>
    );
}

/** Count the comments on a trip. */
function Comments(properties: {
    /** The trip's id. */
    readonly id: string;
}): JSX.Element {
    const client = useClient({ comment });
    const comments = useQuery(() =>
        client.comment.findMany({ where: { parent: { id: properties.id } } }),
    );

    return (
        <p data-slot="comments">
            {comments().length} {comments.status()}
        </p>
    );
}
