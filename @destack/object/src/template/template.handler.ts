import { defineHandler } from "../declare/handler.ts";
import { present, Timing, TimeZone } from "@destack/schema";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import { template } from "./template.ts";

/** Use a template: by hand, as a default, or as its timing repeats. */
export default defineHandler(template, {
    create: async (context, next) => {
        // take the type from the root, which the template creates objects of
        const { packageId, type } = context.input.root;

        return await next(context.with({ input: { ...context.input, of: { packageId, type } } }));
    },
    setDefault: async (call) => {
        // clear the default of its type, then make the template its default
        const current = await call.read(template.table).findFirst({
            where: { scope: call.scope, of: call.target.of, isDefault: true },
        });
        if (current !== undefined && current.id !== call.target.id) {
            await call.at(current).update({ isDefault: false });
        }

        return await call.update({ isDefault: true });
    },
    repeat: async (call) => {
        // check the timing, then take its next occurrence, stopping without one
        const timing = call.input.timing ?? null;
        if (timing !== null) {
            Timing.require(timing);
        }
        const nextAt = timing === null ? null : (Timing.following(timing, call.now) ?? null);

        return await call.update({ timing, nextAt });
    },
    use: async (call) => {
        // read the template's type and root
        const { id, scope, of, root, values, timing } = call.target;
        const type = present(
            call.type(ObjectTypeReference.parse(of)),
            `the type of template '${id}'`,
        );
        const copied = present(
            await call.read(type).findFirst({
                where: { id: ObjectReference.parse(root).id },
                ...type.lifecycle.everyPhase,
            }),
            `the root of template '${id}'`,
        );

        // create from it, giving the root's created values the template leaves alone
        const given = Object.fromEntries(
            type.created.flatMap((name) =>
                name === "id" || Object.hasOwn(values, name) ? [] : [[name, copied[name]]],
            ),
        );

        // start a timed object at this occurrence, as long as its root
        const timeZone = timing !== null && "timezone" in timing ? timing.timezone : TimeZone.utc;
        const moment = { now: call.now, timeZone };
        const placed = type.timed?.move(copied, call.now, moment) ?? {};
        await call.mutate(call.self, [
            type.call("create", {
                ...given,
                ...placed,
                ...type.in(scope),
                template: template.reference(scope, id),
            }),
        ]);

        // move on to the following occurrence, none once it ends
        const nextAt = timing === null ? null : (Timing.following(timing, call.now) ?? null);

        return await call.update({ nextAt });
    },
    clearDefault: async (call) => await call.update({ isDefault: false }),
});
