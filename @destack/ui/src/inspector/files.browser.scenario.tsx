import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, file, presentable, revision, tracked } from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { type JSX, Show, useClient, useQuery } from "@destack/view";
import { defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { ActionMenu } from "../action/index.ts";
import { InspectorProperties } from "./inspector.tsx";

/** A trip with the files a person collects for it. */
const trip = defineObject(
    {
        name: "trip",
        plural: "trips",
        title: t`${plural(argument("count"), { one: "trip", other: "trips" })}`,
        scope: [principal.space],
        fields: {
            /** The title. */
            title: field.string().labeled(t.context("label")`title`),
        },
        attachments: [file.attach({ by: "write" })],
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [presentable(), tracked({ by: "read" })],
    },
    (method) => ({ create: method.create() }),
);

/** A view of trips. */
const trips = defineView({
    name: "trips",
    title: t.context("title")`Trips`,
    objects: [file, trip, revision],
    component: () => import("../test/root.tsx"),
});

/** The file's row. */
const ROW = { css: "[data-slot=file-item]" } as const;

/** The title in the file's row. */
const TITLE = { css: "[data-slot=file-item-title]" } as const;

/** The name being written in it. */
const NAME = { role: "textbox", name: "Name" } as const;

/** Rename a file in its row by F2 and the menu. */
export const inspectorRenameFile = defineScenario({
    of: trips,
    interaction: viewInteraction,
    name: "renameFile",
    parameters: {},
    render: () => <FirstTrip />,
    when: [
        { call: "trip.create", as: "owner", input: { title: "Offsite" } },
        {
            drop: { css: "[data-slot=dropzone]" },
            files: [{ name: "plan.txt", type: "text/plain", base64: "U2hpcCBpdA==" }],
        },
        { wait: 500, then: [{ text: TITLE, is: "plan.txt" }] },

        // write it by F2
        { focus: { css: "[data-slot=file-item] button" } },
        { press: "F2", then: [{ focused: {}, is: "Name" }] },
        { fill: NAME, value: "Train times" },
        {
            press: "Enter",
            then: [
                { count: NAME, is: 0 },
                { text: TITLE, is: "Train times" },
                { count: { css: "[data-slot=file-item]:focus" }, is: 1 },
            ],
        },

        // leave it by Escape
        { press: "F2", then: [{ focused: {}, is: "Name" }] },
        { fill: NAME, value: "Bus times" },
        {
            press: "Escape",
            then: [
                { count: NAME, is: 0 },
                { text: TITLE, is: "Train times" },
                { count: { css: "[data-slot=file-item]:focus" }, is: 1 },
            ],
        },

        // write it from the menu
        { click: ROW, button: "secondary" },
        { click: { role: "menuitem", name: "Rename" }, then: [{ focused: {}, is: "Name" }] },
    ],
});

/** Render the first trip's properties, beside the page's menu. */
function FirstTrip(): JSX.Element {
    const client = useClient({ trip });
    const rows = useQuery(() => client.trip.findMany({}));

    return (
        <Show when={rows()[0]}>
            {(row) => (
                <>
                    <InspectorProperties objects={[trip.reference(row().scope, row().id)]} />
                    <ActionMenu />
                </>
            )}
        </Show>
    );
}
