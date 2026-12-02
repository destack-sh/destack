import type { TriggerSet } from "../migration/trigger.ts";
import type { Dialect } from "../dialect/dialect.ts";
import { assertNever } from "../error/error.ts";
import { quote } from "../dialect/quote.ts";
import type { AggregateDescription } from "./description.ts";
import { boundedName } from "../table/namespace.ts";

/** The longest suffix an aggregate trigger name takes. */
const SUFFIX = "_maintain";

/** Remove an aggregate's triggers. */
function remove(aggregate: AggregateDescription, dialect: Dialect): string[] {
    const prefix = triggerPrefix(aggregate);

    // drop each SQLite trigger
    if (dialect === "sqlite") {
        return ["insert", "delete", "update"].map(
            (suffix) => `DROP TRIGGER IF EXISTS ${quote(`${prefix}_${suffix}`)}`,
        );
    }
    // drop the PostgreSQL function with its trigger
    else if (dialect === "postgresql") {
        return [`DROP FUNCTION IF EXISTS ${quote(`${prefix}_maintain`)}() CASCADE`];
    }
    // reject other dialects
    else {
        return assertNever(dialect);
    }
}

/** Build the names of an aggregate's triggers with room for their suffixes. */
function triggerPrefix(aggregate: AggregateDescription): string {
    return boundedName(
        `${aggregate.source}__${aggregate.table}_${aggregate.column}`,
        SUFFIX.length,
    );
}

// TODO #Cleanup: drop once every database applied a state without aggregates
/** The triggers of the aggregates an earlier release kept, which a migration only drops. */
export const aggregateTriggers: TriggerSet = {
    install: () => [],
    remove: (state, dialect) =>
        (state.aggregates ?? []).flatMap((aggregate) => remove(aggregate, dialect)),
    tables: (state) => (state.aggregates ?? []).flatMap((each) => [each.source, each.table]),
};
