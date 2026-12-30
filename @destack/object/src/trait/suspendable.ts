import { Subject } from "@destack/sync";
import { type Method, type MethodVisibility } from "../method/method.ts";
import { method } from "../method/builder.ts";
import { ObjectError } from "../error/error.ts";
import { field } from "../field/field.ts";
import type { TraitPermission, TraitBehavior } from "./trait.ts";
import { callableTrait } from "./trait.ts";
import { t } from "@destack/locale";

/** The methods suspendable objects take. */
export type SuspendableMethodMap<Definition> = Definition extends SuspendableDefinition
    ? {
          readonly suspend: Method<{
              kind: "custom";
              permission: Definition["by"];
              mutates: true;
          }>;
          readonly resume: Method<{
              kind: "custom";
              permission: ResumePermission<Definition>;
              mutates: true;
          }>;
      }
    : {};

/** The permission resuming needs: the one `resume` sets, else `by`. */
type ResumePermission<Definition extends SuspendableDefinition> = Definition extends {
    readonly resume: infer Resume extends string;
}
    ? Resume
    : Definition["by"];

/** The field recording when an object was suspended. */
const SUSPENSION_FIELDS = {
    /** The time the object was suspended, absent while it runs. */
    suspendedAt: field
        .time()
        .optional()
        .readOnly()
        .labeled(t.context("label")`suspended`),
};

/** The fields of a suspendable object, none without the trait. */
export type SuspensionFieldMap<Definition> = Definition extends SuspendableDefinition
    ? typeof SUSPENSION_FIELDS
    : {};

/** Who suspends, resumes and reads an object's suspension, and where the methods show. */
export interface SuspendableDefinition<
    Permission extends string = string,
> extends TraitPermission<Permission> {
    /** The permission resuming the object, `by` when absent. */
    readonly resume?: Permission;
    /** The permission reading when the object was suspended, anyone reading it by default. */
    readonly read?: Permission;
    /** Where the methods show, everywhere by default. */
    readonly visibility?: MethodVisibility;
}

/** Objects that can be suspended. */
const suspendableTrait: TraitBehavior<SuspendableDefinition> = {
    key: "suspendable",
    storages: ["durable"],
    options: (definition) => definition.suspendable,
    fields: (options) =>
        options.read === undefined
            ? SUSPENSION_FIELDS
            : { suspendedAt: SUSPENSION_FIELDS.suspendedAt.guard({ read: options.read }) },
    columns: () => ({}),
    constraints: () => [],
    methods: (options) => ({
        suspend: Suspendable.method("suspend", options),
        resume: Suspendable.method("resume", options),
    }),
};

/** Let objects be suspended. */
export const suspendable = callableTrait("suspendable", suspendableTrait);

/** The column, methods and changes between a running object and a suspended one. */
export const Suspendable = {
    /** Report whether a suspendable object's row is suspended. */
    isSuspended(row: Readonly<Record<string, unknown>>): boolean {
        return row["suspendedAt"] !== null;
    },

    /** Declare the method suspending or resuming an object, undone by the other. */
    method<const Permission extends string>(
        kind: "suspend" | "resume",
        options: SuspendableDefinition<Permission>,
    ): Method<{ kind: "custom"; permission: Permission; mutates: true }> {
        // title it by its kind, and undo it by the other kind
        const inverse = kind === "suspend" ? "resume" : "suspend";
        const { by, resume = by, visibility } = options;
        const title =
            kind === "suspend" ? t.context("action")`Suspend` : t.context("action")`Resume`;

        return method
            .mutation({
                title,
                icon: kind === "suspend" ? "circle-pause" : "circle-play",
                permission: kind === "suspend" ? by : resume,
                inverse,
                isPredicted: false,
                ...(visibility === undefined ? {} : { visibility }),
            })
            .replace(async (call) => {
                // refuse a caller suspending itself, which could leave none to resume it
                const reference = call.reference();
                if (kind === "suspend" && Subject.same(call.caller.subject, reference)) {
                    throw ObjectError.of(
                        "SUSPENSION_INVALID",
                        `suspension of ${call.object.name} '${reference.id}' is invalid: a caller cannot suspend itself`,
                    );
                }

                // record it on the row
                const target = await call.update({
                    suspendedAt: kind === "suspend" ? call.now : null,
                });

                // record it on a scope whose home is here
                const store = call.execution;
                const isHome =
                    call.object.declared.isScope === true &&
                    (await store.store.authorizer.chain.isHome(
                        store.transaction.view(),
                        reference.id,
                    ));
                if (isHome) {
                    await call.authorization[kind](reference);
                }

                return target;
            });
    },
};
