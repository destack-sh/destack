import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import {
    authored,
    cover,
    defineObject,
    field,
    presentable,
    revision,
    tracked,
} from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { type JSX, Show, useClient, useObject, useQuery } from "@destack/view";
import { defineCover, defineView, type ViewCoverProperties } from "@destack/view/declare";
import { COVER_PAUSE } from "@destack/view/media";
import { viewInteraction } from "@destack/view/scenario";
import { ObjectEmbed } from "../object-embed/index.ts";
import { ObjectCover } from "./object-cover.tsx";

/** A poster of a space. */
const poster = defineObject(
    {
        name: "poster",
        plural: "posters",
        icon: "image",
        title: t`${plural(argument("count"), { one: "poster", other: "posters" })}`,
        scope: [principal.space],
        fields: { title: field.string().labeled(t.context("label")`title`) },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [authored({ by: "write" }), presentable(), tracked({ by: "read" })],
    },
    (method) => ({ create: method.create(), update: method.update() }),
);

/** The stored cover of a poster. */
const STORED = { css: "img[data-slot=object-picture]" };

/** The posters of a space, which draw their covers. */
const gallery = defineView({
    name: "gallery",
    title: t.context("title")`Gallery`,
    objects: [cover, poster, revision],
    covers: [defineCover(poster, async () => ({ default: PosterCover }))],
    component: async () => ({ default: () => null }),
});

/** Store the cover of a change once the device is back, after its line dropped. */
export const coverStoreOnline = defineScenario({
    of: gallery,
    interaction: viewInteraction,
    name: "storeOnline",
    parameters: {},
    render: () => <Posters />,
    when: [
        { call: "poster.create", as: "owner", input: { title: "Incidents" }, bind: "poster" },
        { wait: COVER_PAUSE },
        { wait: 1000, then: [{ count: STORED, is: 1 }] },
        { call: "poster.update", as: "owner", input: { id: "$poster", title: "Outages" } },
        { isolate: "device" },
        { wait: COVER_PAUSE },
        { wait: 1000, then: [{ count: STORED, is: 0 }] },
        { rejoin: "device" },
        { wait: COVER_PAUSE },
        { wait: 1000, then: [{ count: STORED, is: 1 }] },
    ],
});

/** Store the cover of a poster again once it changes. */
export const coverStoreChange = defineScenario({
    of: gallery,
    interaction: viewInteraction,
    name: "storeChange",
    parameters: {},
    render: () => <Posters />,
    when: [
        { call: "poster.create", as: "owner", input: { title: "Incidents" }, bind: "poster" },
        { wait: COVER_PAUSE },
        { wait: 1000, then: [{ count: STORED, is: 1 }] },
        {
            call: "poster.update",
            as: "owner",
            input: { id: "$poster", title: "Outages" },
            then: [{ count: STORED, is: 0 }],
        },
        { wait: COVER_PAUSE },
        { wait: 1000, then: [{ count: STORED, is: 1 }] },
    ],
});

/** Store nothing of a cover while a part of it fails, then the cover without the failure. */
export const coverStoreWhole = defineScenario({
    of: gallery,
    interaction: viewInteraction,
    name: "storeWhole",
    parameters: {},
    render: () => <Posters />,
    when: [
        { call: "poster.create", as: "owner", input: { title: "Broken" }, bind: "poster" },
        { wait: COVER_PAUSE },
        { wait: 1000, then: [{ count: STORED, is: 0 }] },
        { call: "poster.update", as: "owner", input: { id: "$poster", title: "Whole" } },
        { wait: COVER_PAUSE },
        { wait: 1000, then: [{ count: STORED, is: 1 }] },
    ],
});

/** Render the cover of the first poster. */
function Posters(): JSX.Element {
    const client = useClient({ poster });
    const posters = useQuery(() => client.poster.findMany({}));

    return (
        <Show when={posters()[0]}>
            {(row) => (
                <div style={{ width: "240px", height: "160px" }}>
                    <ObjectCover object={{ type: poster, row: row() }} />
                </div>
            )}
        </Show>
    );
}

/** Draw a poster's title with the poster embedded below, or a failure for one titled Broken. */
function PosterCover(properties: ViewCoverProperties): JSX.Element {
    const found = useObject(() => properties.reference);
    const title = () => {
        const value = found()?.row["title"];

        return typeof value === "string" ? value : undefined;
    };

    return (
        <div>
            <p>{title()}</p>
            <Show
                when={title() === "Broken"}
                fallback={<ObjectEmbed reference={properties.reference} />}
            >
                <span role="alert">Broken</span>
            </Show>
        </div>
    );
}
