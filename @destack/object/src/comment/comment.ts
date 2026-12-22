import { intersection, permission, principal, relation, through, union } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { ObjectReference, Subject } from "@destack/sync";
import { type SelectRecord } from "@destack/db";
import { present, schema } from "@destack/schema";
import { defineAction } from "../declare/action.ts";
import { selected } from "../declare/variable.ts";
import { ObjectError } from "../error/error.ts";
import { field, type IdentifierOf } from "../field/field.ts";
import { MethodCall } from "../method/call.ts";
import { defineObject, type ObjectOf } from "../object/object.ts";
import { TextSelection } from "../sequence/anchor.ts";
import { TextSpan } from "../sequence/mark.ts";
import { RICH_TEXT } from "../sequence/rich.ts";
import { Containment } from "../text/chunk.ts";
import { nested } from "../trait/nested.ts";
import { presentable } from "../trait/presentable.ts";
import { tracked } from "../trait/tracked.ts";
import { reaction } from "../reaction/reaction.ts";

/** A thread's resolution: when and by whom. */
export const Resolution = schema.object({
    /** When the thread was resolved. */
    at: schema.number(),
    /** Who resolved it. */
    by: Subject,
});
/** A thread's resolution. */
export type Resolution = schema.Infer<typeof Resolution>;

/** A comment that starts or replies to a thread on any object. */
export const comment = defineObject(
    {
        name: "comment",
        plural: "comments",
        title: t`${plural(argument("count"), { one: "comment", other: "comments" })}`,
        scope: [principal.space],
        fields: {
            /** The author. */
            author: field
                .subject()
                .caller()
                .labeled(t.context("label")`author`),
            /** The text, with its marks and mentions. */
            body: field.text(RICH_TEXT).labeled(t.context("label")`comment`),
            /** The text the thread comments on, on its first comment only. */
            selection: field.json(TextSelection).optional(),
            /** The thread's first comment, absent on the first comment itself. */
            thread: field
                .reference((): ObjectOf<{ identity: "comment" }> => comment, { delete: "cascade" })
                .optional()
                .hidden(),
            /** When the thread was resolved, absent while open. */
            resolvedAt: field.time().optional().hidden(),
            /** Who resolved the thread, absent while open. */
            resolvedBy: field.subject().optional().hidden(),
            /** The number of reactions. */
            reactionCount: field.rollup("count", "reactions").hidden(),
        },
        attachments: [reaction.attach({ by: "comment" })],
        constraints: {
            thread: { kind: "index", on: ["thread"] },
            resolution: {
                kind: "check",
                condition: {
                    OR: [
                        { resolvedAt: { isNull: true }, resolvedBy: { isNull: true } },
                        { resolvedAt: { isNotNull: true }, resolvedBy: { isNotNull: true } },
                    ],
                },
            },
        },
        access: {
            permissions: {
                read: through("parent", "read"),
                comment: through("parent", "comment"),
                write: intersection(relation("author"), through("parent", "comment")),
                resolve: union(permission("write"), through("parent", "write")),
                delete: union(permission("write"), through("parent", "manage")),
            },
            reserved: ["write"],
        },
        on: [{ trait: "authored", by: "read" }],
        traits: [
            tracked({ by: "read" }),
            nested({
                in: "any",
                add: "comment",
                with: [reaction],
            }),
            presentable({ card: ["parent", "author", "body"] }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "comment", fields: ["body", "selection", "thread"] }),
        resolve: method.mutation({
            title: t.context("action")`Resolve`,
            icon: "check",
            permission: "resolve",
        }),
        reopen: method.mutation({
            title: t.context("action")`Reopen`,
            icon: "rotate-ccw",
            permission: "resolve",
        }),
        reply: method.mutation({
            title: t.context("action")`Reply`,
            permission: "comment",
            input: schema.object({
                /** The reply's text. */
                body: schema.array(TextSpan).min(1),
            }),
        }),
        // edit the body through the text's edit method, which the update's permission allows
        update: method.update({ fields: [] }),
        delete: method.delete(),
    }),
).implement({
    methods: {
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
                    throw ObjectError.of(
                        "THREAD_BLOCKED",
                        "cannot reopen the thread: already open",
                    );
                }

                return call.update({ resolvedAt: null, resolvedBy: null });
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
    },
});

/** A comment: its thread and its resolution. */
export class Comment {
    /** The comment's row. */
    readonly row: SelectRecord<typeof comment.table>;

    /** Read a comment from its row. */
    constructor(row: Comment["row"]) {
        this.row = row;
    }

    /** Reference the comment's thread: its first comment. */
    get thread(): ObjectReference {
        return this.row.thread ?? comment.reference(this.row.scope, this.row.id);
    }

    /** Read the thread's resolution, absent while open. */
    get resolution(): Resolution | undefined {
        const { resolvedAt } = this.row;

        return resolvedAt === null
            ? undefined
            : {
                  at: resolvedAt,
                  by: present(this.row.resolvedBy, `the resolver of ${this.row.id}`),
              };
    }

    /** Require the comment to be the first of its thread. */
    requireFirst(): this {
        if (this.row.thread !== null) {
            throw ObjectError.of(
                "FIRST_COMMENT_REQUIRED",
                "thread's first comment is required: only it takes replies and resolves the thread",
            );
        }

        return this;
    }

    /** Require a thread's first comment on the comment's host. */
    static async requireThread(
        context: MethodCall,
        thread: { readonly id: IdentifierOf<typeof comment> },
    ): Promise<void> {
        // read the thread's first comment
        const first = await context.read(comment).findFirst({ where: { id: thread.id } });
        const host = context.requireParent();

        // refuse a missing thread
        if (first === undefined) {
            throw ObjectError.of("THREAD_BLOCKED", `cannot reply: thread '${thread.id}' not found`);
        }
        // refuse a thread on another object
        else if (ObjectReference.key(first.parent) !== ObjectReference.key(host)) {
            throw ObjectError.of("THREAD_BLOCKED", "cannot reply: the thread is on another object");
        }

        // refuse a reply as a thread
        new Comment(first).requireFirst();
    }

    /** Require a selection within a text field of the comment's host. */
    static async requireSelection(context: MethodCall, selection: TextSelection): Promise<void> {
        // find the host's type and the selected elements
        const host = context.requireParent();
        const type = present(
            context.objects.find((object) => object.policy.is(host)),
            `the type of ${host.type} ${host.id}`,
        );
        const elements = [selection.anchor, selection.head].flatMap((edge) =>
            "element" in edge ? [edge.element] : [],
        );

        // refuse unknown fields
        if (!type.text.includes(selection.field)) {
            throw ObjectError.of(
                "TEXT_FIELD_INVALID",
                `text field '${selection.field}' is invalid: unknown to ${host.type}`,
            );
        }

        // skip a selection of the text's edges only
        if (elements.length === 0) {
            return;
        }

        // refuse elements the host's text lacks
        const asked = type.call("contains", {
            ...type.target(host),
            field: selection.field,
            elements,
        });
        const { isContained } = Containment.parse(await context.query(context.caller, asked));
        if (!isContained) {
            throw ObjectError.of(
                "SELECTION_INVALID",
                `selection in '${selection.field}' is invalid: unknown to the host text`,
            );
        }
    }
}

/** Reply in a comment's thread. */
export const answer = defineAction({
    name: "comment.reply",
    title: t.context("action")`Reply`,
    icon: "reply",
    input: { comments: selected(comment), text: schema.string().min(1) },
    call: ({ comments, text }) => comments.prepare("reply", { body: [{ text }] }),
});
