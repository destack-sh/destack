import type { ChangeDescription } from "../log/description.ts";
import { literal, quote } from "../dialect/quote.ts";
import {
    createEpoch,
    LOG,
    LOG_CHANNEL,
    LOG_EPOCH,
    LOG_START,
    type LogDialect,
    COMMIT_LOCK,
    TRANSACTION_SETTING,
} from "../log/schema.ts";

/** The SQL name of a session's staged changes. */
const STAGE = `pg_temp.${LOG}_stage`;

/** The bytes of table names in one commit notification. */
const NOTIFICATION_BYTES = 7_800;

/** The PostgreSQL log: its tables, functions and triggers. */
export const postgresLog: LogDialect = {
    triggerCacheKey: 8,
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
    return [
        ...createLogTables(),
        ...createEpoch(),
        createLock(),
        createStamp(),
        createStaged(),
        createInsert(),
        createRecord(),
    ];
}

/** Create the log table, its sequence and the log start. */
function createLogTables(): string[] {
    return [
        `CREATE TABLE IF NOT EXISTS ${quote(LOG)} (
            sequence BIGINT PRIMARY KEY,
            "transaction" TEXT NOT NULL,
            kind TEXT NOT NULL CHECK (kind IN ('begin', 'change', 'commit')),
            "table" TEXT,
            key JSONB,
            operation TEXT,
            "row" JSONB,
            previous JSONB,
            scope TEXT,
            retention TEXT,
            changed_at BIGINT NOT NULL,
            actor JSONB,
            after JSONB,
            caller TEXT,
            request TEXT,
            results JSONB,
            steps JSONB
        )`,
        `CREATE INDEX IF NOT EXISTS ${quote(`${LOG}_scope`)} ON ${quote(LOG)}(scope, sequence)`,
        `CREATE INDEX IF NOT EXISTS ${quote(`${LOG}_table`)} ON ${quote(LOG)}("table", sequence, changed_at, retention) WHERE kind = 'change'`,
        `CREATE INDEX IF NOT EXISTS ${quote(`${LOG}_history`)} ON ${quote(LOG)}("table", key, sequence) WHERE kind = 'change' AND retention = 'history'`,
        `CREATE UNIQUE INDEX IF NOT EXISTS ${quote(`${LOG}_request`)} ON ${quote(LOG)} (caller, request) WHERE request IS NOT NULL`,
        `CREATE INDEX IF NOT EXISTS ${quote(`${LOG}_results`)} ON ${quote(LOG)}(changed_at) WHERE results IS NOT NULL`,
        `CREATE SEQUENCE IF NOT EXISTS ${quote(`${LOG}_sequence`)}`,
        `CREATE TABLE IF NOT EXISTS ${quote(LOG_START)} (
            "table" TEXT PRIMARY KEY,
            sequence BIGINT NOT NULL
        )`,
    ];
}

/** Create the function taking the commit lock and reading the log head in one round trip. */
function createLock(): string {
    return `CREATE OR REPLACE FUNCTION ${quote(`${LOG}_lock`)}()
        RETURNS TABLE (log TEXT, epoch TEXT, sequence BIGINT)
        LANGUAGE plpgsql VOLATILE SET search_path FROM CURRENT AS $$
        BEGIN
            PERFORM pg_advisory_xact_lock(${COMMIT_LOCK}, hashtext(current_schema()));
            RETURN QUERY SELECT
                (SELECT entry.log FROM ${quote(LOG_EPOCH)} AS entry WHERE entry.slot = 1),
                (SELECT entry.epoch FROM ${quote(LOG_EPOCH)} AS entry WHERE entry.slot = 1),
                GREATEST(
                    COALESCE((SELECT max(entry.sequence) FROM ${quote(LOG)} AS entry WHERE entry.kind = 'commit'), 0),
                    COALESCE((SELECT max(entry.sequence) FROM ${quote(LOG_START)} AS entry), 0)
                );
        END $$`;
}

/** Create the stamp a logging transaction calls last. */
function createStamp(): string {
    // compose the shared log insert fragments
    const log = quote(LOG);
    const stamp = quote(`${LOG}_stamp`);
    const insert = `INSERT INTO ${log} (sequence, "transaction", kind, "table", key, operation, "row", previous, scope, retention, changed_at, actor, after, caller, request, results, steps)`;
    const begin = `SELECT first, first::TEXT, 'begin', NULL::TEXT, NULL::JSONB, NULL::TEXT, NULL::JSONB, NULL::JSONB, NULL::TEXT, NULL::TEXT, stamped_at, actor, after, caller, request, results, steps`;
    const fromStage = `SELECT first + row_number() OVER (ORDER BY ordinal), first::TEXT, 'change', "table", key, operation, "row", previous, scope, retention, stamped_at, NULL, NULL, NULL, NULL, NULL, NULL FROM ${STAGE}`;
    const appendedTail = `first::TEXT, 'change', entry ->> 'table', entry -> 'key', entry ->> 'operation', entry -> 'row', NULLIF(entry -> 'previous', 'null'::JSONB), entry ->> 'scope', entry ->> 'retention', stamped_at, NULL, NULL, NULL, NULL, NULL, NULL FROM jsonb_array_elements(appended) WITH ORDINALITY AS item(entry, position)`;
    const commit = `SELECT last, first::TEXT, 'commit', NULL, NULL, NULL, NULL, NULL, NULL, NULL, stamped_at, NULL, NULL, NULL, NULL, NULL, NULL`;

    return `CREATE OR REPLACE FUNCTION ${stamp}(actor JSONB, after JSONB, caller TEXT, request TEXT, results JSONB, steps JSONB, stamped_at BIGINT, token TEXT, appended JSONB) RETURNS TABLE (first BIGINT, last BIGINT) LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
        DECLARE
            has_stage BOOLEAN := pg_current_xact_id_if_assigned() IS NOT NULL AND to_regclass('${STAGE}') IS NOT NULL;
            staged BIGINT := 0;
            appended_count BIGINT := COALESCE(jsonb_array_length(appended), 0);
            tables TEXT[] := '{}';
            batch TEXT[] := '{}';
            bytes INTEGER := 0;
            name TEXT;
        BEGIN
            IF results IS NULL AND NOT has_stage AND appended_count = 0 THEN RETURN; END IF;
            IF has_stage THEN
                SELECT count(*), COALESCE(array_agg(DISTINCT "table"), '{}') INTO staged, tables FROM ${STAGE};
            END IF;
            IF results IS NULL AND staged + appended_count = 0 THEN RETURN; END IF;
            IF appended_count > 0 THEN
                SELECT COALESCE(array_agg(DISTINCT entry_table), '{}') INTO tables
                FROM (
                    SELECT unnest(tables) AS entry_table
                    UNION
                    SELECT entry ->> 'table' AS entry_table FROM jsonb_array_elements(appended) AS entry
                ) AS names;
            END IF;
            PERFORM pg_advisory_xact_lock(${COMMIT_LOCK}, hashtext(current_schema()));
            first := nextval('${LOG}_sequence');
            last := first + staged + appended_count + 1;
            PERFORM setval('${LOG}_sequence', last);
            IF has_stage AND appended_count > 0 THEN
                ${insert} ${begin} UNION ALL ${fromStage} UNION ALL SELECT first + staged + position, ${appendedTail} UNION ALL ${commit};
            ELSIF has_stage THEN
                ${insert} ${begin} UNION ALL ${fromStage} UNION ALL ${commit};
            ELSIF appended_count > 0 THEN
                ${insert} ${begin} UNION ALL SELECT first + position, ${appendedTail} UNION ALL ${commit};
            ELSE
                ${insert} ${begin} UNION ALL ${commit};
            END IF;
            IF has_stage THEN
                DELETE FROM ${STAGE};
            END IF;
            FOREACH name IN ARRAY tables LOOP
                IF bytes + octet_length(name) + 3 > ${NOTIFICATION_BYTES} THEN
                    PERFORM pg_notify('${LOG_CHANNEL}_' || md5(current_schema()), json_build_object('kind', 'commit', 'tables', batch, 'sequence', last)::TEXT);
                    batch := '{}';
                    bytes := 0;
                END IF;
                batch := batch || name;
                bytes := bytes + octet_length(name) + 3;
            END LOOP;
            PERFORM pg_notify('${LOG_CHANNEL}_' || md5(current_schema()), json_strip_nulls(json_build_object('kind', 'commit', 'tables', batch, 'sequence', last, 'token', token))::TEXT);
            RETURN NEXT;
        END $$`;
}

/** Create the function reading the open transaction's staged changes after an ordinal. */
function createStaged(): string {
    return `CREATE OR REPLACE FUNCTION ${quote(`${LOG}_staged`)}(after BIGINT)
        RETURNS TABLE (ordinal BIGINT, "table" TEXT, key JSONB, operation TEXT, "row" JSONB, previous JSONB, scope TEXT)
        LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
        BEGIN
            IF to_regclass('${STAGE}') IS NULL THEN RETURN; END IF;
            RETURN QUERY SELECT stage.ordinal, stage."table", stage.key, stage.operation, stage."row", stage.previous, stage.scope
                FROM ${STAGE} AS stage WHERE stage.ordinal > after ORDER BY stage.ordinal;
        END $$`;
}

/** Create the function staging change entries of log-only tables. */
function createInsert(): string {
    return `CREATE OR REPLACE FUNCTION ${quote(`${LOG}_insert`)}(entries JSONB) RETURNS void
        LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
        BEGIN
            ${createStage()}
            INSERT INTO ${STAGE}("table", key, operation, "row", previous, scope, retention)
            SELECT entry ->> 'table', entry -> 'key', entry ->> 'operation', entry -> 'row',
                NULLIF(entry -> 'previous', 'null'::JSONB), entry ->> 'scope', entry ->> 'retention'
            FROM jsonb_array_elements(entries) WITH ORDINALITY AS item(entry, position)
            ORDER BY position;
        END $$`;
}

/** Create a session's stage once. */
function createStage(): string {
    return `IF to_regclass('${STAGE}') IS NULL THEN
                CREATE TEMP TABLE ${quote(`${LOG}_stage`)} (
                    ordinal BIGINT GENERATED ALWAYS AS IDENTITY,
                    "table" TEXT NOT NULL,
                    key JSONB NOT NULL,
                    operation TEXT NOT NULL,
                    "row" JSONB NOT NULL,
                    previous JSONB,
                    scope TEXT NOT NULL,
                    retention TEXT NOT NULL
                ) ON COMMIT DELETE ROWS;
            END IF;`;
}

/** Create the function recording a row change. */
function createRecord(): string {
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
            old_row JSONB;
            new_row JSONB;
            old_key JSONB;
            new_key JSONB;
            old_recorded JSONB;
            new_recorded JSONB;
            name TEXT;
        BEGIN
            IF TG_OP <> 'INSERT' THEN old_row := to_jsonb(OLD); END IF;
            IF TG_OP <> 'DELETE' THEN new_row := to_jsonb(NEW); END IF;
            IF TG_OP = 'UPDATE' AND old_row = new_row THEN RETURN NULL; END IF;
            IF current_setting('${TRANSACTION_SETTING}', true) IS DISTINCT FROM '1' THEN
                RAISE EXCEPTION 'a logged write of % runs outside a transaction: run it in a transaction', TG_TABLE_NAME USING ERRCODE = '25P01';
            END IF;
            ${createStage()}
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
                INSERT INTO ${STAGE}("table", key, operation, "row", scope, retention)
                VALUES (TG_TABLE_NAME, old_key, 'delete', old_recorded, old_scope, retention);
            END IF;
            IF TG_OP <> 'DELETE' THEN
                INSERT INTO ${STAGE}("table", key, operation, "row", previous, scope, retention)
                VALUES (TG_TABLE_NAME, new_key,
                    CASE WHEN TG_OP = 'INSERT' OR old_key <> new_key OR old_scope IS DISTINCT FROM new_scope THEN 'insert' ELSE 'update' END,
                    new_recorded, previous, new_scope, retention);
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
