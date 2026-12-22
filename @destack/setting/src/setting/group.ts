import { IconName } from "@destack/icon/name";
import { Message } from "@destack/locale";
import type { ObjectType } from "@destack/object";
import { DeclarationName, defineKind, PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { Hue } from "@destack/style";
import { ObjectTypeReference } from "@destack/sync";

/** What a group shows beside its settings: a type's objects, or fields of what it is about. */
export const SettingGroupContent = schema.discriminatedUnion("kind", [
    schema.object({
        /** Objects living in what the group is about, such as an account's agents. */
        kind: schema.literal("objects"),
        /** The type the group is about: a user, a space or an account. */
        of: ObjectTypeReference,
        /** The type of the objects. */
        object: ObjectTypeReference,
    }),
    schema.object({
        /** Fields of what the group is about, such as a user's name. */
        kind: schema.literal("fields"),
        /** The type the group is about: a user, a space or an account. */
        of: ObjectTypeReference,
        /** The fields' names, in order. */
        fields: schema.array(schema.string().min(1)).min(1),
    }),
]);
/** What a group shows beside its settings: a type's objects, or fields of what it is about. */
export type SettingGroupContent = schema.Infer<typeof SettingGroupContent>;

/** A group of settings as declared: its name, heading, icon and content. */
export const SettingGroupDefinition = schema.object({
    /** The package-local name. */
    name: DeclarationName,
    /** The heading settings views show. */
    title: Message,
    /** The icon beside its heading. */
    icon: IconName,
    /** The hue of the icon's plate. */
    color: Hue,
    /** What it shows beside its settings, absent for settings alone. */
    content: SettingGroupContent.exactOptional(),
});
/** A group of settings as declared. */
export type SettingGroupDefinition = schema.Infer<typeof SettingGroupDefinition>;

/** A group as authored: settings alone, objects of a type, or fields of what it is about. */
export type SettingGroupOptions<Of extends ObjectType = ObjectType> = Omit<
    SettingGroupDefinition,
    "content"
> &
    (
        | {
              /** Nothing beside its settings. */
              readonly of?: never;
          }
        | {
              /** The type the group is about: a user, a space or an account. */
              readonly of: Of;
              /** The type of the objects it lists. */
              readonly objects: ObjectType;
          }
        | {
              /** The type the group is about: a user, a space or an account. */
              readonly of: Of;
              /** The names of the fields it shows, in order. */
              readonly fields: readonly (keyof Of["fields"] & string)[];
          }
    );

/** A setting group as manifests describe it. */
export const SettingGroupDescription = SettingGroupDefinition.extend({
    /** The declaring package. */
    package: PackageVersion,
});
/** A setting group as manifests describe it. */
export type SettingGroupDescription = schema.Infer<typeof SettingGroupDescription>;

/** The setting group declaration kind, which setting defines. */
export const SETTING_GROUP_KIND = defineKind({
    name: "setting-group",
    description: SettingGroupDescription,
});

/** A group of a package's settings under one heading. */
export class SettingGroup {
    /** The declaring package. */
    readonly package: PackageVersion;
    /** The name, heading, icon and content. */
    readonly definition: SettingGroupDefinition;

    /** Declare a group of a package's settings. */
    constructor(owner: PackageVersion, definition: SettingGroupDefinition) {
        this.package = owner;
        this.definition = definition;
    }

    /** Read the package-local name. */
    get name(): string {
        return this.definition.name;
    }
}
