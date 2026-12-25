import { Table, type Row } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { nth } from "@destack/schema";
import { ObjectTypeReference, Scope } from "@destack/sync";
import { PermissionReference } from "../declare/permission.ts";
import { accessRelationship } from "../relationship/table.ts";
import { earliest } from "./access.ts";
import { TupleCondition, type ConditionContext } from "./condition.ts";
import type { Lookup } from "./lookup.ts";
import { ANY_SCOPE, TableMapping } from "./mapping.ts";
import type { Arrow, RowAccess } from "./schema.ts";

/** What a climb asks of some objects for one permission. */
export type QuestionKind =
    /** Whether the caller has a permission on a row in hand, its gates and grant included. */
    | "row"
    /** Whether a permission's rule or a role allows it. */
    | "permission"
    /** Whether the caller's grant gives a permission. */
    | "grant"
    /** Whether the object, and all it is in, is not limited. */
    | "open"
    /** Whether a permission is allowed on the object or on one above it. */
    | "above";

/** A question about the objects of one type. */
export type Question = {
    /** The mapping of the objects' type. */
    readonly mapping: TableMapping;
    /** The arrow that led to the objects, absent for the rows in hand. */
    readonly arrow?: Arrow;
} & (
    | {
          /** What it asks. */
          readonly kind: QuestionKind;
          /** The permission it asks for, any one of the type for `open`. */
          readonly permission: PermissionReference;
      }
    | {
          /** Whether a role on the object, or above it, gives any of some permissions. */
          readonly kind: "role";
          /** The permissions. */
          readonly permissions: readonly PermissionReference[];
      }
);

/** An arrow from some objects, and what it asks of the ones it leads to. */
export interface Step {
    /** The key of the step among those of its question. */
    readonly key: string;
    /** The arrow. */
    readonly arrow: Arrow;
    /** The question. */
    readonly question: Question;
}

/** What a step found for some objects, by their positions. */
export interface StepOutcome {
    /** The objects it leads somewhere from. */
    readonly leading: ReadonlySet<number>;
    /** The objects it leads from to one that its question allows. */
    readonly allowed: ReadonlySet<number>;
}

/** One question about one object. */
interface Entry {
    /** The question. */
    readonly question: Question;
    /** The object. */
    readonly row: Row;
    /** What each step leads to, by its key. */
    readonly leads: Map<string, Entry[]>;
    /** The steps that refer to an object, one that may be gone included. */
    readonly leading: Set<string>;
    /** The answer, absent while open. */
    isAllowed?: boolean;
}

/** An object that a step refers to from another, by its scope and key. */
interface Referred {
    /** The entry the step starts from. */
    readonly entry: Entry;
    /** The step. */
    readonly step: Step;
    /** The scope the object lives in, or any. */
    readonly scope: string;
    /** The object's key. */
    readonly key: string;
    /** Whether only an object that the scopes below receive counts. */
    readonly isAbove: boolean;
}

/** The way from some rows to every object that decides on them, each read and asked once. */
export class Climb {
    /** The lookup that answers the questions for the caller. */
    readonly #lookup: Lookup;
    /** The snapshot the objects are read from. */
    readonly #snapshot: Snapshot;
    /** The request's time and secrets. */
    readonly #context: ConditionContext;
    /** The entries of each question, by the object's scope and identifier. */
    readonly #entries = new Map<string, Map<string, Entry>>();
    /** The steps of each question. */
    readonly #steps = new Map<string, readonly Step[]>();
    /** The objects read so far, by type, key column, scope and key. */
    readonly #rows = new Map<string, readonly Row[]>();
    /** When the relationships on the way next start or end. */
    readonly #moments: (number | undefined)[] = [];

    /** Climb from rows of a snapshot. */
    constructor(lookup: Lookup, snapshot: Snapshot, context: ConditionContext) {
        this.#lookup = lookup;
        this.#snapshot = snapshot;
        this.#context = context;
    }

    /** Answer a question for some rows in hand, and until when the answer holds. */
    async decide(question: Question, rows: readonly Row[]): Promise<RowAccess> {
        // answer what the rows alone allow, where more could only allow more
        const own = rows.map((row): Entry => ({
            question,
            row,
            leads: new Map(),
            leading: new Set(),
        }));
        if (this.#lookup.isGrowing(question)) {
            await this.#answerAlone(own);
        }

        // read everything the others lead to, a level at a time
        const left = own.filter(({ isAllowed }) => isAllowed === undefined);
        const entries = [...left];
        for (let level: readonly Entry[] = left; level.length > 0;) {
            level = await this.#next(level);
            entries.push(...level);
        }

        // answer from the outermost objects in
        for (let open = entries; open.length > 0;) {
            const ready = open.filter((entry) =>
                [...entry.leads.values()].flat().every(({ isAllowed }) => isAllowed !== undefined),
            );
            await (ready.length === 0 ? this.#settle(open) : this.#answer(ready));
            open = open.filter(({ isAllowed }) => isAllowed === undefined);
        }

        // take the allowed rows
        const permitted = new Set(
            own.flatMap(({ isAllowed }, position) => (isAllowed === true ? [position] : [])),
        );
        const until = earliest(this.#moments);

        return { permitted, ...(until === undefined ? {} : { until }) };
    }

    /** Allow the entries that need no step, as if every object they lead to were refused. */
    async #answerAlone(entries: readonly Entry[]): Promise<void> {
        // note which steps lead somewhere by the rows' columns
        for (const entry of entries) {
            for (const { key, arrow } of this.#stepsOf(entry.question)) {
                if (Climb.#referred(arrow, entry.question.mapping, entry.row) !== undefined) {
                    entry.leading.add(key);
                }
            }
        }

        // leave the refused ones open
        for (const [entry, isAllowed] of await this.#ask(entries)) {
            if (isAllowed) {
                entry.isAllowed = true;
            }
        }
    }

    /** Follow every step from some entries, answering the entries met for the first time. */
    async #next(level: readonly Entry[]): Promise<readonly Entry[]> {
        // find what each step refers to, by the rows' columns or by relationships
        const steps = level.flatMap((entry) =>
            this.#stepsOf(entry.question).map((step) => {
                entry.leads.set(step.key, []);

                return { entry, step };
            }),
        );
        const referred = [
            ...steps.flatMap(({ entry, step }) => {
                const object = Climb.#referred(step.arrow, entry.question.mapping, entry.row);

                return object === undefined ? [] : [{ entry, step, isAbove: false, ...object }];
            }),
            ...(await this.#linked(steps.filter(({ step }) => step.arrow.link !== undefined))),
        ];
        await this.#read(referred);

        // take each object once for each question
        const met: Entry[] = [];
        for (const { entry, step, isAbove, ...object } of referred) {
            entry.leading.add(step.key);
            const { mapping } = step.question;
            const rows = this.#rows.get(Climb.#rowKey(step.arrow, object)) ?? [];
            const known = this.#entriesOf(step.question);
            for (const row of rows) {
                if (isAbove && !TableMapping.isPropagated(mapping, row)) {
                    continue;
                }
                const name = JSON.stringify([
                    TableMapping.scope(mapping, row),
                    TableMapping.text(row, mapping.id),
                ]);
                const found = known.get(name) ?? {
                    question: step.question,
                    row,
                    leads: new Map(),
                    leading: new Set(),
                };
                if (!known.has(name)) {
                    known.set(name, found);
                    met.push(found);
                }
                entry.leads.get(step.key)?.push(found);
            }
        }

        return met;
    }

    /** Read the objects referred to that were not read yet, those of a type and scope at once. */
    async #read(referred: readonly Referred[]): Promise<void> {
        // collect the missing keys by type, key column and scope
        const missing = new Map<string, { arrow: Arrow; scope: string; keys: Set<string> }>();
        for (const { step, scope, key } of referred) {
            const { arrow } = step;
            if (this.#rows.has(Climb.#rowKey(arrow, { scope, key }))) {
                continue;
            }
            const group = Climb.#rowKey(arrow, { scope, key: "" });
            const wanted = missing.get(group) ?? { arrow, scope, keys: new Set() };
            wanted.keys.add(key);
            missing.set(group, wanted);
        }

        // read them, noting a key without an object too
        await Promise.all(
            [...missing.values()].map(async ({ arrow, scope, keys }) => {
                // read the objects of one type and scope
                const { target, key: column } = arrow;
                const rows = await TableMapping.read(
                    this.#snapshot,
                    target,
                    scope,
                    [...keys],
                    column,
                );
                const byKey = Map.groupBy(rows, (row) => TableMapping.text(row, column));
                for (const key of keys) {
                    this.#rows.set(Climb.#rowKey(arrow, { scope, key }), byKey.get(key) ?? []);
                }
            }),
        );
    }

    /** Read what relationships of the entries lead to, noting when each starts or ends. */
    async #linked(
        steps: readonly { readonly entry: Entry; readonly step: Step }[],
    ): Promise<Referred[]> {
        // read the relationships and the enclosing scopes of the entries at once
        if (steps.length === 0) {
            return [];
        }
        const idOf = ({ question, row }: Entry) => TableMapping.text(row, question.mapping.id);
        const scopeOf = ({ question, row }: Entry) => TableMapping.scope(question.mapping, row);
        const ids = new Set(steps.map(({ entry }) => idOf(entry)));
        const [rows, scopes] = await Promise.all([
            this.#snapshot.select(
                accessRelationship,
                ["objectId"],
                [...ids].map((id) => [id]),
            ),
            Scope.read(this.#snapshot, [...new Set(steps.map(({ entry }) => scopeOf(entry)))]),
        ]);
        const relationships = Map.groupBy(
            rows.map((row) => Table.record(accessRelationship, row)),
            ({ object }) => object.id,
        );

        // take those of the step's relation that lead to an object of its type
        return steps.flatMap(({ entry, step }) => {
            // read what the entry and the step need
            const { packageId, name } = entry.question.mapping.policy.definition;
            const { target, link } = step.arrow;
            const scope = scopeOf(entry);
            const ancestors = scopes.find((each) => each.scope === scope)?.ancestors ?? [];

            return (relationships.get(idOf(entry)) ?? []).flatMap((each): Referred[] => {
                // leave out another object's, another relation's, and a set of subjects
                const { object, subject } = each;
                const isOwn =
                    object.packageId === packageId &&
                    object.type === name &&
                    object.scope === scope &&
                    each.relation === link;
                const isTyped = target.policy.is(subject);
                if (!isOwn || !isTyped) {
                    return [];
                }

                // leave out one that does not count now, or whose object is out of reach
                this.#moments.push(TupleCondition.until(each, this.#context));
                const isApplying = new TupleCondition(each).failure(this.#context) === undefined;
                const isHere = target.scope === undefined || subject.scope === scope;
                const isAbove = !isHere && ancestors.includes(subject.scope);

                return isApplying && (isHere || isAbove)
                    ? [
                          {
                              entry,
                              step,
                              isAbove,
                              scope: target.scope === undefined ? Scope.universe.id : subject.scope,
                              key: subject.id,
                          },
                      ]
                    : [];
            });
        });
    }

    /** Answer some entries whose steps are all answered, those of one question at once. */
    async #answer(entries: readonly Entry[], assumed?: ReadonlyMap<Entry, boolean>): Promise<void> {
        const answers = await this.#ask(entries, assumed);
        for (const [entry, isAllowed] of answers) {
            entry.isAllowed = isAllowed;
        }
    }

    /** Answer entries that lead back to themselves: open until one is limited, else refused. */
    async #settle(entries: readonly Entry[]): Promise<void> {
        // ask again until the answers stay the same, at most once for each entry
        let assumed = new Map(entries.map((entry) => [entry, entry.question.kind === "open"]));
        for (let round = 0, isSettled = false; round < entries.length && !isSettled; round += 1) {
            const answers = await this.#ask(entries, assumed);
            isSettled = [...assumed].every(
                ([entry, isAllowed]) => answers.get(entry) === isAllowed,
            );
            assumed = answers;
        }
        for (const [entry, isAllowed] of assumed) {
            entry.isAllowed = isAllowed;
        }
    }

    /** Ask each question about its entries, an open entry answered as assumed. */
    async #ask(
        entries: readonly Entry[],
        assumed: ReadonlyMap<Entry, boolean> = new Map(),
    ): Promise<Map<Entry, boolean>> {
        const groups = Map.groupBy(entries, ({ question }) => Climb.#questionKey(question));
        const answered = await Promise.all(
            [...groups.values()].map(async (group) => {
                // find what each step of the question found
                const { question } = nth(group, 0);
                const outcomes = new Map(
                    this.#stepsOf(question).map(({ key }) => {
                        // take the objects it leads from, and those it leads from to an allowed one
                        const leading = new Set<number>();
                        const allowed = new Set<number>();
                        for (const [position, entry] of group.entries()) {
                            const led = entry.leads.get(key) ?? [];
                            if (entry.leading.has(key)) {
                                leading.add(position);
                            }
                            if (led.some((each) => each.isAllowed ?? assumed.get(each) === true)) {
                                allowed.add(position);
                            }
                        }

                        return [key, { leading, allowed }] as const;
                    }),
                );

                // answer the question by them
                const rows = group.map(({ row }) => row);
                const allowed = await this.#lookup.answer(question, rows, outcomes);

                return group.map((entry, position) => [entry, allowed.has(position)] as const);
            }),
        );

        return new Map(answered.flat());
    }

    /** List a question's steps, read once. */
    #stepsOf(question: Question): readonly Step[] {
        // reuse the steps listed before
        const key = Climb.#questionKey(question);
        const steps = this.#steps.get(key) ?? this.#lookup.steps(question);
        this.#steps.set(key, steps);

        return steps;
    }

    /** Read the entries of a question. */
    #entriesOf(question: Question): Map<string, Entry> {
        // start without entries
        const key = Climb.#questionKey(question);
        const entries = this.#entries.get(key) ?? new Map<string, Entry>();
        this.#entries.set(key, entries);

        return entries;
    }

    /** Read the object an arrow leads to from a row, absent for none, another type or relation. */
    static #referred(
        { target, id, type, scope, relation, link }: Arrow,
        mapping: TableMapping,
        row: Row,
    ): { readonly scope: string; readonly key: string } | undefined {
        // take none for a relationship, an empty column, or an object of another type
        const { definition } = target.policy;
        const key = row[id];
        const isTyped =
            type === undefined ||
            (row[type.packageId] === definition.packageId && row[type.type] === definition.name);
        if (link !== undefined || typeof key !== "string" || !isTyped) {
            return undefined;
        }

        // take none for a relation the arrow does not hold for
        const name = relation === undefined ? undefined : row[relation.column];
        const isNamed = typeof name === "string" && relation?.names.includes(name) === true;
        if (relation !== undefined && relation.isListed !== isNamed) {
            return undefined;
        }

        // place it in the universe, the scope in its columns, or the arrow's or row's
        const place =
            target.scope === undefined
                ? Scope.universe.id
                : type !== undefined
                  ? TableMapping.text(row, type.scope)
                  : (scope ?? TableMapping.scope(mapping, row));

        return { scope: place, key };
    }

    /** Key the objects of a type with a key in a scope. */
    static #rowKey(
        { target, key: column }: Arrow,
        { scope, key }: { readonly scope: string; readonly key: string },
    ): string {
        const type = ObjectTypeReference.key(target.policy.typeReference);

        return JSON.stringify([type, column, scope, key]);
    }

    /** Key a question by what its answer depends on beside the object. */
    static #questionKey(question: Question): string {
        // tell trees and grants to any scope apart
        const { kind, mapping, arrow } = question;
        const type = ObjectTypeReference.key(mapping.policy.typeReference);
        const column = kind === "above" ? arrow?.id : undefined;
        const isAnywhere = kind === "grant" && arrow?.scope === ANY_SCOPE;
        const permissions = question.kind === "role" ? question.permissions : [question.permission];

        return JSON.stringify([
            kind,
            permissions.map((permission) => PermissionReference.key(permission)),
            type,
            column,
            isAnywhere,
        ]);
    }
}
