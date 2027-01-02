import { abortable } from "@destack/environment";
import { Failure } from "@destack/error";
import { SettingError } from "../error/index.ts";
import { DeclarationReference } from "@destack/package/declare";
import { LogPosition, type SelectRecord } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { deviceSetting, type DeviceSettingValue } from "./device-setting.ts";
import { Scope } from "@destack/sync";
import { principal } from "@destack/access";
import { Setting } from "../setting/setting.ts";
import { SettingPlacement, SettingSelection } from "../setting/placement.ts";
import { DeviceValue, SettingResolution } from "../setting/resolution.ts";
import {
    EVERY_SCOPE,
    ObjectConnectionState,
    defineObject,
    field,
    declarable,
    propagated,
    tracked,
} from "@destack/object";
import {
    Subscription,
    Observable,
    type ObjectReplica,
    ObjectQuery,
    type QuerySnapshot,
} from "@destack/object/client";
import { canonicalize, type Identifier, present, schema } from "@destack/schema";
import { DeclarationName, PackageId } from "@destack/package";
import { SETTING_MODES } from "../setting/mode.ts";
import { argument, plural, t } from "@destack/locale";

/** A setting value placed in a scope. */
export const setting = defineObject(
    {
        name: "setting",
        plural: "settings",
        title: t`${plural(argument("count"), { one: "setting", other: "settings" })}`,
        icon: "settings",
        restore: "missing",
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
            attributes: { "package-id": "string", installation: "string" },
            permissions: ["read", "write", "revert"],
            reserved: ["revert"],
        },
        traits: [
            propagated({}),
            declarable(["edition"]),
            tracked({
                by: "revert",
                where: { scope: { startsWith: `${principal.space.name}-` } },
                isPermanent: true,
                isSilent: true,
                except: ["package", "space", "edition"],
            }),
        ],
    },
    (method) => ({
        /** Place a setting's first value at its place, as a stack declares one. */
        create: method.create({ isUndoable: false }),
        /** Set a setting's value at its place, replacing the value placed there before. */
        set: method.create({
            failure: t`Could not save the setting`,
            onConflict: { key: "placement", update: ["mode", "value", "edition"] },
            isUndoable: false,
        }),
        /** Set a setting's value at its place as an edit, which undo reverts. */
        edit: method.create({
            failure: t`Could not save the setting`,
            onConflict: { key: "placement", update: ["mode", "value", "edition"] },
        }),
        /** Change a setting's value at its place. */
        update: method.update(),
        /** Delete a setting's value at its place. */
        delete: method.delete(),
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
    /** Resolve a setting for a selection from the values along its scope's chain and a device's. */
    async resolve<Value extends schema.Schema>(
        reader: Pick<Snapshot, "read">,
        declared: Setting<Value>,
        selection: SettingSelection & { readonly scope: string },
        device: readonly DeviceValue[] = [],
    ): Promise<SettingResolution<schema.Infer<Value>>> {
        // read the values the scope and the scopes above it set
        const chain = await SettingValue.chain(reader, selection.scope);
        const values = await reader.read(setting.table).findMany({
            where: {
                AND: [declared.condition(selection), { scope: { in: chain } }],
            },
        });

        return declared.resolve(selection, values, chain, device);
    },

    /** List the settings without a default that no value along a selection's chain sets. */
    async missing(
        reader: Pick<Snapshot, "read">,
        settings: readonly Setting[],
        selection: SettingSelection & { readonly scope: string },
    ): Promise<Setting[]> {
        const { chain, values } = await SettingValue.list(
            reader,
            settings.map((declared) => declared.reference),
            selection.scope,
        );

        return settings.filter((declared) => declared.isUnset(selection, values, chain));
    },

    /** Read a scope and the scopes above it, nearest first, refusing a scope this store lacks. */
    async chain(reader: Pick<Snapshot, "read">, scope: string): Promise<string[]> {
        const chain = (await Scope.chain(reader, scope)).map((link) => link.object.id);
        if (chain[0] !== scope) {
            throw SettingError.of("SCOPE_NOT_FOUND", `scope '${scope}' not found`);
        }

        return chain;
    },

    /** List the values a scope and the scopes above it place for some settings, nearest first. */
    async list(
        reader: Pick<Snapshot, "read">,
        settings: readonly DeclarationReference[],
        scope: string,
    ): Promise<Omit<SettingChain, "device">> {
        const chain = await SettingValue.chain(reader, scope);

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

    /** Read a package's setting values at a place, once or live. */
    values(
        node: ObjectReplica,
        packageId: PackageId,
        at: SettingPlacement & {
            /** The device whose own values come first, absent for none. */
            readonly device?: Identifier<"device">;
        },
    ): ObjectQuery<SettingChain> {
        // match the package's values without an override, and those of the place's own
        const { scope, device, space, installation } = at;
        const where = {
            packageId,
            AND: [
                { package: matchOverride(at.package) },
                { space: matchOverride(space) },
                { installation: matchOverride(installation) },
            ],
        };
        const places = device === undefined ? [scope] : [scope, device];
        const placing = { scope: EVERY_SCOPE, where: { ...where, scope: { in: places } } };

        // open the values of a chain
        const follow = (chain: readonly string[]): Subscription<SettingChain> => {
            // follow the values the chain places, and the device's own
            const values = node
                .$collection(setting)
                .findMany({ scope: EVERY_SCOPE, where: { ...where, scope: { in: [...chain] } } })
                .subscribe();
            const devices =
                device === undefined
                    ? undefined
                    : node
                          .$collection(deviceSetting)
                          .findMany({ where: { scope: device, packageId } })
                          .subscribe();
            const followed = devices === undefined ? [values] : [values, devices];
            const read = async (): Promise<SettingChain> => ({
                chain: [...chain],
                values: [...(await values.read())],
                device: devices === undefined ? [] : [...(await devices.read())],
            });

            return Subscription.from({
                ready: Promise.all(followed.map((live) => live.ready)).then(() => {}),
                read,
                latest: () => undefined,
                watch: (signal) => watchChain(followed, read, signal),
                close: async () => {
                    await Promise.all(followed.map((live) => live.close()));
                },
            });
        };

        return ObjectQuery.of(setting, placing, node.$source.connection, () =>
            Subscription.defer(async () => {
                // follow the chain of a scope that the device has
                const chain = await readChain(node, scope);
                if (chain !== undefined) {
                    return follow(chain);
                }

                // follow the scope alone while offline, then its chain once the access rows arrive
                const alone = follow([scope]);
                const closing = new AbortController();
                const whole = Subscription.defer(async () => {
                    await abortable(node.$ready, closing.signal);

                    return follow(await node.$chain(scope));
                });
                const arrived = new AbortController();
                whole.ready.catch(() => undefined).finally(() => arrived.abort());

                return Subscription.from({
                    ready: whole.ready,
                    read: async () => await (arrived.signal.aborted ? whole : alone).read(),
                    latest: () => undefined,
                    watch: async function* (signal) {
                        // follow the scope until its chain arrives
                        const waiting = AbortSignal.any([signal, arrived.signal]);
                        try {
                            for await (const snapshot of Subscription.watch(alone, waiting)) {
                                yield { ...snapshot, isComplete: false };
                            }
                        } catch (error) {
                            if (!arrived.signal.aborted) {
                                throw error;
                            }
                        }

                        // follow the chain
                        yield* Subscription.watch(whole, signal);
                    },
                    close: async () => {
                        closing.abort();
                        await Promise.all([alone.close(), whole.close()]);
                    },
                });
            }),
        );
    },

    /** Read a setting's value for a selection, the device's value first, once or live. */
    query<Value extends schema.Schema>(
        node: ObjectReplica,
        declared: Setting<Value>,
        selection: SettingSelection,
        at: { readonly scope: string; readonly device?: Identifier<"device"> },
    ): ObjectQuery<SettingResolution<schema.Infer<Value>>> {
        // read the values at the selection's place
        const { name, packageId } = declared.reference;
        const place = { ...SettingPlacement.of({ ...selection, scope: at.scope }), ...at };

        // resolve those of the setting
        return SettingValue.values(node, packageId, place).map(({ chain, values, device }) =>
            declared.resolve(
                selection,
                values.filter((value) => value.name === name),
                chain,
                device.filter((value) => value.name === name),
            ),
        );
    },
};

/** Match the values without an override, and those of the given one. */
function matchOverride<Id extends string>(
    id: Id | undefined,
): { OR: ({ isNull: true } | { eq: Id })[] } {
    return { OR: [{ isNull: true }, ...(id === undefined ? [] : [{ eq: id }])] };
}

/** Read a scope's chain, absent while offline on a device that lacks it. */
async function readChain(
    node: ObjectReplica,
    scope: string,
): Promise<readonly string[] | undefined> {
    // wait for the caller's access rows, unless the connection goes offline first
    const waiting = new AbortController();
    const offline = node.$source.connection
        .until((state) => ObjectConnectionState.isOffline(state), waiting.signal)
        .then(
            () => true,
            () => false,
        );
    const isOffline = await Promise.race([node.$ready.then(() => false), offline]).finally(() =>
        waiting.abort(),
    );

    // read the chain
    return await node.$chain(scope).catch((error: unknown) => {
        if (isOffline && Failure.of(error).reason === "SCOPE_NOT_FOUND") {
            return undefined;
        }
        throw error;
    });
}

/** Yield a chain's values at each change. */
async function* watchChain(
    followed: readonly Subscription<readonly unknown[]>[],
    read: () => Promise<SettingChain>,
    signal: AbortSignal,
): AsyncGenerator<QuerySnapshot<SettingChain>> {
    // read again at each change of any query, offline too
    // TODO #Incomplete: follow a chain that changes later, such as a scope moving, once replicas signal access changes
    const changes = Observable.latest<
        { readonly position: LogPosition; readonly isComplete: boolean },
        { readonly position: LogPosition; readonly isComplete: boolean }
    >(
        followed.map((live) => Subscription.watch(live, signal)),
        (watched) => {
            const [first, ...rest] = watched.map((each) => each.position);
            const position = LogPosition.earliest(present(first, "the values' position"), ...rest);

            return { position, isComplete: watched.every((each) => each.isComplete) };
        },
    );
    let last: { readonly canonical: string; readonly value: SettingChain } | undefined;
    for await (const { position, isComplete } of changes) {
        // keep the last read while the chain reads the same
        const next = await read();
        const canonical = canonicalize(next);
        if (canonical !== last?.canonical) {
            last = { canonical, value: next };
        }
        yield { value: last.value, position, isComplete };
    }
}
