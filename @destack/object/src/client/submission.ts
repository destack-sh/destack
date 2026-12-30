import { AssuranceDenial } from "@destack/access";
import { Failure } from "@destack/error";
import { type JsonObject, schema } from "@destack/schema";
import { type Call, Mutation } from "@destack/sync";
import { CallError } from "../error/call.ts";
import type { MethodInput, MethodOutput, MutationName } from "../method/procedure.ts";
import type { ObjectType } from "../object/object.ts";

/** A write a client made: predicted at once where it can be, then answered by its home. */
export class Submission<Value> implements PromiseLike<Value> {
    /** The result the local prediction returned, once the write is queued. */
    readonly predicted: Promise<Value>;
    /** The home's answer once the replica has its changes, or its refusal. */
    readonly #answered: Promise<Value>;

    /** Pair a write's prediction with its home's answer. */
    constructor(predicted: Promise<Value>, answered: Promise<Value>) {
        // mark both handled, as a caller may follow only the prediction or only the answer
        predicted.catch(() => {});
        answered.catch(() => {});
        this.predicted = predicted;
        this.#answered = answered;
    }

    /** Wait for the home's answer. */
    then<Fulfilled = Value, Rejected = never>(
        fulfilled?: ((value: Value) => Fulfilled | PromiseLike<Fulfilled>) | null,
        rejected?: ((reason: unknown) => Rejected | PromiseLike<Rejected>) | null,
    ): PromiseLike<Fulfilled | Rejected> {
        return this.#answered.then(fulfilled, rejected);
    }
}

/** A mutation of elevated calls as its page made it, sent in one scope. */
export const ElevatedMutation = schema.object({
    /** The scope whose replica sends it. */
    scope: schema.string(),
    /** The calls in order. */
    calls: Mutation.shape.calls,
});
/** A mutation of elevated calls as its page made it. */
export type ElevatedMutation = schema.Infer<typeof ElevatedMutation>;

/** The refusal of a mutation until its person signs in again. */
export class ElevatedError extends CallError<string, unknown> {
    /** The mutation, which no store retains. */
    readonly mutation: ElevatedMutation;

    /** Refuse a mutation for a failure. */
    constructor(refusal: Failure, mutation: ElevatedMutation, cause: unknown) {
        const { code, reason, domain, message, data } = refusal;
        super(code, { reason, domain, message, data, cause });
        this.mutation = mutation;
    }

    /** Find the mutation an error refused, absent for any other error. */
    static mutation(error: unknown): ElevatedMutation | undefined {
        return Failure.causes(error).find((each) => each instanceof ElevatedError)?.mutation;
    }

    /** Add a mutation to the refusal of its elevated permission, leaving any other error. */
    static attach(error: unknown, mutation: () => ElevatedMutation): unknown {
        const refusal = Failure.of(error);

        return AssuranceDenial.isElevated(refusal)
            ? new ElevatedError(refusal, mutation(), error)
            : error;
    }
}

/** The mutating methods of an object type within a mutation, returning predictions. */
export type Writer<Object extends ObjectType> = {
    readonly [Name in MutationName<Object>]: (
        input: MethodInput<Object, Name>,
    ) => Promise<MethodOutput<Object, Name>>;
};

/** The context of several calls a client makes as one atomic mutation. */
export interface MutationContext {
    /** Read one object type's writing methods as verbs within the mutation. */
    readonly collection: <Object extends ObjectType>(object: Object) => Writer<Object>;
    /**
     * Call an object type's writing method by name in the mutation, returning its prediction.
     *
     * The input has the type's own version by default.
     */
    readonly call: (
        object: ObjectType,
        name: string,
        input: JsonObject,
        version?: Pick<Call, "release" | "edition">,
    ) => Promise<unknown>;
}
