import { through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { device } from "../object/device.ts";

/** The longest entry key: a UUID, as browsers key their entries, with room to spare. */
const ENTRY_LENGTH = 200;

/** The most objects one selection takes: a large canvas whole, about 1 MB of references. */
const SELECTION_LENGTH = 10_000;

/** The objects a person selects in a history entry of this device, which its tab's panels read. */
export const selection = defineObject(
    {
        name: "selection",
        plural: "selections",
        title: t`${plural(argument("count"), { one: "Selection", other: "Selections" })}`,
        scope: device,
        storage: "local",
        fields: {
            /** The history entry, by its key, as the Navigation API keys it. */
            entry: field.string(schema.string().min(1).max(ENTRY_LENGTH)).immutable(),
            /** The objects selected in it, in the order the person selected them. */
            items: field.json(schema.array(ObjectReference).max(SELECTION_LENGTH)),
        },
        constraints: {
            entry: { kind: "index", on: ["scope", "entry"], unique: true },
        },
        access: {
            permissions: {
                read: through("device", "use"),
                create: through("device", "use"),
                write: through("device", "use"),
                delete: through("device", "use"),
            },
        },
    },
    (method) => ({
        /** Select objects in an entry, replacing what it selected before. */
        set: method.create({
            onConflict: { key: "entry", update: ["items"] },
            isUndoable: false,
        }),
        /** Forget an entry's selection. */
        delete: method.delete({ isUndoable: false }),
    }),
);
