import { through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { device } from "../object/device.ts";

/** The longest tab key, a shell's tab identifier with room to spare. */
const TAB_LENGTH = 200;

/** The most objects one selection takes: a large canvas whole, about 1 MB of references. */
const SELECTION_LENGTH = 10_000;

/** The objects a person selects in a tab of this device, which the tab's panels read. */
export const selection = defineObject(
    {
        name: "selection",
        plural: "selections",
        title: t`${plural(argument("count"), { one: "Selection", other: "Selections" })}`,
        scope: device,
        storage: "local",
        fields: {
            /** The tab, as its shell keys it. */
            tab: field.string(schema.string().min(1).max(TAB_LENGTH)).immutable(),
            /** The object the tab shows. */
            object: field.json(ObjectReference),
            /** The objects selected in it, in the order the person selected them. */
            items: field.json(schema.array(ObjectReference).max(SELECTION_LENGTH)),
        },
        constraints: {
            tab: { kind: "index", on: ["scope", "tab"], unique: true },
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
        /** Select objects in a tab, replacing what it selected before. */
        set: method.create({
            onConflict: { key: "tab", update: ["object", "items"] },
            isUndoable: false,
        }),
        /** Forget a tab's selection. */
        delete: method.delete({ isUndoable: false }),
    }),
);
