import { ModuleMetadata, PackageVersion } from "@destack/package";
import { SettingGroup, SettingGroupDefinition } from "../setting/group.ts";

/** Declare a group of settings, which settings views show its settings under. */
export function defineSettingGroup(
    definition: SettingGroupDefinition,
    module?: ModuleMetadata,
): SettingGroup {
    // stamp the declaring package on the validated fields
    const owner = PackageVersion.parse(
        ModuleMetadata.require(module, "defineSettingGroup").package,
    );

    return new SettingGroup(owner, SettingGroupDefinition.parse(definition));
}
