import { type Method } from "../method/method.ts";
import { method } from "../method/builder.ts";
import type { TraitPermission, TraitBehavior } from "./trait.ts";
import { callableTrait } from "./trait.ts";
import { schema } from "@destack/schema";
import type { Table } from "@destack/db";
import { Scope } from "@destack/sync";
import { t } from "@destack/locale";

/** The input fencing an object's scope: the machine the scope moves to. */
const FenceInput = schema.object({
    /** The machine the scope moves to. */
    machine: schema.identifier("machine"),
});

/** The method fencing an object's scope for its move to a machine. */
type FenceScopeMethod<Fence extends string> = Method<{
    kind: "custom";
    permission: Fence;
    input: NoInfer<typeof FenceInput>;
    output: never;
    prepared: never;
    mutates: true;
    table: Table;
    visibility: "installation";
    target: "object";
}>;

/** The method lifting the fence of an object's scope. */
type UnfenceScopeMethod<Fence extends string> = Method<{
    kind: "custom";
    permission: Fence;
    input: never;
    output: never;
    prepared: never;
    mutates: true;
    table: Table;
    visibility: "installation";
    target: "object";
}>;

/** The methods of objects fencing their scope while it moves. */
export type FencingMethodMap<Fence> = [Fence] extends [string]
    ? {
          readonly fenceScope: FenceScopeMethod<Fence>;
          readonly unfenceScope: UnfenceScopeMethod<Fence>;
      }
    : {};

/** Objects fencing the scope they live in while it moves between machines, such as a transfer. */
const fencingTrait: TraitBehavior<TraitPermission> = {
    key: "fencing",
    storages: ["durable"],
    options: (definition) => definition.fencing,
    columns: () => ({}),
    constraints: () => [],
    methods: (options) => ({
        fenceScope: Fencing.fenceScope(options.by),
        unfenceScope: Fencing.unfenceScope(options.by),
    }),
    validate: (_options, object, definition) => {
        // require a type living in a scope it can fence
        if (definition.isScope === true || object.isGlobal) {
            throw new TypeError(`object ${object.name} has no enclosing scope to fence`);
        }
    },
};

/** Fence the scope objects live in while it moves between machines. */
export const fencing = callableTrait("fencing", fencingTrait);

/** The fencing of an object's scope while it moves between machines. */
export const Fencing = {
    /** Declare the method fencing an object's scope for its move to a machine. */
    fenceScope: <const Permission extends string>(
        permission: Permission,
    ): FenceScopeMethod<Permission> =>
        method
            .mutation({
                title: t.context("action")`Fence scope`,
                permission,
                input: FenceInput,
                visibility: "installation",
                isPredicted: false,
            })
            .replace(async (call) => {
                // fence the scope the object lives in for the machine it moves to
                const { authorization } = call;
                const scope = await Scope.object(call.snapshot, call.scope);
                await authorization.fence(scope, call.input.machine);

                return call.target;
            }),

    /** Declare the method lifting the fence of an object's scope. */
    unfenceScope: <const Permission extends string>(
        permission: Permission,
    ): UnfenceScopeMethod<Permission> =>
        method
            .mutation({
                title: t.context("action")`Unfence scope`,
                permission,
                visibility: "installation",
                isPredicted: false,
            })
            .replace(async (call) => {
                // lift the fence of the scope the object lives in
                const { authorization } = call;
                const scope = await Scope.object(call.snapshot, call.scope);
                await authorization.unfence(scope);

                return call.target;
            }),
};
