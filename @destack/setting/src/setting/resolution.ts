import { DeclarationReference } from "@destack/package/declare";
import { DeclarationName, PackageVersion, PackageId } from "@destack/package";
import { canonicalize, Edition, schema } from "@destack/schema";
import type { SettingValue } from "../object/setting.ts";
import type { DeviceSettingValue } from "../object/device-setting.ts";
import { SettingPlacement, SettingSelection } from "./placement.ts";

/** A placed value's identity: the row and the revision a resolution read. */
const PlacedValue = SettingPlacement.extend({
    /** The value's identifier. */
    id: schema.identifier("setting"),
    /** The value's revision. */
    revision: schema.number().int().min(1),
});

/** A placed value. */
const ValueSource = PlacedValue.extend({
    /** A placed value. */
    kind: schema.literal("value"),
});

/** A value the device stores. */
const DeviceSource = schema.object({
    /** A device's value. */
    kind: schema.literal("device"),
    /** The value's identifier in the device's database. */
    id: schema.identifier("device-setting"),
    /** The value's revision. */
    revision: schema.number().int().min(1),
});

/** A device's value as a resolution reads it, which the device sends as only it keeps it. */
export const DeviceValue = schema.object({
    /** The value's identifier in the device's database. */
    id: schema.identifier("device-setting"),
    /** The value's revision. */
    revision: schema.number().int().min(1),
    /** The package declaring the setting. */
    packageId: PackageId,
    /** The setting's name in its declaring package. */
    name: DeclarationName,
    /** The value. */
    value: schema.json(),
    /** The edition of the setting the value was written against. */
    edition: Edition,
});
/** A device's value as a resolution reads it, which the device sends as only it keeps it. */
export type DeviceValue = schema.Infer<typeof DeviceValue>;

/** The declaration default, a placed or device value, or a value the declaration now rejects. */
/** Where a setting's value applies: its default, everywhere, the space, an app or the device. */
export type SettingTargetKind = "default" | "everywhere" | "space" | "app" | "device";

/** The source of a candidate. */
export const SettingSource = Object.assign(
    schema.discriminatedUnion("kind", [
        schema.object({
            /** The declaration default. */
            kind: schema.literal("default"),
            /** The release declaring the default. */
            package: PackageVersion,
        }),
        ValueSource,
        DeviceSource,
        schema.object({
            /** A value the current declaration rejects, skipped by the resolution. */
            kind: schema.literal("invalid"),
            /** The skipped value. */
            source: schema.discriminatedUnion("kind", [ValueSource, DeviceSource]),
        }),
    ]),
    {
        /** Read where a source's value applies, seen from a scope. */
        target(source: SettingSource, scope: string): SettingTargetKind {
            // the default or an enclosing scope's recommendation
            if (source.kind === "default" || (source.kind === "value" && source.scope !== scope)) {
                return "default";
            }
            // the device
            else if (source.kind === "device") {
                return "device";
            }
            // a skipped value, which never decides
            else if (source.kind === "invalid") {
                throw new TypeError("a resolved setting is invalid: its deciding value is skipped");
            }
            // an app's value
            else if (source.package !== undefined || source.installation !== undefined) {
                return "app";
            }
            // the space's value
            else if (source.space !== undefined) {
                return "space";
            }

            return "everywhere";
        },
    },
);
/** The source of a candidate. */
export type SettingSource = schema.Infer<typeof SettingSource>;

/** An effective value with the sources deciding it. */
export const SettingResolution = Object.assign(
    schema.object({
        /** The setting. */
        setting: DeclarationReference,
        /** The selection the value is resolved for. */
        selection: SettingSelection,
        /** The effective value. */
        value: schema.json(),
        /** The agreeing requirements or winning sources, then the skipped invalid values. */
        sources: schema.array(SettingSource).min(1),
        /** The other applicable sources in ascending precedence. */
        overridden: schema.array(SettingSource),
        /** Whether a requirement fixes the value, or some key of a merged value. */
        enforcement: schema.enum(["ordinary", "required"]),
        /** How each record key resolved, absent for a setting merging whole values. */
        keys: schema
            .record(
                schema.string(),
                schema.object({
                    /** The source deciding the key. */
                    source: SettingSource,
                    /** The other sources setting the key, in ascending precedence. */
                    overridden: schema.array(SettingSource),
                    /** Whether a requirement fixes the key. */
                    enforcement: schema.enum(["ordinary", "required"]),
                }),
            )
            .exactOptional(),
    }),
    {
        /** Read the value a resolution shows at an exact placement or on the device. */
        observed(
            resolution: SettingResolution<unknown>,
            at: SettingPlacement | "device",
        ): Pick<SettingValue | DeviceSettingValue, "id" | "revision"> | null {
            // list every placed and device source, invalid ones included, and find the one at the placement
            const selected = at === "device" ? at : canonicalize(SettingPlacement.of(at));
            const placed = [...resolution.sources, ...resolution.overridden].flatMap((source) =>
                source.kind === "invalid"
                    ? [source.source]
                    : source.kind === "default"
                      ? []
                      : [source],
            );
            const found = placed.find((source) =>
                source.kind === "device"
                    ? selected === "device"
                    : canonicalize(SettingPlacement.of(source)) === selected,
            );

            return found === undefined ? null : { id: found.id, revision: found.revision };
        },
    },
);
/** An effective value with the sources deciding it. */
export type SettingResolution<Value = schema.Infer<ReturnType<typeof schema.json>>> = Omit<
    schema.Infer<typeof SettingResolution>,
    "value"
> & {
    /** The effective value. */
    value: Value;
};
