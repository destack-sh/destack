import { ObjectReference, Subject } from "@destack/sync";
import { schema } from "@destack/schema";
import { PermissionReference } from "../declare/permission.ts";

/** Whether a caller has a permission on one object, and until when. */
export const Decision = schema.object({
    /** Whether the caller has the permission. */
    isAllowed: schema.boolean(),
    /** The next time the decision may change by itself, absent if only access changes can. */
    until: schema.number().int().exactOptional(),
});
/** Whether a caller has a permission on one object, and until when. */
export type Decision = schema.Infer<typeof Decision>;

/** The gate that refuses a request before any tuple: grant, elevation, suspension or scope. */
export const Gate = schema.enum(["grant", "elevation", "suspended", "outside"]);
/** Why a caller's request cannot have a permission on a row at all, before any tuple. */
export type Gate = schema.Infer<typeof Gate>;

/** Why one tuple fails to allow the caller. */
export const TupleFailure = schema.enum([
    "subject",
    "role",
    "pending",
    "expired",
    "linkDigest",
    "member",
    "arrow",
]);
/** Why one tuple fails to allow the caller. */
export type TupleFailure = schema.Infer<typeof TupleFailure>;

/** The kinds of step from a permission toward a tuple. */
export const ExplanationStepKind = schema.enum([
    "permission",
    "relation",
    "role",
    "through",
    "contained",
    "owner",
]);
/** The kinds of step from a permission toward a tuple. */
export type ExplanationStepKind = schema.Infer<typeof ExplanationStepKind>;

/** One step from a permission toward a tuple, on an object. */
export const ExplanationStep = schema.object({
    /** The kind of step. */
    kind: ExplanationStepKind,
    /** The permission, relation, role or arrow the step follows. */
    name: schema.string(),
    /** The object the step sits on. */
    object: ObjectReference,
});
/** One step from a permission toward a tuple. */
export type ExplanationStep = schema.Infer<typeof ExplanationStep>;

/** One node of an explained permission tree, as access decides it. */
export type ExplanationNode =
    | {
          /** Allow when some node allows, or every node. */
          readonly kind: "some" | "all";
          /** Whether the node allows the caller. */
          readonly isAllowed: boolean;
          /** The nodes it combines. */
          readonly nodes: readonly ExplanationNode[];
      }
    | {
          /** Allow when the first node allows and the second does not. */
          readonly kind: "except";
          /** Whether the node allows the caller. */
          readonly isAllowed: boolean;
          /** The allowing node. */
          readonly include: ExplanationNode;
          /** The refusing node. */
          readonly exclude: ExplanationNode;
      }
    | {
          /** Allow one subject through a path of steps. */
          readonly kind: "tuple";
          /** Whether the node allows the caller. */
          readonly isAllowed: boolean;
          /** The steps from the permission to the tuple. */
          readonly steps: readonly ExplanationStep[];
          /** The subject the tuple allows. */
          readonly subject: Subject;
          /** Why the tuple fails to allow the caller, absent when it allows it. */
          readonly failure?: TupleFailure;
      }
    | {
          /** Allow by a condition over the row or the request, or as a member of the scope. */
          readonly kind: "condition";
          /** Whether the node allows the caller. */
          readonly isAllowed: boolean;
          /** What the condition reads. */
          readonly on: "resource" | "context" | "member";
      };

/** One node of an explained permission tree, as access decides it. */
export const ExplanationNode: schema.Schema<ExplanationNode> = schema.lazy(() =>
    schema.union([
        schema.object({
            kind: schema.enum(["some", "all"]),
            isAllowed: schema.boolean(),
            nodes: schema.array(ExplanationNode),
        }),
        schema.object({
            kind: schema.literal("except"),
            isAllowed: schema.boolean(),
            include: ExplanationNode,
            exclude: ExplanationNode,
        }),
        schema.object({
            kind: schema.literal("tuple"),
            isAllowed: schema.boolean(),
            steps: schema.array(ExplanationStep),
            subject: Subject,
            failure: TupleFailure.exactOptional(),
        }),
        schema.object({
            kind: schema.literal("condition"),
            isAllowed: schema.boolean(),
            on: schema.enum(["resource", "context", "member"]),
        }),
    ]),
);

/** Whether and why a caller has a permission on one object. */
export const Explanation = schema.object({
    /** The permission explained. */
    permission: PermissionReference,
    /** The object explained. */
    object: ObjectReference,
    /** Whether the caller has the permission. */
    isAllowed: schema.boolean(),
    /** The gate the request fails before any tree. */
    gate: Gate.exactOptional(),
    /** The permission's tree on the object, without other subjects' tuples. */
    tree: ExplanationNode,
    /** The paths that grant the permission to other subjects, without naming them. */
    paths: schema.array(schema.array(ExplanationStep)),
    /** The names of the roles that give the permission on the object. */
    roles: schema.array(schema.string()),
});
/** Whether and why a caller has a permission on one object. */
export type Explanation = schema.Infer<typeof Explanation>;
