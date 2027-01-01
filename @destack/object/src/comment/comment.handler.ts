import { defineHandler } from "../declare/handler.ts";
import { Subject } from "@destack/sync";
import { ObjectError } from "../error/error.ts";
import { comment, Comment } from "./comment.ts";

/** Write and resolve comments. */
export default defineHandler(comment, {
    create: {
        handle: async (call, next) => {
            // validate any selection and thread, at the home that reads the host
            const { selection, thread } = call.input;
            if (!call.isPredicted && selection !== undefined && selection !== null) {
                await Comment.requireSelection(call, selection);
            }
            if (!call.isPredicted && thread !== undefined && thread !== null) {
                await Comment.requireThread(call, thread);
            }

            return next(call);
        },
    },
    resolve: {
        handle: async (call) => {
            // refuse a resolved thread
            const first = new Comment(call.target).requireFirst();
            if (first.resolution !== undefined) {
                throw ObjectError.of(
                    "THREAD_BLOCKED",
                    "cannot resolve the thread: already resolved",
                );
            }

            return call.update({
                resolvedAt: call.now,
                resolvedBy: Subject.object(call.caller.subject),
            });
        },
    },
    reopen: {
        handle: async (call) => {
            // refuse an open thread
            const first = new Comment(call.target).requireFirst();
            if (first.resolution === undefined) {
                throw ObjectError.of("THREAD_BLOCKED", "cannot reopen the thread: already open");
            }

            return call.update({ resolvedAt: null, resolvedBy: null });
        },
    },
    move: {
        handle: async (call) => {
            new Comment(call.target).requireFirst();

            return call.update({ place: call.input.place });
        },
    },
    reply: {
        handle: async (call) => {
            // reply in the comment's thread
            const target = call.target;
            const thread = target.thread ?? call.object.reference(target.scope, target.id);
            const [created] = await call.mutate(call.caller, [
                call.object.call("create", {
                    ...call.object.in(target.scope),
                    parent: target.parent,
                    thread,
                    body: call.input.body,
                }),
            ]);

            // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the create returns a comment, the target's own type
            return created as typeof target;
        },
    },
});
