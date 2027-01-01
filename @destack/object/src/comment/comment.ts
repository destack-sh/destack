import { intersection, permission, principal, relation, through, union } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { ObjectReference, ObjectTypeReference, Subject } from "@destack/sync";
import { type SelectRecord } from "@destack/db";
import { nth, present, schema } from "@destack/schema";
import { defineAction } from "../declare/action.ts";
import { selected } from "../declare/variable.ts";
import { ObjectError } from "../error/error.ts";
import { field, type IdentifierOf } from "../field/field.ts";
import { BATCH_LIMIT } from "../method/builder.ts";
import { MethodCall } from "../method/call.ts";
import { Step } from "../method/step.ts";
import { defineObject, type ObjectOf, type ObjectType } from "../object/object.ts";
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

/** A point between the objects on a host, such as an empty spot of a canvas. */
export const PointSelection = schema
    .object({
        /** The selection's kind. */
        kind: schema.literal("point"),
        /** The distance from the left, in the host's own pixels. */
        x: schema.number(),
        /** The distance from the top, in the host's own pixels. */
        y: schema.number(),
    })
    .readonly();
/** A point between the objects on a host, such as an empty spot of a canvas. */
export type PointSelection = schema.Infer<typeof PointSelection>;

/** Where the card of a thread stands, from the top left of what the thread comments on. */
export const CommentPlace = schema.object({
    /** The distance to the right, in the host's own pixels. */
    x: schema.number(),
    /** The distance down, in the host's own pixels. */
    y: schema.number(),
});
/** Where the card of a thread stands, from the top left of what the thread comments on. */
export type CommentPlace = schema.Infer<typeof CommentPlace>;

/** Some objects on a host, such as shapes of a canvas. */
export const ObjectSelection = schema
    .object({
        /** The selection's kind. */
        kind: schema.literal("objects"),
        /** The objects, at most as many as one bulk call changes. */
        objects: schema.array(ObjectReference).min(1).max(BATCH_LIMIT).readonly(),
    })
    .readonly();
/** Some objects on a host, such as shapes of a canvas. */
export type ObjectSelection = schema.Infer<typeof ObjectSelection>;

/** What a thread comments on within its host: a range of a text, some objects or a point. */
export type CommentSelection = TextSelection | ObjectSelection | PointSelection;

/** What a thread comments on within its host: a range of a text, some objects or a point. */
export const CommentSelection: schema.Schema<CommentSelection> = schema.union([
    TextSelection,
    ObjectSelection,
    PointSelection,
]);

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
            /** The text, objects or point the thread comments on, on its first comment only. */
            selection: field.json(CommentSelection).optional(),
            /** The thread's first comment, absent on the first comment itself. */
            thread: field
                .reference((): ObjectOf<{ identity: "comment" }> => comment, { delete: "cascade" })
                .optional()
                .hidden(),
            /** Where the thread's card stands on its host, absent while folded into a bubble. */
            place: field.json(CommentPlace).optional().hidden(),
            /** When the thread was resolved, absent while open. */
            resolvedAt: field.time().optional().hidden(),
            /** Who resolved the thread, absent while open. */
            resolvedBy: field.subject().optional().hidden(),
            /** The number of reactions. */
            reactionCount: field.rollup("count", "reactions").hidden(),
        },
        attachments: [reaction.attach({ by: "comment" })],
        constraints: {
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
            success: t.context("label")`Thread resolved`,
            failure: t`Could not resolve the thread`,
            icon: "check",
            permission: "resolve",
            inverse: "reopen",
            isRemoval: true,
        }),
        reopen: method.mutation({
            title: t.context("action")`Reopen`,
            success: t.context("label")`Thread reopened`,
            failure: t`Could not reopen the thread`,
            icon: "rotate-ccw",
            permission: "resolve",
            inverse: "resolve",
        }),
        reply: method.mutation({
            title: t.context("action")`Reply`,
            success: t.context("label")`Reply sent`,
            failure: t`Could not send the reply`,
            icon: "reply",
            permission: "comment",
            input: schema.object({
                /** The reply's text. */
                body: schema.array(TextSpan).min(1),
            }),
        }),
        // edit the body through the text's edit method, which the update's permission allows
        update: method.update({ fields: [] }),
        move: method.mutation({
            title: t.context("action")`Move`,
            failure: t`Could not move the comment`,
            icon: "move",
            permission: "comment",
            input: schema.object({
                /** Where the thread's card stands now, null to fold it. */
                place: CommentPlace.nullable(),
            }),
            inverse: (step) => [
                Step.record(step, "move", { ...step.input, place: step.before?.["place"] ?? null }),
            ],
        }),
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

    /** Report whether a selection is in a text. */
    static isText(selection: CommentSelection | null): selection is TextSelection {
        return selection !== null && selection.kind !== "objects" && selection.kind !== "point";
    }

    /** Require a selection within the comment's host. */
    static async requireSelection(context: MethodCall, selection: CommentSelection): Promise<void> {
        // find the host's type
        const host = context.requireParent();
        const type = present(
            context.objects.find((object) => object.policy.is(host)),
            `the type of ${host.type} ${host.id}`,
        );

        // check objects
        if (selection.kind === "objects") {
            await Comment.#requireObjects(context, type, selection.objects);
        }
        // refuse a point on a host without objects
        else if (selection.kind === "point") {
            if (context.execution.store.relations.history(type).length === 0) {
                throw ObjectError.of(
                    "SELECTION_INVALID",
                    `selection of a point is invalid: ${host.type} '${host.id}' has no objects`,
                );
            }
        }
        // check a text
        else {
            await Comment.#requireText(context, type, selection);
        }
    }

    /** Require references to objects on the comment's host. */
    static async #requireObjects(
        context: MethodCall,
        type: ObjectType,
        references: readonly ObjectReference[],
    ): Promise<void> {
        // read the relations of the host
        const host = context.requireParent();
        const relations = context.execution.store.relations.history(type);

        // check the objects of each type together
        const groups = Map.groupBy(references, (reference) => ObjectTypeReference.key(reference));
        for (const group of groups.values()) {
            // find the selected objects of the host
            const related = relations.find((each) =>
                group.every(
                    (reference) => reference.scope === host.scope && each.type.isTypeOf(reference),
                ),
            );
            const identifiers = [...new Set(group.map(({ id }) => id))];
            const found =
                related === undefined
                    ? []
                    : await context.read(related.type).findMany({
                          where: {
                              id: { in: identifiers },
                              [related.reference]: { id: host.id },
                          },
                      });

            // refuse objects the host lacks
            if (found.length < identifiers.length) {
                const { type: name } = nth(group, 0);
                throw ObjectError.of(
                    "SELECTION_INVALID",
                    `selection of '${name}' is invalid: unknown to ${host.type} '${host.id}'`,
                );
            }
        }
    }

    /** Require a selection within a text field of the comment's host. */
    static async #requireText(
        context: MethodCall,
        type: ObjectType,
        selection: TextSelection,
    ): Promise<void> {
        // read the selected elements
        const host = context.requireParent();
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
