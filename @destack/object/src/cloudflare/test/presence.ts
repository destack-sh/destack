import { defineDatabase } from "@destack/db";
import { intersection, principal, relation, through, union } from "@destack/access";
import {
    DurableObjectDatabaseHost,
    type DurableObjectNamespace,
    type DurableObjectStorage,
} from "@destack/db/cloudflare";
import { WorkerdEnvironment } from "@destack/environment/workerd";
import { argument, plural, t } from "@destack/locale";
import { Identifier, present, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { request } from "../../../tests/fixture/request.ts";
import { user } from "../../../tests/fixture/schema.ts";
import { CallError } from "../../error/call.ts";
import { defineObject, definePackage, field, nested, shareable, tablesOf } from "../../index.ts";
import objectPackage from "../../package.ts";
import { EphemeralStorage, implementPackage, ObjectStore } from "../../server/index.ts";
import { subjectContext, testCallKey } from "../../test/context.ts";
import { testEvents } from "../../test/events.ts";
import { testIdentity } from "../../test/identity.ts";
import { testLocal } from "../../test/server.ts";
import { openSpace, space, spacePrincipal } from "../../test/space.ts";

/** The space the object stores. */
const SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000009");

/** The owner of the board. */
const OWNER = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000001");

/** Who is on a board. */
const presence = defineObject(
    {
        name: "presence",
        plural: "presences",
        title: t`${plural(argument("count"), { one: "presence", other: "presences" })}`,
        scope: space,
        storage: "ephemeral",
        fields: {
            member: field.reference(principal.user).caller(),
            activity: field.string(),
        },
        access: {
            permissions: {
                read: through("parent", "join"),
                write: intersection(relation("member"), through("parent", "join")),
            },
            reserved: ["write"],
        },
        traits: [nested({ in: "any", add: "join" })],
    },
    (method) => ({ create: method.create(), update: method.update(), delete: method.delete() }),
);

/** Boards their owner shares and is present on. */
const board = defineObject(
    {
        name: "board",
        plural: "boards",
        title: t`${plural(argument("count"), { one: "board", other: "boards" })}`,
        scope: space,
        fields: { owner: field.reference(principal.user).caller() },
        attachments: [presence.attach({ by: "read" })],
        access: {
            relations: { viewer: { subjects: [user] } },
            permissions: {
                read: union(relation("owner"), relation("viewer")),
                manage: relation("owner"),
            },
            reserved: ["manage"],
        },
        traits: [shareable({ by: "manage" })],
    },
    (method) => ({ create: method.create({ permission: "manage" }) }),
);

/** The package serving the boards and their presence. */
const boardsPackage = definePackage({ ...testIdentity, objects: [presence, board] });

/** A Durable Object storing a space's boards and presence over its one connection. */
export class PresenceStore {
    /** The object's storage. */
    readonly #storage: DurableObjectStorage;
    /** The environment the object runs in. */
    readonly #environment: WorkerdEnvironment;

    /** Store the boards in the object's storage. */
    constructor(state: { readonly storage: DurableObjectStorage }) {
        this.#storage = state.storage;
        this.#environment = WorkerdEnvironment.system;
    }

    /** Be present on a board, answering the presence stored after each call. */
    async fetch(): Promise<Response> {
        try {
            return Response.json(await this.#present());
        } catch (error) {
            return CallError.response(error, this.#environment.telemetry);
        }
    }

    /** Create, change and delete a presence on a board. */
    async #present(): Promise<unknown> {
        // open the durable and the memory database over one host, as a space's object does
        const environment = this.#environment;
        const host = new DurableObjectDatabaseHost(this.#storage, environment);
        const declared = defineDatabase({
            name: "main",
            ...tablesOf({
                packages: [objectPackage, { objects: { board }, tables: [] }],
                follows: [],
                tables: [],
            }),
        });
        const database = host.connect(declared, { namespace: "space" });
        await database.migrate(declared.tables, { scope: SPACE });
        await openSpace(database, environment, SPACE);
        const ephemeral = present(
            await EphemeralStorage.open(SPACE, [presence], database.tracker, (tables) =>
                host.memory(tables),
            ),
            "the ephemeral storage",
        );

        // serve the boards
        const store = await ObjectStore.memory(space.reference(Scope.universe.id, SPACE), {
            chain: async () => undefined,
            environment,
            principal: spacePrincipal(SPACE),
            servers: [testLocal(implementPackage(boardsPackage, {}))],
            ephemeral,
            callKey: testCallKey,
            events: await testEvents(database, environment),
            origin: { package: presence.package },
        });
        const context = () =>
            subjectContext(principal.user.reference(Scope.universe.id, OWNER), SPACE, {
                environment,
            });
        const activities = async () =>
            await ephemeral.database
                .select({ activity: presence.table.activity })
                .from(presence.table);

        // be present on a board, whose access each call reads from the durable database
        const { id } = await request(store, board, "create", SPACE, {}, context());
        const { packageId } = board.policy.definition;
        const writerId = Identifier.create("writer", environment);
        const parent = { packageId, type: "board", id };
        const mine = await request(
            store,
            presence,
            "create",
            SPACE,
            { writerId, parent, activity: "viewing" },
            context(),
        );
        const created = await activities();
        await request(
            store,
            presence,
            "update",
            SPACE,
            { writerId, id: mine.id, activity: "editing" },
            context(),
        );
        const updated = await activities();
        await request(store, presence, "delete", SPACE, { writerId, id: mine.id }, context());

        return { created, updated, deleted: await activities() };
    }
}

/** A front Worker handing each request to one object. */
export default {
    /** Answer a request in the one object. */
    fetch(
        incoming: Request,
        bindings: { readonly STORE: DurableObjectNamespace },
    ): Promise<Response> {
        return bindings.STORE.get(bindings.STORE.idFromName("one")).fetch(incoming);
    },
};
