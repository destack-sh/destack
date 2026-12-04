import { space } from "@destack/account/object";
import type { Row, Table } from "@destack/db";
import type { Controller, DatabaseHandle } from "@destack/db/database";
import type { BindingKind, MethodContext, ObjectType, ResourceType } from "@destack/object";
import type { AccessContext } from "@destack/access";
import type { ObjectStore, PackageImplementation } from "@destack/object/server";
import type { Kind, Provisioning } from "@destack/package";
import type { Provider } from "@destack/resource";
import type { JsonObject, schema } from "@destack/schema";
import { InstallationError } from "../error/index.ts";
import type { Binding } from "./binding.ts";
import type { Installation } from "./installation.ts";
import type { ResourceRequirement } from "./requirement.ts";

/** A provider of a space's resources. */
export type SpaceProvider = Provider<
    Kind<schema.Schema, Provisioning>,
    ResourceType<typeof space>,
    DatabaseHandle,
    Table,
    Row,
    Controller
>;

/** A provider whose resources in-process installations open through the space's store. */
export type StoreProvider<Client = unknown> = Pick<SpaceProvider, "kind" | "code"> & {
    /** Connect an in-process installation to a binding's resource. */
    readonly connect: (
        store: Promise<ObjectStore>,
        row: Installation,
        bound: Binding,
    ) => Promise<Client>;
};

/** The providers the servers a machine runs serve their resources through. */
export const StoreProvider = {
    /** Read the providers some servers declare that installations open through the store. */
    of(servers: readonly PackageImplementation[]): StoreProvider[] {
        return servers
            .flatMap((server) => server.providers)
            .filter(
                (provider): provider is typeof provider & StoreProvider => "connect" in provider,
            );
    },
};

/** A kind of object a package serves to workloads, such as secrets. */
export interface ObjectBindingKind<
    Object extends ObjectType = ObjectType,
    Client = unknown,
> extends BindingKind<Object> {
    /** The provider workloads read the bound objects through, such as vault. */
    readonly provider: string;
    /** The address workloads call the package serving the bound objects at. */
    readonly reference: string;
    /** Read the record an installation's own requirement declares, none while a binding lacks. */
    readonly declare: (
        requirement: ResourceRequirement,
        bindings: readonly Binding[],
    ) => JsonObject | undefined;
    /** Report whether a bound target is ready to run with, reading it alone. */
    readonly ready: (
        context: MethodContext,
        bound: Binding,
        requirement: ResourceRequirement,
    ) => Promise<boolean>;
    /** Start making a bound target ready to capture once its parent is provisioned. */
    readonly prepare: (
        context: MethodContext,
        declarer: AccessContext,
        bound: Binding,
        requirement: ResourceRequirement,
    ) => Promise<void>;
    /** Connect an in-process installation to a binding's target at its bound version. */
    readonly connect: (
        store: Promise<ObjectStore>,
        row: Installation,
        bound: Binding,
    ) => Promise<Client>;
}

/** The kinds of objects the servers a machine runs serve to workloads. */
export const ObjectBindingKind = {
    /** Read the object kinds some servers declare, refusing one without a connection. */
    of(servers: readonly PackageImplementation[]): ObjectBindingKind[] {
        return servers
            .flatMap((server) => server.bindingKinds)
            .map((bindable) => {
                // refuse a kind without a connection
                if (!ObjectBindingKind.is(bindable)) {
                    throw InstallationError.of(
                        "BINDABLE_UNSUPPORTED",
                        `bindable ${bindable.object.name} without a connection is not supported`,
                    );
                }

                return bindable;
            });
    },

    /** Report whether a bindable kind connects and provisions through the store. */
    is(bindable: BindingKind): bindable is ObjectBindingKind {
        return "connect" in bindable && "declare" in bindable;
    },
};
