import { Message } from "@destack/locale";
import { DeclarationName, defineKind, PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";

/** A group of settings as declared: its name, heading and what its settings control. */
export const SettingGroupDefinition = schema.object({
    /** The package-local name. */
    name: DeclarationName,
    /** The heading settings views show. */
    title: Message,
    /** What the group's settings control together. */
    description: Message,
});
/** A group of settings as declared. */
export type SettingGroupDefinition = schema.Infer<typeof SettingGroupDefinition>;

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

/** A group of a package's settings: those whose names start with its name and a dot. */
export class SettingGroup {
    /** The declaring package. */
    readonly package: PackageVersion;
    /** The name, heading and description. */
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

    /** Report whether a setting or group falls inside the group, as `editor.mode` does. */
    contains(name: string): boolean {
        return name.startsWith(`${this.definition.name}.`);
    }
}
