import { none, through } from "@destack/access";
import type { SelectRecord } from "@destack/db";
import { defineObject, field } from "@destack/object";
import { schema } from "@destack/schema";
import { argument, plural, t } from "@destack/locale";
import { account } from "./account.ts";

/** A public object as the universe lists it: its type, identifier and public fields. */
export const listing = defineObject(
    {
        name: "listing",
        plural: "listings",
        title: t`${plural(argument("count"), { one: "Listing", other: "Listings" })}`,
        scope: "universe",
        fields: {
            /** The account owning the listed object, whose home lists it. */
            account: field.reference(account).relate("account"),
            /** The listed object's type, by its type reference key. */
            objectType: field.string(),
            /** The listed object's identifier. */
            objectId: field.string(),
            /** The listed object's fields its type lists, by name. */
            fields: field.json(schema.record(schema.string(), schema.json())),
        },
        constraints: { object: { kind: "unique", on: ["objectType", "objectId"] } },
        access: {
            // let the owner's home record and withdraw its public objects, and the signed-in role read them
            permissions: {
                read: none(),
                record: through("account", "serve"),
            },
            reserved: ["record"],
        },
    },
    (method) => ({
        /** Record a public object's listing, replacing its fields when it exists. */
        create: method.create("record", {
            fields: ["account", "objectType", "objectId", "fields"],
            onConflict: { key: "id", update: ["fields"] },
            isPredicted: false,
        }),

        /** Replace a listing's fields, as recording it again does. */
        update: method.update("record", { fields: ["fields"] }),

        /** Withdraw an object's listing once it is no longer public. */
        delete: method.delete("record"),
    }),
);
/** A listing as its table stores it. */
export type Listing = SelectRecord<typeof listing.table>;
