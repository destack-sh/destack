import type { JsonObject } from "@destack/schema";
import type { MethodInput, MethodOutput, MutationName } from "../method/procedure.ts";
import type { ObjectType } from "../object/object.ts";

/** A write a client made: predicted at once where it can be, then answered by its home. */
export class Submission<Value> implements PromiseLike<Value> {
    /** The result the local prediction returned, once the write is queued. */
    readonly predicted: Promise<Value>;
    /** The home's answer once the replica has its changes, or its refusal. */
    readonly #answered: Promise<Value>;

    /** Follow a write, and submit it once more when the caller consents to its refusal. */
    static retry<Value>(
        first: Submission<Value>,
        submit: () => Submission<Value>,
        consent: (refused: unknown) => Promise<boolean>,
    ): Submission<Value> {
        // answer with the second write's answer after a consent
        const answered = first.then(
            (value) => value,
            async (refused: unknown) => {
                // follow only the second write's answer, which also carries its prediction's failure
                if (await consent(refused)) {
                    const second = submit();
                    second.predicted.catch(() => {});

                    return second;
                }

                throw refused;
            },
        );

        return new Submission(first.predicted, Promise.resolve(answered));
    }

    /** Pair a write's prediction with its home's answer. */
    constructor(predicted: Promise<Value>, answered: Promise<Value>) {
        // mark the answer handled, as a view may only follow the prediction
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
    /** Call an object type's writing method by name in the mutation, returning its prediction. */
    readonly call: (object: ObjectType, name: string, input: JsonObject) => Promise<unknown>;
}
