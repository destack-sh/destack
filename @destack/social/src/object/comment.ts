import { space } from "@destack/account/object";
import { intersection, permission, relation, through, union } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { ObjectReference, Subject } from "@destack/sync";
import { type SelectRecord } from "@destack/db";
import { defineNotification } from "@destack/notification/declare";
import {
    type IdentifierOf,
    MethodCall,
    Containment,
    defineObject,
    field,
    type ObjectOf,
    RICH_TEXT,
    TextSelection,
    TextSpan,
    tracked,
    presentable,
} from "@destack/object";
import { present, schema } from "@destack/schema";
import { SocialError } from "../error/index.ts";
import { reaction } from "./reaction.ts";
import { defineAction, nested, selected } from "@destack/object";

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
        scope: space,
        fields: {
            /** The author. */
            author: field.subject().caller(),
            /** The text, with its marks and mentions. */
            body: field.text(RICH_TEXT),
            /** The text the thread comments on, on its first comment only. */
            selection: field.json(TextSelection).optional(),
            /** The thread's first comment, absent on the first comment itself. */
            thread: field
                .reference((): ObjectOf<{ identity: "comment" }> => comment, { delete: "cascade" })
                .optional(),
            /** When the thread was resolved, absent while open. */
            resolvedAt: field.time().optional(),
            /** Who resolved the thread, absent while open. */
            resolvedBy: field.subject().optional(),
            /** The number of reactions. */
            reactionCount: field.rollup("count", "reactions"),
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
        },
        traits: [
            tracked({ by: "read" }),
            nested({ in: "any", add: "comment", on: { trait: "authored", by: "read" } }),
            presentable({ card: ["parent", "author", "body"] }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "comment", fields: ["body", "selection", "thread"] }),
        resolve: method.mutation({ title: t.context("action")`Resolve`, permission: "resolve" }),
        reopen: method.mutation({ title: t.context("action")`Reopen`, permission: "resolve" }),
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
);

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
            throw SocialError.of(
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
            throw SocialError.of("THREAD_BLOCKED", `cannot reply: thread '${thread.id}' not found`);
        }
        // refuse a thread on another object
        else if (ObjectReference.key(first.parent) !== ObjectReference.key(host)) {
            throw SocialError.of("THREAD_BLOCKED", "cannot reply: the thread is on another object");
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
            throw SocialError.of(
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
            throw SocialError.of(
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

/** Reply in the notified comment's thread from a notification, typing the reply. */
const answerInThread = {
    action: answer,
    text: { placeholder: "Reply", button: "Send" },
} as const;

/** A comment starts a thread on an object the recipient takes part in. */
export const thread = defineNotification({
    name: "thread",
    title: t.context("title")`Threads`,
    description: t`Someone starts a comment thread on something you take part in.`,
    interruption: "active",
    content: { title: t`New thread on ${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# thread", other: "# threads" })}`,
    actions: [answerInThread],
    on: {
        object: comment,
        when: { field: "thread", is: null },
        audience: { kind: "subscribers", level: "participating", via: ["parent"] },
    },
});

/** A comment replies in a thread the recipient takes part in. */
export const reply = defineNotification({
    name: "reply",
    title: t.context("title")`Replies`,
    description: t`Someone replies in a comment thread you take part in.`,
    interruption: "active",
    content: { title: t`New reply on ${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# reply", other: "# replies" })}`,
    actions: [answerInThread],
    on: {
        object: comment,
        when: "create",
        audience: { kind: "subscribers", level: "participating", via: ["thread"] },
    },
});
