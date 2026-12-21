import { IconName } from "@destack/icon/name";
import { Message } from "@destack/locale";
import { DeclarationName, defineKind, PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { Hue } from "@destack/style";

/** A group of settings as declared: its name, heading and icon. */
export const SettingGroupDefinition = schema.object({
    /** The package-local name. */
    name: DeclarationName,
    /** The heading settings views show. */
    title: Message,
    /** The icon beside its heading. */
    icon: IconName,
    /** The hue of the icon's plate, as each pane of a settings list has one. */
    color: Hue,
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

/** A group of a package's settings under one heading. */
export class SettingGroup {
    /** The declaring package. */
    readonly package: PackageVersion;
    /** The name, heading and icon. */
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
