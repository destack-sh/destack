import type { Dialect } from "../dialect/dialect.ts";
import type { TableDescription } from "../table/description.ts";
import { createLog, logTriggers } from "../log/trigger.ts";
import { LOG, type LogDurability, startHistory, startLog } from "../log/schema.ts";
import { dropDurableLog } from "../sqlite/log.ts";
import { multikeyIndexTriggers, rebuildMultikeyIndex } from "../multikey/trigger.ts";
import { FullTextIndex } from "../search/fulltext.ts";
import { aggregateTriggers } from "../aggregate/trigger.ts";
import { deleteDependents, dependentTriggers } from "../dependent/trigger.ts";
import {
    createStamp,
    createState,
    deleteState,
    coversState,
    ENGINE,
    previousOf,
    type AppliedState,
    presentNames,
    previousNames,
    type TableState,
} from "./state.ts";
import { STATE } from "../log/format.ts";
import * as statement from "./statement.ts";
import { literal, quote } from "../dialect/quote.ts";
import { relation } from "../table/namespace.ts";
import { bridgeTriggers } from "./bridge.ts";
import type { TriggerSet } from "./trigger.ts";
import type { DependentDescription } from "../dependent/description.ts";
import { type Merge, mergeBlobs } from "./merge.ts";
import { canonicalize, Edition, JsonValue, nth, present, Version } from "@destack/schema";
import { Expression } from "../expression/expression.ts";
import { DatabaseError } from "../error/error.ts";
import { inline } from "../sql/render.ts";
import { sql } from "../sql/index.ts";
import { Table } from "../table/table.ts";
import { Address, Plan, type Risk, type Step, type StepKind } from "@destack/resource";
import { type PlanProblem, ResourceError, unreachablePlan } from "@destack/resource/error";

/** The generated triggers a plan removes and reinstalls on the tables it changes. */
const TRIGGERS: readonly TriggerSet[] = [
    logTriggers,
    multikeyIndexTriggers,
    aggregateTriggers,
    dependentTriggers,
    bridgeTriggers,
];

/** The kinds of number columns, each of which stores the other's values. */
const NUMBERS: ReadonlySet<string> = new Set(["integer", "real"]);

/** The phases plan steps run in, in order: expand the tables, convert their rows, contract them. */
const PHASES = ["expand", "convert", "contract"] as const;

/** One change of a database plan to one table, addressed as `table/<name>` and its entries. */
export interface TableStep extends Step {
    /** When the step runs. */
    readonly phase: TablePhase;
    /** The step's SQL, empty for log updates. */
    readonly statements: readonly string[];
    /** The table and columns whose stored values the apply checks. */
    readonly checked?: {
        readonly table: string;
        readonly columns: readonly string[];
        /** Whether the table's rows load again, so that an invalid value empties it. */
        readonly isReloaded: boolean;
    };
    /** The table a SQLite replace step rebuilds, written with the plan's other rebuilds. */
    readonly rebuild?: statement.TableRebuild;
    /** The table whose new full-text index SQLite fills after the steps. */
    readonly indexed?: TableState;
}

/** When a table step runs: expanding tables, converting rows after the triggers, or contracting. */
export type TablePhase = (typeof PHASES)[number];

/** The steps from a database's applied state to its declared tables. */
export interface TablePlan extends Plan<TableStep> {
    /** The database's dialect. */
    readonly dialect: Dialect;
    /** Remove generated triggers before the steps. */
    readonly before: readonly string[];
    /** Create the log and state tables and install triggers after the steps. */
    readonly after: readonly string[];
    /** Remove the triggers on or into the tables the contract rebuilds, before it does. */
    readonly released: readonly string[];
    /** Install the removed triggers again once the tables are rebuilt. */
    readonly restored: readonly string[];
    /** Start the logs of the tables whose columns change kind, once their rows convert. */
    readonly logStarts: readonly string[];
    /** The state recorded once the plan applied. */
    readonly state: readonly AppliedState[];
    /** The applied tables the plan drops. */
    readonly dropped: readonly string[];
    /** Whether the plan changes neither the tables nor their state. */
    readonly isEmpty: boolean;
    /** Whether the plan leaves the applied tables and their states as they are. */
    readonly isAdding: boolean;
}

/** A table plan with the applied times of the tables it read. */
export interface DatabasePlan extends TablePlan {
    /** The applied time of each table the plan read, by name. */
    readonly appliedAt: Readonly<Record<string, number>>;
    /** The undeclared applied tables that stayed for pending changes, by name. */
    readonly stays?: readonly string[];
}

/** A problem the declarations must fix. */
type Problem = PlanProblem;

/** The inputs of a plan. */
export interface PlanInput {
    /** The applied state, empty before the first plan. */
    readonly applied: readonly AppliedState[];
    /** The tables in the database's catalog. */
    readonly existing: readonly string[];
    /** The declared tables. */
    readonly declared: readonly TableState[];
    /** The conflicting tables with their reasons. */
    readonly conflicts?: Merge["conflicts"];
    /** The database's dialect. */
    readonly dialect: Dialect;
    /** Whether a SQLite database keeps its change log on disk or in session-scoped memory. */
    readonly log?: LogDurability;
    /** How SQLite log triggers are installed: lazily as TEMP triggers, or persistently. */
    readonly triggers?: "lazy" | "persistent";
    /** The database's namespace in a shared SQLite store, a prefix of the states' names. */
    readonly namespace?: string;
    /** The applied tables whose declared state differs, by applied name. */
    readonly changed: ReadonlySet<string>;
    /** The applied tables with no rows, whose changes convert and fill nothing. */
    readonly empty: ReadonlySet<string>;
    /** Whether the apply checks the stored values, which a comparison of releases cannot. */
    readonly values?: "checked" | "unknown";
    /** The applied tables of other managers, kept valid as a declared table they use rebuilds. */
    readonly others?: readonly TableState[];
    /** The packages whose kept tables drop although no declaration names the package, by id. */
    readonly purged?: ReadonlySet<string>;
    /** The tables whose rows load again from their homes, emptied when they block a change. */
    readonly reloaded?: ReadonlySet<string>;
}

/** What a plan knows of a table's stored values. */
interface StoredValues {
    /** Whether the table has no rows. */
    readonly isEmpty: boolean;
    /** Whether the values are checked as the plan applies. */
    readonly values: NonNullable<PlanInput["values"]>;
    /** Whether the rows load again from their homes. */
    readonly isReloaded: boolean;
}

/** List the applied tables whose declared state differs, by applied name. */
export function changedTables(
    applied: readonly AppliedState[],
    declared: readonly TableState[],
): Set<string> {
    // compare each declared table with the applied one it retains or renames
    const changed = new Set<string>();
    for (const entry of declared) {
        const previous = previousOf(entry, applied)?.state;
        if (previous !== undefined && !JsonValue.equals(previous, entry)) {
            changed.add(previous.table.name);
        }
    }

    return changed;
}

/** Plan a database's migration, or report every problem to fix. */
export function planTables(input: PlanInput): TablePlan {
    // index applied tables and collect problems
    const { dialect } = input;
    const applied = input.applied.map(({ state }) => state);
    const remaining = new Map(applied.map((state) => [state.table.name, state]));
    const problems: Problem[] = (input.conflicts ?? []).map((conflict) => ({
        target: Address.join("table", conflict.table),
        detail: conflict.reason,
    }));

    // retain the tables a newer release or engine changed
    const conflicting = new Set((input.conflicts ?? []).map((conflict) => conflict.table));
    const retained = input.declared.map((state) =>
        conflicting.has(state.table.name) ? { state } : retainNewer(state, input),
    );
    const declared = retained.map(({ state }) => state);
    problems.push(...retained.flatMap(({ problem }) => problem ?? []));

    // draft the changes, and find the tables of packages not declared here, which stay as they are
    const unmatched = new Map(remaining);
    const drafted = planDeclared({ ...input, declared }, unmatched, [], new Set());
    const purged = input.purged ?? new Set<string>();
    const absent = input.applied.filter(({ state }) => unmatched.has(state.table.name));
    const leaving = new Set(droppedTables(input.declared, absent, purged).ordered);
    const staying = [...unmatched.values()].filter((state) => !leaving.has(state.table.name));

    // rebuild each table referencing a rebuilt one with it, as SQLite enforces their foreign keys
    const others = [...(input.others ?? []), ...staying];
    const following = referencingTables(
        drafted.steps.flatMap((each) => (each.rebuild === undefined ? [] : [each.rebuild.table])),
        [...declared, ...others].map((state) => state.table),
    );

    // plan each agreeing table, and rebuild the tables not declared here that reference a rebuilt one
    const planned = planDeclared({ ...input, declared }, remaining, problems, following);
    const { created, emptied } = planned;
    const followed = others.filter((state) => following.has(state.table.name));
    const rebuilt = [
        ...planned.steps.filter((each) => each.rebuild !== undefined),
        ...followed.map(({ table }): TableStep => {
            // copy every stored column of a table rebuilt as it is
            const copied = table.columns.filter((column) => column.generated === undefined);
            const target = Address.join("table", table.name);
            const detail = "rebuild table: it references a rebuilt table";

            return {
                ...step("replace", target, "safe", detail, []),
                rebuild: { table, copied: copied.map((column) => column.name) },
            };
        }),
    ];

    // rebuild every table together, in the contract once a conversion reads a table's old columns
    const rebuilds = rebuilt.flatMap((each) => (each.rebuild === undefined ? [] : [each.rebuild]));
    const phase: TablePhase = rebuilt.some((each) => each.phase === "contract")
        ? "contract"
        : "expand";
    const [first, ...rest] = rebuilt.map((each) => ({ ...each, phase }));
    const steps =
        first === undefined
            ? planned.steps
            : rebuildSteps(planned.steps, created, [
                  { ...first, statements: statement.rebuildTables(rebuilds) },
                  ...rest,
              ]);

    // plan the tables' retired aggregates, dependents and foreign keys
    steps.push(...aggregateSteps(applied));
    steps.push(...multikeyIndexSteps(declared, applied, dialect));
    steps.push(...dependentSteps(declared, applied));
    steps.push(...(dialect === "postgresql" ? foreignKeySteps(created) : []));
    steps.push(...declared.flatMap((state) => predefinedSteps(state, applied)));
    steps.push(...declared.flatMap((state) => globalIndexSteps(state, applied, input.namespace)));

    // drop applied tables a declared package leaves out, except a newer release's tables
    const undeclared = input.applied.filter(({ state }) => remaining.has(state.table.name));
    const dropped = droppedTables(input.declared, undeclared, purged);
    const dropping: TableStep[] = [];
    for (const name of dropped.ordered) {
        // refuse the drop while a staying table references the table
        const target = Address.join("table", name);
        const previous = present(remaining.get(name), `the applied state of ${name}`);
        const dependents = previous.dependents ?? [];
        const referencing = [...declared, ...others].filter(
            ({ table }) =>
                table.constraints.some((key) => key.kind === "foreignKey" && key.table === name) ||
                dependents.some(
                    (each) => each.onDelete === "restrict" && each.source === table.name,
                ),
        );
        problems.push(
            ...referencing.map(({ table }) => ({
                target,
                detail: `table '${table.name}' stays and references it`,
            })),
        );

        // delete its dependents in the staying tables, as a drop fires no trigger
        const deletions = dependents
            .filter(({ source }) => input.existing.includes(source) && !leaving.has(source))
            .map((each) => deletionStep(each, declared, dialect));
        dropping.push(...deletions);

        // drop the table with its full text and its state
        const statements = [
            ...(previous.fullText === undefined ? [] : FullTextIndex.drop(previous, dialect)),
            statement.dropTable(name),
            deleteState(name, input.namespace),
        ];
        dropping.push(step("delete", target, "destructive", "drop table", statements, "contract"));
    }

    // drop the tables before the contract changes others, without the keys between them
    steps.unshift(...(dialect === "postgresql" ? cyclicKeySteps(dropped.cyclic) : []), ...dropping);

    // fail with every problem at once
    if (problems.length > 0) {
        throw unreachablePlan(problems);
    }

    // find the other tables whose triggers read or write a rebuilt table
    const replaced = new Set(rebuilds.map(({ table }) => table.name));
    const triggered = others.filter(
        (state) =>
            !following.has(state.table.name) &&
            TRIGGERS.some((set) => set.tables(state).some((name) => replaced.has(name))),
    );

    // reinstall the changed tables' triggers around the steps, leaving lazy SQLite log triggers out
    const log = input.log ?? "durable";
    const isSession = dialect === "sqlite" && log === "session";
    const isLazyLog = isSession || (dialect === "sqlite" && input.triggers === "lazy");
    const isCreated = input.existing.includes(relation(STATE, input.namespace));
    const isLegacyLog = isSession && input.existing.includes(relation(LOG, input.namespace));
    const installedTriggers = isLazyLog ? TRIGGERS.filter((set) => set !== logTriggers) : TRIGGERS;
    const triggers = reinstallTriggers(
        [...applied, ...(input.others ?? [])],
        [...declared, ...followed, ...triggered],
        dialect,
        steps,
        isCreated,
        input.namespace,
        log,
        isLegacyLog,
        installedTriggers,
    );

    // find the tables whose triggers sit on or write a table the contract rebuilds
    const contracted = new Set(
        steps.flatMap((each) =>
            each.phase === "contract" && each.rebuild !== undefined
                ? [each.rebuild.table.name]
                : [],
        ),
    );
    const triggering = [...declared, ...followed, ...triggered].filter((state) =>
        [state.table.name, ...installedTriggers.flatMap((set) => set.tables(state))].some((name) =>
            contracted.has(name),
        ),
    );

    // take their triggers off for the rebuild, as SQLite renames no table while a trigger refers to a dropped one
    const released = triggering.flatMap((state) =>
        installedTriggers.flatMap((set) => set.remove(state, dialect)),
    );
    const restored = triggering.flatMap((state) =>
        installedTriggers.flatMap((set) => set.install(state, dialect, input.namespace)),
    );

    // list the steps in the order the phases run them
    const ordered = steps.toSorted(
        (left, right) => PHASES.indexOf(left.phase) - PHASES.indexOf(right.phase),
    );

    // list the statements before the steps
    const before = [
        // delete the rows while the triggers still maintain their indexes
        ...emptied.map((name) => `DELETE FROM ${quote(name)}`),
        ...triggers.before,
        // remove the dropped tables' triggers, as SQLite drops no table whose trigger names a dropped one
        ...applied
            .filter((state) => leaving.has(state.table.name))
            .flatMap((state) => TRIGGERS.flatMap((set) => set.remove(state, dialect))),
    ];

    // compare the states too, as one may change without a statement
    const isUnchanged = changedTables(input.applied, declared).size === 0;
    const isEmpty =
        ordered.length === 0 && before.length === 0 && triggers.after.length === 0 && isUnchanged;

    // report whether its steps are on new tables alone
    const existing = new Set(input.existing);
    const isAdding =
        isUnchanged &&
        dropped.ordered.length === 0 &&
        ordered.every(({ target }) => {
            const name = Address.split(target)[1];

            return name !== undefined && !existing.has(name);
        });

    // start the log of each table that cannot decode its earlier changes
    const appliedBy = new Map(applied.map((state) => [state.table.name, state]));
    const logStarts = declared
        .filter((state) => isKindChanged(state, appliedBy.get(state.table.name)))
        .flatMap((state) => startLog(state.table.name, dialect, input.namespace));

    return {
        dialect,
        steps: ordered,
        before,
        after: triggers.after,
        released,
        restored,
        logStarts,
        state: declared.map((state) => record(state, input.applied)),
        dropped: dropped.ordered,
        isEmpty,
        isAdding,
    };
}

/** Report whether a logged column changes kind, so that the table cannot decode earlier changes. */
function isKindChanged(state: TableState, previous: TableState | undefined): boolean {
    // leave events, which convert no rows and wait in the log
    const { log } = state;
    if (
        log === undefined ||
        previous?.log === undefined ||
        log.appendOnly === true ||
        log.retention === "checkpoint"
    ) {
        return false;
    }

    // compare the kinds of the columns both log
    const logged = new Set(previous.log.columns);
    const kinds = new Map(previous.table.columns.map(({ name, kind }) => [name, kind]));

    return state.table.columns.some(
        ({ name, kind }) =>
            log.columns.includes(name) && logged.has(name) && kinds.get(name) !== kind,
    );
}

/** Report whether an engine is newer than this one. */
function isEngineNewer(engine: Version): boolean {
    return Version.compare(engine, ENGINE) > 0;
}

/** Retain a table a newer release or engine changed, with the problem of its declaration. */
function retainNewer(
    state: TableState,
    { applied, purged }: Pick<PlanInput, "applied" | "purged">,
): { readonly state: TableState; readonly problem?: Problem } {
    // return a table without newer changes as declared
    const found = previousOf(state, applied);
    if (found === undefined) {
        return { state };
    }
    const { engine } = found;
    const { version } = found.state.package;
    const order = Version.compare(state.package.version, version);
    const isNewer = isEngineNewer(engine);
    if (order >= 0 && !isNewer) {
        return { state };
    }

    // record the declared blob columns, which an earlier engine did not
    const { blobs: _blobs, ...unrecorded } = found.state;
    const previous = {
        ...unrecorded,
        ...mergeBlobs(unrecorded.table.columns, [found.state, state]),
    };

    // find the undeclared columns of a purge
    const target = Address.join("table", state.table.name);
    const declared = new Set(state.table.columns.map((column) => column.name));
    const isLeaving =
        purged?.has(previous.package.id) === true &&
        previous.table.columns.some((column) => !declared.has(column.name));
    const newer = isNewer
        ? `needs Destack ${engine}, which changed the table last: this is Destack ${ENGINE}`
        : `needs release ${version}, which changed the table last: this is ${state.package.version}`;

    // refuse a rollback the table does not cover
    if (order < 0 && !coversState(previous, state)) {
        const detail = `rollback to ${state.package.version} cannot read the table as ${version} applied it`;

        return { state: previous, problem: { target, detail } };
    }
    // refuse any other change of the table
    else if (
        isLeaving ||
        (previous.isReplicated === true) !== (state.isReplicated === true) ||
        (order > 0 && !coversState({ ...previous, package: state.package }, state))
    ) {
        return { state: previous, problem: { target, detail: newer } };
    }

    return { state: previous };
}

/** Record a declared table with the engine that last changed it. */
function record(state: TableState, applied: readonly AppliedState[]): AppliedState {
    const previous = previousOf(state, applied);
    const isUnchanged = previous !== undefined && JsonValue.equals(previous.state, state);

    return { state, engine: isUnchanged ? previous.engine : ENGINE };
}

/** Plan each declared table without a conflict. */
function planDeclared(
    input: PlanInput,
    remaining: Map<string, TableState>,
    problems: Problem[],
    following: ReadonlySet<string>,
): {
    readonly steps: TableStep[];
    readonly created: TableDescription[];
    readonly emptied: string[];
} {
    // collect the steps, the created tables and those whose rows load again
    const steps: TableStep[] = [];
    const emptied: string[] = [];
    const created: TableDescription[] = [];
    const conflicting = new Set((input.conflicts ?? []).map((conflict) => conflict.table));
    for (const state of input.declared) {
        // skip a conflicting table
        const name = state.table.name;
        if (conflicting.has(name)) {
            remaining.delete(name);
            continue;
        }
        const previous =
            remaining.get(name) ??
            (state.moved?.table === undefined ? undefined : remaining.get(state.moved.table));
        remaining.delete(previous?.table.name ?? name);

        // forget the state an earlier rename left under the table's old name
        const left =
            state.moved?.table === undefined ? undefined : remaining.get(state.moved.table);
        if (left !== undefined && previous?.table.name === name) {
            remaining.delete(left.table.name);
            steps.push(
                step(
                    "delete",
                    Address.join("table", left.table.name),
                    "safe",
                    "forget renamed table",
                    [deleteState(left.table.name, input.namespace)],
                ),
            );
        }

        // create each missing table unless a newer release renamed it or an unmanaged one has it
        if (!previous) {
            const creating = planCreate(state, input, problems);
            if (creating !== undefined) {
                steps.push(creating);
                created.push(state.table);
            }
        }
        // change an applied table whose declared state differs, or which follows a rebuilt table
        else if (input.changed.has(previous.table.name) || following.has(name)) {
            const plan = (isEmpty: boolean, found: Problem[]) =>
                planChange(state, previous, isEmpty, found, following.has(name), input);
            const found: Problem[] = [];
            const changes = plan(input.empty.has(name), found);

            // empty a table whose rows load again when they block the change
            if (found.length > 0 && input.reloaded?.has(name) === true) {
                emptied.push(previous.table.name);
                const target = Address.join("table", name, "rows");
                steps.push(step("delete", target, "safe", "load the rows again", []));
                steps.push(...plan(true, problems));
            }
            // change any other table with its rows
            else {
                steps.push(...changes);
                problems.push(...found);
            }
        }
    }

    return { steps, created, emptied };
}

/** Plan the creation of a missing table. */
function planCreate(
    state: TableState,
    { applied, existing }: PlanInput,
    problems: Problem[],
): TableStep | undefined {
    const name = state.table.name;
    const renamed = applied.find(
        ({ state: each }) =>
            each.moved?.table === name &&
            Version.compare(each.package.version, state.package.version) > 0,
    )?.state;
    // refuse a table a newer release renamed, which the rollback would create again empty
    if (renamed !== undefined) {
        const detail = `rollback to ${state.package.version} cannot read the table ${renamed.package.version} renamed to ${renamed.table.name}`;
        problems.push({ target: Address.join("table", name), detail });

        return undefined;
    }
    // refuse a name an unmanaged table has
    else if (existing.includes(name)) {
        const target = Address.join("table", name);
        problems.push({ target, detail: "table exists without applied state" });

        return undefined;
    }
    // create the table and its full-text index
    else {
        const statements = [
            ...createStatements(state.table),
            ...(state.fullText === undefined
                ? []
                : FullTextIndex.create(state, state.table.dialect)),
        ];

        return step("create", Address.join("table", name), "safe", "create table", statements);
    }
}

/** Order a plan's steps around its rebuilds: the renames and new tables, the rebuilds, the rest. */
function rebuildSteps(
    steps: readonly TableStep[],
    created: readonly TableDescription[],
    rebuilt: readonly TableStep[],
): TableStep[] {
    // rename before the rebuilds copy by the new names, and create the tables they may reference
    const creating = new Set(created.map((table) => Address.join("table", table.name)));
    const isEarlier = (each: TableStep) => each.action === "rename" || creating.has(each.target);

    return [
        ...steps.filter(isEarlier),
        ...rebuilt,
        ...steps.filter((each) => !isEarlier(each) && each.rebuild === undefined),
    ];
}

/** List the tables referencing some tables by a foreign key, directly or through another. */
function referencingTables(
    referenced: readonly TableDescription[],
    tables: readonly TableDescription[],
): Set<string> {
    // follow the references from the tables found so far until none adds one
    const names = new Set(referenced.map((table) => table.name));
    const following = new Set<string>();
    let found = names.size;
    while (found > 0) {
        found = 0;
        for (const table of tables) {
            const isReferencing = table.constraints.some(
                (constraint) => constraint.kind === "foreignKey" && names.has(constraint.table),
            );
            if (isReferencing && !names.has(table.name)) {
                names.add(table.name);
                following.add(table.name);
                found += 1;
            }
        }
    }

    return following;
}

/** Plan the changes from a table's applied state to its declared one. */
function planChange(
    state: TableState,
    previous: TableState,
    isEmpty: boolean,
    problems: Problem[],
    isFollowing: boolean,
    { namespace, values = "checked", reloaded }: PlanInput,
): TableStep[] {
    // rename a moved table before changing it, with its state under the new name alone
    const name = state.table.name;
    const steps: TableStep[] = [];
    if (previous.table.name !== name) {
        steps.push(
            step(
                "rename",
                Address.join("table", name),
                "backward-incompatible",
                `rename table from ${previous.table.name}`,
                [
                    statement.renameTable(previous.table.name, name),
                    deleteState(previous.table.name, namespace),
                ],
            ),
        );
    }
    const rendered = renderConversions(state, previous, problems);
    const assigned = assignedColumns(rendered);
    const changed = changeTable(
        { ...previous.table, name },
        state.table,
        state,
        assigned,
        isEmpty,
        problems,
        isFollowing,
    );

    // change the tables, convert rows, then run the changes that need the converted rows
    const changes = changed.filter((each) => each.phase === "expand");
    const stored = { isEmpty, values, isReloaded: reloaded?.has(name) === true };
    changes.push(...convertSteps(state, previous, rendered, stored, problems));
    changes.push(...changed.filter((each) => each.phase === "convert"));
    changes.push(...changed.filter((each) => each.phase === "contract"));

    // backfill newly bridged columns
    changes.push(...bridgeSteps(state, previous));
    changes.push(...fullTextSteps(state, previous));

    // reinstall log triggers when nothing else changed
    if (
        changes.length === 0 &&
        canonicalize(state.log ?? null) !== canonicalize(previous.log ?? null)
    ) {
        changes.push(
            step(
                "update",
                Address.join("table", name, "log"),
                "safe",
                `log changes with retention ${state.log?.retention ?? "none"}`,
                [],
            ),
        );
    }

    return [...steps, ...changes];
}

/** Convert rows by each conversion the applied state lacks, in edition order. */
function convertSteps(
    state: TableState,
    previous: TableState,
    rendered: Readonly<Record<string, Readonly<Record<string, string>>>>,
    stored: StoredValues,
    problems: Problem[],
): TableStep[] {
    // refuse a conversion the applied state has that the declared one changes
    const changed = Edition.changed(previous.conversions ?? {}, state.conversions ?? {});
    if (changed.length > 0) {
        const detail = `changes the conversion to edition ${changed.join(", ")} that release ${previous.package.version} applied: add a new edition`;
        problems.push({ target: Address.join("table", state.table.name), detail });
    }

    // run each conversion the applied state lacks
    const conversions = Object.entries(state.conversions ?? {})
        .filter(([edition]) => previous.conversions?.[edition] === undefined)
        .toSorted(([left], [right]) => Number(left) - Number(right));

    // update rows for each edition assigning columns, an edition that only drops some updating none
    const assigning = conversions.filter(
        ([edition]) => Object.keys(rendered[edition] ?? {}).length > 0,
    );
    const updates = assigning.map(([edition]) =>
        convertRows(state, edition, rendered[edition] ?? {}, stored.isReloaded),
    );

    return [...updates, ...changeValues(previous, state, rendered, stored, problems)];
}

/** Backfill the columns the declared state newly bridges from their previous names. */
function bridgeSteps(state: TableState, previous: TableState): TableStep[] {
    const name = state.table.name;
    const bridged = new Set((previous.bridges ?? []).map((bridge) => bridge.to));

    return (state.bridges ?? [])
        .filter((bridge) => !bridged.has(bridge.to))
        .map((bridge) =>
            step(
                "convert",
                Address.join("table", name, "column", bridge.to),
                "fallible",
                `copy ${bridge.from} into ${bridge.to}`,
                [`UPDATE ${quote(name)} SET ${quote(bridge.to)} = ${quote(bridge.from)}`],
                "convert",
            ),
        );
}

/** Fill the multikey indexes an existing table adds. */
function multikeyIndexSteps(
    declared: readonly TableState[],
    applied: readonly TableState[],
    dialect: Dialect,
): TableStep[] {
    return declared.flatMap((state) => {
        // leave a new table to its triggers
        const previous = applied.find((entry) => entry.table.name === state.table.name);
        if (previous === undefined) {
            return [];
        }
        const filled = new Set((previous.multikeyIndexes ?? []).map((each) => canonicalize(each)));

        return (state.multikeyIndexes ?? [])
            .filter((each) => !filled.has(canonicalize(each)))
            .map((each) =>
                step(
                    "update",
                    Address.join("table", state.table.name, "entries", each.name),
                    "safe",
                    `fill the ${each.name} entries`,
                    rebuildMultikeyIndex(each, dialect),
                ),
            );
    });
}

/** Rebuild a full-text index that changed, and drop or create one as declared. */
function fullTextSteps(state: TableState, previous: TableState): TableStep[] {
    // leave an unchanged index of an unrenamed table
    const isSame =
        canonicalize(state.fullText ?? null) === canonicalize(previous.fullText ?? null) &&
        state.fullTextCacheKey === previous.fullTextCacheKey &&
        state.table.name === previous.table.name;
    if (isSame) {
        return [];
    }

    // drop the applied index, then create the declared one
    const dialect = state.table.dialect;
    const rebuilt = step(
        "update",
        Address.join("table", state.table.name, "fullText"),
        "safe",
        "rebuild the full-text index",
        [
            ...(previous.fullText === undefined ? [] : FullTextIndex.drop(previous, dialect)),
            ...(state.fullText === undefined ? [] : FullTextIndex.create(state, dialect)),
        ],
    );

    // fill SQLite's, which PostgreSQL's own expression does
    const isFilled = state.fullText !== undefined && dialect === "sqlite";

    return [isFilled ? { ...rebuilt, indexed: state } : rebuilt];
}

/** Stop maintaining the aggregates an earlier release kept, which the triggers drop. */
function aggregateSteps(applied: readonly TableState[]): TableStep[] {
    return applied.flatMap((previous) =>
        (previous.aggregates ?? []).map((aggregate) =>
            step(
                "delete",
                Address.join("table", aggregate.table, "aggregate", aggregate.column),
                "safe",
                `stop keeping ${aggregate.column} from ${aggregate.source}`,
                [],
            ),
        ),
    );
}

/** Delete the rows depending on a dropped table, under the names a plan gives their table. */
function deletionStep(
    dependent: DependentDescription,
    declared: readonly TableState[],
    dialect: Dialect,
): TableStep {
    // read the present names of the dependent table and its columns
    const state = declared.find(({ table, moved }) =>
        [table.name, moved?.table].includes(dependent.source),
    );
    const names = state === undefined ? new Map<string, string>() : presentNames(state);
    const rename = <Entry extends { readonly column: string }>(entry: Entry) => ({
        ...entry,
        column: names.get(entry.column) ?? entry.column,
    });
    const source = state?.table.name ?? dependent.source;
    const keys = dependent.keys.map(rename);
    const where = dependent.where.map(rename);

    return step(
        "delete",
        Address.join("table", source, "rows"),
        "destructive",
        `delete the rows depending on ${dependent.table}`,
        [deleteDependents({ ...dependent, source, keys, where }, dialect)],
        "convert",
    );
}

/** Start maintaining new dependents and stop maintaining removed ones. */
function dependentSteps(
    declared: readonly TableState[],
    applied: readonly TableState[],
): TableStep[] {
    // start maintaining new dependents
    const created = declared.flatMap((state) => {
        const previous = applied.find((entry) => entry.table.name === state.table.name);

        return missing(state.dependents, previous?.dependents).map((dependent) =>
            step(
                "create",
                Address.join("table", dependent.table, "dependent", dependent.source),
                "safe",
                `${dependent.onDelete} deletes into ${dependent.source}`,
                [],
            ),
        );
    });

    // stop maintaining removed dependents
    const deleted = applied.flatMap((previous) => {
        const state = declared.find((entry) => entry.table.name === previous.table.name);

        return missing(previous.dependents, state?.dependents).map((dependent) =>
            step(
                "delete",
                Address.join("table", dependent.table, "dependent", dependent.source),
                "safe",
                `stop ${dependent.onDelete} deletes into ${dependent.source}`,
                [],
            ),
        );
    });

    return [...created, ...deleted];
}

/** Add the created tables' PostgreSQL foreign keys after every table exists. */
function foreignKeySteps(created: readonly TableDescription[]): TableStep[] {
    return created.flatMap((table) =>
        table.constraints
            .filter((constraint) => constraint.kind === "foreignKey")
            .map((key) =>
                step(
                    "create",
                    Address.join("table", table.name, "constraint", key.name),
                    "safe",
                    `add foreign key ${key.name}`,
                    [statement.addConstraint(table.name, key)],
                ),
            ),
    );
}

/** List the applied tables to drop, each before the tables it references, a cycle's tables last. */
export function droppedTables(
    declared: readonly TableState[],
    left: readonly AppliedState[],
    purged: ReadonlySet<string>,
): {
    readonly ordered: string[];
    readonly cyclic: readonly TableDescription[];
} {
    // find each declared package's newest release
    const releases = new Map<string, Version>();
    for (const state of declared) {
        const release = releases.get(state.package.id);
        if (release === undefined || Version.compare(state.package.version, release) > 0) {
            releases.set(state.package.id, state.package.version);
        }
    }

    // take the tables a declared package's release leaves out, keeping a package's data once all its tables leave until it is purged
    let pending = left
        .filter(({ state, engine }) => {
            const release = releases.get(state.package.id);
            const isPurged = purged.has(state.package.id);

            return release === undefined
                ? isPurged
                : Version.compare(state.package.version, release) <= 0 &&
                      (isPurged || !isEngineNewer(engine));
        })
        .map(({ state }) => state.table);

    // drop the tables in layers, as a foreign key blocks dropping the table it references
    const ordered: string[] = [];
    let layer = unreferencedTables(pending);
    while (layer.length > 0) {
        const names = layer.map((table) => table.name);
        ordered.push(...names);
        pending = pending.filter((table) => !names.includes(table.name));
        layer = unreferencedTables(pending);
    }

    // drop the tables left last, whose foreign keys form a cycle
    ordered.push(...pending.map((table) => table.name));

    return { ordered, cyclic: pending };
}

/** Select the undeclared applied tables that stay, with their foreign key targets. */
export function stayTables(
    left: readonly AppliedState[],
    names: ReadonlySet<string>,
): AppliedState[] {
    // start with the named tables, then add any left table they reference by foreign key
    if (names.size === 0) {
        return [];
    }
    const leftByName = new Map(left.map((entry) => [entry.state.table.name, entry]));
    const selected = new Set<string>();
    for (const name of names) {
        if (leftByName.has(name)) {
            selected.add(name);
        }
    }
    for (const name of selected) {
        const table = leftByName.get(name)?.state.table;
        for (const constraint of table?.constraints ?? []) {
            if (constraint.kind === "foreignKey" && leftByName.has(constraint.table)) {
                selected.add(constraint.table);
            }
        }
    }

    return left.filter((entry) => selected.has(entry.state.table.name));
}

/** Drop the foreign keys between tables dropped as a cycle, as PostgreSQL checks each drop. */
function cyclicKeySteps(cyclic: readonly TableDescription[]): TableStep[] {
    const names = new Set(cyclic.map((table) => table.name));

    return cyclic.flatMap((table) =>
        table.constraints
            .filter((constraint) => constraint.kind === "foreignKey")
            .filter((key) => key.table !== table.name && names.has(key.table))
            .map((key) =>
                step(
                    "delete",
                    Address.join("table", table.name, "constraint", key.name),
                    "destructive",
                    `drop foreign key ${key.name}`,
                    [statement.dropConstraint(table.name, key.name)],
                    "contract",
                ),
            ),
    );
}

/** Select the tables that no other table in the list references. */
function unreferencedTables(tables: readonly TableDescription[]): TableDescription[] {
    // collect the names the foreign keys point at, leaving out a table's own name
    const referenced = new Set(
        tables.flatMap((table) =>
            table.constraints
                .filter((constraint) => constraint.kind === "foreignKey")
                .map((key) => key.table)
                .filter((name) => name !== table.name),
        ),
    );

    return tables.filter((table) => !referenced.has(table.name));
}

/** Remove the changed tables' triggers before the steps and install them again after. */
function reinstallTriggers(
    applied: readonly TableState[],
    declared: readonly TableState[],
    dialect: Dialect,
    steps: readonly TableStep[],
    isCreated: boolean,
    namespace: string | undefined,
    log: LogDurability,
    isLegacyLog: boolean,
    installedTriggers: readonly TriggerSet[],
): { readonly before: string[]; readonly after: string[] } {
    // leave the current triggers of an unchanged database
    const appliedBy = new Map(applied.map((state) => [state.table.name, state]));
    const isCurrent = (state: TableState) =>
        appliedBy.get(state.table.name)?.logTriggerKey === state.logTriggerKey;
    const isSnapshotCurrent = (state: TableState) =>
        appliedBy.get(state.table.name)?.restore === state.restore;
    const isUnchanged = declared.every((state) => isCurrent(state) && isSnapshotCurrent(state));
    if (isCreated && !isLegacyLog && steps.length === 0 && isUnchanged) {
        return { before: [], after: [] };
    }

    // list the tables the steps change, the second segment of each step's address
    const changed = new Set(steps.map((each) => nth(Address.split(each.target), 1)));
    const install = (state: TableState) =>
        installedTriggers.flatMap((triggers) => triggers.install(state, dialect, namespace));
    const isChanged = (state: TableState) =>
        [state.table.name, ...TRIGGERS.flatMap((triggers) => triggers.tables(state))].some(
            (table) => changed.has(table),
        );

    // keep the current triggers of a table no step changes whose declared triggers equal its applied ones
    const kept = new Set(
        isLegacyLog
            ? []
            : declared.flatMap((state) => {
                  const previous = appliedBy.get(state.table.name);
                  const isKept =
                      previous !== undefined &&
                      isCurrent(state) &&
                      !isChanged(previous) &&
                      !isChanged(state) &&
                      install(previous).join("\n") === install(state).join("\n");

                  return isKept ? [state.table.name] : [];
              }),
    );

    // remove triggers only from the declared tables and the tables they rename
    const declaredTables = new Set(
        declared.flatMap((state) =>
            state.moved?.table === undefined
                ? [state.table.name]
                : [state.table.name, state.moved.table],
        ),
    );

    // start the history of each table that kept none under its name
    const histories = declared.flatMap((state) => {
        // skip a new table, and one whose log had its history before
        const previous = appliedBy.get(state.table.name);
        const isStored = previous !== undefined || state.moved?.table !== undefined;
        const isStarted = previous?.log?.retention === "history";
        if (log === "session" || state.log?.retention !== "history" || !isStored || isStarted) {
            return [];
        }

        // start the log too of a table without one
        return startHistory(state.log, previous?.log !== undefined, namespace);
    });

    return {
        before: [
            ...applied
                .filter(
                    (state) => declaredTables.has(state.table.name) && !kept.has(state.table.name),
                )
                .flatMap((state) =>
                    TRIGGERS.flatMap((triggers) => triggers.remove(state, dialect)),
                ),
            ...(isLegacyLog ? dropDurableLog(namespace) : []),
        ],
        after: [
            ...createLog(dialect, namespace, log),
            ...histories,
            createState(namespace),
            createStamp(namespace),
            ...declared.filter((state) => !kept.has(state.table.name)).flatMap(install),
        ],
    };
}

/** A retained column with its applied and its declared description. */
interface ColumnChange {
    /** The column as applied. */
    readonly applied: TableDescription["columns"][number];
    /** The column as declared. */
    readonly declared: TableDescription["columns"][number];
}

/** Plan the changes of one table retained under its name. */
function changeTable(
    previous: TableDescription,
    next: TableDescription,
    state: TableState,
    assigned: Readonly<Record<string, string>>,
    isEmpty: boolean,
    problems: Problem[],
    isFollowing: boolean,
): TableStep[] {
    // rename moved columns first
    const steps: TableStep[] = [];
    const columns = new Map(previous.columns.map((column) => [column.name, column]));
    for (const column of next.columns) {
        const from = previousNames(state, column.name).find((each) => columns.has(each));
        const renamed = from === undefined ? undefined : columns.get(from);
        if (from !== undefined && renamed !== undefined && !columns.has(column.name)) {
            steps.push(
                columnStep(
                    "rename",
                    next.name,
                    renamed,
                    column,
                    "backward-incompatible",
                    `rename column ${from} to ${column.name}`,
                    [statement.renameColumn(next.name, from, column.name)],
                ),
            );
            columns.delete(from);
            columns.set(column.name, { ...renamed, name: column.name });
        }
    }
    const current: TableDescription = {
        ...previous,
        columns: [...columns.values()],
    };

    // derive added, removed and changed columns
    const added = next.columns.filter((column) => !columns.has(column.name));
    const removed = current.columns.filter(
        (column) => !next.columns.some((entry) => entry.name === column.name),
    );
    const changed = next.columns.flatMap((column): ColumnChange[] => {
        const old = columns.get(column.name);
        const isChanged =
            old !== undefined &&
            canonicalize({ ...old, value: undefined }) !==
                canonicalize({ ...column, value: undefined });

        return old !== undefined && isChanged ? [{ applied: old, declared: column }] : [];
    });

    // require a value for each new required column of a table with rows that no conversion assigns
    const unfilled = added.filter(
        (column) => !isEmpty && isUndefaulted(column) && assigned[column.name] === undefined,
    );
    for (const column of unfilled) {
        problems.push({
            target: Address.join("table", next.name),
            detail: `declare a default for the required column ${column.name}, or assign it in a new edition's conversion`,
        });
    }

    // lower the changes per dialect: add, convert, then require the columns a conversion fills
    const filled = filledColumns(added, assigned);

    return [
        ...steps,
        ...(next.dialect === "sqlite"
            ? changeSQLiteTable(current, next, added, removed, changed, assigned, isFollowing)
            : changePostgresTable(current, next, added, removed, changed, filled)),
    ];
}

/** Lower table changes to SQLite, rebuilding for anything beyond additions and indexes. */
function changeSQLiteTable(
    previous: TableDescription,
    next: TableDescription,
    added: readonly TableDescription["columns"][number][],
    removed: readonly TableDescription["columns"][number][],
    changed: readonly ColumnChange[],
    assigned: Readonly<Record<string, string>>,
    isFollowing: boolean,
): TableStep[] {
    // rebuild to follow a rebuilt table, for changes beyond additions and indexes, or a new required column, which SQLite cannot require in place
    const isRebuilt =
        isFollowing ||
        removed.length > 0 ||
        changed.length > 0 ||
        added.some((column) => column.generated?.mode === "stored") ||
        added.some((column) => isUndefaulted(column)) ||
        canonicalize(previous.constraints) !== canonicalize(next.constraints);
    if (isRebuilt) {
        // add the new columns before converting, as nullable, and rebuild in the contract once a conversion reads the old ones
        const isContracted = Object.keys(assigned).length > 0;
        const expanded = isContracted
            ? added.filter((column) => column.generated === undefined)
            : [];
        const expansions = expanded.map((column) =>
            columnStep("create", next.name, null, column, "safe", `add column ${column.name}`, [
                statement.addColumn(next.name, { ...column, nullable: true }, "sqlite"),
            ]),
        );
        const copied = next.columns
            .filter(
                (column) =>
                    column.generated === undefined &&
                    (expanded.includes(column) ||
                        previous.columns.some(
                            (applied) =>
                                applied.name === column.name && applied.generated === undefined,
                        )),
            )
            .map((column) => column.name);
        const isLossy =
            removed.length > 0 ||
            changed.some(({ applied, declared }) => applied.type !== declared.type);
        const isChecked =
            changed.some(({ applied, declared }) => applied.nullable && !declared.nullable) ||
            next.constraints.some(
                (constraint) =>
                    !previous.constraints.some(
                        (applied) => canonicalize(applied) === canonicalize(constraint),
                    ),
            );
        const detail = [
            ...added.map((column) => `add ${column.name}`),
            ...removed.map((column) => `drop ${column.name}`),
            ...changed.map(({ declared }) => `change ${declared.name}`),
        ].join(", ");

        const isConstrained = canonicalize(previous.constraints) !== canonicalize(next.constraints);
        const reason = isConstrained ? "constraints" : "it references a rebuilt table";

        return [
            {
                ...step(
                    "replace",
                    Address.join("table", next.name),
                    isLossy ? "destructive" : isChecked ? "fallible" : "safe",
                    `rebuild table: ${detail || reason}`,
                    [],
                    isContracted ? "contract" : "expand",
                ),
                fields: Object.fromEntries([
                    ...added.map((column) => columnField(null, column)),
                    ...removed.map((column) => columnField(column, null)),
                    ...changed.map(({ applied, declared }) => columnField(applied, declared)),
                ]),
                rebuild: { table: next, copied },
            },
            ...expansions,
        ];
    }

    // add columns and replace changed indexes
    const indexes = changeIndexes(previous, next);

    return [
        ...added.map((column) =>
            columnStep("create", next.name, null, column, "safe", `add column ${column.name}`, [
                statement.addColumn(next.name, column, "sqlite"),
            ]),
        ),
        ...indexes.dropped,
        ...indexes.created,
    ];
}

/** Lower table changes to PostgreSQL alterations. */
function changePostgresTable(
    previous: TableDescription,
    next: TableDescription,
    added: readonly TableDescription["columns"][number][],
    removed: readonly TableDescription["columns"][number][],
    changed: readonly ColumnChange[],
    filled: Readonly<Record<string, string>>,
): TableStep[] {
    // drop the changed constraints and indexes first, as dropping a column drops those using it
    const constraints = changeConstraints(previous, next);
    const indexes = changeIndexes(previous, next);

    // add and drop columns
    const steps: TableStep[] = [
        ...constraints.dropped,
        ...indexes.dropped,
        ...added.map((column) =>
            columnStep("create", next.name, null, column, "safe", `add column ${column.name}`, [
                statement.addColumn(
                    next.name,
                    Object.hasOwn(filled, column.name) ? { ...column, nullable: true } : column,
                    "postgresql",
                ),
            ]),
        ),
        ...removed.map((column) =>
            columnStep(
                "delete",
                next.name,
                column,
                null,
                "destructive",
                `drop column ${column.name}`,
                [statement.dropColumn(next.name, column.name)],
                "contract",
            ),
        ),
    ];

    // alter changed columns in place
    for (const { applied: old, declared: column } of changed) {
        if (old.generated !== undefined || column.generated !== undefined) {
            steps.push(
                columnStep(
                    "replace",
                    next.name,
                    old,
                    column,
                    "safe",
                    `recreate column ${column.name}`,
                    [
                        statement.dropColumn(next.name, column.name),
                        statement.addColumn(next.name, column, "postgresql"),
                    ],
                ),
            );
        } else {
            steps.push(
                columnStep(
                    "update",
                    next.name,
                    old,
                    column,
                    old.type !== column.type
                        ? "destructive"
                        : old.nullable && !column.nullable
                          ? "fallible"
                          : "safe",
                    `change column ${column.name}`,
                    statement.alterColumn(next.name, old, column),
                ),
            );
        }
    }

    // create the changed constraints and indexes over the altered columns
    const created = [...constraints.created, ...indexes.created];
    if (Object.keys(filled).length === 0) {
        return [...steps, ...created];
    }

    // require the columns a conversion fills once it converted the rows, then create the constraints over them
    const required = Object.keys(filled).map((column) =>
        step(
            "update",
            Address.join("table", next.name, "column", column),
            "fallible",
            `require column ${column}`,
            [`ALTER TABLE ${quote(next.name)} ALTER COLUMN ${quote(column)} SET NOT NULL`],
            "convert",
        ),
    );

    return [
        ...steps,
        ...required,
        ...created.map((each) => ({ ...each, phase: "convert" as const })),
    ];
}

/** Plan the drops and creations replacing differing PostgreSQL constraints. */
function changeConstraints(previous: TableDescription, next: TableDescription): TableChanges {
    const { dropped, created } = differing(previous.constraints, next.constraints);

    return {
        dropped: dropped.map((constraint) =>
            step(
                "delete",
                Address.join("table", next.name, "constraint", constraint.name),
                "safe",
                `drop constraint ${constraint.name}`,
                [statement.dropConstraint(next.name, constraint.name)],
            ),
        ),
        created: created.map((constraint) =>
            step(
                "create",
                Address.join("table", next.name, "constraint", constraint.name),
                "fallible",
                `add constraint ${constraint.name}`,
                [statement.addConstraint(next.name, constraint)],
            ),
        ),
    };
}

/** Plan the drops and creations replacing removed, new or changed indexes. */
function changeIndexes(previous: TableDescription, next: TableDescription): TableChanges {
    const { dropped, created } = differing(previous.indexes, next.indexes);

    return {
        dropped: dropped.map((index) =>
            step(
                "delete",
                Address.join("table", next.name, "index", index.name),
                "safe",
                `drop index ${index.name}`,
                [statement.dropIndex(index.name)],
            ),
        ),
        created: created.map((index) =>
            step(
                "create",
                Address.join("table", next.name, "index", index.name),
                index.unique ? "fallible" : "safe",
                `create index ${index.name}`,
                [statement.createIndex(next.name, index)],
            ),
        ),
    };
}

/** The steps replacing a table's differing constraints or indexes: drops, then creations. */
interface TableChanges {
    /** The steps dropping the applied ones that differ. */
    readonly dropped: TableStep[];
    /** The steps creating the declared ones that differ. */
    readonly created: TableStep[];
}

/** Split named items into applied ones to drop and declared ones to create, by definition. */
function differing<Named extends { readonly name: string }>(
    applied: readonly Named[],
    declared: readonly Named[],
): { readonly dropped: Named[]; readonly created: Named[] } {
    const before = new Map(applied.map((named) => [named.name, canonicalize(named)]));
    const after = new Map(declared.map((named) => [named.name, canonicalize(named)]));

    return {
        dropped: applied.filter((named) => after.get(named.name) !== before.get(named.name)),
        created: declared.filter((named) => before.get(named.name) !== after.get(named.name)),
    };
}

/** List the items absent from others, compared by definition. */
function missing<Item>(items: readonly Item[] = [], others: readonly Item[] = []): Item[] {
    const known = new Set(others.map((other) => canonicalize(other)));

    return items.filter((item) => !known.has(canonicalize(item)));
}

/** Upsert a table's new or changed predefined rows and delete the ones it no longer declares. */
function predefinedSteps(state: TableState, applied: readonly TableState[]): TableStep[] {
    // compare the declared rows with the applied ones of the table or its previous name
    const name = state.table.name;
    const previous = applied.find(
        (entry) => entry.table.name === name || entry.table.name === state.moved?.table,
    );
    if (state.predefined === undefined && previous?.predefined === undefined) {
        return [];
    }
    const key = primaryKey(state);
    const declared = new Set((state.predefined ?? []).map((row) => predefinedKey(row, key)));
    const upserted = missing(state.predefined, previous?.predefined);
    const deleted = (previous?.predefined ?? []).filter(
        (row) => !declared.has(predefinedKey(row, key)),
    );
    if (upserted.length === 0 && deleted.length === 0) {
        return [];
    }

    // write each row as declared, and delete the ones no longer declared
    const deletes = deleted.map(
        (row) =>
            `DELETE FROM ${quote(name)} WHERE ${key.map((column) => `${quote(column)} = ${present(row[column], `${name}.${column}`)}`).join(" AND ")}`,
    );

    return [
        step(
            "update",
            Address.join("table", name, "predefined"),
            "safe",
            `keep ${state.predefined?.length ?? 0} predefined rows`,
            [...upsertPredefined(state, upserted), ...deletes],
        ),
    ];
}

/** Queue a table's rows for the global indexes it adds or removes, to build or drop them. */
function globalIndexSteps(
    state: TableState,
    applied: readonly TableState[],
    namespace: string | undefined,
): TableStep[] {
    // compare the declared indexes with those of the applied table, none for a new table
    const name = state.table.name;
    const previous = applied.find(
        (entry) => entry.table.name === name || entry.table.name === state.moved?.table,
    );
    if (previous === undefined) {
        return [];
    }
    const declared = state.globalIndexes ?? [];
    const earlier = previous.globalIndexes ?? [];
    const changed = [
        ...declared.filter(
            (index) =>
                !earlier.some(
                    (each) => each.name === index.name && each.declaration === index.declaration,
                ),
        ),
        ...earlier.filter((index) => !declared.some((each) => each.name === index.name)),
    ];
    if (changed.length === 0) {
        return [];
    }

    // queue every row under each changed index, keyed by the index so the queues stay apart
    const columns = ["request_id", "object_id", "object_scope", "owner", "index", "expires_at"].map(
        quote,
    );
    const queues = changed.map(
        (index) =>
            `INSERT INTO ${quote(relation(index.outbox, namespace))} (${columns.join(", ")}) SELECT ${literal(`index:${index.name}`)}, ${quote(index.id)}, ${quote(index.scope)}, ${quote(index.scope)}, ${literal(index.name)}, 0 FROM ${quote(name)} WHERE true ON CONFLICT DO NOTHING`,
    );

    return [
        step(
            "update",
            Address.join("table", name, "globalIndexes"),
            "safe",
            `queue the rows for ${changed.map((index) => index.name).join(", ")}`,
            queues,
        ),
    ];
}

/** Write a table's predefined rows as declared, replacing the stored ones. */
export function upsertPredefined(
    state: TableState,
    rows: readonly Readonly<Record<string, string>>[] = state.predefined ?? [],
): string[] {
    const name = state.table.name;
    const key = primaryKey(state);

    return rows.map((row) => {
        // list the values, and update every column but the key on a conflict
        const columns = Object.keys(row);
        const values = columns.map((column) => present(row[column], `${name}.${column}`));
        const updates = columns
            .filter((column) => !key.includes(column))
            .map((column) => `${quote(column)} = excluded.${quote(column)}`);
        const conflict =
            updates.length === 0 ? "DO NOTHING" : `DO UPDATE SET ${updates.join(", ")}`;

        return `INSERT INTO ${quote(name)} (${columns.map(quote).join(", ")}) VALUES (${values.join(", ")}) ON CONFLICT (${key.map(quote).join(", ")}) ${conflict}`;
    });
}

/** Read the primary key columns of a table with predefined rows. */
function primaryKey(state: TableState): readonly string[] {
    const [key] = state.table.constraints.flatMap((constraint) =>
        constraint.kind === "primaryKey" ? [constraint.columns] : [],
    );
    if (key === undefined) {
        throw new TypeError(`'${state.table.name}' has predefined rows but no primary key`);
    }

    return key;
}

/** Write a predefined row's key as its SQL literals, alike for equal keys. */
function predefinedKey(row: Readonly<Record<string, string>>, key: readonly string[]): string {
    return JSON.stringify(key.map((column) => row[column]));
}

/** Create a table and its indexes. */
function createStatements(table: TableDescription): string[] {
    return [
        statement.createTable(table),
        ...table.indexes.map((index) => statement.createIndex(table.name, index)),
    ];
}

/** Convert every row of a table from earlier editions by the conversion leading to one. */
function convertRows(
    state: TableState,
    edition: string,
    assignments: Readonly<Record<string, string>>,
    isReloaded: boolean,
): TableStep {
    // assign every converted column in one statement
    const name = state.table.name;
    const set = Object.entries(assignments)
        .map(([column, expression]) => `${quote(column)} = ${expression}`)
        .join(", ");

    return {
        ...step(
            "convert",
            Address.join("table", name),
            "fallible",
            `convert rows to edition ${edition}`,
            [`UPDATE ${quote(name)} SET ${set}`],
            "convert",
        ),
        checked: { table: name, columns: Object.keys(assignments), isReloaded },
    };
}

/** Check retained columns' values: a JSON change checks known rows, another needs a conversion. */
function changeValues(
    previous: TableState,
    state: TableState,
    rendered: Readonly<Record<string, Readonly<Record<string, string>>>>,
    { isEmpty, values, isReloaded }: StoredValues,
    problems: Problem[],
): TableStep[] {
    // compare each retained column's value schema, under its previous name when moved
    const steps: TableStep[] = [];
    const name = state.table.name;
    const stored = new Set(previous.table.columns.map((column) => column.name));
    for (const column of state.table.columns) {
        const from =
            previousNames(state, column.name).find((each) => stored.has(each)) ?? column.name;
        const old = previous.table.columns.find(
            (entry) => entry.name === from || entry.name === column.name,
        );
        if (old === undefined) {
            continue;
        }

        // plan the change, leaving convert steps to row conversions, which an empty table skips
        const isConverted =
            isEmpty ||
            Object.values(rendered).some((assigned) => assigned[column.name] !== undefined);
        try {
            const planned = Plan.of({
                target: Address.join("table", name, "column", column.name),
                before: old.value,
                after: column.value,
                release: state.package.version,
                compatibility: "backward",
                isConverted,
            });
            for (const change of planned.steps.filter((entry) => entry.action === "update")) {
                steps.push(step("update", change.target, change.risk, change.detail, []));
            }
        } catch (error) {
            if (!ResourceError.is(error, "PLAN_BLOCKED")) {
                throw error;
            }

            // check the stored JSON values as the change applies, else refuse it
            if (values === "checked" && old.kind === "json" && column.kind === "json") {
                const target = Address.join("table", name, "column", column.name);
                steps.push({
                    ...step(
                        "convert",
                        target,
                        "fallible",
                        "check the stored values",
                        [],
                        "convert",
                    ),
                    checked: { table: name, columns: [column.name], isReloaded },
                });
            } else {
                problems.push(...error.data.problems);
            }
        }
    }

    return steps;
}

/** Read the new editions' rendered assignments by column, a later edition's winning. */
function assignedColumns(
    rendered: Readonly<Record<string, Readonly<Record<string, string>>>>,
): Record<string, string> {
    const editions = Object.entries(rendered).toSorted(
        ([left], [right]) => Number(left) - Number(right),
    );

    return Object.fromEntries(editions.flatMap(([, assignments]) => Object.entries(assignments)));
}

/** Render the new editions' conversions as SQL, each over the row the edition before it stores. */
function renderConversions(
    state: TableState,
    previous: TableState,
    problems: Problem[],
): Record<string, Record<string, string>> {
    // start from the row as stored, under the table's new name and its moved columns' new names
    const moved = presentNames(state);
    const nameOf = (column: string) => moved.get(column) ?? column;
    const before = new Set(previous.table.columns.map((column) => column.name));
    const columns = previous.table.columns.map((column) => {
        const name = nameOf(column.name);

        return before.has(name) ? column : { ...column, name };
    });

    // render the new editions in order, each over the row the earlier editions converted
    const editions = Object.entries(state.conversions ?? {})
        .filter(([edition]) => previous.conversions?.[edition] === undefined)
        .toSorted(([left], [right]) => Number(left) - Number(right));
    const rendered: Record<string, Record<string, string>> = {};
    const names = new Set(state.table.columns.map((column) => column.name));
    const lost: Record<string, Expression> = {};
    const stale = new Set<string>();
    for (const [edition, declared] of editions) {
        // refuse to read a lost column whose sources an edition has changed since
        for (const [column, expression] of Object.entries(declared)) {
            const read = [...Expression.columns(expression)].find((name) => stale.has(name));
            if (read !== undefined) {
                problems.push({
                    target: Address.join("table", state.table.name, "column", column),
                    detail: `convert ${column} without ${read}: an edition changes what ${read} is read from`,
                });
            }
        }

        // read a column that the table has lost as its assignment
        const assignments = Object.fromEntries(
            Object.entries(declared).map(([column, expression]) => [
                nameOf(column),
                Expression.inline(Expression.rename(expression, nameOf), lost),
            ]),
        );
        const row = {
            ...previous.table,
            name: state.table.name,
            columns: [...columns],
        };
        const stored = Table.from(row, previous.package);
        rendered[edition] = Object.fromEntries(
            Object.entries(assignments).flatMap(([column, expression]) => {
                // leave out a lost column
                if (!names.has(column)) {
                    lost[column] = expression;

                    return [];
                }
                const assigned = renderAssignment(state, column, expression, stored, problems);

                return assigned === undefined ? [] : [[column, assigned]];
            }),
        );

        // find the lost columns that this edition makes unreadable
        for (const [column, expression] of Object.entries(lost)) {
            const isChanged = [...Expression.columns(expression)].some(
                (name) => rendered[edition]?.[name] !== undefined,
            );
            if (isChanged) {
                stale.add(column);
            }
        }

        // add the columns this edition fills to the row the next edition reads
        for (const column of state.table.columns) {
            if (
                Object.hasOwn(assignments, column.name) &&
                !columns.some((each) => each.name === column.name)
            ) {
                columns.push(column);
            }
        }
    }

    return rendered;
}

/** Render an assignment over the stored row, refusing a missing column or another kind. */
function renderAssignment(
    state: TableState,
    column: string,
    expression: Expression,
    stored: Table,
    problems: Problem[],
): string | undefined {
    // read the declared column and the assignment's kind over the stored row
    const target = Address.join("table", state.table.name, "column", column);
    const declared = present(
        state.table.columns.find((each) => each.name === column),
        `the converted column '${column}'`,
    );
    let produced: ReturnType<typeof Expression.kindOf>;
    try {
        produced = Expression.kindOf(expression, stored);
    } catch (error) {
        if (!DatabaseError.is(error, "QUERY_INVALID")) {
            throw error;
        }
        problems.push({
            target,
            detail: `convert ${column} from the stored row: ${error.message}`,
        });

        return undefined;
    }

    // fill a nullable column of any kind with nulls, and refuse another kind, whole numbers and reals alike
    const kind = produced === "null" && declared.nullable ? declared.kind : produced;
    const isSameKind = kind === declared.kind || (NUMBERS.has(kind) && NUMBERS.has(declared.kind));
    if (!isSameKind) {
        problems.push({
            target,
            detail: `convert ${column} to a ${declared.kind}: the conversion produces ${kind}`,
        });

        return undefined;
    }

    // fill an all-null conversion with a bare null, which takes the column's type
    const rendered = produced === "null" ? sql`NULL` : Expression.render(expression, stored);

    // store a JSON value as SQLite's plain text, dropping the JSON subtype a log trigger would nest
    const isSqliteJson = declared.kind === "json" && state.table.dialect === "sqlite";
    const filled = isSqliteJson ? sql`(${rendered} || '')` : rendered;

    return inline(filled, state.table.dialect);
}

/** Decide whether a column needs a value from each row: required, without default or generator. */
function isUndefaulted(column: TableDescription["columns"][number]): boolean {
    return !column.nullable && column.default === undefined && column.generated === undefined;
}

/** Map each added required column a conversion assigns to its assignment. */
function filledColumns(
    added: readonly TableDescription["columns"][number][],
    assigned: Readonly<Record<string, string>>,
): Record<string, string> {
    return Object.fromEntries(
        added.flatMap((column) => {
            const assignment = assigned[column.name];

            return isUndefaulted(column) && assignment !== undefined
                ? [[column.name, assignment]]
                : [];
        }),
    );
}

/** Build a step changing one column, from its applied and declared definitions. */
function columnStep(
    action: StepKind,
    table: string,
    before: TableDescription["columns"][number] | null,
    after: TableDescription["columns"][number] | null,
    risk: Risk,
    detail: string,
    statements: readonly string[],
    phase: TablePhase = "expand",
): TableStep {
    // address the column by its name
    const field = columnField(before, after);
    const [name] = field;

    return {
        ...step(
            action,
            Address.join("table", table, "column", name),
            risk,
            detail,
            statements,
            phase,
        ),
        fields: Object.fromEntries([field]),
    };
}

/** Describe a column's applied and declared definitions, under its name. */
function columnField(
    before: TableDescription["columns"][number] | null,
    after: TableDescription["columns"][number] | null,
): [string, { before: JsonValue; after: JsonValue }] {
    const { name } = present(after ?? before, "a changed column");

    return [name, { before, after }];
}

/** Build a step. */
function step(
    action: StepKind,
    target: Address,
    risk: Risk,
    detail: string,
    statements: readonly string[],
    phase: TablePhase = "expand",
): TableStep {
    return { action, target, risk, detail, phase, statements };
}
