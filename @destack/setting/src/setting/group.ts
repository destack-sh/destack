import { Message } from "@destack/locale";
import type { ObjectType } from "@destack/object";
import { DeclarationName, defineKind, PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";

/** What a group shows beside its settings: objects, fields, or the space's members. */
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
        fields: schema.array(schema.string().min(1)),
    }),
    schema.object({
        /** Who has a role on the space. */
        kind: schema.literal("members"),
    }),
]);
/** What a group shows beside its settings: objects, fields, or the space's members. */
export type SettingGroupContent = schema.Infer<typeof SettingGroupContent>;

/** A page of the settings with groups of the engine. */
export const SettingPage = schema.enum([
    "profile",
    "display",
    "notifications",
    "keyboard",
    "agents",
    "space",
    "roles",
    "tags",
    "groups",
]);
/** A page of the settings with groups of the engine. */
export type SettingPage = schema.Infer<typeof SettingPage>;

/** A group of settings as declared: its name, heading, page and content. */
export const SettingGroupDefinition = schema.object({
    /** The package-local name. */
    name: DeclarationName,
    /** The heading settings views show. */
    title: Message,
    /** The other words a search finds it by. */
    keywords: Message.exactOptional(),
    /** The page it stands on, absent for the page of its app. */
    page: SettingPage.exactOptional(),
    /** What it shows beside its settings, absent for settings alone. */
    content: SettingGroupContent.exactOptional(),
});
/** A group of settings as declared. */
export type SettingGroupDefinition = schema.Infer<typeof SettingGroupDefinition>;

/** A group as authored: settings alone, objects, fields, or the space's members. */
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
        | {
              /** Nothing else, as members are those of the space. */
              readonly of?: never;
              /** Who has a role on the space. */
              readonly members: true;
          }
    );

/** A setting group as manifests describe it. */
export const SettingGroupDescription = SettingGroupDefinition.strip().extend({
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
    /** The name, heading, page and content. */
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
