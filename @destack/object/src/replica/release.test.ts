import { REFUSAL_PROTOCOL } from "@destack/environment";
import {
    compareJsonSchemas,
    type JsonSchema,
    nth,
    schema,
    type SchemaComparison,
} from "@destack/schema";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { CONNECTION_SCOPE_PARAMETER } from "../client/index.ts";
import { type PayloadDescription, ProcedureDescription } from "../declare/description.ts";
import { describeProcedures } from "../inspect/procedure.ts";
import { ProcedureMetadata } from "../procedure/procedure.ts";
import { CONNECTION_PING, CONNECTION_PONG, STORE_FORMAT } from "./connection.ts";
import { objectStoreProcedures } from "./replica.ts";

/** The directory of the store connection of each release people still run. */
const RELEASES = new URL("../../tests/fixture/release/", import.meta.url);

/** The requests that an earlier release people run does not read, by procedure and input. */
const UNREAD_REQUESTS: readonly string[] = [];

/** A store's connection as a release describes it. */
const Connection = schema.object({
    /** The tag of the connection's format. */
    format: schema.string(),
    /** The subprotocol of a refusal. */
    refusal: schema.string(),
    /** The frames of a liveness probe and its answer. */
    liveness: schema.array(schema.string()),
    /** The query parameter of the scope a socket is confined to. */
    scope: schema.string(),
    /** The procedures the store answers. */
    procedures: schema.array(ProcedureDescription),
});
/** A store's connection as a release describes it. */
type Connection = schema.Infer<typeof Connection>;

/** The connection this engine serves and opens. */
const CONNECTION: Connection = {
    format: STORE_FORMAT.tag,
    refusal: REFUSAL_PROTOCOL,
    liveness: [CONNECTION_PING, CONNECTION_PONG],
    scope: CONNECTION_SCOPE_PARAMETER,
    procedures: describeProcedures(objectStoreProcedures),
};

test("talk to the stores and clients of earlier releases", async () => {
    // read each release's connection
    const { files } = testHost();
    const entries = await files.readDirectory(fileURLToPath(RELEASES));
    const names = entries.map(({ name }) => name).filter((name) => name.endsWith(".json.gz"));
    const releases = await Promise.all(
        names.map(async (name) => {
            const bytes = await files.readFile(fileURLToPath(new URL(name, RELEASES)));

            return Connection.parse(JSON.parse(new TextDecoder().decode(gunzipSync(bytes))));
        }),
    );

    // read the formats of those releases and no older one
    const numbers = releases.map(({ format }) => Number(format.split("/")[1]));
    expect(STORE_FORMAT.oldest).toBe(Math.min(...numbers));

    // open and probe a socket as they do
    const { refusal, liveness, scope } = CONNECTION;
    const opened = { refusal, liveness, scope };
    expect(releases.map((each) => ({ ...each, format: "", procedures: [] }))).toEqual(
        releases.map(() => ({ ...opened, format: "", procedures: [] })),
    );

    // answer each of their calls, and call them alike beside the requests they do not read
    const changes = releases.flatMap((release) => compareProcedures(release));
    const unread = changes.filter(({ change }) => change === "unread").map(({ name }) => name);
    expect(changes.filter(({ change }) => change !== "unread")).toEqual([]);
    expect(new Set(unread)).toEqual(new Set(UNREAD_REQUESTS));

    // raise the format with each request they do not read, so a client can tell who reads it
    const same = releases.filter((each) => each.format === STORE_FORMAT.tag);
    expect(same.flatMap((release) => compareProcedures(release))).toEqual([]);
});

/** List how this engine's procedures differ from a release's, by procedure and payload. */
function compareProcedures(release: Connection): { name: string; change: string }[] {
    // find the procedures the release lacks
    const known = new Map(release.procedures.map((each) => [each.name.join("."), each]));
    const later = CONNECTION.procedures
        .map((each) => each.name.join("."))
        .filter((name) => !known.has(name))
        .map((name) => ({ name, change: "unread" }));

    // compare each procedure the release has
    const current = new Map(CONNECTION.procedures.map((each) => [each.name.join("."), each]));
    const changed = [...known].flatMap(([name, before]) => {
        const after = current.get(name);

        return after === undefined
            ? [{ name, change: "removed" }]
            : compareProcedure(before, after).map(([part, change]) => ({
                  name: `${name} ${part}`,
                  change,
              }));
    });

    return [...later, ...changed];
}

/** List how a procedure differs from a release's. */
function compareProcedure(
    before: ProcedureDescription,
    after: ProcedureDescription,
): (readonly [string, string])[] {
    // refuse another address or edition, as an earlier store refuses a later edition
    const isAddressed = addressOf(before) === addressOf(after);

    // read each other's requests, or list a request only this engine reads
    const input = comparePayloads(before.input, after.input, "refuse");
    const request = input === "wider" ? "unread" : input;

    // read each other's answers and refusals, a client taking a code it lacks as a plain failure
    const output = comparePayloads(before.output, after.output, "ignore");
    const refusals = Object.entries(before.errors).map(([code, error]) => {
        const refused = after.errors[code];
        const isSame =
            refused !== undefined &&
            refused.status === error.status &&
            compareJsonSchemas(error.data ?? {}, refused.data ?? {}, { unknown: "ignore" }) ===
                "same";

        return [`error ${code}`, isSame ? "same" : "changed"] as const;
    });

    return [
        ["address", isAddressed ? "same" : "changed"] as const,
        ["input", request] as const,
        ["output", output] as const,
        ...refusals,
    ].filter(([, change]) => change !== "same");
}

/** Read a procedure's method, path and edition as one text. */
function addressOf({ method, path, metadata }: ProcedureDescription): string {
    const edition = ProcedureMetadata.edition(ProcedureMetadata.parse(metadata));

    return JSON.stringify([method, path, edition]);
}

/** Compare two payloads, each stream by what it yields and returns. */
function comparePayloads(
    before: PayloadDescription | undefined,
    after: PayloadDescription | undefined,
    unknown: "refuse" | "ignore",
): SchemaComparison {
    // refuse a value in place of a stream, or none
    if (before?.kind !== after?.kind) {
        return "incompatible";
    }

    // compare each schema, answering the first change
    const later = schemasOf(after);
    const changes = schemasOf(before).map((each, index) =>
        compareJsonSchemas(each, nth(later, index), { unknown }),
    );

    return changes.find((change) => change !== "same") ?? "same";
}

/** Read a payload's schemas: a value's one, or what a stream yields and returns. */
function schemasOf(payload: PayloadDescription | undefined): readonly JsonSchema[] {
    if (payload === undefined) {
        return [];
    }

    return payload.kind === "value"
        ? [payload.schema]
        : [payload.yields, payload.returns ?? { not: {} }];
}
