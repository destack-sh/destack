import { match } from "../sql/render.ts";
import type { TriggerSet } from "../migration/trigger.ts";
import type { Dialect } from "../dialect/dialect.ts";
import { assertNever } from "../error/error.ts";
import { literal, quote } from "../dialect/quote.ts";
import type { DependentDescription } from "./description.ts";
import { LOG_REPLICA } from "../log/schema.ts";
import { boundedName, relation } from "../table/namespace.ts";

/** The message refusing a deletion, classified as a broken reference. */
const RESTRICTED = "FOREIGN KEY constraint failed";

/** Generate the trigger cascading or refusing a row's deletion for its dependents. */
function install(dependent: DependentDescription, dialect: Dialect, namespace?: string): string[] {
    // build the trigger name and the replica guard
    const name = triggerName(dependent);
    const replica = quote(relation(LOG_REPLICA, namespace));
    const idle = `NOT EXISTS (SELECT 1 FROM ${replica})`;
    const source = quote(dependent.source);
    const rows = `${source} WHERE ${[
        ...dependent.keys.map(
            (key) => `${source}.${quote(key.column)} = OLD.${quote(key.references)}`,
        ),
        ...dependent.where.map(
            (entry) => `${source}.${quote(entry.column)} ${match(entry.value, dialect)}`,
        ),
    ].join(" AND ")}`;
    const message = `${RESTRICTED}: ${dependent.source} references ${dependent.table}`;

    // delete or refuse in a SQLite trigger
    if (dialect === "sqlite") {
        return [
            dependent.onDelete === "cascade"
                ? `CREATE TRIGGER ${name} AFTER DELETE ON ${quote(dependent.table)}
                    WHEN ${idle} BEGIN DELETE FROM ${rows}; END`
                : `CREATE TRIGGER ${name} AFTER DELETE ON ${quote(dependent.table)}
                    WHEN ${idle} AND EXISTS (SELECT 1 FROM ${rows})
                    BEGIN SELECT RAISE(ABORT, ${literal(message)}); END`,
        ];
    }
    // delete or refuse through one PostgreSQL function
    else if (dialect === "postgresql") {
        const effect =
            dependent.onDelete === "cascade"
                ? `DELETE FROM ${rows};`
                : `IF EXISTS (SELECT 1 FROM ${rows}) THEN
                      RAISE EXCEPTION USING ERRCODE = 'foreign_key_violation', MESSAGE = ${literal(message)};
                  END IF;`;

        return [
            `CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$ BEGIN
                IF EXISTS (SELECT 1 FROM ${replica}) THEN RETURN NULL; END IF;
                ${effect}
                RETURN NULL;
            END $$`,
            `CREATE TRIGGER ${name} AFTER DELETE ON ${quote(dependent.table)}
                FOR EACH ROW EXECUTE FUNCTION ${name}()`,
        ];
    }
    // reject other dialects
    else {
        return assertNever(dialect);
    }
}

/** Remove a dependent's trigger. */
function remove(dependent: DependentDescription, dialect: Dialect): string[] {
    const name = triggerName(dependent);

    // drop the SQLite trigger
    if (dialect === "sqlite") {
        return [`DROP TRIGGER IF EXISTS ${name}`];
    }
    // drop the PostgreSQL function with its trigger
    else if (dialect === "postgresql") {
        return [`DROP FUNCTION IF EXISTS ${name}() CASCADE`];
    }
    // reject other dialects
    else {
        return assertNever(dialect);
    }
}

/** Build a dependent's trigger name. */
function triggerName(dependent: DependentDescription): string {
    const columns = dependent.keys.map((key) => key.column).join("_");

    return quote(boundedName(`${dependent.table}__${dependent.source}_${columns}`));
}

/** Generate the deletion of every row's dependents, for a table dropped without its triggers. */
export function deleteDependents(dependent: DependentDescription, dialect: Dialect): string {
    // match the rows as the trigger does
    const columns = dependent.keys.map((key) => quote(key.column)).join(", ");
    const references = dependent.keys.map((key) => quote(key.references)).join(", ");
    const conditions = [
        `(${columns}) IN (SELECT ${references} FROM ${quote(dependent.table)})`,
        ...dependent.where.map((entry) => `${quote(entry.column)} ${match(entry.value, dialect)}`),
    ];

    return `DELETE FROM ${quote(dependent.source)} WHERE ${conditions.join(" AND ")}`;
}

/** The triggers that maintain dependents. */
export const dependentTriggers: TriggerSet = {
    install: (state, dialect, namespace) =>
        (state.dependents ?? []).flatMap((dependent) => install(dependent, dialect, namespace)),
    remove: (state, dialect) =>
        (state.dependents ?? []).flatMap((dependent) => remove(dependent, dialect)),
    tables: (state) => (state.dependents ?? []).flatMap((each) => [each.table, each.source]),
};
