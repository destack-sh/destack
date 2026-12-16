import type { MethodCall } from "@destack/object";
import { implementPackage } from "@destack/object/server";
import { type ObjectReference, Subject } from "@destack/sync";
import { Comment, comment } from "./object/comment.ts";
import { favorite, LOCATION_BYTES, presence } from "./object/index.ts";
import socialPackage from "./package.ts";
import { SocialError } from "./error/index.ts";

/** The social package's server. */
export default implementPackage(socialPackage, {
    objects: [
        comment.implement({
            methods: {
                create: async (context, next) => {
                    // validate any selection
                    const { selection, thread } = context.input;
                    if (selection !== undefined && selection !== null) {
                        await Comment.requireSelection(context, selection);
                    }

                    // validate any thread
                    if (thread !== undefined && thread !== null) {
                        await Comment.requireThread(context, thread);
                    }

                    return next();
                },

                resolve: async (context) => {
                    // refuse a resolved thread
                    const first = new Comment(context.target).requireFirst();
                    if (first.resolution !== undefined) {
                        throw SocialError.of(
                            "THREAD_BLOCKED",
                            "cannot resolve the thread: already resolved",
                        );
                    }

                    return context.update({
                        resolvedAt: context.now,
                        resolvedBy: Subject.object(context.caller.subject),
                    });
                },

                reopen: async (context) => {
                    // refuse an open thread
                    const first = new Comment(context.target).requireFirst();
                    if (first.resolution === undefined) {
                        throw SocialError.of(
                            "THREAD_BLOCKED",
                            "cannot reopen the thread: already open",
                        );
                    }

                    return context.update({
                        resolvedAt: null,
                        resolvedBy: null,
                    });
                },

                reply: async (context) => {
                    // reply in the comment's thread
                    const target = context.target;
                    const thread = target.thread ?? comment.reference(target.scope, target.id);
                    const [created] = await context.mutate(context.caller, [
                        comment.call("create", {
                            ...comment.in(target.scope),
                            parent: target.parent,
                            thread,
                            body: context.input.body,
                        }),
                    ]);

                    return created;
                },
            },
        }),
        favorite.implement({
            methods: {
                create: async (context, next) => {
                    // answer an existing star, or star the object
                    const [existing] = await context
                        .read(favorite)
                        .findMany({ where: owned(context, context.input.object) });

                    return existing ?? next();
                },
            },
        }),
        presence.implement({
            methods: {
                create: async (context, next) => {
                    // refuse a large place outside text
                    requireLocation(context.input.location);

                    return next();
                },
                update: async (context, next) => {
                    // refuse a large place outside text
                    requireLocation(context.input.location);

                    return next();
                },
                set: async (context, next) => {
                    // refuse a large place outside text
                    requireLocation(context.input.location);

                    return next();
                },
            },
        }),
    ],
});

/** Select the caller's own mark on an object. */
function owned(context: MethodCall, object: ObjectReference) {
    return {
        object: {
            packageId: object.packageId,
            type: object.type,
            scope: object.scope,
            id: object.id,
        },
        owner: { id: context.caller.subject.id },
    };
}

/** Refuse a place outside text past its bytes. */
function requireLocation(location: unknown): void {
    const bytes = new TextEncoder().encode(JSON.stringify(location ?? null)).length;
    if (bytes > LOCATION_BYTES) {
        throw SocialError.of(
            "LOCATION_INVALID",
            `presence location is invalid: must take at most ${LOCATION_BYTES} bytes`,
        );
    }
}
