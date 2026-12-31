import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import {
    defineObject,
    field,
    file,
    ImageCrop,
    ObjectRow,
    presentable,
    revision,
    tracked,
} from "@destack/object";
import { defineScenario } from "@destack/scenario";
import { present } from "@destack/schema";
import { createSignal, For, type JSX, Show, useClient, useQuery } from "@destack/view";
import { defineView } from "@destack/view/declare";
import { viewInteraction } from "@destack/view/scenario";
import { Dropzone } from "../dropzone/index.ts";
import { ObjectUploads } from "../object-upload/index.ts";
import { ObjectPicture } from "./object-picture.tsx";

/** A small square image, as a person drags one from the desktop. */
const SQUARE =
    "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAOklEQVR42u3OQQ0AAAgEoAtmMBObwxbOBxsByHS9EiEhISEhISEhISEhISEhISEhISEhISEhISGhOwuBTmrTsUFXjQAAAABJRU5ErkJggg==";

/** An image of four colors, red and green over blue and yellow, 64 by 32 pixels. */
const FLAG =
    "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAIAAAAt/+nTAAAAR0lEQVR42u3PMQ0AIBAEMISdCGbUIYeZGRFIwAPJb01qoO0kpTJ7qSYgICAgICAgICAg8B3I2KXuSikBAQEBAQEBAQEBgW8PV0+4pqKUujQAAAAASUVORK5CYII=";

/** The looks of the flag: the crop, and whether it is mirrored. */
const LOOKS = [
    { crop: ImageCrop.whole, isMirrored: false },
    { crop: ImageCrop.whole, isMirrored: true },
    { crop: { x: 0.5, y: 0, width: 0.5, height: 1 }, isMirrored: false },
    { crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }, isMirrored: true },
];

/** A poster of a space, with the files it prints. */
const poster = defineObject(
    {
        name: "poster",
        plural: "posters",
        icon: "image",
        title: t`${plural(argument("count"), { one: "poster", other: "posters" })}`,
        scope: [principal.space],
        fields: { title: field.string().labeled(t.context("label")`title`) },
        attachments: [file.attach({ by: "write" })],
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [presentable(), tracked({ by: "read" })],
    },
    (method) => ({ create: method.create() }),
);

/** The posters of a space. */
const gallery = defineView({
    name: "gallery",
    title: t.context("title")`Gallery`,
    objects: [file, poster, revision],
    component: async () => ({ default: () => null }),
});

/** Picture a poster by the first image among its files. */
export const objectPictureFile = defineScenario({
    of: gallery,
    interaction: viewInteraction,
    name: "pictureFile",
    parameters: {},
    render: () => <Posters />,
    when: [
        { call: "poster.create", as: "owner", input: { title: "Opening night" } },
        {
            drop: { css: "[data-slot=dropzone]" },
            files: [{ name: "plan.txt", type: "text/plain", base64: "U2hpcCBpdA==" }],
        },
        { wait: 500 },
        {
            click: { role: "button", name: "Show" },
            then: [{ count: { text: "Without a picture" }, is: 1 }],
        },
        { click: { role: "button", name: "Show" } },
        {
            drop: { css: "[data-slot=dropzone]" },
            files: [{ name: "square.png", type: "image/png", base64: SQUARE }],
        },
        { wait: 500 },
        {
            click: { role: "button", name: "Show" },
            then: [
                { count: { css: "img[data-slot=object-picture]" }, is: 1 },
                { count: { text: "Without a picture" }, is: 0 },
            ],
        },
    ],
});

/** Show parts of an image, as it is and mirrored, without stretching it. */
export const objectPictureCrop = defineScenario({
    of: gallery,
    interaction: viewInteraction,
    name: "crop",
    parameters: {},
    render: () => <Crops />,
    when: [
        { call: "poster.create", as: "owner", input: { title: "Regatta" } },
        {
            drop: { css: "[data-slot=dropzone]" },
            files: [{ name: "flag.png", type: "image/png", base64: FLAG }],
        },
        { wait: 500, then: [{ count: { css: "img[data-slot=object-picture]" }, is: 4 }] },
    ],
});

/** Render a zone that adds files to the poster, with its picture on a press. */
function Posters(): JSX.Element {
    // read the poster
    const [isShown, setShown] = createSignal(false);
    const client = useClient({ poster, file });
    const posters = useQuery(() => client.poster.findMany({}));

    return (
        <Show when={posters()[0]}>
            {(row) => {
                const uploads = new ObjectUploads(
                    () => poster.reference(row().scope, row().id),
                    client,
                );

                return (
                    <Dropzone onFiles={(dropped) => uploads.send(dropped)}>
                        <button type="button" onClick={() => setShown((shown) => !shown)}>
                            Show
                        </button>
                        <Show when={isShown()}>
                            <div style={{ width: "240px", height: "160px" }}>
                                <ObjectPicture object={poster} row={row()}>
                                    Without a picture
                                </ObjectPicture>
                            </div>
                        </Show>
                    </Dropzone>
                );
            }}
        </Show>
    );
}

/** Render a zone that adds a file to the poster, with each look of it. */
function Crops(): JSX.Element {
    // read the poster and its files
    const client = useClient({ poster, file });
    const posters = useQuery(() => client.poster.findMany({}));
    const files = useQuery(() => client.file.findMany({}));

    // add files to the poster
    const uploads = new ObjectUploads(() => {
        const row = present(posters()[0], "the poster");

        return poster.reference(row.scope, row.id);
    }, client);

    return (
        <Dropzone onFiles={(dropped) => uploads.send(dropped)}>
            <p>Regatta</p>
            <For each={files()}>
                {(row) => (
                    <For each={LOOKS}>
                        {(look) => (
                            <div style={{ width: "240px", height: "120px", margin: "8px" }}>
                                <ObjectPicture object={file} row={ObjectRow.of(row)} {...look} />
                            </div>
                        )}
                    </For>
                )}
            </For>
        </Dropzone>
    );
}
