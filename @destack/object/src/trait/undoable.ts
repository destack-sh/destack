import { TABLE } from "@destack/db";
import { t } from "@destack/locale";
import { schema } from "@destack/schema";
import { type Call, ObjectTypeReference, RequestId } from "@destack/sync";
import { ObjectError } from "../error/error.ts";
import { defineMethod } from "../method/method.ts";
import type { ObjectType } from "../object/object.ts";
import type { Procedure, ReplayFields, TargetFields } from "../method/procedure.ts";
import { Step, StoredStep } from "../method/step.ts";

/** What an undo answers: nothing. */
const UNDO_RESULT = schema.null();

/** The request an undo inverts. */
const REQUEST_FIELDS = { request: RequestId.schema };

/** The procedures undoing derives. */
export type UndoableProcedures<Object extends ObjectType> = {
    undo: Procedure<
        schema.Object<TargetFields<Object> & ReplayFields<Object> & typeof REQUEST_FIELDS>,
        typeof UNDO_RESULT
    >;
};

/** The verbs that undo a caller's earlier requests on an object. */
export const Undoable = {
    /** Invert a call through the calls it nests alone, such as one that only records others. */
    nested: (): readonly Call[] => [],

    /**
     * Undo a request of the caller's on this object, inverting each call it ran, newest first.
     *
     * The caller undoes only their own requests, which already needed their permissions.
     * Each inverse call then authorizes itself, so undo needs only read.
     * An undo that takes nothing back is refused.
     */
    undo: defineMethod<{
        kind: "undo";
        permission: "read";
        output: typeof UNDO_RESULT;
        mutates: true;
        target: "id";
    }>({
        title: t.context("action")`Undo`,
        kind: "undo",
        permission: "read",
        mutates: true,
        isPredicted: true,
        target: "id",
        result: "value",
        procedure: (_name, schemas) => ({
            route: { method: "POST", path: "/{id}/undo" },
            input: schemas.target.extend({ ...schemas.replay, ...REQUEST_FIELDS }),
            output: UNDO_RESULT,
        }),
        handler: async (context) => {
            // read the caller's request, refusing another caller's or another object's
            const { id } = context;
            const request = RequestId.schema.parse(context.input["request"]);
            const stored = await context.steps(request);
            const steps = stored?.map((each) => resolve(context.type(each.object), each, request));
            const [root] = steps ?? [];
            const isElsewhere =
                root !== undefined &&
                (ObjectTypeReference.key(root.object.typeReference) !==
                    ObjectTypeReference.key(context.object.typeReference) ||
                    Step.id(root) !== id);
            if (steps === undefined || root === undefined || isElsewhere) {
                throw ObjectError.of("REQUEST_NOT_FOUND", `request '${request}' not found`);
            }

            // invert each step newest first, against its object's row now
            let inverted = 0;
            for (const step of steps.toReversed()) {
                const target = Step.id(step);
                const table = step.object.table;
                const row =
                    target === undefined
                        ? undefined
                        : await context.transaction.row(table, { id: target });
                const current = row ? table[TABLE].encodeRecord(row) : undefined;

                // leave a call only the home runs to it in a prediction
                const calls = Step.inverse(step, current, context.now).filter(
                    ({ type, method }) =>
                        !context.isPredicted ||
                        context.type(type)?.method(method).isPredicted !== false,
                );
                await context.mutate(context.caller, calls);
                inverted += calls.length;
            }

            // refuse an undo that takes nothing back, once at the home
            if (inverted === 0 && !context.isPredicted) {
                throw ObjectError.of(
                    "REQUEST_CONFLICT",
                    `cannot undo request '${request}': it left nothing to take back`,
                );
            }

            return null;
        },
    }),
};

/** Resolve a stored step to its type, refusing a type that changed release since. */
function resolve(object: ObjectType | undefined, stored: StoredStep, request: string): Step {
    const step = object === undefined ? undefined : StoredStep.resolve(stored, object);
    if (step === undefined) {
        throw ObjectError.of(
            "REQUEST_CONFLICT",
            `cannot undo request '${request}': ${stored.object.type} changed release`,
        );
    }

    return step;
}
