import type { ScopeChain } from "@destack/access/authorizer";
import { SettingError } from "../error/index.ts";
import { DeclarationReference } from "@destack/package/declare";
import { LogPosition, type SelectRecord } from "@destack/db";
import type { DatabaseConnection, Snapshot } from "@destack/db/database";
import { deviceSetting, type DeviceSettingValue } from "./device-setting.ts";
import { Scope } from "@destack/sync";
import { Setting, SettingMetadata, SettingScope } from "../setting/setting.ts";
import { SettingSelection } from "../setting/placement.ts";
import { DeviceValue, SettingResolution } from "../setting/resolution.ts";
import { defineObject, field, declarable, propagated } from "@destack/object";
import { Subscription, Observable, type ObjectReplica, ObjectQuery } from "@destack/object/client";
import { canonicalize, Duration, type Identifier, present, schema, Version } from "@destack/schema";
import { DeclarationName, type PackageVersion, PackageId } from "@destack/package";
import { SETTING_MODES } from "../setting/mode.ts";
import { argument, plural, t } from "@destack/locale";

/** A setting value placed in a scope. */
export const setting = defineObject(
    {
        name: "setting",
        plural: "settings",
        title: t`${plural(argument("count"), { one: "Setting", other: "Settings" })}`,
        fields: {
            /** The package declaring the setting. */
            packageId: field.string(PackageId).immutable(),
            /** The setting's name in its declaring package. */
            name: field.string(DeclarationName).immutable(),

            /** The consuming package the value applies to. */
            package: field.string(PackageId).optional().immutable(),
            /** The space the value applies in. */
            space: field.string(schema.identifier("space")).optional().immutable(),
            /** The installation the value applies to. */
            installation: field.string(schema.identifier("installation")).optional().immutable(),

            /** How the value applies. */
            mode: field.enum(SETTING_MODES),
            /** The value. */
            value: field.json(schema.json()),
            /** The release of the setting's package the value was written against. */
            release: field.string(Version),
            /** The edition of the setting the value was written against. */
            edition: field.integer(),
        },
        constraints: {
            placement: {
                kind: "index",
                on: ["packageId", "name", "scope", "package", "space", "installation"],
                unique: true,
                nullsNotDistinct: true,
            },
            scope: { kind: "index", on: ["scope", "id"] },
            override: {
                kind: "check",
                condition: {
                    AND: [
                        { OR: [{ installation: { isNull: true } }, { space: { isNull: true } }] },
                        {
                            OR: [
                                { mode: "set" },
                                { package: { isNull: true }, space: { isNull: true } },
                            ],
                        },
                    ],
                },
            },
        },
        access: {
            permissions: ["read", "write"],
        },
        traits: [propagated({}), declarable(["release", "edition"])],
    },
    (method) => ({
        /** Place a setting's first value at its place, as a stack declares one. */
        create: method.create("write", { isUndoable: false }),
        /** Set a setting's value at its place, replacing the value placed there before. */
        set: method.create("write", {
            onConflict: { key: "placement", update: ["mode", "value", "release", "edition"] },
            isUndoable: false,
        }),
        /** Resolve a setting's value for a selection with its sources, as git config shows them. */
        resolve: method.query({
            title: t.context("action")`Resolve`,
            permission: "read",
            target: "scope",
            input: schema.object({
                /** The package declaring the setting. */
                packageId: PackageId,
                /** The setting's name in its declaring package. */
                name: DeclarationName,
                /** The scope and overrides to resolve the value for. */
                selection: SettingSelection,
                /** The calling device's values of the setting, which only the device keeps. */
                device: schema.array(DeviceValue),
            }),
            output: SettingResolution,
        }),
    }),
);

/** A setting value as its row stores it. */
export type SettingValue = SelectRecord<typeof setting.table>;

/** The values a scope's chain places for some settings, nearest first, and a device's values. */
export interface SettingChain {
    /** The scope and the scopes above it, nearest first. */
    readonly chain: string[];
    /** The values the chain places. */
    readonly values: SettingValue[];
    /** The device's values, none without a device. */
    readonly device: DeviceSettingValue[];
}

/** Reads of the setting values placed in a database. */
export const SettingValue = {
    /** Read the retention a package's setting of days gives a scope. */
    retention(
        database: DatabaseConnection,
    ): (described: object, owner: PackageVersion, scope: string) => Promise<number> {
        return async (described, owner, scope) => {
            // rebuild the setting from the definition its kind's description stores, refusing anything but days
            const definition = schema.record(schema.string(), schema.unknown()).parse(described);
            const {
                schema: value,
                default: declaredDefault,
                scope: kind,
                overrides,
                ...metadata
            } = definition;
            if (!(value instanceof schema.Schema)) {
                throw new TypeError(
                    `setting '${String(metadata["name"])}' of '${owner.name}' has no value schema`,
                );
            }

            // require a default, which a scope without a placed value resolves to
            if (declaredDefault === undefined) {
                throw SettingError.of(
                    "DEFAULT_BLOCKED",
                    `cannot apply retention setting '${String(metadata["name"])}' of '${owner.name}': missing default`,
                );
            }
            const defaultDays = schema.number().int().positive().parse(declaredDefault);
            const declared = new Setting(owner, {
                ...SettingMetadata.parse(metadata),
                ...SettingScope.parse({ scope: kind, overrides }),
                schema: value,
                default: defaultDays,
            });

            // resolve it in a scope of its scope type, and give its default where none can be placed, such as a machine
            const isApplied = schema.identifier(declared.definition.scope).safeParse(scope).success;
            const days = isApplied
                ? await SettingValue.resolve(database.snapshot(), declared, { scope })
                : defaultDays;

            return Duration.milliseconds({ days: schema.number().int().positive().parse(days) });
        };
    },

    /** Resolve a setting for a selection from the values placed along its scope's chain. */
    async resolve<Value extends schema.Schema>(
        reader: Pick<Snapshot, "read">,
        declared: Setting<Value>,
        selection: SettingSelection & { readonly scope: string },
        scopes?: ScopeChain,
    ): Promise<schema.Infer<Value>> {
        // read the values the scope and the scopes above it set
        const chain = await SettingValue.chain(reader, selection.scope, scopes);
        const values = await reader.read(setting.table).findMany({
            where: {
                AND: [declared.condition(selection), { scope: { in: chain } }],
            },
        });

        return declared.resolve(selection, values, chain).value;
    },

    /** List the settings without a default that no value along a selection's chain sets. */
    async missing(
        reader: Pick<Snapshot, "read">,
        settings: readonly Setting[],
        selection: SettingSelection & { readonly scope: string },
        scopes?: ScopeChain,
    ): Promise<Setting[]> {
        const { chain, values } = await SettingValue.list(
            reader,
            settings.map((declared) => declared.reference),
            selection.scope,
            scopes,
        );

        return settings.filter((declared) => declared.isUnset(selection, values, chain));
    },

    /**
     * Read a scope and the scopes above it, nearest first, refusing a scope this store lacks.
     *
     * The access chain declares person and device scopes; without it, only stored scopes resolve.
     */
    async chain(
        reader: Pick<Snapshot, "read">,
        scope: string,
        scopes?: ScopeChain,
    ): Promise<string[]> {
        // read the chain through the access chain when given, else from the stored rows alone
        const chained =
            scopes === undefined
                ? (await Scope.chains(reader, [scope])).get(scope)
                : (await scopes.each(reader, [scope])).get(scope);
        if (chained === undefined) {
            throw SettingError.of("SCOPE_NOT_FOUND", `scope '${scope}' not found`);
        }

        return chained.map((link) => link.object.id);
    },

    /** List the values a scope and the scopes above it place for some settings, nearest first. */
    async list(
        reader: Pick<Snapshot, "read">,
        settings: readonly DeclarationReference[],
        scope: string,
        scopes?: ScopeChain,
    ): Promise<Omit<SettingChain, "device">> {
        const chain = await SettingValue.chain(reader, scope, scopes);

        return { chain, values: await SettingValue.placed(reader, settings, chain) };
    },

    /** Read the values a chain of scopes places for some settings. */
    async placed(
        reader: Pick<Snapshot, "read">,
        settings: readonly DeclarationReference[],
        chain: readonly string[],
    ): Promise<SettingValue[]> {
        return settings.length === 0 || chain.length === 0
            ? []
            : await reader.read(setting.table).findMany({
                  where: {
                      AND: [
                          { scope: { in: [...chain] } },
                          {
                              OR: settings.map((reference) => ({
                                  packageId: reference.packageId,
                                  name: reference.name,
                              })),
                          },
                      ],
                  },
              });
    },

    /** Read settings' values along a scope's chain and on a device, once or live. */
    values(
        node: ObjectReplica,
        settings: readonly DeclarationReference[],
        at: {
            /** The scope whose chain places values. */
            readonly scope: string;
            /** The device whose own values come first, absent for none. */
            readonly device?: Identifier<"device">;
        },
    ): ObjectQuery<SettingChain> {
        // read the settings' values by package and name, in every scope the node replicates
        const named = settings.map((reference) => ({
            packageId: reference.packageId,
            name: reference.name,
        }));
        const placing = { scopes: "every", where: { OR: named } } as const;

        return ObjectQuery.of(setting, placing, node.$connection, (options) => {
            // follow the settings' values, and the device's own
            const { scope, device } = at;
            const values = node.$collection(setting).findMany(placing).subscribe(options);
            const devices =
                device === undefined
                    ? undefined
                    : node
                          .$collection(deviceSetting)
                          .findMany({ where: { scope: device, OR: named } })
                          .subscribe(options);
            const followed = devices === undefined ? [values] : [values, devices];

            // read the chain as it stands with the values it places and the device's own
            const read = async (): Promise<SettingChain> => {
                // read the chain, then the values it places and the device's own
                const chain = [...(await node.$chain(scope))];
                const placed = (await values.read()).filter((value) => chain.includes(value.scope));
                const own = devices === undefined ? [] : [...(await devices.read())];

                return { chain, values: placed, device: own };
            };

            return {
                ready: Promise.all(followed.map((live) => live.ready)).then(() => {}),
                read,
                watch: (signal) => watchChain(followed, node.$ready, read, signal),
                close: async () => {
                    await Promise.all(followed.map((live) => live.close()));
                },
            };
        });
    },

    /** Read a setting's value for a selection, the device's value first, once or live. */
    query<Value extends schema.Schema>(
        node: ObjectReplica,
        declared: Setting<Value>,
        selection: SettingSelection,
        at: { readonly scope: string; readonly device?: Identifier<"device"> },
    ): ObjectQuery<SettingResolution<schema.Infer<Value>>> {
        const values = SettingValue.values(node, [declared.reference], at);

        return values.map(({ chain, values: placed, device }) =>
            declared.resolve(selection, placed, chain, device),
        );
    },
};

/** Yield whether the caller's access rows arrived: at once, then again once they arrive. */
async function* arrival(ready: Promise<void>): AsyncGenerator<boolean> {
    yield false;
    await ready;
    yield true;
}

/** Yield a chain's values at each change and as access arrives, at the earliest position. */
async function* watchChain(
    followed: readonly Subscription<readonly unknown[]>[],
    ready: Promise<void>,
    read: () => Promise<SettingChain>,
    signal: AbortSignal,
): AsyncGenerator<{ readonly value: SettingChain; readonly position: LogPosition }> {
    // read again at each change of any query, offline too, and once the caller's access rows place the chain
    // TODO #Incomplete: follow a chain that changes later, such as a scope moving, once replicas signal access changes
    const changes = Observable.latest<{ readonly position: LogPosition } | boolean, LogPosition>(
        [...followed.map((live) => live.watch(signal)), arrival(ready)],
        (watched) => {
            const [first, ...rest] = watched
                .slice(0, followed.length)
                .flatMap((each) => (typeof each === "boolean" ? [] : [each.position]));

            return LogPosition.earliest(present(first, "the values' position"), ...rest);
        },
    );
    let last: { readonly canonical: string; readonly value: SettingChain } | undefined;
    for await (const position of changes) {
        // keep the last read while the chain reads the same
        const next = await read();
        const canonical = canonicalize(next);
        if (canonical !== last?.canonical) {
            last = { canonical, value: next };
        }
        yield { value: last.value, position };
    }
}
