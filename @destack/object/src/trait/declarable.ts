import { AccessError, Manager } from "@destack/access";
import { schema } from "@destack/schema";
import { argument, t } from "@destack/locale";
import { MethodBuilder } from "../method/builder.ts";
import type { ManagedTable } from "./record.ts";
import { callableTrait } from "./trait.ts";

/** The method declarations of records a stack declaration can manage. */
const managerMethod = new MethodBuilder<ManagedTable>();

/** What a detach or an attach hands over: some declared fields, else the whole record. */
const Detachment = schema.object({
    /** The declared fields, absent for the whole record. */
    fields: schema.array(schema.string().min(1)).min(1).exactOptional(),
});

/** Let stacks declare the objects, filling the listed create input fields. */
export const declarable = callableTrait("declarable", {});

/** The methods of records a stack declaration manages: detaching them and attaching them again. */
export const Declarable = {
    /** Stop the declaration managing a record, or only some of its declared fields. */
    detach: managerMethod
        .mutation({
            title: t.context("action")`Stop syncing`,
            success: t`${argument("objects")} no longer syncs`,
            failure: t`Could not stop syncing ${argument("objects")}`,
            icon: "refresh-cw-off",
            permission: "manage",
            input: Detachment,
        })
        .handle(async (context) => {
            // refuse a record no declaration manages, and leave a detached one as it is
            const { target } = context;
            const { fields } = context.input;
            if (target.managerInstallationId === null) {
                throw AccessError.of(
                    "DECLARATION_BLOCKED",
                    `cannot detach ${context.object.name} '${target.id}': missing declaration`,
                );
            } else if (!Manager.isManaged(target)) {
                return target;
            }
            // detach declared fields, refusing a field no declaration sets
            else if (fields !== undefined) {
                const declared = context.object.declaredFields();
                const undeclared = fields.find((field) => !declared.has(field));
                if (undeclared !== undefined) {
                    throw AccessError.of(
                        "DECLARATION_BLOCKED",
                        `cannot detach '${undeclared}' of ${context.object.name} '${target.id}': not set by its declaration`,
                    );
                }
                const detached = [...new Set([...target.detachedFields, ...fields])].toSorted();

                return context.updateStatus({ detachedFields: detached });
            }

            return context.updateStatus({ detachedAt: context.now });
        }),

    /** Hand a record or detached fields back to its declaration, which applies them again. */
    attach: managerMethod
        .mutation({
            title: t.context("action")`Sync again`,
            success: t`${argument("objects")} syncs again`,
            failure: t`Could not sync ${argument("objects")} again`,
            icon: "refresh-cw",
            permission: "manage",
            input: Detachment,
        })
        .handle(async (context) => {
            // refuse a record no declaration manages
            const { target } = context;
            const { fields } = context.input;
            if (target.managerInstallationId === null) {
                throw AccessError.of(
                    "DECLARATION_BLOCKED",
                    `cannot attach ${context.object.name} '${target.id}': missing declaration`,
                );
            }
            // attach detached fields
            else if (fields !== undefined) {
                const detached = target.detachedFields.filter((field) => !fields.includes(field));

                return context.updateStatus({ detachedFields: detached });
            }
            // leave an attached record as it is
            else if (Manager.isManaged(target)) {
                return target;
            }

            return context.updateStatus({ detachedAt: null });
        }),
};
