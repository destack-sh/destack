import { callableTrait } from "./trait.ts";
import { principal, relation, none } from "@destack/access";
import type { SelectRecord, Table } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { PackageId } from "@destack/package";
import { ResourcePlacement, ResourceRetention, Risk } from "@destack/resource";
import { Digest, schema } from "@destack/schema";
import { t } from "@destack/locale";
import { ObjectError } from "../error/error.ts";
import { Scope } from "@destack/sync";
import { field } from "../field/field.ts";
import { method, MethodBuilder } from "../method/builder.ts";
import type { MethodCall } from "../method/call.ts";
import { Method } from "../method/method.ts";
import {
    ObjectPermissions,
    type ObjectDefinition,
    type ObjectOf,
    type ObjectType,
    type ScopeIdentityOf,
} from "../object/object.ts";
import type { ObjectConstraint } from "../object/constraint.ts";
import { AWAITING_APPROVAL, type Condition } from "../object/status.ts";
import type { ObjectTable } from "../object/table.ts";
import type { ConditionDeclaration, ControlledMethodMap } from "./controlled.ts";
import { CONSUMER } from "./bindable.ts";
import type { SharePermission } from "@destack/access";
import type { Erasure } from "./trait.ts";

import type { Kind, Provisioning } from "@destack/package";

/** The reason of a resource waiting for its draining consumers to stop before recreation. */
export const RECREATING = "Recreating";

/** Whether a resource's provider provisioned it. */
export const PROVISIONED_CONDITION = "provisioned";

/** The controller provisioning resources, releasing a deleted one. */
export const PROVISION_CONTROLLER = "provision";

/** The condition of a resource that a provider provisions. */
const PROVISIONED: ConditionDeclaration = {
    controller: PROVISION_CONTROLLER,
    title: t.context("label")`Setup`,
    reasons: {
        [AWAITING_APPROVAL]: t`An owner of the space has to approve it.`,
        [RECREATING]: t`Waiting for the apps that use it to stop.`,
        InUse: t`Apps still use it.`,
    },
};

/** The phases of the consumers that need a desired state. */
export const STATE_PHASES = ["active", "draining"] as const;

/** Where a desired state stands at its resource's provider. */
export const STATE_STATUSES = ["pending", "applied", "failed"] as const;

/** The constraints every resource takes. */
const RESOURCE_CONSTRAINTS: Readonly<Record<string, ObjectConstraint>> = {
    scopeName: { kind: "unique", on: ["scope", "name"] },
    scopeId: { kind: "unique", on: ["scope", "id"] },
    provider: {
        kind: "check",
        condition: {
            OR: [
                { provider: { isNull: true }, reference: { isNull: true } },
                { provider: { isNotNull: true }, reference: { isNotNull: true } },
            ],
        },
    },
    location: {
        kind: "check",
        condition: {
            OR: [
                { location: { isNull: true } },
                { provider: { isNotNull: true }, location: { length: { gt: 0 } } },
            ],
        },
    },
    machine: {
        kind: "check",
        condition: { OR: [{ machine: { isNull: true } }, { provider: { isNotNull: true } }] },
    },
};

/** Objects that are a kind's resources, provisioned by the kind's providers. */
export interface ProvisionedDefinition<
    Provisioned extends Kind<schema.Schema, Provisioning> = Kind<schema.Schema, Provisioning>,
> {
    /** The resource kind, whose specification the objects store. */
    readonly kind: Provisioned;
    /** The conditions the type's own controllers decide, by name. */
    readonly conditions?: Readonly<Record<string, ConditionDeclaration>>;
    /** The reasons of waiting decisions that only a person ends. */
    readonly stalls?: readonly string[];
    /** The type of the resources' desired states, for a kind with states. */
    readonly states?: () => ObjectType;
}

/** The fields of a kind's resources. */
function resourceFields(kind: Kind<schema.Schema, Provisioning>) {
    return {
        /** The name, unique among the kind's resources in its scope. */
        name: field.string(),
        /** The immutable package release defining the resource's kind. */
        definitionPackageId: field.string(PackageId),
        /** The defining package's calendar version. */
        definitionVersion: field.string(),
        /** The definition's exported name in the release manifest. */
        definitionName: field.string(),
        /** The desired specification. */
        spec: field.json(kind.provisioned.spec),
        /** The requested placement, absent for automatic selection. */
        placement: field.json(ResourcePlacement).optional(),
        /** The provider supplying the resource, absent before provisioning. */
        provider: field.string().optional(),
        /** The provider-assigned resource reference. */
        reference: field.string().optional(),
        /** The actual provider location, absent before provisioning. */
        location: field.string().optional(),
        /** The machine running the resource, absent before provisioning. */
        machine: field.reference(principal.machine).optional(),
        /** What deletion does to stored content: destroy it, retain it a while, or retain it. */
        retention: field.json(ResourceRetention).default("forever"),
        /** When a removed resource's retained content is destroyed, absent unless a window runs. */
        retainedUntil: field.time().optional(),
        /** The principal that created the resource, which owns it for sharing. */
        owner: field.subject().caller(),
    };
}

/** The fields a definition provisioned as a kind's resources takes, none otherwise. */
export type ProvisionedFieldsOf<Definition> = Definition extends {
    readonly kind: infer Provisioned extends Kind<schema.Schema, Provisioning>;
}
    ? Omit<ReturnType<typeof resourceFields>, "spec"> & {
          /** The desired specification, typed by the kind. */
          readonly spec: ReturnType<
              typeof field.json<schema.Output<Provisioned["provisioned"]["spec"]>>
          >;
      }
    : {};

/** The table of a kind's resources in a scope type, as code generic over kinds reads it. */
export type ResourceTable<Scope> = ObjectTable<
    string,
    ScopeIdentityOf<Scope>,
    ProvisionedFieldsOf<ProvisionedDefinition>,
    ProvisionedTraitsOf<ProvisionedDefinition>
>;

/** The object type of a kind's resources in a scope type, as code generic over kinds reads it. */
export type ResourceType<Scope> =
    ResourceTable<Scope> extends infer Definition extends Table
        ? ObjectOf<{
              table: Definition;
              scope: Extract<ScopeIdentityOf<Scope>, string>;
              methods: ProvisionedMethodsOf<ProvisionedDefinition> &
                  ControlledMethodMap<{ readonly approval: true }>;
          }>
        : never;

/** The row of a kind's resource in its space, as code generic over kinds reads it. */
export type Resource = SelectRecord<ResourceTable<"space">>;

/** The permission every resource takes, none for other objects. */
export type ProvisionedPermissionOf<Provisioned> = [Provisioned] extends [undefined]
    ? never
    : "write" | SharePermission;

/** The traits every resource takes, none for other objects. */
export type ProvisionedTraitsOf<Provisioned> = [Provisioned] extends [undefined]
    ? {}
    : {
          readonly controlled: {
              readonly approval: true;
              readonly conditions: readonly string[];
              readonly finalizers: readonly string[];
          };
          readonly bindable: true;
      };

/** How resources are shared, through the roles, or as a definition declares otherwise. */
export type ProvisionedSharingOf<Provisioned, Sharing> = [Provisioned] extends [undefined]
    ? Sharing
    : {};

/** The methods every resource takes, none for other objects. */
export type ProvisionedMethodsOf<Provisioned> = [Provisioned] extends [undefined]
    ? {}
    : ReturnType<typeof resourceMethods>;

/** The definition keys every resource takes from its kind. */
type ProvisionedKey =
    | "controlled"
    | "bindable"
    | "shareable"
    | "fields"
    | "indexes"
    | "constraints"
    | "permissions"
    | "methods";

/** The resources of a kind: their fields, declaration, name index, constraints and methods. */
export const Provisioned = {
    /** Add what every resource takes to a definition provisioned as a kind's resources. */
    expand<Definition extends ObjectDefinition>(
        definition: Definition,
    ): Erasure<Definition, ProvisionedKey> {
        // leave a definition of other objects
        const provisioned = definition.provisioned;
        if (provisioned === undefined) {
            return definition;
        }

        // refuse a controller of the definition's own, as the kind's providers reconcile with approvals
        if (definition.controlled !== undefined) {
            throw new TypeError(
                `resources '${definition.name}' take their kind's controlled trait`,
            );
        }

        // require the scope types the resources live in
        const scope = definition.scope;
        if (scope === undefined || scope === Scope.universe.id) {
            throw new TypeError(`resources '${definition.name}' must belong to scope types`);
        }

        // require a state type exactly for a kind with states
        if (provisioned.kind.isStateful() !== (provisioned.states !== undefined)) {
            throw new TypeError(
                `resources '${definition.name}' must declare a state type exactly when their kind has states`,
            );
        }

        // require permissions declared as expressions
        const permissions = definition.permissions ?? {};
        if (ObjectPermissions.isList(permissions)) {
            throw new TypeError(
                `resources '${definition.name}' must declare their permissions as expressions`,
            );
        }

        // provision them, unless their kind is external and the type's own controllers decide them
        const isExternal = provisioned.kind.provisioned.management === "external";
        const conditions = {
            ...(isExternal ? {} : { [PROVISIONED_CONDITION]: PROVISIONED }),
            ...provisioned.conditions,
        };

        // declare, reconcile, bind, share and restore the resources as every kind does
        return {
            ...definition,
            controlled: {
                approval: true,
                conditions,
                finalizers: isExternal
                    ? [...new Set(Object.values(conditions).map(({ controller }) => controller))]
                    : [PROVISION_CONTROLLER],
                ...(provisioned.stalls === undefined ? {} : { stalls: provisioned.stalls }),
            },
            // bind consumers by the binder, or also one at a time where the definition gates it
            bindable: definition.bindable ?? true,
            shareable: {},
            fields: { ...resourceFields(provisioned.kind), ...definition.fields },
            constraints: {
                ...RESOURCE_CONSTRAINTS,
                ...definition.constraints,
            },
            permissions: {
                read: relation(CONSUMER),
                write: relation(CONSUMER),
                declare: none(),
                ...permissions,
            },
            methods: { ...resourceMethods(), ...definition.methods },
        };
    },

    /** Decide whether an object type is a kind's resources. */
    is(object: ObjectType): object is ResourceType<"space"> {
        return object.provisioned !== undefined;
    },

    /** Report whether a provider provisioned a resource, which then has its reference. */
    isProvisioned(row: { readonly reference: string | null }): boolean {
        return row.reference !== null;
    },

    /** Read a resource's provision condition, absent before its first decision. */
    condition(row: Pick<Resource, "conditions">): Condition | undefined {
        return row.conditions[PROVISIONED_CONDITION];
    },

    /** Report whether its provisioner observed a resource's current generation. */
    isObserved(row: Pick<Resource, "generation" | "conditions">): boolean {
        return Provisioned.condition(row)?.observedGeneration === row.generation;
    },

    /** Report whether its provisioner synced a resource's current generation. */
    isSynced(row: Pick<Resource, "generation" | "conditions">): boolean {
        return Provisioned.isObserved(row) && Provisioned.condition(row)?.status === "true";
    },

    /** Read the type of a resource type's desired states, absent for a kind without states. */
    states(object: ObjectType): ResourceStateType<unknown> | undefined {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- expand requires a state type to take ResourceState's fields
        return object.provisioned?.states?.() as ResourceStateType<unknown> | undefined;
    },

    /** List a type with its state type, if it has one. */
    types(object: ObjectType): ObjectType[] {
        const states = Provisioned.states(object);

        return states === undefined ? [object] : [object, states];
    },
};

/** The fields of a resource's desired state. */
function stateFields<Target extends ObjectType>(resource: () => Target) {
    return {
        /** The resource the state is for. */
        resource: field.reference(resource, { delete: "cascade" }).local(),
        /** The desired state, such as one release's tables. */
        state: field.blob(),
        /** Who needs the state. */
        phase: field.enum(STATE_PHASES),
        /** Where the state stands at the provider. */
        status: field.enum(STATE_STATUSES).default("pending"),
        /** Why the provider failed the state, absent otherwise. */
        message: field.string().optional(),
    };
}

/** The table of a resource's desired states in a scope type. */
export type ResourceStateTable<Scope> = ObjectTable<
    string,
    ScopeIdentityOf<Scope>,
    ReturnType<typeof stateFields<ResourceType<unknown>>>
>;

/** The object type of a resource's desired states. */
export type ResourceStateType<Scope> =
    ResourceStateTable<Scope> extends infer Definition extends Table
        ? ObjectOf<{
              table: Definition;
              scope: Extract<ScopeIdentityOf<Scope>, string>;
              methods: ReturnType<typeof stateMethods>;
          }>
        : never;

/** One desired state of a resource in its space. */
export type ResourceState = SelectRecord<ResourceStateTable<unknown>>;

/** The desired states of a stateful kind's resources. */
export const ResourceState = {
    /** Declare the fields, constraint and methods of a resource type's desired states. */
    declare<Target extends ObjectType>(resource: () => Target) {
        return {
            fields: stateFields(resource),
            constraints: {
                resourceState: { kind: "unique", on: ["resource", "state"] },
            } as const,
            methods: stateMethods(),
        };
    },

    /** Read a resource's desired states in the order they arrived. */
    async read(
        snapshot: Pick<Snapshot, "read">,
        object: ObjectType,
        row: Pick<SelectRecord<ResourceTable<unknown>>, "scope" | "id">,
    ): Promise<ResourceState[]> {
        // read none for a kind without states
        const type = Provisioned.states(object);
        if (type === undefined) {
            return [];
        }
        const states = await snapshot.read(type.table).findMany({
            where: { scope: row.scope, resource: { id: row.id } },
        });

        return states.toSorted((one, other) => one.id.localeCompare(other.id));
    },

    /** Report whether a state is still to apply. */
    isPending(states: readonly ResourceState[]): boolean {
        return states.some((state) => state.status === "pending");
    },

    /** List the applied states' digests. */
    applied(states: readonly ResourceState[]): Digest[] {
        return states.filter((state) => state.status === "applied").map((state) => state.state);
    },
};

/** Declare the methods of a resource's desired states. */
function stateMethods() {
    return {
        list: method.list(),
        create: method.create({
            permission: "declare",
            visibility: "installation",
            fields: ["resource", "state", "phase"],
        }),
        update: method.update({
            permission: "declare",
            visibility: "installation",
            fields: ["phase", "status", "message"],
        }),
        delete: method.delete({ permission: "declare", visibility: "installation" }),
    };
}

/** The method declarations of provisioned resources. */
const provisionedMethod = new MethodBuilder<ResourceTable<unknown>>();

/** Cancel a retiring resource's deletion, as its declaration declares it again. */
const restore = Method.declared(
    provisionedMethod
        .mutation({
            permission: "declare",
            visibility: "installation",
        })
        .handle((context) => context.update({ deletedAt: null })),
);

/** Write a changed approval threshold, leaving the generation of what the resource should be. */
async function writeApproval(
    call: MethodCall<{ readonly table: ResourceTable<unknown> }, unknown>,
    approval: Risk,
): Promise<SelectRecord<ResourceTable<unknown>>> {
    return approval === call.target.approval ? call.target : await call.updateStatus({ approval });
}

/** Write the desired states and the approval threshold. */
const specify = provisionedMethod
    .mutation({
        permission: "declare",
        visibility: "installation",
        input: schema.object({
            /** The states the consumers need. */
            states: schema.array(
                schema.object({
                    /** The digest of the state. */
                    state: Digest,
                    /** Who needs the state. */
                    phase: schema.enum(STATE_PHASES),
                }),
            ),
            /** The least risk of a plan that waits for approval. */
            approval: Risk,
        }),
    })
    .replace(async (call) => {
        // refuse a state without a blob
        const { states, approval } = call.input;
        const digests = [...new Set(states.map((each) => each.state))];
        const missing = await call.execution.store.blobs.missing(digests);
        if (missing.length > 0) {
            throw ObjectError.of(
                "STATE_REQUIRED",
                `desired state set '${missing.join(", ")}' of '${call.scope}' is required`,
            );
        }

        // refuse states for a kind without them
        const type = Provisioned.states(call.object);
        if (type === undefined && states.length > 0) {
            throw new TypeError(`${call.object.name} resources take no states`);
        }
        // write the threshold alone for a kind without states
        else if (type === undefined) {
            return await writeApproval(call, approval);
        }
        const current = await ResourceState.read(call, call.object, call.target);

        // delete the states no consumer needs
        const needed = new Map(states.map((each) => [each.state, each.phase]));
        const removed = current.filter((each) => !needed.has(each.state));
        const deletes = removed.map((each) => type.call("delete", type.target(each)));

        // update the changed phases
        const updates = current.flatMap((each) => {
            const phase = needed.get(each.state);

            return phase === undefined || phase === each.phase
                ? []
                : [type.call("update", { ...type.target(each), phase })];
        });

        // create the new states
        const known = new Set(current.map((each) => each.state));
        const added = states.filter((each) => !known.has(each.state));
        const resource = call.object.reference(call.scope, call.target.id);
        const creates = added.map((each) =>
            type.call("create", { ...type.in(call.scope), resource, ...each }),
        );

        // write the states and the threshold
        await call.mutate(call.self, [...deletes, ...updates, ...creates]);

        return await writeApproval(call, approval);
    });

/** Declare the methods every resource takes beside those of its kind. */
function resourceMethods() {
    return {
        create: method.create({
            permission: "declare",
            visibility: "installation",
            fields: [
                "name",
                "definitionPackageId",
                "definitionVersion",
                "definitionName",
                "spec",
                "placement",
                "retention",
                "provider",
                "reference",
                "labels",
            ],
        }),
        update: method.update({
            permission: "declare",
            visibility: "installation",
            fields: ["definitionVersion", "spec", "retention"],
        }),
        delete: method.delete({ permission: "declare", visibility: "installation" }),
        restore,
        specify,
    };
}

/** Provision objects as a kind's resources through its providers. */
export const provisioned = callableTrait("provisioned", {});
