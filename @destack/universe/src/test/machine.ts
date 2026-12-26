import { BlobStore, type DatabaseConnection } from "@destack/db/database";
import type { Simulation } from "@destack/environment/simulation";
import { principal } from "@destack/access";
import { defineDatabase, type LogPosition } from "@destack/db";
import { MemoryBlobStorage } from "@destack/resource";
import { UniverseOrigin } from "@destack/account/address";
import { Directory, MachineKey, Session } from "@destack/account/client";
import { Bookmark, ObjectCollection } from "@destack/object/client";
import { IdentityRegistry } from "@destack/account/identity";
import { assignment, Identity } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { TEST_SCOPE, TestDatabase } from "@destack/db/test";
import type { Clock, Environment } from "@destack/environment";
import { LocalKeyring, MemoryKeychain } from "@destack/identity";
import { type Fetch, Package, PackageMount, type Shape, tablesOf } from "@destack/object";
import objectPackage from "@destack/object/package";
import { defineServer, ObjectStore } from "@destack/object/server";
import { TestObjectStore } from "@destack/object/test";
import { PackageVersion, type PackageId } from "@destack/package";
import { Identifier, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import universePackage from "../package.ts";

/** The universe's types a machine follows: the directory's, identities and assignments. */
const MACHINE_FOLLOWS = [...Directory.objects, ...Identity.objects, assignment];

/** A test machine's state beside its database: the keyring secrets of the spaces' keys. */
export const MachineWorld = schema.object({
    /** The secrets of the keychain under the keyring, by name. */
    secrets: schema.record(schema.string(), schema.string()),
});
/** A test machine's state beside its database: the keyring secrets of the spaces' keys. */
export type MachineWorld = schema.Infer<typeof MachineWorld>;

/** A managed machine of a test universe with its directory replica, which spaces are hosted on. */
export class TestMachine implements AsyncDisposable {
    /** The machine. */
    readonly id: Identifier<"machine">;
    /** The clock, network and randomness the machine runs in. */
    readonly environment: Environment;
    /** The keyring keeping the keys of the spaces the machine hosts. */
    readonly keyring: LocalKeyring;
    /** The machine's replica of the universe's directory. */
    readonly directory: Directory;
    /** The universe's registry of identities, called as the machine. */
    readonly identities: IdentityRegistry;
    /** The universe the machine enrolled at. */
    readonly universe: UniverseOrigin;
    /** The machine's proven identity, signing its calls to the universe. */
    readonly identity: MachineKey;
    /** Send a request to the universe in process. */
    readonly #send: Fetch;
    /** The store following the directory, its identities and the machine's assignments. */
    readonly #replica: TestObjectStore;
    /** The replica's database. */
    readonly #storage: TestDatabase;
    /** The keychain under the keyring of the spaces' keys. */
    readonly #keychain: MemoryKeychain;
    /** Whether the machine created its replica's database, and closes it. */
    readonly #isOwned: boolean;

    /** The migrated replica database of a test machine, the same for every machine. */
    static readonly database = defineDatabase({
        name: "machine",
        ...tablesOf({
            packages: [objectPackage],
            follows: MACHINE_FOLLOWS,
            tables: [],
        }),
    });

    /** Keep a machine's identity and its directory replica. */
    private constructor(fields: {
        readonly identity: MachineKey;
        readonly keyring: LocalKeyring;
        readonly environment: Environment;
        readonly origin: UniverseOrigin;
        readonly send: Fetch;
        readonly replica: TestObjectStore;
        readonly storage: TestDatabase;
        readonly keychain: MemoryKeychain;
        readonly isOwned: boolean;
    }) {
        // keep the machine's identity and its replica
        this.id = fields.identity.machineId;
        this.environment = fields.environment;
        this.keyring = fields.keyring;
        this.universe = fields.origin;
        this.identity = fields.identity;
        this.#send = fields.send;
        this.#replica = fields.replica;
        this.#storage = fields.storage;
        this.#keychain = fields.keychain;
        this.#isOwned = fields.isOwned;

        // read the directory from the replica, and register identities as the machine
        this.directory = new Directory(fields.storage.database.snapshot());
        this.identities = IdentityRegistry.client(
            ObjectCollection.http(
                accountPackage,
                {
                    url: PackageMount.url(fields.origin.origin, accountPackage.id),
                    fetch: this.fetch(accountPackage.id),
                },
                fields.environment,
            ),
        );
    }

    /** The store following the universe for the machine, which relays it to the spaces here. */
    get store(): ObjectStore {
        return this.#replica.store;
    }

    /** The clock the machine runs at, its environment's. */
    get clock(): Clock {
        return this.environment.clock;
    }

    /** The replica's database, which the machine's directory reads. */
    get database(): DatabaseConnection {
        return this.#storage.database;
    }

    /** Start a declared managed machine of a universe, following the directory as the machine. */
    static async open(options: {
        /** The machine. */
        readonly id: Identifier<"machine">;
        /** The keychain keeping the machine's declared key. */
        readonly keychain: MemoryKeychain;
        /** The universe's address. */
        readonly origin: UniverseOrigin;
        /** Send a request to the universe in process. */
        readonly send: Fetch;
        /** The clock, network and randomness the machine runs in. */
        readonly environment: Environment;
        /** The replica database it follows into, which the caller closes, a new one by default. */
        readonly storage?: TestDatabase;
        /** The keyring secrets a template kept, new ones by default. */
        readonly world?: MachineWorld;
    }): Promise<TestMachine> {
        // prove the machine by its declared key, and keep the keys of the spaces it hosts in memory, the world's when restored
        const { id, keychain, origin, send, environment } = options;
        const identity = new MachineKey(id, keychain, environment);
        const kept = new MemoryKeychain(options.world?.secrets);
        const keyring = await LocalKeyring.open(kept, id, environment);
        const { issuer } = origin;
        const store = TestMachine.#session(
            identity,
            issuer,
            origin.origin,
            send,
            environment,
        ).connect(accountPackage, origin.origin);

        // migrate the given database, a new one by default
        const shapes = TestMachine.#shapes(id);
        const handle = Package.of(PackageVersion.of(universePackage), { objects: [] });
        const storage =
            options.storage ??
            (await TestDatabase.create(TestMachine.database, {
                environment,
                isMigrated: true,
            }));
        await storage.database.migrate(TestMachine.database.tables, { scope: TEST_SCOPE });

        // follow the directory, the identities and the machine's assignments as the machine
        const replica = new ObjectStore({
            blobs: new BlobStore({
                storage: new MemoryBlobStorage(environment.crypto),
                database: storage.database,
                environment,
            }),
            servers: [
                {
                    kind: "local",
                    implementation: defineServer(handle, { follows: MACHINE_FOLLOWS, shapes }),
                },
            ],
            chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
            principal: principal.machine.reference(Scope.universe.id, id),
            publisher: () => ({
                async *stream(subscription, signal) {
                    yield* store.stream(subscription, signal);
                },
                request: async (subscription) => {
                    await store.request(subscription);
                },
            }),
            environment,
            origin: { package: PackageVersion.of(universePackage), machineId: id },
            machine: id,
        });

        return new TestMachine({
            identity,
            keyring,
            environment,
            origin,
            send,
            replica: TestObjectStore.serve(replica),
            storage,
            keychain: kept,
            isOwned: options.storage === undefined,
        });
    }

    /** Create a fetch calling a universe package as the machine. */
    fetch(audience: PackageId): Fetch {
        const { issuer } = this.universe;

        return TestMachine.#session(
            this.identity,
            issuer,
            issuer,
            this.#send,
            this.environment,
        ).fetch(audience);
    }

    /** Add the machine's token for a universe package to a request, such as an upgrade. */
    authorize(audience: PackageId): (request: Request) => Promise<Request> {
        return (request) =>
            this.identity.at(this.universe.issuer, this.#send).authorize(request, audience, {});
    }

    /** Read the machine's access token for a package, lasting as asked. */
    token(audience: PackageId, lifetime?: number): Promise<string> {
        const binding = lifetime === undefined ? {} : { lifetime };

        return this.identity.at(this.universe.issuer, this.#send).token(audience, binding);
    }

    /** Call packages as a machine, with the tokens the universe's issuer grants its key. */
    static #session(
        identity: MachineKey,
        issuer: string,
        universe: string,
        send: Fetch,
        environment: Environment,
    ): Session {
        return new Session(identity.at(issuer, send), {
            universe: new URL(universe).origin,
            send,
            bookmark: new Bookmark(),
            environment,
        });
    }

    /** Send a request to another origin as it is, in process. */
    send(request: Request): Promise<Response> {
        return this.#send(request);
    }

    /** Wait until the replica reaches a position of the universe's log, then run the world idle. */
    async follow(head: LogPosition, signal: AbortSignal): Promise<void> {
        await this.#replica.store.wait({ scope: Scope.universe.id, ...head }, signal);
        await this.simulation.idle();
    }

    /** The simulation running the machine's world. */
    get simulation(): Simulation {
        return this.#replica.simulation;
    }

    /** Read the keyring secrets of the spaces' keys, as a template's value keeps them. */
    world(): MachineWorld {
        return { secrets: Object.fromEntries(this.#keychain.secrets) };
    }

    /** Name a test machine after the end of its id, as the universe's fixture enrolls it. */
    static nameOf(id: Identifier<"machine">): string {
        return `machine-${id.slice(-12)}`;
    }

    /** List the shapes a machine follows: the directory, the identities and its assignments. */
    static #shapes(id: Identifier<"machine">): readonly Shape[] {
        return [
            Directory.shape(),
            Identity.shape(),
            {
                scope: Scope.universe.id,
                queries: [assignment.query({ where: { machine: { id } } })],
            },
        ];
    }

    /** Stop following, then remove the replica's database when the machine created it. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#replica[Symbol.asyncDispose]();
        if (this.#isOwned) {
            await this.#storage.close();
        }
    }
}
