import { AuditActionName, call, defineObject, field, controlled } from "@destack/object";
import type { SelectRecord } from "@destack/db";
import type { DatabaseConnection, LogCursor } from "@destack/db/database";
import type { ObjectStore } from "@destack/object/server";
import { Duration, Retention, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { WEBHOOK_FORMATS, WebhookAuthentication } from "../webhook/message.ts";
import { argument, plural, t } from "@destack/locale";

/** The most event types one endpoint subscribes to, a screen of event names. */
const MAX_ENDPOINT_EVENTS = 100;

/** How long the log retains an endpoint's undelivered calls, past its longest retry. */
const ENDPOINT_HOLD: Duration = Retention.week;

/** Whether an endpoint delivered the last message sent to it. */
export const DELIVERED_CONDITION = "delivered";

/** The controller delivering an endpoint's messages. */
export const DELIVER_CONTROLLER = "deliver";

/** A scope's webhook subscription to its audit history. */
export const endpoint = defineObject(
    {
        name: "endpoint",
        plural: "endpoints",
        title: t`${plural(argument("count"), { one: "endpoint", other: "endpoints" })}`,
        fields: {
            /** The URL the messages go to. */
            url: field.string(schema.url({ protocol: /^https$/u })),
            /** The audit actions the endpoint receives, such as member.create, or all of them. */
            events: field.json(
                schema.union([
                    schema.literal("all"),
                    schema.array(AuditActionName).min(1).max(MAX_ENDPOINT_EVENTS),
                ]),
            ),
            /** How each message encodes the calls: one event per call, or a JSON or NDJSON page. */
            format: field.enum(WEBHOOK_FORMATS).default("event"),
            /** How the endpoint authenticates each message with the secret. */
            authentication: field.json(WebhookAuthentication),
            /** The vault secret authenticating each message, which the installation consumes. */
            secret: field.json(ObjectReference),
            /** Whether the calls go to the endpoint. */
            status: field.enum(["enabled", "disabled"]).default("enabled"),
            /** The log position its creating call started at, after which its calls go to it. */
            base: field.position(),
        },
        constraints: {
            scope: { kind: "index", on: ["scope", "status"] },
        },
        access: {
            permissions: ["read", "manage"],
        },
        traits: [controlled()],
    },
    (method) => ({
        create: method.create({
            permission: "manage",
            fields: ["url", "events", "format", "authentication", "secret", "status"],
        }),
        update: method.update({
            permission: "manage",
            fields: ["url", "events", "format", "authentication", "secret", "status"],
        }),
        delete: method.delete({ permission: "manage" }),
    }),
);
/** A persisted endpoint. */
export type Endpoint = SelectRecord<typeof endpoint.table>;

/** The endpoints webhook messages go to. */
export const Endpoint = {
    /** Read the endpoint a webhook message's source names, as the code serving the endpoints. */
    async read(store: Pick<ObjectStore, "query" | "as">, source: ObjectReference) {
        // require an endpoint as the source
        if (!endpoint.is(source)) {
            throw new TypeError(
                `a webhook message's source ${source.type} '${source.id}' is not an endpoint`,
            );
        }

        // read it through the store, as the installation delivering it
        const target = endpoint.target({ scope: source.scope, id: endpoint.identifier(source.id) });

        return store.query(store.as(endpoint), endpoint.call("get", target));
    },

    /** Read where an endpoint's delivery continues in its calls, its base at first. */
    async after(database: DatabaseConnection, row: Endpoint, now: number): Promise<number> {
        // read its cursor, placing it at the endpoint's base on its first delivery
        const cursor = Endpoint.cursor(row);
        const placed = await database.log.checkpoint(cursor.name);
        if (placed !== undefined) {
            return placed;
        }
        const { sequence } = row.base;
        await database.log.advance(cursor, sequence, now + Duration.milliseconds(ENDPOINT_HOLD));

        return sequence;
    },

    /** Move an endpoint's delivery past the calls it delivered. */
    async move(
        database: DatabaseConnection,
        row: Endpoint,
        from: number,
        to: number,
        now: number,
    ): Promise<void> {
        const hold = Duration.milliseconds(ENDPOINT_HOLD);
        await database.log.move(Endpoint.cursor(row), from, to, now + hold);
    },

    /** Read an endpoint's cursor in the calls, named by the endpoint. */
    cursor(row: Pick<Endpoint, "id">): LogCursor {
        return { name: `${endpoint.name}/${row.id}`, tables: [call.table] };
    },
};
