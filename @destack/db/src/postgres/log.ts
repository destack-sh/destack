import type { ChangeDescription } from "../log/description.ts";
import { literal, quote } from "../dialect/quote.ts";
import {
    CHANGED_AT_SETTING,
    COMMIT_TOKEN_SETTING,
    createEpoch,
    LOG,
    LOG_CHANNEL,
    LOG_EPOCH,
    LOG_ACTOR,
    LOG_START,
    type LogDialect,
    COMMIT_LOCK,
} from "../log/schema.ts";

/** The transaction-local setting with the already stamped transaction. */
const STAMPED_SETTING = "destack.stamped";

/** The bytes of table names in one commit notification. */
const NOTIFICATION_BYTES = 7_800;

/** The PostgreSQL log: its tables, functions and triggers. */
export const postgresLog: LogDialect = {
    version: 2,
    create: () => createPostgresLog(),
    install: (table, description) => postgresLogTriggers(table, description),
    remove: (table) => [
        `DROP TRIGGER IF EXISTS ${quote("destack_change")} ON ${quote(table)}`,
        `DROP TRIGGER IF EXISTS ${quote("destack_append")} ON ${quote(table)}`,
    ],
};

/** Create the PostgreSQL log, its log start and its functions. */
function createPostgresLog(): readonly string[] {
    // create the log with its stamp and record functions
    return [...createLogTables(), ...createEpoch(), ...createStamp(), createRecord()];
}

/** Create the log table with its indexes and sequence and the log start. */
function createLogTables(): string[] {
    const log = quote(LOG);

    return [
        `CREATE TABLE IF NOT EXISTS ${log} (
            id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            sequence BIGINT UNIQUE,
            "transaction" TEXT NOT NULL,
            "table" TEXT NOT NULL,
            key JSONB NOT NULL,
            operation TEXT NOT NULL,
            "row" JSONB NOT NULL,
            previous JSONB,
            scope TEXT NOT NULL,
            retention TEXT NOT NULL,
            changed_at BIGINT NOT NULL
        )`,
        `CREATE INDEX IF NOT EXISTS ${quote(`${LOG}_compaction`)} ON ${log}(retention, changed_at)`,
        `CREATE INDEX IF NOT EXISTS ${quote(`${LOG}_scope`)} ON ${log}(scope, sequence)`,
        `CREATE INDEX IF NOT EXISTS ${quote(`${LOG}_table`)} ON ${log}("table", sequence)`,
        `CREATE INDEX IF NOT EXISTS ${quote(`${LOG}_transaction_sequence`)} ON ${log}("transaction", sequence)`,
        `CREATE INDEX IF NOT EXISTS ${quote(`${LOG}_unstamped`)} ON ${log}("transaction", id) WHERE sequence IS NULL`,
        `CREATE SEQUENCE IF NOT EXISTS ${quote(`${LOG}_sequence`)}`,
        `CREATE TABLE IF NOT EXISTS ${quote(LOG_START)} (
            "table" TEXT PRIMARY KEY,
            sequence BIGINT NOT NULL
        )`,
        `CREATE TABLE IF NOT EXISTS ${quote(LOG_ACTOR)} (
            "transaction" TEXT PRIMARY KEY,
            actor JSONB,
            after JSONB NOT NULL
        )`,
    ];
}

/** Create the stamp numbering entries in commit order, and its deferred trigger as the fallback. */
function createStamp(): string[] {
    // name the log, the stamp a transaction calls last, and the trigger function stamping at commit
    const log = quote(LOG);
    const stamp = quote(`${LOG}_stamp`);
    const commit = quote(`${LOG}_commit`);

    return [
        `DO $$ BEGIN
            IF EXISTS (SELECT FROM pg_proc WHERE proname = '${LOG}_stamp' AND pronamespace = current_schema()::regnamespace AND prorettype = 'trigger'::regtype) THEN
                DROP FUNCTION ${stamp}() CASCADE;
            END IF;
        END $$`,
        `CREATE OR REPLACE FUNCTION ${stamp}() RETURNS TABLE (first BIGINT, last BIGINT) LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
        DECLARE
            transaction_id TEXT := pg_current_xact_id_if_assigned()::TEXT;
            unstamped BIGINT;
            tables TEXT[];
            batch TEXT[] := '{}';
            bytes INTEGER := 0;
            name TEXT;
        BEGIN
            IF transaction_id IS NULL OR current_setting('${STAMPED_SETTING}', true) = transaction_id THEN RETURN; END IF;
            SELECT count(*), array_agg(DISTINCT "table") INTO unstamped, tables
            FROM ${log} WHERE "transaction" = transaction_id AND sequence IS NULL;
            IF unstamped = 0 THEN RETURN; END IF;
            PERFORM pg_advisory_xact_lock(${COMMIT_LOCK}, hashtext(current_schema()));
            first := nextval('${LOG}_sequence');
            last := first + unstamped - 1;
            PERFORM setval('${LOG}_sequence', last);
            UPDATE ${log} SET sequence = numbered.sequence
            FROM (
                SELECT id, first + row_number() OVER (ORDER BY id) - 1 AS sequence
                FROM ${log} WHERE "transaction" = transaction_id AND sequence IS NULL
            ) AS numbered
            WHERE ${log}.id = numbered.id;
            FOREACH name IN ARRAY tables LOOP
                IF bytes + octet_length(name) + 3 > ${NOTIFICATION_BYTES} THEN
                    PERFORM pg_notify('${LOG_CHANNEL}_' || md5(current_schema()), json_build_object('kind', 'commit', 'tables', batch, 'sequence', last)::TEXT);
                    batch := '{}';
                    bytes := 0;
                END IF;
                batch := batch || name;
                bytes := bytes + octet_length(name) + 3;
            END LOOP;
            PERFORM pg_notify('${LOG_CHANNEL}_' || md5(current_schema()), json_strip_nulls(json_build_object('kind', 'commit', 'tables', batch, 'sequence', last, 'token', NULLIF(current_setting('${COMMIT_TOKEN_SETTING}', true), '')))::TEXT);
            PERFORM set_config('${STAMPED_SETTING}', transaction_id, true);
            RETURN NEXT;
        END $$`,
        `CREATE OR REPLACE FUNCTION ${commit}() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
        BEGIN
            IF current_setting('${STAMPED_SETTING}', true) = NEW."transaction" THEN RETURN NULL; END IF;
            PERFORM ${stamp}();
            RETURN NULL;
        END $$`,
        `DO $$ BEGIN
            IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgname = '${LOG}_stamp' AND tgrelid = '${log}'::regclass) THEN
                CREATE CONSTRAINT TRIGGER ${stamp} AFTER INSERT ON ${log}
                    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ${commit}();
            END IF;
        END $$`,
    ];
}

/** Create the function recording a row change. */
function createRecord(): string {
    const log = quote(LOG);

    return `CREATE OR REPLACE FUNCTION ${quote(`${LOG}_record`)}() RETURNS trigger LANGUAGE plpgsql SET bytea_output = 'hex' SET search_path FROM CURRENT AS $$
        DECLARE
            retention TEXT := TG_ARGV[0];
            key_columns TEXT[] := TG_ARGV[1]::TEXT[];
            recorded TEXT[] := TG_ARGV[2]::TEXT[];
            exact TEXT[] := TG_ARGV[3]::TEXT[];
            binary_columns TEXT[] := TG_ARGV[4]::TEXT[];
            scope_column TEXT := TG_ARGV[5];
            database_scope TEXT;
            old_scope TEXT;
            new_scope TEXT;
            previous JSONB;
            now_ms BIGINT := NULLIF(current_setting('${CHANGED_AT_SETTING}', true), '')::BIGINT;
            transaction_id TEXT := pg_current_xact_id()::TEXT;
            old_row JSONB;
            new_row JSONB;
            old_key JSONB;
            new_key JSONB;
            old_recorded JSONB;
            new_recorded JSONB;
            name TEXT;
        BEGIN
            IF now_ms IS NULL THEN
                RAISE EXCEPTION 'a logged write of % runs outside a transaction: run it in a transaction', TG_TABLE_NAME USING ERRCODE = '25P01';
            END IF;
            IF TG_OP <> 'INSERT' THEN old_row := to_jsonb(OLD); END IF;
            IF TG_OP <> 'DELETE' THEN new_row := to_jsonb(NEW); END IF;
            IF TG_OP = 'UPDATE' AND old_row = new_row THEN RETURN NULL; END IF;
            ${recordedImage("old")}
            ${recordedImage("new")}
            IF scope_column IS NULL THEN
                SELECT scope INTO database_scope FROM ${quote(LOG_EPOCH)} WHERE slot = 1;
                IF database_scope IS NULL THEN
                    RAISE EXCEPTION 'the database has no scope for the rows of %', TG_TABLE_NAME;
                END IF;
                IF old_row IS NOT NULL THEN old_scope := database_scope; END IF;
                IF new_row IS NOT NULL THEN new_scope := database_scope; END IF;
            ELSE
                old_scope := old_row ->> scope_column;
                new_scope := new_row ->> scope_column;
            END IF;
            IF TG_OP = 'UPDATE' AND old_key = new_key AND old_scope IS NOT DISTINCT FROM new_scope THEN
                SELECT jsonb_object_agg(entry.key, entry.value) INTO previous
                FROM jsonb_each(old_recorded) AS entry
                WHERE entry.value IS DISTINCT FROM new_recorded -> entry.key;
            END IF;
            IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND (old_key <> new_key OR old_scope IS DISTINCT FROM new_scope)) THEN
                INSERT INTO ${log}("transaction", "table", key, operation, "row", scope, retention, changed_at)
                VALUES (transaction_id, TG_TABLE_NAME, old_key, 'delete', old_recorded, old_scope, retention, now_ms);
            END IF;
            IF TG_OP <> 'DELETE' THEN
                INSERT INTO ${log}("transaction", "table", key, operation, "row", previous, scope, retention, changed_at)
                VALUES (transaction_id, TG_TABLE_NAME, new_key,
                    CASE WHEN TG_OP = 'INSERT' OR old_key <> new_key OR old_scope IS DISTINCT FROM new_scope THEN 'insert' ELSE 'update' END,
                    new_recorded, previous, new_scope, retention, now_ms);
            END IF;
            RETURN NULL;
        END $$`;
}

/** Read one row image's key and recorded columns. */
function recordedImage(side: "old" | "new"): string {
    return `IF ${side}_row IS NOT NULL THEN
                SELECT jsonb_agg(${side}_row -> column_name ORDER BY position) INTO ${side}_key
                FROM unnest(key_columns) WITH ORDINALITY AS entry(column_name, position);
                SELECT jsonb_object_agg(column_name, ${side}_row -> column_name) INTO ${side}_recorded
                FROM unnest(recorded) AS entry(column_name);
                FOREACH name IN ARRAY exact LOOP
                    IF ${side}_recorded -> name <> 'null'::jsonb THEN
                        ${side}_recorded := jsonb_set(${side}_recorded, ARRAY[name], to_jsonb(${side}_recorded ->> name));
                    END IF;
                END LOOP;
                FOREACH name IN ARRAY binary_columns LOOP
                    IF ${side}_recorded -> name <> 'null'::jsonb THEN
                        ${side}_recorded := jsonb_set(${side}_recorded, ARRAY[name], to_jsonb(substr(${side}_recorded ->> name, 3)));
                    END IF;
                END LOOP;
            END IF;`;
}

/** Create the function refusing an update of an append-only table. */
function createRefusal(): string {
    return `CREATE OR REPLACE FUNCTION ${quote(`${LOG}_append`)}() RETURNS trigger LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
        BEGIN
            RAISE EXCEPTION 'append-only table: %', TG_TABLE_NAME;
        END $$`;
}

/** Generate the trigger on a table's relation calling the shared PostgreSQL function. */
function postgresLogTriggers(target: string, description: ChangeDescription): string[] {
    // write the column lists as array literals
    const table = quote(target);

    // pass the retention, the column lists and the scope column when the table has one
    const parameters = [
        literal(description.retention),
        literal(array(description.key)),
        literal(array(description.columns)),
        literal(array(description.exact)),
        literal(array(description.binary)),
        ...(description.scope === undefined ? [] : [literal(description.scope)]),
    ];

    // log only an append-only table's insertions, refusing updates and leaving deletions unlogged
    if (description.appendOnly === true) {
        return [
            createRefusal(),
            `CREATE TRIGGER ${quote("destack_change")}
                AFTER INSERT ON ${table}
                FOR EACH ROW
                EXECUTE FUNCTION ${quote(`${LOG}_record`)}(${parameters.join(", ")})`,
            `CREATE TRIGGER ${quote("destack_append")}
                BEFORE UPDATE ON ${table}
                FOR EACH ROW
                EXECUTE FUNCTION ${quote(`${LOG}_append`)}()`,
        ];
    }

    return [
        `CREATE TRIGGER ${quote("destack_change")}
            AFTER INSERT OR UPDATE OR DELETE ON ${table}
            FOR EACH ROW
            EXECUTE FUNCTION ${quote(`${LOG}_record`)}(${parameters.join(", ")})`,
    ];
}

/** Write column names as a PostgreSQL array literal. */
function array(names: readonly string[]): string {
    return `{${names.map((name) => `"${name.replaceAll('"', '\\"')}"`).join(",")}}`;
}
