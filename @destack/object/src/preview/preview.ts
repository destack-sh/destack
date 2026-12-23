import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject } from "../object/object.ts";
import { field } from "../field/field.ts";
import { nested } from "../trait/nested.ts";

/** The largest preview image: a 640 by 640 picture at 4 bits a pixel, for a busy one. */
const PREVIEW_BYTES = 256 * 1024;

/** The media types a preview takes: WebP, else JPEG for a browser that cannot write WebP. */
export const PREVIEW_TYPES = ["image/webp", "image/jpeg"] as const;

/** The images a preview takes. */
const PREVIEW_LIMITS = { accept: [...PREVIEW_TYPES], size: PREVIEW_BYTES };

/** An object's picture as its app draws it in each color scheme, such as a canvas's board. */
export const preview = defineObject(
    {
        name: "preview",
        plural: "previews",
        title: t`${plural(argument("count"), { one: "preview", other: "previews" })}`,
        scope: [principal.space],
        fields: {
            /** The picture in the light scheme. */
            light: field.file(PREVIEW_LIMITS),
            /** The picture in the dark scheme. */
            dark: field.file(PREVIEW_LIMITS),
        },
        constraints: {
            one: { kind: "unique", on: ["parent"] },
        },
        access: {
            permissions: {
                read: through("parent", "read"),
                write: through("parent", "write"),
            },
        },
        on: [{ trait: "authored" }],
        traits: [nested({ in: "any", add: "write" })],
    },
    (method) => ({
        /** Store the parent's picture, replacing the one before. */
        create: method.create({
            isUndoable: false,
            onConflict: { key: "one", update: ["light", "dark"] },
        }),
        list: method.list(),
        delete: method.delete(),
    }),
);
