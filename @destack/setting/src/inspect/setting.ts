import { type JsonObject, type JsonValue, Edition, SchemaReference } from "@destack/schema";
import { Address, Plan, type Comparator } from "@destack/resource";
import { unreachablePlan } from "@destack/resource/error";
import { PackageRole } from "@destack/package";
import { SettingDescription } from "../setting/setting.ts";
import type { Setting } from "../setting/setting.ts";
import type { SettingGroup, SettingGroupDescription } from "../setting/group.ts";

/** Plan a setting's value change between two releases. */
export const compareSetting: Comparator = (before, after) => {
    // read both releases' settings and the releases declaring them
    const earlier = SettingDescription.parse(before.description);
    const later = SettingDescription.parse(after.description);
    const release = after.symbol.package.version;

    // refuse a conversion to an edition the earlier release has that the later one changes
    const target = Address.join("setting", later.name);
    const changed = Edition.changed(earlier.convert ?? {}, later.convert ?? {});
    if (changed.length > 0) {
        const from = before.symbol.package.version;
        const detail = `changes the conversion to edition ${changed.join(", ")} that release ${from} has: add a new edition`;
        throw unreachablePlan([{ target, detail }]);
    }

    return Plan.of({
        target,
        before: valuesOf(earlier),
        after: valuesOf(later),
        release,
        compatibility: "backward",
        isConverted: Edition.of(later.convert ?? {}) > Edition.of(earlier.convert ?? {}),
    });
};

/** Read the schema of the stored values a setting reads, a merged one's without its key names. */
function valuesOf({ merge, schema: described }: SettingDescription): JsonObject {
    // take a value resolved as a whole as its schema has it
    if (merge !== "key") {
        return described;
    }

    // leave out the names of the keys
    const { propertyNames: _, ...record } = SchemaReference.resolve(described, {});

    return { ...record, $defs: described["$defs"] ?? {} };
}

/** List a setting's term: its name, with its scope. */
export function settingVocabulary(setting: Setting): Record<string, JsonValue> {
    return { [setting.name]: { scope: setting.definition.scope } };
}

/** Describe a setting group by its definition and package, refusing a page for an app's group. */
export function describeSettingGroup(
    group: SettingGroup,
    role: PackageRole,
): SettingGroupDescription {
    // leave the engine's pages to the engine
    const { name, page } = group.definition;
    if (page !== undefined && PackageRole.isInstallable(role)) {
        throw new TypeError(
            `setting group '${name}' is invalid: a group of an app stands on the app's page, not on '${page}'`,
        );
    }

    return { ...group.definition, package: group.package };
}
