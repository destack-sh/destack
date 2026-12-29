import { type SpaceProvider, dependency } from "@destack/installation/object";
import { space } from "@destack/account/object";
import { type Digest, nth, type Identifier, present, schema } from "@destack/schema";
import type { Row, Table } from "@destack/db";
import { Snapshot } from "@destack/db/database";
import {
    AWAITING_APPROVAL,
    type ObjectType,
    Provisioned,
    ResourceState,
    type ResourceType,
    type Resource,
    INSTALLATION_PROVIDER,
    InstallationBindingSpec,
    InstallationKind,
} from "@destack/object";
import { ResourceController, type PackageImplementation } from "@destack/object/server";
import { EGRESS_PROVIDER, ResourceRecord, type Provider, type Rewrapper } from "@destack/resource";
import { InstallationError } from "@destack/installation/error";
import type { Kind, Provisioning } from "@destack/package";

/** The provider of installations' dependencies, connecting over HTTP at their addresses. */
export const installationProvider = {
    kind: InstallationKind,
    code: INSTALLATION_PROVIDER,
    object: dependency,
    provision: {
        provision: async (resource) => {
            // connect to the binding's address
            const { address } = InstallationBindingSpec.parse(resource.spec);
            if (address === undefined) {
                throw InstallationError.of(
                    "DEFINITION_INVALID",
                    `dependency '${resource.id}' is invalid: missing address, so bind it in the stack`,
                );
            }

            return { reference: address };
        },
        destroy: async () => {},
    },
} satisfies Provider<typeof InstallationKind, ResourceType<typeof space>>;

/** A provider that snapshots its resources. */
export type SnapshotProvider = SpaceProvider & {
    readonly snapshot: NonNullable<SpaceProvider["snapshot"]>;
};

/** A provider that provisions and snapshots its resources, restoring copies here. */
export type RestoreProvider = SnapshotProvider & {
    readonly provision: NonNullable<SpaceProvider["provision"]>;
};

/** A machine's providers by resource kind, in preference order. */
export class ProviderIndex {
    /** The machine serving the providers' resources. */
    readonly machine: Identifier<"machine">;
    /** The machine's own providers, as given. */
    readonly own: readonly SpaceProvider[];
    /** The providers by kind, in preference order. */
    readonly byKind: ReadonlyMap<string, readonly SpaceProvider[]>;
    /** The resource types the space's other packages provision. */
    readonly packaged: readonly ResourceType<typeof space>[];

    /** Index the machine's and the other packages' providers by kind, in order. */
    constructor(
        machine: Identifier<"machine">,
        providers: readonly SpaceProvider[],
        packages: readonly {
            readonly objects: readonly ObjectType[];
            readonly providers?: PackageImplementation["providers"];
        }[] = [],
    ) {
        // take the other packages' provisioned objects and their providers
        this.own = providers;
        const packaged = packages
            .flatMap((entry) => entry.objects)
            .filter((type) => Provisioned.is(type));
        const others = packages.flatMap((entry) =>
            (entry.providers ?? []).map((provider): SpaceProvider => {
                const object = present(
                    packaged.find((type) => type.same(provider.object)),
                    `the object of provider ${provider.code}`,
                );
                const { kind, code, provision, reconcile, fence, snapshot } = provider;

                return {
                    kind,
                    code,
                    object,
                    ...(provision === undefined ? {} : { provision }),
                    ...(reconcile === undefined ? {} : { reconcile }),
                    ...(fence === undefined ? {} : { fence }),
                    ...(snapshot === undefined ? {} : { snapshot }),
                };
            }),
        );

        // provide each other packaged external kind through the egress, which reaches its resources
        const external = packaged
            .filter((type) => !others.some((provider) => provider.object === type))
            .flatMap((type): SpaceProvider[] => {
                const { kind } = present(type.provisioned, `the kind of ${type.name}`);

                return kind.provisioned.management === "external"
                    ? [{ kind, code: EGRESS_PROVIDER, object: type }]
                    : [];
            });

        // group the providers by kind and refuse two serving one kind's objects differently
        const byKind = new Map<string, SpaceProvider[]>();
        for (const provider of [...providers, ...others, ...external]) {
            const grouped = byKind.get(provider.kind.name) ?? [];
            const [first] = grouped;
            if (first !== undefined && first.object !== provider.object) {
                throw new TypeError(
                    `providers '${first.code}' and '${provider.code}' serve '${provider.kind.name}' resources differently`,
                );
            }
            byKind.set(provider.kind.name, [...grouped, provider]);
        }

        // store the machine, its providers and the other packages' objects
        this.machine = machine;
        this.byKind = byKind;
        this.packaged = packaged;
    }

    /** List the object of each kind the machine serves itself, once each. */
    builtins(): readonly ResourceType<typeof space>[] {
        return [
            ...new Set([...this.byKind.values()].map((providers) => nth(providers, 0).object)),
        ].filter((object) => !this.packaged.includes(object));
    }

    /** List the object of every kind the spaces use. */
    objects(): readonly ResourceType<typeof space>[] {
        return [...this.builtins(), ...this.packaged];
    }

    /** Find the providers of the kind whose resources an object type is. */
    of(object: ObjectType): readonly SpaceProvider[] {
        return (
            [...this.byKind.values()].find((providers) => nth(providers, 0).object.same(object)) ??
            []
        );
    }

    /** Resolve a resource's reference to where a workload here opens it, through its provider. */
    resolve(resource: {
        readonly kind: string;
        readonly provider: string;
        readonly reference: string;
    }): string {
        // resolve a local provider's reference, passing a remote one through as it is
        const provider = this.byKind
            .get(resource.kind)
            ?.find((each) => each.code === resource.provider);

        return provider?.resolve === undefined
            ? resource.reference
            : provider.resolve(resource.reference);
    }

    /** Read the kind whose resources an object type is, refusing an object of no kind. */
    kind(object: ObjectType): Kind<schema.Schema, Provisioning> {
        return present(object.provisioned, `the kind of ${object.name}`).kind;
    }

    /** Find what restores the resources of a type by its name. */
    snapshotter(type: string): SnapshotProvider["snapshot"] {
        // find the type
        const object = present(
            this.objects().find((each) => each.name === type),
            `the type '${type}'`,
        );
        const provider = this.of(object).find((each) => each.snapshot !== undefined);
        if (provider?.snapshot === undefined) {
            throw InstallationError.of(
                "RESTORE_UNSUPPORTED",
                `restore of ${type} by a provider here is not supported`,
            );
        }

        return provider.snapshot;
    }

    /** Find the provider under a code that stores an object's resources. */
    snapshotting(object: ObjectType, code: string | null): SnapshotProvider {
        const provider = this.of(object).find((entry) => entry.code === code);
        if (provider?.snapshot === undefined) {
            throw InstallationError.of(
                "SNAPSHOT_UNSUPPORTED",
                `snapshot by provider '${code}' of ${object.name} is not supported`,
            );
        }

        return { ...provider, snapshot: provider.snapshot };
    }

    /** Select a provider here restoring an object's resources. */
    restoring(object: ObjectType, row: Resource): RestoreProvider {
        const provider = this.select(object, { ...row, provider: null });
        if (provider?.provision === undefined || provider.snapshot === undefined) {
            throw InstallationError.of(
                "RESTORE_UNSUPPORTED",
                `restore of ${object.name} by a provider here is not supported`,
            );
        }

        return { ...provider, provision: provider.provision, snapshot: provider.snapshot };
    }

    /** Select the provider a resource requests, or the first of its kind. */
    select(object: ObjectType, row: Resource): SpaceProvider | undefined {
        return ResourceController.select(this.of(object), row);
    }

    /** Destroy a resource through the provider of its kind under a code. */
    async destroy(
        code: string,
        stored: Omit<ResourceRecord, "spec"> & { readonly spec: unknown },
    ): Promise<void> {
        const object = present(
            this.objects().find((type) => type.identifies(stored.id)),
            `the kind of resource ${stored.id}`,
        );
        const provider = present(
            this.of(object).find((entry) => entry.code === code),
            `provider ${code} of resource ${stored.id}`,
        );
        await provider.provision?.destroy(ResourceRecord.of(provider.kind, stored));
    }

    /** List the rewrapping of the providers moving machine-bound rows to another machine. */
    machineBound(): Rewrapper<Table, Row>[] {
        return [...this.byKind.values()].flat().flatMap((provider) => provider.rewrap ?? []);
    }

    /** Find the kind's object storing a resource in the space's database. */
    async find(
        reader: Pick<Snapshot, "read">,
        scope: Identifier<"space">,
        id: string,
    ): Promise<
        { readonly object: ResourceType<typeof space>; readonly row: Resource } | undefined
    > {
        // pick the kind its identifier has
        const object = this.objects().find((each) => each.identifies(id));
        if (object === undefined) {
            return undefined;
        }

        // read the resource in the space
        const row = await reader.read(object.table).findFirst({
            where: {
                id: schema.identifier(object.identity).parse(id),
            },
        });

        return row === undefined || row.scope !== scope ? undefined : { object, row };
    }
}

/** List the digests of the states a resource applied, refusing one that has not applied them. */
export function appliedDigests(row: Resource, states: readonly ResourceState[]): Digest[] {
    // block a transfer while a plan waits for a person's approval
    if (Provisioned.condition(row)?.reason === AWAITING_APPROVAL) {
        throw InstallationError.of(
            "PLAN_BLOCKED",
            `cannot transfer resource '${row.id}': its plan waits for approval, so approve or reject it first`,
        );
    }
    // wait while its desired states still apply
    else if (ResourceState.isPending(states) || row.plan !== null) {
        throw InstallationError.of(
            "RESOURCE_UNAVAILABLE",
            `resource '${row.id}' is unavailable: its desired states are still applying`,
        );
    }

    return ResourceState.applied(states);
}
