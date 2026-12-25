import {
    alias,
    listed,
    type RecordImage,
    ROW_POSITION,
    type Row,
    rowsInHand,
    sql,
    type SQL,
    Table,
    TABLE,
} from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { nth, present, schema } from "@destack/schema";
import { ObjectReference, ObjectTypeReference, Scope, type Subject } from "@destack/sync";
import { type AccessExpression, CONTAINED } from "../declare/expression.ts";
import { PermissionReference } from "../declare/permission.ts";
import { Relationship } from "../relationship/relationship.ts";
import { accessRelationship, type RoleBinding } from "../relationship/table.ts";
import { type Access, earliest } from "./access.ts";
import type { Authorizer } from "./authorizer.ts";
import { TupleCondition } from "./condition.ts";
import type { ExplainedGrant, GrantFailure } from "./decision.ts";
import { type Arrow, Graph } from "./graph.ts";
import { ANY_SCOPE, TableMapping } from "./mapping.ts";
import { type ArrowExpression, type Asked, Reach, type Related, Rule } from "./rule.ts";
import type { RowAccess } from "./schema.ts";

/** What a check asks of some objects for one permission. */
export type QuestionKind =
    /** Whether the caller has a permission on a row in hand, its gates and grant included. */
    | "row"
    /** Whether a permission's rule or a role allows it. */
    | "permission"
    /** Whether the caller's grant gives a permission. */
    | "grant"
    /** Whether the object, and all it is in, is not private. */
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
          readonly permissions: readonly Asked[];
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
interface Lead {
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

/** Whether a caller has a permission on rows in hand, asking each object above them once. */
export class Check {
    /** The authorizer whose policies and mappings the check follows. */
    readonly #authorizer: Authorizer;
    /** The snapshot the objects are read from. */
    readonly #snapshot: Snapshot;
    /** The resolved caller. */
    readonly #access: Access;
    /** The entries of each question, by the object's scope and identifier. */
    readonly #entries = new Map<string, Map<string, Entry>>();
    /** The steps of each question. */
    readonly #steps = new Map<string, readonly Step[]>();
    /** The objects read so far, by type, key column, scope and key. */
    readonly #rows = new Map<string, readonly Row[]>();
    /** When the relationships on the way next start or end. */
    readonly #moments: (number | undefined)[] = [];

    /** Check a caller resolved in a scope on rows of a snapshot. */
    constructor(authorizer: Authorizer, snapshot: Snapshot, access: Access) {
        this.#authorizer = authorizer;
        this.#snapshot = snapshot;
        this.#access = access;
    }

    /** Decide some rows in hand, answering the allowed ones' positions and until when it holds. */
    async decide(
        permission: PermissionReference,
        rows: readonly Row[],
        mapping = this.#authorizer.schema.requireMapping(permission),
    ): Promise<RowAccess> {
        // allow the rows of the scope at once where the caller has the permission on all of them
        const isEverywhere = this.#access.hasEverywhere(permission);
        const open = [...rows.keys()].filter(
            (position) =>
                !isEverywhere ||
                TableMapping.scope(mapping, nth(rows, position)) !== this.#access.scope,
        );

        // answer every object that the others lead to once
        const { permitted: allowed, until } = await this.#decide(
            { kind: "row", permission, mapping },
            open.map((position) => nth(rows, position)),
        );
        const refused = new Set(open.filter((_position, index) => !allowed.has(index)));
        const permitted = new Set([...rows.keys()].filter((position) => !refused.has(position)));

        // hold until the caller's access, or a relationship on the way, changes
        const next = earliest([this.#access.until, until]);

        return { permitted, ...(next === undefined ? {} : { until: next }) };
    }

    /** Decide whether the caller owns a row: its scope, or by an owner role on or above it. */
    async owns(row: Row, mapping: TableMapping): Promise<boolean> {
        // own what lives in an own scope
        const { scopes, authority } = this.#access;
        const owners = scopes.flatMap((scope) => this.#authorizer.schema.owner(scope, null) ?? []);
        if (owners.some((owner) => authority.matches(owner))) {
            return true;
        }

        // ask for a role with everything
        const question: Question = { kind: "role", permissions: [null], mapping };
        const { permitted } = await this.#decide(question, [row]);

        return permitted.has(0);
    }

    /** Answer a question for some rows in hand, and until when the answer holds. */
    async #decide(question: Question, rows: readonly Row[]): Promise<RowAccess> {
        // answer what the rows alone allow, where more could only allow more
        const own = rows.map((row) => Check.#entry(question, row));
        if (this.#isGrowing(question)) {
            await this.#answerAlone(own);
        }

        // read everything the others lead to, and answer from the outermost objects in
        await this.#answerAll(
            await this.#above(own.filter(({ isAllowed }) => isAllowed === undefined)),
        );

        // take the allowed rows
        const permitted = new Set(
            own.flatMap(({ isAllowed }, position) => (isAllowed === true ? [position] : [])),
        );
        const until = earliest(this.#moments);

        return { permitted, ...(until === undefined ? {} : { until }) };
    }

    /** Start a question about an object. */
    static #entry(question: Question, row: Row): Entry {
        return { question, row, leads: new Map(), leading: new Set() };
    }

    /** List some entries and all they lead to, reading a level at a time. */
    async #above(entries: readonly Entry[]): Promise<readonly Entry[]> {
        const met = [...entries];
        for (let level = entries; level.length > 0;) {
            level = await this.#next(level);
            met.push(...level);
        }

        return met;
    }

    /** Answer some entries with all they lead to, from the outermost objects in. */
    async #answerAll(entries: readonly Entry[]): Promise<void> {
        for (let open = entries; open.length > 0;) {
            const ready = open.filter((entry) =>
                [...entry.leads.values()].flat().every(({ isAllowed }) => isAllowed !== undefined),
            );
            await (ready.length === 0 ? this.#settle(open) : this.#answer(ready));
            open = open.filter(({ isAllowed }) => isAllowed === undefined);
        }
    }

    /** List the caller's relations and roles that decide a permission on a row, or could. */
    async explain(
        permission: PermissionReference,
        row: Row,
        mapping: TableMapping,
    ): Promise<{ readonly isAllowed: boolean; readonly grants: readonly ExplainedGrant[] }> {
        // answer every object above the row, though a nearer one may allow already
        const own = Check.#entry({ kind: "row", permission, mapping }, row);
        const entries = await this.#above([own]);
        await this.#answerAll(entries);

        // read the relationships on them and on the scopes of the chain
        const { scopes } = this.#access;
        const objects = [...entries.map((entry) => Check.#object(entry)), ...scopes];
        const relationships = await this.#relationshipsOn(objects);

        // take the grants of each entry by its best way, those behind a refused one marked
        const grants = new Map<string, ExplainedGrant>();
        const visited = new Map<Entry, GrantFailure | undefined>();
        const pending: { readonly entry: Entry; readonly blocked?: GrantFailure }[] = [
            { entry: own, ...(own.isAllowed === true ? {} : { blocked: "rule" as const }) },
        ];
        for (let next = pending.shift(); next !== undefined; next = pending.shift()) {
            const { entry, blocked } = next;
            if (visited.has(entry) && (blocked !== undefined || visited.get(entry) === undefined)) {
                continue;
            }
            visited.set(entry, blocked);

            // keep the best of what each relation or role does
            for (const { key, grant } of this.#grantsOf(entry, relationships)) {
                const failure = grant.failure ?? blocked;
                const known = grants.get(key);
                if (known === undefined || known.failure === "role" || failure === undefined) {
                    grants.set(key, { ...grant, ...(failure === undefined ? {} : { failure }) });
                }
            }

            // go on to what it leads to, which a private object takes nothing from
            const isPrivate = this.#authorizer.schema.isPrivate(entry.question.mapping, entry.row);
            for (const leads of entry.leads.values()) {
                for (const lead of leads) {
                    const failure = isPrivate
                        ? ("private" as const)
                        : (blocked ?? (lead.isAllowed === true ? undefined : ("rule" as const)));
                    pending.push({
                        entry: lead,
                        ...(failure === undefined ? {} : { blocked: failure }),
                    });
                }
            }
        }

        return { isAllowed: own.isAllowed === true, grants: [...grants.values()] };
    }

    /** List the caller's grants on the object of an entry, and those of the chain's scopes. */
    #grantsOf(
        entry: Entry,
        relationships: ReadonlyMap<string, readonly RecordImage<typeof accessRelationship>[]>,
    ): readonly { readonly key: string; readonly grant: ExplainedGrant }[] {
        // take none for a question that no relation or role answers
        const { question, row } = entry;
        const { kind, mapping } = question;
        if (kind === "open" || kind === "grant") {
            return [];
        }

        // read the relations and permissions that it asks for
        const { schema: declared } = this.#authorizer;
        const { authority, scopes } = this.#access;
        const unions =
            question.kind !== "role" && this.#isOwn(question.permission, mapping)
                ? declared.graph.unions(question.permission)
                : [];
        const permissions =
            question.kind === "role"
                ? question.permissions
                : [question.permission, ...unions.flatMap((union) => union.permissions)];
        const leaves = unions
            .flatMap(({ branches }) => branches)
            .flatMap((branch) => Graph.leaves(branch));
        const names = new Set(
            leaves.flatMap((leaf) => (leaf.kind === "relation" ? [leaf.name] : [])),
        );

        // read the relations that a rule asks for on the scopes of the chain
        const steps = leaves.flatMap((leaf) =>
            leaf.kind === "through" &&
            mapping.policy.definition.relations[leaf.relation]?.isScope === true
                ? declared.chainSteps(mapping.policy, leaf, scopes)
                : [],
        );
        const enclosing = Map.groupBy(steps, (step) => ObjectReference.key(step.object));

        // take the caller's fields and sets
        const object = Check.#object(entry);
        const stated = [...names].flatMap((name) => {
            const isField = mapping.relations[name] !== undefined;
            const subject = isField
                ? declared.fieldSubject(mapping, name, row)
                : { ...object, relation: name };

            return subject !== undefined && authority.matches(subject)
                ? [{ kind: "relation" as const, name, object, subject }]
                : [];
        });

        // take the caller's relationships on it, and the roles on the scopes unless it is private
        const isPrivate = declared.isPrivate(mapping, row) || !Check.#isOpen(entry);
        const related = [object, ...scopes].flatMap((each) =>
            (relationships.get(ObjectReference.key(each)) ?? []).flatMap((relationship) => {
                // leave out another subject's, and a relation that the question does not ask for
                const isRole = Relationship.isBinding(relationship);
                const relation = relationship.relation ?? "";
                const isAsked =
                    isRole ||
                    (each === object
                        ? names.has(relation)
                        : enclosing
                              .get(ObjectReference.key(each))
                              ?.some(({ relations }) => relations.includes(relation)) === true);
                if (!isAsked || !declared.accepts(relationship)) {
                    return [];
                } else if (!authority.matches(relationship.subject)) {
                    return [];
                }
                const isCut = isPrivate && each !== object;
                const failure = isRole
                    ? this.#roleFailure(relationship, permissions, isCut)
                    : new TupleCondition(relationship).failure(this.#access.context);

                return [
                    {
                        kind: isRole ? ("role" as const) : ("relation" as const),
                        name: isRole ? relationship.roleId : relation,
                        object: each,
                        subject: relationship.subject,
                        ...(failure === undefined ? {} : { failure }),
                        id: relationship.id,
                    },
                ];
            }),
        );

        // take the scopes the caller owns
        const owned = scopes.flatMap((scope) => {
            const subject = permissions
                .map((permission) => declared.owner(scope, permission))
                .find((each) => each !== undefined);

            return subject !== undefined && authority.matches(subject)
                ? [{ kind: "owner" as const, name: "owner", object: scope, subject }]
                : [];
        });

        return [
            ...[...stated, ...owned].map((grant) => ({ key: JSON.stringify(grant), grant })),
            ...related.map(({ id, ...grant }) => ({ key: id, grant })),
        ];
    }

    /** Read why a role of the caller does not give any of some permissions, absent when it does. */
    #roleFailure(
        binding: RoleBinding,
        permissions: readonly Asked[],
        isCut: boolean,
    ): GrantFailure | undefined {
        // require the role to give one, and a member's share a member
        const role = { id: binding.roleId, binding: binding.id };
        const { context } = this.#access;
        if (!permissions.some((permission) => this.#access.binds({ ...role, permission }))) {
            return "role";
        } else if (binding.isMemberOnly && !this.#access.isMember()) {
            return "member";
        }

        // require it to count now, and to reach the object
        const isOwner = this.#access.binds({ ...role, permission: null });

        return (
            new TupleCondition(binding).failure(context) ??
            (isCut && !isOwner ? "private" : undefined)
        );
    }

    /** Report whether everything that an entry is in is open. */
    static #isOpen(entry: Entry): boolean {
        return [...entry.leads.values()]
            .flat()
            .every(({ question, isAllowed }) => question.kind !== "open" || isAllowed === true);
    }

    /** List whom a permission on a row may be given to, more than those that have it. */
    async subjects(
        permission: PermissionReference,
        row: Row,
        mapping: TableMapping,
    ): Promise<readonly Subject[]> {
        // read every object above the row
        const entries = await this.#above([
            Check.#entry({ kind: "row", permission, mapping }, row),
        ]);
        const { schema: declared } = this.#authorizer;
        const { scopes } = this.#access;

        // take the subjects in their fields, and the sets that their rules name
        const stated = entries.flatMap((entry) => {
            const { mapping: type } = entry.question;
            const fields = Object.keys(type.relations).flatMap(
                (name) => declared.fieldSubject(type, name, entry.row) ?? [],
            );

            return [...fields, ...this.#setsOf(entry)];
        });

        // add the scopes of the chain, and those that a parent or owner is, with all above them
        const named = entries.flatMap(({ question, row: above }) =>
            [question.mapping.parent, question.mapping.owner].flatMap((name) => {
                const subject =
                    name === undefined
                        ? undefined
                        : declared.fieldSubject(question.mapping, name, above);

                return subject !== undefined && declared.policy(subject).definition.scope === true
                    ? [subject.id]
                    : [];
            }),
        );
        const enclosing = await Scope.read(this.#snapshot, [...new Set(named)]);
        const ids = [...named, ...enclosing.flatMap(({ ancestors }) => ancestors)];

        // add the subjects of every relationship on one of them, and the owners of the scopes
        const objects = [...entries.map((entry) => Check.#object(entry)), ...scopes];
        const rows = await this.#snapshot.select(
            accessRelationship,
            ["objectId"],
            [...new Set([...objects.map(({ id }) => id), ...ids])].map((id) => [id]),
        );
        const related = rows.map((each) => Table.record(accessRelationship, each).subject);
        const owners = scopes.flatMap((scope) => declared.owner(scope, permission) ?? []);

        return [...stated, ...related, ...owners];
    }

    /** List the subject sets and principals that a question's rule names on an object. */
    #setsOf(entry: Entry): readonly Subject[] {
        // take none for a question that asks for no rule
        const { question, row } = entry;
        const { mapping } = question;
        if (question.kind === "role" || question.kind === "open" || question.kind === "grant") {
            return [];
        }
        // take the sets of the chain for a permission of another type
        else if (!this.#isOwn(question.permission, mapping)) {
            return this.#authorizer.schema
                .chainSets(question.permission)
                .flatMap((set) => this.#setIn(set, TableMapping.scope(mapping, row)));
        }
        const { definition } = mapping.policy;
        const object = Check.#object(entry);
        const places =
            definition.isGlobal === true
                ? [object, { ...object, scope: Scope.universe.id }]
                : [object];

        return this.#authorizer.schema.graph
            .unions(question.permission)
            .flatMap(({ branches }) => branches)
            .flatMap((branch) => Graph.leaves(branch))
            .flatMap((leaf): readonly Subject[] => {
                if (leaf.kind === "self") {
                    return places;
                } else if (leaf.kind === "contained") {
                    return (definition.scope === true ? places : this.#access.scopes).map(
                        (place) => ({ ...place, relation: CONTAINED }),
                    );
                } else if (leaf.kind === "subjectSet") {
                    return this.#setIn(leaf, object.scope);
                } else {
                    return [];
                }
            });
    }

    /** Refer to a subject set in an object's scope and in the scopes of the chain. */
    #setIn(
        { object, id, relation }: Extract<AccessExpression, { kind: "subjectSet" }>,
        scope: string,
    ): readonly Subject[] {
        const scopes = new Set([scope, ...this.#access.scopes.map((each) => each.id)]);

        return [...scopes].map((each) => ({ ...object, scope: each, id, relation }));
    }

    /** Read the relationships on some objects, by the object. */
    async #relationshipsOn(
        objects: readonly ObjectReference[],
    ): Promise<ReadonlyMap<string, readonly RecordImage<typeof accessRelationship>[]>> {
        const ids = new Set(objects.map(({ id }) => id));
        const rows = await this.#snapshot.select(
            accessRelationship,
            ["objectId"],
            [...ids].map((id) => [id]),
        );

        return Map.groupBy(
            rows.map((row) => Table.record(accessRelationship, row)),
            ({ object }) => ObjectReference.key(object),
        );
    }

    /** Refer to the object of an entry. */
    static #object({ question: { mapping }, row }: Entry): ObjectReference {
        const { packageId, name } = mapping.policy.definition;

        return {
            packageId,
            type: name,
            scope: TableMapping.scope(mapping, row),
            id: TableMapping.text(row, mapping.id),
        };
    }

    /** Allow the entries that need no step, as if every object they lead to were refused. */
    async #answerAlone(entries: readonly Entry[]): Promise<void> {
        // note which steps lead somewhere by the rows' columns
        for (const entry of entries) {
            for (const { key, arrow } of this.#stepsOf(entry.question)) {
                if (Check.#lead(arrow, entry.question.mapping, entry.row) !== undefined) {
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
        const leads = [
            ...steps.flatMap(({ entry, step }) => {
                const object = Check.#lead(step.arrow, entry.question.mapping, entry.row);

                return object === undefined ? [] : [{ entry, step, isAbove: false, ...object }];
            }),
            ...(await this.#links(steps.filter(({ step }) => step.arrow.link !== undefined))),
        ];
        await this.#read(leads);

        // take each object once for each question
        const met: Entry[] = [];
        for (const { entry, step, isAbove, ...object } of leads) {
            entry.leading.add(step.key);
            const { mapping } = step.question;
            const rows = this.#rows.get(Check.#rowKey(step.arrow, object)) ?? [];
            const known = this.#entriesOf(step.question);
            for (const row of rows) {
                if (isAbove && !TableMapping.isPropagated(mapping, row)) {
                    continue;
                }
                const name = JSON.stringify([
                    TableMapping.scope(mapping, row),
                    TableMapping.text(row, mapping.id),
                ]);
                const found = known.get(name) ?? Check.#entry(step.question, row);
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
    async #read(leads: readonly Lead[]): Promise<void> {
        // collect the missing keys by type, key column and scope
        const missing = new Map<string, { arrow: Arrow; scope: string; keys: Set<string> }>();
        for (const { step, scope, key } of leads) {
            const { arrow } = step;
            if (this.#rows.has(Check.#rowKey(arrow, { scope, key }))) {
                continue;
            }
            const group = Check.#rowKey(arrow, { scope, key: "" });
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
                    this.#rows.set(Check.#rowKey(arrow, { scope, key }), byKey.get(key) ?? []);
                }
            }),
        );
    }

    /** Read what relationships of the entries lead to, noting when each starts or ends. */
    async #links(
        steps: readonly { readonly entry: Entry; readonly step: Step }[],
    ): Promise<Lead[]> {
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

            return (relationships.get(idOf(entry)) ?? []).flatMap((each): Lead[] => {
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
                this.#moments.push(TupleCondition.until(each, this.#access.context));
                const isApplying =
                    new TupleCondition(each).failure(this.#access.context) === undefined;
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

    /** Answer entries that lead back to themselves: open until one is private, else refused. */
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
        const groups = Map.groupBy(entries, ({ question }) => Check.#questionKey(question));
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
                const allowed = await this.#matched(question, rows, outcomes);

                return group.map((entry, position) => [entry, allowed.has(position)] as const);
            }),
        );

        return new Map(answered.flat());
    }

    /** List a question's steps, read once. */
    #stepsOf(question: Question): readonly Step[] {
        // reuse the steps listed before
        const key = Check.#questionKey(question);
        const steps = this.#steps.get(key) ?? this.#stepsFor(question);
        this.#steps.set(key, steps);

        return steps;
    }

    /** Read the entries of a question. */
    #entriesOf(question: Question): Map<string, Entry> {
        // start without entries
        const key = Check.#questionKey(question);
        const entries = this.#entries.get(key) ?? new Map<string, Entry>();
        this.#entries.set(key, entries);

        return entries;
    }

    /** Read the object an arrow leads to from a row, absent for none, another type or relation. */
    static #lead(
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
            permissions.map((permission) => askedKey(permission)),
            type,
            column,
            isAnywhere,
        ]);
    }

    /** Answer a question for some rows by what its steps found. */
    async #matched(
        question: Question,
        rows: readonly Row[],
        outcomes: ReadonlyMap<string, StepOutcome>,
    ): Promise<ReadonlySet<number>> {
        // record the relationships on the rows and the scopes they live in
        const { mapping } = question;
        const { reads } = this.#snapshot;
        const ids = rows.map((row) => TableMapping.text(row, mapping.id));
        const scopes = rows.map((row) => TableMapping.scope(mapping, row));
        reads?.imagesOf(accessRelationship, "objectId", [...new Set(ids)]);
        reads?.imagesOf(Scope.table, "scope", [...new Set(scopes)]);

        // match them over the tables as the snapshot has them
        const row = alias(mapping.table, "access_decided");
        const hand = Check.#hand(mapping, rows);
        const matched = await this.#snapshot.query(
            async (source) => {
                const answer = new Answer(
                    this.#authorizer,
                    this.#snapshot,
                    this.#access,
                    outcomes,
                    source,
                );
                const condition = await answer.where(question, row);

                return await answer.rule.with(sql`SELECT ${Answer.position(row)} AS position
                    FROM (${hand}) AS ${sql.identifier(row[TABLE].name)} WHERE ${condition}`);
            },
            schema.object({ position: schema.number() }),
        );

        return new Set(matched.map((each) => each.position));
    }

    /** List the steps that answering a question about rows in hand takes first. */
    #stepsFor(question: Question): readonly Step[] {
        // follow the roles above the objects alone for a role
        const { kind, mapping, arrow } = question;
        const { graph } = this.#authorizer.schema;
        const containing = graph.containers(mapping).map((along) => Check.#openStep(along));
        if (question.kind === "role") {
            return [...containing, ...this.#roleSteps(question.permissions, mapping)];
        } else if (kind === "open") {
            return containing;
        }

        // follow the sources of a grant
        const { permission } = question;
        const isOwn = this.#isOwn(permission, mapping);
        const isGranting = kind === "grant" || kind === "row";
        const isLimited = this.#access.permissions !== undefined && isGranting && isOwn;
        const granting = (isLimited ? graph.same(permission) : []).flatMap((each) =>
            this.#authorizer.schema
                .sources(each)
                .flatMap((source) => graph.sources(source, mapping))
                .map((along) => Check.#asking("grant", along)),
        );
        if (kind === "grant") {
            return granting;
        }

        // follow the roles above the objects and the rule of each permission it asks for apart
        const unions = isOwn ? graph.unions(permission) : [];
        const bound = (
            isOwn ? unions.map(({ permissions }) => permissions) : [[permission]]
        ).flatMap((permissions) => this.#roleSteps(permissions, mapping));
        const ruled = unions
            .flatMap(({ branches }) => branches)
            .flatMap((branch) => Graph.leaves(branch))
            .flatMap((leaf) =>
                graph
                    .leading(mapping, leaf)
                    .map((along) =>
                        Check.#asking(
                            leaf.kind === "through" && leaf.transitive ? "above" : "permission",
                            along,
                        ),
                    ),
            );

        // follow the tree that a transitive rule climbs
        const above =
            kind === "above" && arrow !== undefined ? [Check.#asking("above", arrow)] : [];

        return [...granting, ...containing, ...bound, ...ruled, ...above];
    }

    /** Ask for the roles above a type's objects that give any of some permissions. */
    #roleSteps(permissions: readonly Asked[], mapping: TableMapping): Step[] {
        return this.#authorizer.schema.graph.owners(mapping).map((arrow) => ({
            key: Answer.key("role", arrow, permissions),
            arrow,
            question: { kind: "role", permissions, mapping: arrow.target, arrow },
        }));
    }

    /** Ask a question of what an arrow leads to, for the arrow's permission. */
    static #asking(kind: QuestionKind, arrow: Arrow): Step {
        const { target: mapping } = arrow;
        const permission = mapping.policy.permission(arrow.permission);

        return {
            key: Answer.key(kind, arrow),
            arrow,
            question: { kind, permission, mapping, arrow },
        };
    }

    /** Ask whether what an arrow leads to is open. */
    static #openStep(arrow: Arrow): Step {
        const { target: mapping } = arrow;
        const permission = { ...mapping.policy.typeReference, name: "" };

        return {
            key: Answer.key("open", arrow),
            arrow,
            question: { kind: "open", permission, mapping, arrow },
        };
    }

    /** Report whether allowing more of what the steps lead to can only allow more rows. */
    #isGrowing(question: Question): boolean {
        // look for an exclusion in the rule of each permission of the same rows
        if (question.kind === "role" || !this.#isOwn(question.permission, question.mapping)) {
            return true;
        }

        return this.#authorizer.schema.graph
            .unions(question.permission)
            .every(({ branches }) => branches.every((branch) => !Graph.isExcluding(branch)));
    }

    /** Report whether a permission is of a type itself, else it is about the objects in one. */
    #isOwn(permission: PermissionReference, mapping: TableMapping): boolean {
        return mapping.policy.same(this.#authorizer.schema.policy(permission));
    }

    /** Select the columns that the access rules read of some rows in hand. */
    static #hand(mapping: TableMapping, rows: readonly Row[]): SQL {
        const references = Object.values(mapping.references ?? {});
        const columns = new Set([
            mapping.id,
            ...(mapping.scope === undefined ? [] : [mapping.scope]),
            ...(mapping.isShared === true ? ["packageId", "type"] : []),
            ...TableMapping.accessColumns(mapping),
            ...references.flatMap(({ packageId, type, scope, id }) => [packageId, type, scope, id]),
            ...(mapping.table === accessRelationship ? ["relation"] : []),
        ]);

        return rowsInHand(mapping.table, [...columns], rows);
    }
}

/** Key a permission asked of a role. */
function askedKey(asked: Asked): string {
    return asked === null ? "*" : PermissionReference.key(asked);
}

/** One question about rows in hand, answered in one statement by what its steps found. */
class Answer implements Related {
    /** The rules of the statement. */
    readonly rule: Rule;
    /** How the permissions lead to each other. */
    readonly #graph: Graph;
    /** What each step found, by its key. */
    readonly #outcomes: ReadonlyMap<string, StepOutcome>;

    /** Answer for a caller, over the tables as a snapshot has them. */
    constructor(
        authorizer: Authorizer,
        snapshot: Snapshot,
        access: Access,
        outcomes: ReadonlyMap<string, StepOutcome>,
        source: (table: Table) => SQL,
    ) {
        this.rule = new Rule(authorizer, snapshot, access, this, { source, isRecorded: false });
        this.#graph = authorizer.schema.graph;
        this.#outcomes = outcomes;
    }

    /** Match the rows for which a question is answered with yes. */
    async where(question: Question, row: Table): Promise<SQL> {
        const reach = await this.#reach(question, row);

        return reach === "all" ? sql`true` : this.rule.withOpen(row, reach);
    }

    /** Reach the rows for which a question is answered with yes. */
    async #reach(question: Question, row: Table): Promise<Reach> {
        // match the roles that give any of the permissions
        const { rule } = this;
        const { mapping, arrow } = question;
        if (question.kind === "role") {
            return await rule.grants(question.permissions, mapping, row);
        }

        // match the permission by the kind of question
        const { kind, permission } = question;
        switch (kind) {
            case "row":
                return await rule.condition(permission, mapping, row);
            case "permission":
                return await this.permission(permission, mapping, row, new Set());
            case "open":
                return rule.open(mapping, row);
            case "grant":
                return rule.granted(permission, {
                    mapping,
                    row,
                    scope:
                        arrow?.scope === ANY_SCOPE
                            ? ANY_SCOPE
                            : TableMapping.scopeColumn(row, mapping),
                    id: TableMapping.column(row, mapping.id),
                    isRelated: true,
                });
            case "above": {
                // take the permission on the object, or on one above an open object
                const own = await this.permission(permission, mapping, row, new Set());
                const isPrivate = rule.isPrivate(mapping, row);
                const above = this.#allowed("above", arrow === undefined ? [] : [arrow], row);

                return Reach.union([
                    own,
                    isPrivate === undefined
                        ? above
                        : Reach.intersection([sql`NOT ${isPrivate}`, above]),
                ]);
            }
        }
    }

    /** Reach the rows a permission allows, adding nothing for one met again. */
    async permission(
        permission: PermissionReference,
        mapping: TableMapping,
        row: Table,
        seen: ReadonlySet<string>,
    ): Promise<Reach> {
        const key = PermissionReference.key(permission);

        return seen.has(key)
            ? sql`false`
            : await this.rule.rooted(permission, mapping, row, new Set([...seen, key]));
    }

    /** Reach the rows that an expression leads from to an object it allows. */
    async through(expression: ArrowExpression, mapping: TableMapping, row: Table): Promise<Reach> {
        const isTree = expression.kind === "through" && expression.transitive;
        const arrows = this.#graph.leading(mapping, expression);

        return this.#allowed(isTree ? "above" : "permission", arrows, row);
    }

    /** Reach the rows that arrows lead from to an object the caller's grant gives. */
    granted(arrows: readonly Arrow[], _mapping: TableMapping, row: Table): Reach {
        return this.#allowed("grant", arrows, row);
    }

    /** Reach the rows whose parent or owner a role gives any of some permissions on. */
    async roles(permissions: readonly Asked[], mapping: TableMapping, row: Table): Promise<Reach> {
        return this.#allowed("role", this.#graph.owners(mapping), row, permissions);
    }

    /** Reach the rows of which every object they are in is there and open. */
    open(mapping: TableMapping, row: Table): Reach {
        const refused = this.#graph.containers(mapping).flatMap((arrow) => {
            const { leading, allowed } = this.#outcome("open", arrow);

            return [...leading.difference(allowed)];
        });

        return sql`NOT ${Answer.#isAt(row, refused)}`;
    }

    /** Match the rows that some arrows lead from to an object allowed for a question. */
    #allowed(
        kind: Question["kind"],
        arrows: readonly Arrow[],
        row: Table,
        roles: readonly Asked[] = [],
    ): SQL {
        return Answer.#isAt(
            row,
            arrows.flatMap((arrow) => [...this.#outcome(kind, arrow, roles).allowed]),
        );
    }

    /** Read what a step found. */
    #outcome(kind: Question["kind"], arrow: Arrow, roles: readonly Asked[] = []): StepOutcome {
        const key = Answer.key(kind, arrow, roles);

        return present(this.#outcomes.get(key), `the outcome of step '${key}'`);
    }

    /** Read the position of a row in hand, whose own table may live outside the database. */
    static position(row: Table): SQL {
        return sql`${sql.identifier(row[TABLE].name)}.${sql.identifier(ROW_POSITION)}`;
    }

    /** Match the rows at some positions. */
    static #isAt(row: Table, positions: readonly number[]): SQL {
        const names = JSON.stringify([...new Set(positions)].map(String));

        return sql`(${listed(sql`CAST(${Answer.position(row)} AS TEXT)`, sql`${names}`)})`;
    }

    /** Key a step by its question and where its arrow starts. */
    static key(kind: Question["kind"], arrow: Arrow, asked: readonly Asked[] = []): string {
        // tell a role's permissions, which the arrow does not have, apart too
        const { permission, id, key, relation, scope, link } = arrow;
        const { typeReference } = arrow.target.policy;
        const roles = asked.map((each) => askedKey(each));

        return JSON.stringify([
            kind,
            ObjectTypeReference.key(typeReference),
            permission,
            roles,
            id,
            key,
            relation,
            scope,
            link,
        ]);
    }
}
