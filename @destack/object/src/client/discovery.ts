import { through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { field } from "../field/field.ts";
import { device } from "../object/device.ts";
import { defineObject } from "../object/object.ts";
import { StoreDescription } from "../replica/replica.ts";

/** A store a command line reads object types from, outermost first. */
export const DiscoveryStore = schema.enum(["device", "machine", "universe", "registry", "space"]);
/** A store a command line reads object types from, outermost first. */
export type DiscoveryStore = schema.Infer<typeof DiscoveryStore>;

/** A store's description as this device last discovered it. */
export const discovery = defineObject(
    {
        name: "discovery",
        plural: "discoveries",
        title: t`${plural(argument("count"), { one: "Discovery", other: "Discoveries" })}`,
        scope: device,
        storage: "local",
        fields: {
            /** The store described. */
            store: field.string(DiscoveryStore).immutable(),
            /** The device, login or space the store is reached through. */
            key: field.string(schema.string().min(1)).immutable(),
            /** The store's description, absent where its home serves none. */
            description: field.json(StoreDescription).optional(),
        },
        constraints: {
            store: { kind: "index", on: ["store", "key"], unique: true },
        },
        access: {
            permissions: { read: through("device", "use"), write: through("device", "use") },
        },
    },
    (method) => ({
        /** Set a store's description, replacing the one discovered before. */
        set: method.create({
            onConflict: { key: "store", update: ["description"] },
            isUndoable: false,
        }),
        /** Change a store's description. */
        update: method.update(),
        /** Forget a store's description. */
        delete: method.delete(),
    }),
);
