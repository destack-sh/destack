import { t } from "@destack/locale";
import { Condition } from "@destack/db";
import { field, LayoutArrangement, type ObjectType } from "@destack/object";
import { schema } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import { defineWidget } from "@destack/view/declare";

/** The stored form of which objects a listing widget shows, and how. */
const ListingSourceSchema = schema
    .object({
        /** The type of the objects. */
        object: ObjectTypeReference,
        /** The name of the layout, absent for the first of the type. */
        layout: schema.string().min(1).exactOptional(),
        /** How the widget arranges the layout, absent for the layout's own. */
        arrangement: LayoutArrangement.exactOptional(),
        /** The condition the objects also meet, absent for all of the layout. */
        where: Condition.schema.exactOptional(),
    })
    .meta({ id: "ui.listing-source", title: "Listing source" });
/** Which objects a listing widget shows, and how. */
export type ListingSource = schema.Infer<typeof ListingSourceSchema>;
/** The values and verbs of a listing source. */
export const ListingSource = Object.assign(ListingSourceSchema, {
    /** Find the type of a source, the first before a person chooses. */
    type: (
        source: ListingSource | undefined,
        types: readonly ObjectType[],
    ): ObjectType | undefined =>
        source === undefined
            ? types[0]
            : types.find(({ typeReference }) =>
                  ObjectTypeReference.isSame(typeReference, source.object),
              ),
});

/** The objects of a type, as one of its layouts shows them. */
export const LISTING = {
    name: "listing",
    title: t.context("title")`List`,
    sizes: {
        smallest: { columns: 2, rows: 3 },
        default: { columns: 6, rows: 7 },
        largest: { columns: 12, rows: 24 },
    },
    ground: "card",
    properties: {
        title: field
            .boolean()
            .default(true)
            .labeled(t.context("label")`title`, "heading"),
        source: field.json(ListingSource).optional().hidden(),
    },
} as const;

/** The objects of a type in an app. */
export const listing = defineWidget({
    ...LISTING,
    settings: () => import("./setting.tsx"),
    gallery: () => import("./gallery.tsx"),
    component: () => import("./content.tsx"),
});
