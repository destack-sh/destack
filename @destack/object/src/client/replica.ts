import { Moment } from "@destack/db";
import type { Environment } from "@destack/environment";
import { type JsonObject, JsonValue, present } from "@destack/schema";
import type { ObjectTypeReference, Subject } from "@destack/sync";
import type { Action } from "../declare/action.ts";
import type { ActionArguments } from "../declare/call.ts";
import type { ActionContext } from "../declare/template.ts";
import type { ActionInputs } from "../declare/variable.ts";
import type { ObjectType, PermissionOf } from "../object/object.ts";
import type { RelationGraph } from "../query/query.ts";
import { type MutationContext, Submission } from "./submission.ts";
import { type SearchOptions, type SearchResult } from "./search.ts";
import type { ObjectCollection, ObjectSource } from "./collection.ts";
import type { Subscription } from "./query.ts";
import type { TextDocument } from "./text.ts";
import type { UndoStack } from "./undo.ts";

import type { ObjectSync } from "../replica/remote.ts";
import type { Observable } from "./observable.ts";

/** One scope's objects as views read and write them: on this device, or over a channel to it. */
export interface ObjectReplica<
    Objects extends Readonly<Record<string, ObjectType>> = Readonly<Record<string, ObjectType>>,
> {
    /** The scope whose objects the replica holds. */
    readonly $scope: string;
    /** The calling principal. */
    readonly $caller: Subject;
    /** The party the replica shows its principal as, such as one panel of a page. */
    readonly $party: string;
    /** The object types the replica holds, followed as declarations add more. */
    readonly $objects: Observable<readonly ObjectType[]>;
    /** The relations between its object types, those that their rollups read included. */
    readonly $relations: RelationGraph;
    /** Find one of the replica's types by its reference, refusing one it lacks. */
    readonly $type: (reference: ObjectTypeReference) => ObjectType;
    /** The environment the replica runs in: its clock, network and randomness. */
    readonly $environment: Environment;
    /** Where the replica's collections read live and call, predictions included. */
    readonly $source: ObjectSource;
    /** Aborts with the error once the replica takes no more changes. */
    readonly $end: AbortSignal;
    /** Settles once the replica has the caller's access rows. */
    readonly $ready: Promise<void>;
    /** The replica's sync: its connection and the changes it pushes. */
    readonly $sync: Observable<ObjectSync>;
    /** The party's undo and redo. */
    readonly $undoStack: Pick<UndoStack, "undo" | "redo" | "latest" | "watch" | "close" | "listen">;

    /** Read and call one of the replica's object types. */
    readonly $collection: <Object extends ObjectType>(
        object: Object,
    ) => ObjectCollection<Object, Objects[keyof Objects]>;
    /** Call an object type's writing method by name, as actions and recorded calls do. */
    readonly $call: (object: ObjectType, name: string, input: JsonObject) => Submission<unknown>;
    /** Call an object type's method that reads by name at the object's home, as one request. */
    readonly $ask: (object: ObjectType, name: string, input: JsonObject) => Promise<unknown>;
    /** Predict several calls together and queue them as one mutation. */
    readonly $mutation: <Value>(
        run: (mutation: MutationContext) => Promise<Value>,
    ) => Submission<Value>;
    /** Run an action's call on resolved inputs as one mutation. */
    readonly $perform: <Inputs extends ActionInputs>(
        action: Action<Inputs>,
        values: ActionArguments<Inputs>,
    ) => Submission<readonly unknown[]>;
    /** Read what actions read here: the caller, the scope and the time. */
    readonly $context: () => ActionContext;
    /** Search the objects of some types live, the best and newest first. */
    readonly $search: (text: string, options: SearchOptions) => Subscription<SearchResult>;
    /** Follow one text field of an object as an editor edits it. */
    readonly $text: (object: ObjectType, id: string, field: string) => TextDocument;
    /** Read a scope and the scopes above it, nearest first, from the replica's access rows. */
    readonly $chain: (scope: string) => Promise<readonly string[]>;
    /** Follow whether the caller has a permission on an object, or on a new one in the scope. */
    readonly $check: <Object extends ObjectType>(
        object: Object,
        id: string | null,
        permission: PermissionOf<Object>,
    ) => Subscription<boolean>;
    /** Hold more object types in the replica's scope, as the scope's home describes them. */
    readonly $declare: (types: readonly ObjectTypeReference[]) => Promise<void>;
    /** Remove a refused or a failing change once its person dismisses it. */
    readonly $dismiss: (id: string) => Promise<void>;
    /** Push a failing change again at once, or a refused one as a new change. */
    readonly $retry: (id: string) => Promise<void>;
    /** Stop following and close. */
    readonly $close: () => Promise<void>;
}

/** The verbs every replica runs over its own reads and writes. */
export const ObjectReplica = {
    /** Read what actions read on a replica: who it is for, its scope and the time. */
    context(replica: Pick<ObjectReplica, "$caller" | "$scope" | "$environment">): ActionContext {
        const { packageId, type, scope, id } = replica.$caller;

        // read outside any installation: a scope's replica serves every app
        return {
            subject: { packageId, type, scope, id },
            scope: replica.$scope,
            installation: undefined,
            moment: Moment.of(replica.$environment),
        };
    },

    /** Run an action's call: ephemeral and local calls one by one, any other as one mutation. */
    perform<Inputs extends ActionInputs>(
        replica: Pick<ObjectReplica, "$context" | "$collection" | "$call" | "$type">,
        action: Action<Inputs>,
        { values, initial = {} }: ActionArguments<Inputs>,
        mutation: ObjectReplica["$mutation"],
    ): Submission<readonly unknown[]> {
        // resolve the call's inputs with the replica's reads
        const call = present(action.call, `the call of action '${action.name}'`);
        const calls = call.calls(
            { values: JsonValue.object(values), initial },
            {
                context: replica.$context(),
                typeOf: (reference) => replica.$type(reference),
                read: async (type, references) => {
                    // get the referenced objects in one read, from the replica when it has them all
                    const rows = await replica.$collection(type).getMany(references);

                    return rows.map((row) => JsonValue.object(row));
                },
            },
        );

        // run ephemeral and local methods and a lone call one by one, and others as one mutation
        const { object, method } = call;
        const isSingle = object.storage === "ephemeral" || object.storage === "local";
        const submitted = calls.then((each): Submission<readonly unknown[]>[] =>
            isSingle || each.length === 1
                ? each.map(({ input }) => {
                      const submission = replica.$call(object, method, input);

                      return new Submission(
                          submission.predicted.then((result) => [result]),
                          Promise.resolve(submission).then((result) => [result]),
                      );
                  })
                : [
                      mutation(async (context) => {
                          const results: unknown[] = [];
                          for (const { input } of each) {
                              results.push(await context.call(object, method, input));
                          }

                          return results;
                      }),
                  ],
        );
        const predicted = submitted.then(async (each) =>
            (await Promise.all(each.map((submission) => submission.predicted))).flat(),
        );
        const answered = submitted.then(async (each) => (await Promise.all(each)).flat());

        return new Submission(predicted, answered);
    },
};
