import { defineHandler } from "../declare/handler.ts";
import { ObjectError } from "../error/error.ts";
import { Branch } from "./branch.ts";
import { branch, branchType } from "./object.ts";

/** Change a branch. */
export default defineHandler(branch, {
    create: async (call, next) => {
        // start the branch at the mutation's base position
        const position = call.base;

        return next(call.with({ input: { ...call.input, base: position, built: position } }));
    },
    push: async (call) => {
        // refuse a closed branch and calls the served types refuse
        const target = branchType.requireOpen(call.target);
        for (const entry of call.input.calls) {
            branchType.resolve(call.objects, entry, call.scope);
        }

        // append the calls and replay only them over the branch's rows
        const opened = new Branch(branchType, call, target.id);
        const appended = await opened.append(call, call.input.calls);

        return call.update(await opened.build(call, target, appended, await opened.rows()));
    },
    merge: {
        expand: async (context) => [
            ...(await new Branch(branchType, context, context.target.id).entries()).values(),
        ],
        handle: async (context) => {
            // refuse calls pushed after the server's expansion read them
            const target = branchType.requireOpen(context.target);
            const opened = new Branch(branchType, context, target.id);
            const expansion = context.expansion;
            if (expansion !== undefined && (await opened.count()) !== expansion.length) {
                throw ObjectError.of(
                    "MERGE_BLOCKED",
                    "cannot merge the branch: has calls the merge did not run",
                );
            }

            // drop the rows the merge wrote for real and close the branch
            await opened.store(context, []);

            return context.update({ state: "merged" });
        },
    },
    pick: {
        expand: async (context) => [
            ...(
                await new Branch(branchType, context, context.target.id).entries(
                    context.input.positions,
                )
            ).values(),
        ],
        handle: async (context) => {
            // remove the calls the expansion ran, refusing those it did not read
            const target = branchType.requireOpen(context.target);
            const opened = new Branch(branchType, context, target.id);
            await opened.remove(context, context.input.positions);

            // replay the rest over the main line, which now holds the picked calls' changes
            return context.update(
                await opened.build(context, target, [...(await opened.entries()).values()], []),
            );
        },
    },
    drop: async (call) => {
        // remove the calls, then replay the rest over the main line
        const target = branchType.requireOpen(call.target);
        const opened = new Branch(branchType, call, target.id);
        await opened.remove(call, call.input.positions);

        return call.update(
            await opened.build(call, target, [...(await opened.entries()).values()], []),
        );
    },
    discard: async (call) => {
        // drop the branch's rows and close it
        const target = branchType.requireOpen(call.target);
        await new Branch(branchType, call, target.id).store(call, []);

        return call.update({ state: "discarded" });
    },
    rebuild: async (call) => {
        // leave a closed branch without rows
        const target = call.target;
        const opened = new Branch(branchType, call, target.id);
        if (target.state !== "open") {
            await opened.store(call, []);

            return call.update({ built: call.base });
        }

        // replay every call over the main line

        return call.update(
            await opened.build(call, target, [...(await opened.entries()).values()], []),
        );
    },
});
