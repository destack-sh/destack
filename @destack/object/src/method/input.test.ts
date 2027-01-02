import { TaskGroup } from "@destack/environment";
import { testSimulation, testEvents, serversOf, auditedCalls } from "../test/index.ts";
import { ObjectStore } from "../server/store.ts";
import { AccessContext, Caller, none, through } from "@destack/access";
import { defineObject, field, tablesOf } from "../index.ts";
import { defineDatabase, TABLE } from "@destack/db";
import { ControlLoop } from "@destack/db/database";
import { TestDatabase } from "@destack/db/test";
import { schema, Uuid } from "@destack/schema";
import { RequestId } from "@destack/sync";
import { testCallKey } from "@destack/object/test";
import { startTelemetry } from "@destack/telemetry/bun";
import { OtlpExporter, OtlpMetricExporter } from "@destack/telemetry/otlp";
import { expect, expectTypeOf, onTestFinished, refusal, test } from "@destack/test";
import { InputSchema, type InputOf } from "./input.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import { userContext, users } from "../../tests/fixture/user.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";

/** An API key a caller hands a method, which nothing derived from the call stores. */
const ApiKey = schema.sensitive(schema.string().regex(/^sk-/u));

/** A key holder taking a sensitive key it stores nowhere and a token stored in its row. */
const holder = defineObject(
    {
        name: "holder",
        plural: "holders",
        title: t`${plural(argument("count"), { one: "holder", other: "holders" })}`,
        scope: space,
        fields: { label: field.string(), token: field.string().sensitive().optional() },
        access: {
            permissions: { read: through("space", "read"), provision: none() },
        },
    },
    (method) => ({
        create: method.create({
            permission: "read",
            fields: ["label", "token"],
            input: schema.object({ key: ApiKey }),
        }),
        /** Create a holder as the space. */
        provision: method.create({
            permission: "provision",
            visibility: "package",
            fields: ["label"],
            input: schema.object({ key: ApiKey }),
        }),
    }),
);

test("hide sensitive input everywhere", async () => {
    // run in a world of its own
    const simulation = testSimulation();
    const world = simulation.environment("test");

    // serve the holders, recording audit events and exporting telemetry to a list
    const storage = await TestDatabase.create(
        defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { holder }, tables: [] }],
                follows: [],
                tables: [space.table],
            }),
        }),
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    const exported: string[] = [];
    const exporter = new OtlpExporter(
        async (_signal, body) => {
            exported.push(JSON.stringify(body));
        },
        () => {},
        world.clock,
    );
    const telemetry = await startTelemetry(
        exporter.options(holder.package, {
            local: undefined,
            meters: (resource) => new OtlpMetricExporter(exporter).provider(resource),
        }),
        world,
    );
    onTestFinished(() => telemetry.shutdown());
    const traced = { ...world, telemetry };
    const spaceId = `space-${Uuid.v7(world)}`;
    const store = new ObjectStore({
        chain: async () => undefined,
        environment: traced,
        principal: spacePrincipal(spaceId),
        servers: serversOf([holder]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: holder.package },
    });
    await openSpace(storage.database, world, spaceId);

    // create a holder with a valid key, and refuse one with a key of another shape
    const valid = "sk-valid-0123456789";
    const token = "token-column-0123456789";
    const invalid = "pk-refused-0123456789";
    const create = (key: string) =>
        store
            .mutate(userContext(users.alice, spaceId, { environment: world }).access(), {
                id: RequestId.create(world),
                calls: [holder.call("create", { spaceId, label: "deploy", key, token })],
            })
            .then(([written]) => written);
    await create(valid);
    const refused = await create(invalid).then(
        () => undefined,
        (error: unknown) => error,
    );
    const refusedSystem = await store
        .mutate(AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now()), {
            id: RequestId.create(world),
            calls: [
                holder.call("provision", {
                    ...holder.in(spaceId),
                    label: "deploy",
                    key: invalid,
                }),
            ],
        })
        .then(
            () => undefined,
            (error: unknown) => error,
        );

    // run the store's controllers until they settle, then flush the telemetry
    const loop = new ControlLoop(store.database, store.control());
    const tasks = new TaskGroup();
    tasks.run((signal) => loop.run(signal));
    await loop.idle();
    await tasks.close();
    await telemetry.flush();

    // read every place a call leaves a trace
    const audited = await auditedCalls(storage.database);
    const rows: Record<string, unknown> = {};
    for (const table of holder.tables) {
        rows[table[TABLE].name] = await storage.database.select().from(table);
    }
    const traces = {
        rows: JSON.stringify(rows),
        audited: JSON.stringify(audited),
        telemetry: exported.join("\n"),
        refused: JSON.stringify([
            refused,
            refused instanceof Error ? refused.message : undefined,
            refusedSystem,
            refusedSystem instanceof Error ? refusedSystem.message : undefined,
            ...[refused, refusedSystem].map((error) =>
                error instanceof Error && "data" in error ? error.data : undefined,
            ),
        ]),
    };

    // list the traces with a key, and the token anywhere but its row
    const leaking = Object.entries(traces).flatMap(([name, text]) =>
        [valid, invalid, ...(name === "rows" ? [] : [token])]
            .filter((key) => text.includes(key))
            .map((key) => `${name}: ${key}`),
    );

    expect({
        leaking,
        refusal: await refusal(Promise.reject(refused)),
        systemRefusal: await refusal(Promise.reject(refusedSystem)),
        audited: audited.map(({ method, input, execution }) => ({
            method,
            input,
            caller: execution.context.caller.subject.type,
            target: execution.target.type,
            outcome:
                execution.outcome.kind === "success" ? "success" : execution.outcome.error.code,
        })),
        isTokenTraced: traces.rows.includes(token),
    }).toEqual({
        leaking: [],
        refusal: [
            "BAD_REQUEST",
            "INPUT_INVALID",
            "invalid input: key: invalid string: must match pattern /^sk-/u",
        ],
        systemRefusal: [
            "BAD_REQUEST",
            "INPUT_INVALID",
            "invalid input: key: invalid string: must match pattern /^sk-/u",
        ],
        audited: [
            {
                method: "holder.create",
                input: {},
                caller: "user",
                target: "holder",
                outcome: "success",
            },
            {
                method: "holder.create",
                input: {},
                caller: "user",
                target: "holders",
                outcome: "BAD_REQUEST",
            },
            {
                method: "holder.provision",
                input: {},
                caller: "space",
                target: "holders",
                outcome: "BAD_REQUEST",
            },
        ],
        isTokenTraced: true,
    });
});

test("type an optional field's input with null, as its schema reads null as absent", () => {
    const fields = {
        note: field
            .string()
            .optional()
            .labeled(t`note`),
    };
    const input = InputSchema.of(fields);

    // take null at runtime, and in the type
    expect(input.safeParse({ note: null }).success).toBe(true);
    expectTypeOf<schema.Infer<InputOf<typeof fields>>>().toEqualTypeOf<{ note?: string | null }>();
});

test("require a nullable field's input", () => {
    const fields = { note: field.string().nullable() };
    const input = InputSchema.of(fields);

    // take null, and refuse an absent value, in the type too
    expect([{ note: null }, {}].map((value) => input.safeParse(value).success)).toEqual([
        true,
        false,
    ]);
    expectTypeOf<schema.Infer<InputOf<typeof fields>>>().toEqualTypeOf<{ note: string | null }>();

    // refuse to store it
    expect(() => fields.note.expand("note")).toThrow(
        new TypeError("field 'note' is invalid: only an input is nullable"),
    );
});
