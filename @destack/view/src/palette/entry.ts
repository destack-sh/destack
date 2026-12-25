import { DeclarationName, PackageId } from "@destack/package";
import { schema } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";
import { Shortcut } from "@destack/locale";
import { IconName } from "@destack/icon";

/** The packages whose actions a person turns on or off, every other one on. */
export const PaletteSources = schema
    .record(PackageId, schema.boolean())
    .meta({ id: "view.paletteSources", title: "Results" });
/** The packages whose actions a person turns on or off. */
export type PaletteSources = schema.Infer<typeof PaletteSources>;

/** An action as the palette offers it. */
export const ActionEntry = schema.object({
    /** The package declaring it. */
    packageId: PackageId,
    /** The action's name in its package. */
    name: DeclarationName,
    /** The title the palette shows, in the person's language. */
    title: schema.string().min(1),
    /** The icon the palette shows beside the title, null for none. */
    icon: IconName.nullable(),
    /** The group the palette shows the title under, in the person's language. */
    category: schema.string().min(1).nullable(),
    /** The key combinations that run it, one for each of its bound input values. */
    keybindings: schema.array(
        schema.object({
            /** The input values it runs with. */
            input: schema.jsonObject(),
            /** What it does with them, in the person's language. */
            title: schema.string().min(1),
            /** The keys. */
            shortcut: Shortcut,
        }),
    ),
    /** What it creates with a title, null for an action without. */
    creates: schema
        .object({
            /** The object type. */
            type: ObjectTypeReference,
            /** The name of the input titling the object. */
            title: schema.string().min(1),
        })
        .nullable(),
});
/** An action as the palette offers it. */
export type ActionEntry = schema.Infer<typeof ActionEntry>;
