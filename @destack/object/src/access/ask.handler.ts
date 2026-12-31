import { defineHandler } from "../declare/handler.ts";
import { Role } from "@destack/access";
import { ObjectError } from "../error/error.ts";
import { Shareable } from "../trait/shareable.ts";
import { relationship } from "./relationship.ts";
import { accessRequest, REQUEST_ROLES } from "./ask.ts";

/** Ask for access to an object, and share it on approval. */
export default defineHandler(accessRequest, {
    create: async (context, next) => {
        // require a role below owner
        const { object, role: asked = Role.VIEWER } = context.input;
        if (!REQUEST_ROLES.some(({ role: each }) => each.id === asked.id)) {
            throw ObjectError.of(
                "INPUT_INVALID",
                `role '${asked.id}' is invalid: must be viewer, commenter or editor`,
                {
                    data: { issues: [] },
                },
            );
        }

        // require an object people share through roles
        const type = context.requireType(object);
        if (Shareable.of(type.declared) === undefined) {
            throw ObjectError.of(
                "OBJECT_INVALID",
                `object '${object.id}' is invalid: must be shared by role`,
            );
        }

        // require the object, outside the trash
        const found = await context.read(type.table).findFirst({ where: { id: object.id } });
        const phase = found && type.lifecycle.phase(found, context.now);
        if (phase === undefined || phase === "trashed" || phase === "deleting") {
            throw ObjectError.of("OBJECT_NOT_FOUND", `${object.type} '${object.id}' not found`);
        }

        // open an answered request again, with the role asked for now
        const row = await next();
        if (row.state !== "open") {
            return await context.at(row).update({ state: "open", role: asked });
        }
        // refuse to change the role of an open one, which its approver may be reading
        else if (row.role.id !== asked.id) {
            throw ObjectError.of("OBJECT_BLOCKED", `cannot change request '${row.id}': it is open`);
        }

        return row;
    },
    approve: async (context, next) => {
        // share the object as the approver, with the role asked for
        const { object, role: asked, requester } = context.target;
        await context.mutate(context.caller, [
            relationship.call("create", {
                object: { ...object, scope: context.scope },
                role: asked,
                subject: requester,
            }),
        ]);

        return await next();
    },
});
