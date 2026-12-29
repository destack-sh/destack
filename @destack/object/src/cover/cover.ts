import { principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject } from "../object/object.ts";
import { field } from "../field/field.ts";
import { nested } from "../trait/nested.ts";

/** The largest image of a cover: 960 by 640 pixels at 4 bits each, 300 KiB for a busy one. */
const COVER_BYTES = 320 * 1024;

/** The media types a cover takes: WebP, else JPEG for a browser that cannot write WebP. */
export const COVER_TYPES = ["image/webp", "image/jpeg"] as const;

/** The images a cover takes. */
const COVER_LIMITS = { accept: [...COVER_TYPES], size: COVER_BYTES };

/** An object's picture as its app draws it in each color scheme, such as a canvas's board. */
export const cover = defineObject(
    {
        name: "cover",
        plural: "covers",
        title: t`${plural(argument("count"), { one: "cover", other: "covers" })}`,
        scope: [principal.space],
        fields: {
            /** The picture in the light scheme. */
            light: field.file(COVER_LIMITS),
            /** The picture in the dark scheme. */
            dark: field.file(COVER_LIMITS),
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
