import type { ObjectType } from "@destack/object";
import { ModuleMetadata, PackageVersion } from "@destack/package";
import {
    type SettingGroupContent,
    SettingGroup,
    SettingGroupDefinition,
    type SettingGroupOptions,
} from "../setting/group.ts";

/** Declare a group settings views show, of settings, a type's objects or its fields. */
export function defineSettingGroup<const Of extends ObjectType>(
    options: SettingGroupOptions<Of>,
    module?: ModuleMetadata,
): SettingGroup {
    // stamp the declaring package on the validated fields
    const owner = PackageVersion.parse(
        ModuleMetadata.require(module, "defineSettingGroup").package,
    );
    const { name, title, keywords, page } = options;
    const content = contentOf(options);

    return new SettingGroup(
        owner,
        SettingGroupDefinition.parse({
            name,
            title,
            ...(keywords === undefined ? {} : { keywords }),
            ...(page === undefined ? {} : { page }),
            ...(content === undefined ? {} : { content }),
        }),
    );
}

/** Describe what a group shows beside its settings, by its types' references. */
function contentOf(options: SettingGroupOptions): SettingGroupContent | undefined {
    // show settings alone
    if (options.of === undefined) {
        return undefined;
    }
    // list a type's objects
    else if ("objects" in options) {
        const { of, objects } = options;

        return { kind: "objects", of: of.typeReference, object: objects.typeReference };
    }
    // show fields a person sets
    else {
        const { of, fields } = options;
        for (const field of fields) {
            of.setter(field);
        }

        return { kind: "fields", of: of.typeReference, fields: [...fields] };
    }
}
