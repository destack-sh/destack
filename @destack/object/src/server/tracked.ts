import type { Authorizer } from "@destack/access/authorizer";
import { Duration, Identifier, present } from "@destack/schema";
import { type ObjectReference, Subject } from "@destack/sync";
import { TABLE, Table, LogPosition } from "@destack/db";
import type { MethodCall } from "../method/call.ts";
import type { ObjectType } from "../object/object.ts";

import type { TrackedDefinition } from "../trait/tracked.ts";

/** The history of tracked objects: its required reads and the activities changes record. */
export const TrackedHistory = {
    /** List each tracked object whose activities nothing serves or whose reads lack history. */
    refusals(
        objects: readonly ObjectType[],
        authorizer: Authorizer,
    ): { readonly object: ObjectType; readonly error: TypeError }[] {
        return objects.flatMap((recorder) => {
            // skip an object recording no history
            const { tracked } = recorder.definition;
            if (tracked === undefined) {
                return [];
            }

            // refuse an object whose activity type nothing here serves
            const { activity } = tracked;
            if (!objects.some((served) => served.same(activity))) {
                const error = new TypeError(
                    `object '${recorder.name}' records history in '${activity.name}', which nothing here serves`,
                );

                return [{ object: recorder, error }];
            }

            // follow the object's read permission on its own walk
            const reading = present(recorder.reading, `the read permission of ${recorder.name}`);
            const error = TrackedHistory.refusal(recorder, recorder, reading.name, {
                objects,
                authorizer,
                followed: new Set(),
            });

            return error === undefined ? [] : [{ object: recorder, error }];
        });
    },

    /** Record a served change of some fields in the caller's current or a new activity. */
    async record(
        options: TrackedDefinition,
        context: MethodCall,
        parent: ObjectReference,
        changed: readonly string[],
        from: LogPosition,
        isCreated: boolean,
    ): Promise<void> {
        // find the caller's latest activity on the object, none on a created one
        const table = options.activity.table;
        const caller = Subject.object(
            present(context.caller.subject, "the author of a tracked change"),
        );
        const latest = isCreated
            ? undefined
            : await TrackedHistory.latestActivity(context, options, { parent, caller });

        // continue the activity within the session window
        const session = Duration.milliseconds(options.session ?? SESSION);
        if (latest !== undefined && latest.endedAt >= context.now - session) {
            const fields = [...new Set([...latest.fields, ...changed])];
            const methods = [...new Set([...latest.methods, context.name])];
            await context.write({
                table,
                before: latest,
                after: {
                    ...latest,
                    endedAt: context.now,
                    fields,
                    methods,
                    changes: latest.changes + 1,
                    revision: latest.revision + 1,
                    updatedAt: context.now,
                },
            });
        }
        // start an activity from the position before the change
        else {
            await context.write({
                table,
                before: null,
                after: Table.complete(table, {
                    id: Identifier.create("activity", context.execution.store.environment),
                    scope: context.scope,
                    parent,
                    caller,
                    startedAt: context.now,
                    endedAt: context.now,
                    from,
                    fields: [...changed],
                    methods: [context.name],
                    changes: 1,
                    createdAt: context.now,
                    updatedAt: context.now,
                }),
            });
        }
    },

    /** Find the first object a permission reads through whose record decides it without history. */
    refusal(
        recorder: ObjectType,
        object: ObjectType,
        permission: string,
        served: {
            readonly objects: readonly ObjectType[];
            readonly authorizer: Authorizer;
            readonly followed: Set<string>;
        },
    ): TypeError | undefined {
        // follow each object's permission once
        const key = `${object.name}.${permission}`;
        if (served.followed.has(key)) {
            return undefined;
        }
        served.followed.add(key);

        // follow the expression's terms
        const types = [
            ...served.objects,
            ...served.objects.flatMap((candidate) => candidate.scopes),
        ];
        for (const term of object.terms(permission)) {
            // follow another permission of the same object
            if (term.kind === "permission") {
                const refused = TrackedHistory.refusal(recorder, object, term.name, served);
                if (refused !== undefined) {
                    return refused;
                }
            }
            // refuse a related type whose record decides the permission without history, then follow it
            else if (term.kind === "through") {
                const subjects = served.authorizer.schema.relation(
                    object.policy,
                    term.relation,
                ).subjects;
                const related = types.filter((candidate) =>
                    subjects.some(
                        (subject) =>
                            candidate.policy.definition.packageId === subject.packageId &&
                            candidate.policy.definition.name === subject.type,
                    ),
                );
                for (const target of new Set(related)) {
                    const refused =
                        target.isDecidedByRecord(term.permission) &&
                        target.table[TABLE].retention !== "history"
                            ? new TypeError(
                                  `object '${recorder.name}' records history but reads through '${target.name}', which has no history`,
                              )
                            : TrackedHistory.refusal(recorder, target, term.permission, served);
                    if (refused !== undefined) {
                        return refused;
                    }
                }
            }
        }

        return undefined;
    },

    /** Read a caller's latest activity on a call's object, absent before its first. */
    async latestActivity(
        context: MethodCall,
        options: TrackedDefinition,
        activity: { readonly parent: ObjectReference; readonly caller: ObjectReference },
    ) {
        // read the newest activity of the caller on the object
        const [latest] = await context.transaction.read(options.activity.table).findMany({
            where: activity,
            orderBy: { endedAt: "desc" },
            limit: 1,
        });

        return latest;
    },
};

/** How long a caller's changes continue one activity after their last. */
const SESSION: Duration = { minutes: 10 };
