import { callableTrait } from "./trait.ts";
import { principal, relation, none } from "@destack/access";
import type { SelectRecord, Table } from "@destack/db";
import { PackageId } from "@destack/package";
import { ResourcePlacement, ResourceRetention, Risk } from "@destack/resource";
import { Digest, schema } from "@destack/schema";
import { t } from "@destack/locale";
import { ObjectError } from "../error/error.ts";
import { Scope } from "@destack/sync";
import { field } from "../field/field.ts";
import { method, MethodBuilder } from "../method/builder.ts";
import {
    ObjectPermissions,
    type ObjectDefinition,
    type ObjectOf,
    type ObjectType,
    type ScopeIdentityOf,
} from "../object/object.ts";
import type { ObjectConstraint } from "../object/constraint.ts";
import type { Condition } from "../object/status.ts";
import type { ObjectTable } from "../object/table.ts";
import type { ControlledMethodMap } from "./controlled.ts";
import { CONSUMER } from "./bindable.ts";
import type { RolePermission } from "./shareable.ts";
import type { Erasure } from "./trait.ts";

import type { Kind, Provisioning } from "@destack/package";

/** The reason of a resource waiting for its draining consumers to stop before recreation. */
export const RECREATING = "Recreating";

/** Whether a resource's provider provisioned it. */
export const PROVISIONED_CONDITION = "provisioned";

/** The controller provisioning resources, releasing a deleted one. */
export const PROVISION_CONTROLLER = "provision";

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
    /** The conditions the type's own controllers decide, each with its controller. */
    readonly conditions?: Readonly<Record<string, string>>;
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
        /** The desired states the active consumers need, which the provider applies. */
        states: field.blobs().default([]),
        /** The desired states only draining consumers need, until they stop. */
        drainingStates: field.blobs().default([]),
        /** The desired states the provider applied, none before the first apply. */
        appliedStates: field.blobs().default([]),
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
    : "write" | RolePermission;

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

        // require permissions declared as expressions
        const permissions = definition.permissions ?? {};
        if (ObjectPermissions.isList(permissions)) {
            throw new TypeError(
                `resources '${definition.name}' must declare their permissions as expressions`,
            );
        }

        // declare, reconcile, bind, share and restore the resources as every kind does
        return {
            ...definition,
            controlled: {
                approval: true,
                conditions: {
                    [PROVISIONED_CONDITION]: PROVISION_CONTROLLER,
                    ...provisioned.conditions,
                },
                finalizers: [PROVISION_CONTROLLER],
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
};

/** The method declarations of provisioned resources. */
const provisionedMethod = new MethodBuilder<ResourceTable<unknown>>();

/** Cancel a retiring resource's deletion, as its declaration declares it again. */
const restore = provisionedMethod
    .mutation({
        title: t.context("action")`Restore`,
        permission: "declare",
        visibility: "installation",
    })
    .handle((context) => context.update({ deletedAt: null }));

/** Write the desired states' digests and the approval threshold. */
const specify = provisionedMethod
    .mutation({
        title: t.context("action")`Specify`,
        permission: "declare",
        visibility: "installation",
        input: schema.object({
            /** The digests of the states the active consumers need. */
            states: schema.array(Digest),
            /** The digests of the states only draining consumers still need. */
            drainingStates: schema.array(Digest),
            /** The least risk of a plan that waits for approval. */
            approval: Risk,
        }),
    })
    .replace(async (call) => {
        // refuse a state without a blob, then write the digests
        const { states, drainingStates } = call.input;
        const { blobs } = call.execution.store;
        const missing = await blobs.missing([...new Set([...states, ...drainingStates])]);
        if (missing.length > 0) {
            throw ObjectError.of(
                "STATE_REQUIRED",
                `desired state set '${missing.join(", ")}' of '${call.scope}' is required`,
            );
        }

        return await call.update(call.input);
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
