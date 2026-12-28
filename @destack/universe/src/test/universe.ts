import { PackageId } from "@destack/package";
import { LocalBuildStore } from "@destack/build";
import { testHost } from "@destack/test/host";
import { TestPlan } from "@destack/finance/test/plan";
import { type FeatureGrant } from "@destack/finance/feature";
import { Entitlement, quota, type Quota } from "@destack/finance/object";
import { and, eq } from "@destack/db";
import { UniverseOrigin } from "@destack/account/address";
import { Bookmark } from "@destack/object/client";
import { DEVICE_SCOPES, Issuer, MachineKey } from "@destack/account/client";
import { MemoryBlobStorage } from "@destack/resource";
import accountPackage from "@destack/account/package";
import { LocalTransport } from "@destack/email/local";
import { sudo, Totp } from "@destack/account/authentication";
import {
    authenticatorCode,
    Enrollment,
    TestBrowser,
    OPERATOR_EMAIL,
    PersonSignIn,
    INSTALLATIONS,
    TestPerson,
    PLATFORM_HANDLE,
} from "@destack/account/test";
import { TestDatabase } from "@destack/db/test";
import type { Clock, Environment } from "@destack/environment";
import { testBuild, type TestBuildOptions, testSimulation } from "@destack/object/test";
import type { Simulation } from "@destack/environment/simulation";
import { LocalKeyring, MemoryKeychain, PublicKey } from "@destack/identity";
import {
    Account,
    type AccountReference,
    type RegionCode,
    machine,
    type Installations,
    Region,
} from "@destack/account/object";
import { AccessContext, Caller, principal } from "@destack/access";
import { CallKey } from "@destack/object";
import objectPackage from "@destack/object/package";
import { Identifier, present, schema } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";
import type { UniverseDefinition } from "../universe/definition.ts";
import { BuildImage, BuildLayer, BuildManifest, type BuildReader } from "@destack/package/manifest";
import { Universe, UNIVERSE_BUILTINS, type UniverseOptions } from "../universe/universe.ts";
import { TestMachine } from "./machine.ts";

/** The package declaring the features a test grants, by resource too. */
export const PLAN_PACKAGE = PackageId.parse("package-019f5530-8000-7000-8000-0000000000f9");

/** The origin a test universe answers at, which no request leaves the process for. */
const TEST_ORIGIN = "https://universe.test";

/** The address of a test universe: its origin, and Destack's domains. */
export const TEST_UNIVERSE = new UniverseOrigin(TEST_ORIGIN, {
    space: "destack.space",
    machine: "destack.computer",
    site: "destack.sh",
});

/** The port the universe answers its HTTPS origin at on a simulated network. */
const HTTPS_PORT = 443;

/** The node the universe answers on in a simulated network. */
export const UNIVERSE_NODE = "universe";

/** The node people's clients and browsers send from in the simulated network. */
const CLIENT_NODE = "client";

/** The region a test universe's people live in by default. */
const TEST_REGION = "eu";

/** The loopback redirect a stepped-up native client returns to, which the step-up stops at. */
const STEP_UP_REDIRECT = "http://127.0.0.1:53682/callback";

/** The language the universe's browsers ask for. */
const BROWSER_LANGUAGE = "en";

/** The kind and hardware of the self-hosted machines a test universe enrolls. */
const SELF_MACHINE = {
    kind: "self",
    platform: "macOS",
    architecture: "arm64",
    model: "Mac14,2",
} as const;

/** What a machine declares as it enrolls: self-hosted, or a managed machine of a region. */
export type MachineDeclaration = Parameters<MachineKey["enroll"]>[1] extends infer Enrolled
    ? Enrolled extends unknown
        ? Omit<Enrolled, "accountId" | "requestId" | "name">
        : never
    : never;

/** Where an account's managed machine runs: its region, provider and location. */
export interface CloudDeclaration {
    /** The region the machine serves. */
    readonly region: RegionCode;
    /** The provider running it. */
    readonly providerCode: string;
    /** The provider location. */
    readonly location: string;
}

/** How long a self-hosted machine's tunnel stands before its token lapses: an hour. */
const TUNNEL_MILLISECONDS = 3_600_000;

/** The cloud provider and location a test universe's machines declare. */
const TEST_LOCATION = { providerCode: "test", location: "test-1" } as const;

/** What a test universe declares and runs at. */
export interface TestUniverseOptions {
    /** The universe's regions, Europe alone by default, each served by one managed machine. */
    readonly regions?: Readonly<UniverseDefinition["regions"]>;
    /** The handles the platform publishes first-party packages under, none by default. */
    readonly publishers?: UniverseDefinition["platform"]["publishers"];
    /** The simulation it answers on at its origin, a world of its own by default. */
    readonly simulation?: Simulation;
    /** What its builtins' builds have beside their declarations, such as another release's code. */
    readonly builtins?: TestBuildOptions;
    /** The releases its distribution has, none by default. */
    readonly distribution?: UniverseOptions["distribution"];
    /** The builds of the distribution's releases, none by default. */
    readonly layer?: UniverseOptions["layer"];
    /** The packages every space installs, the account fixture's by default. */
    readonly installations?: Installations;
    /** The migrated database it starts over, which the caller closes, a new one by default. */
    readonly storage?: TestDatabase;
    /** The keys and sign-ins a template wrote over the given database, new ones by default. */
    readonly world?: UniverseWorld;
}

/** A test universe's state beside its database: its keys and its people's sign-ins. */
export const UniverseWorld = schema.object({
    /** The universe keyring's secret. */
    keyring: schema.string(),
    /** Each region's declared managed machine and its keychain's secrets, by region. */
    machines: schema.record(
        schema.string(),
        schema.object({
            /** The machine. */
            id: schema.identifier("machine"),
            /** The secrets of the keychain keeping its key, by name. */
            secrets: schema.record(schema.string(), schema.string()),
            /** Its declared public key. */
            key: PublicKey,
        }),
    ),
    /** The people signed in, by email. */
    people: schema.record(schema.string(), PersonSignIn),
    /** The TOTP URI of each person's enrolled authenticator, by user. */
    authenticators: schema.record(schema.string(), schema.string()),
    /** The last authenticator time step each person used, by user. */
    steps: schema.record(schema.string(), schema.number()),
});
/** A test universe's state beside its database: its keys and its people's sign-ins. */
export type UniverseWorld = schema.Infer<typeof UniverseWorld>;

/** A region's declared managed machine, with the keychain keeping its key. */
interface DeclaredMachine {
    /** The machine. */
    readonly id: Identifier<"machine">;
    /** The keychain keeping the machine's declared key. */
    readonly keychain: MemoryKeychain;
    /** The machine's declared public key. */
    readonly key: PublicKey;
    /** The URL the machine answers at, as declared. */
    readonly origin: string;
}

/** The universe served in process over a test database, signed in to as its native clients do. */
export class TestUniverse implements AsyncDisposable {
    /** The running universe. */
    readonly universe: Universe;
    /** The test database. */
    readonly storage: TestDatabase;
    /** The mail the universe sends. */
    readonly mail: LocalTransport;
    /** The clock, network and randomness it runs in. */
    readonly environment: Environment;
    /** The origin the universe answers at on its simulation's network. */
    readonly origin = TEST_ORIGIN;
    /** The simulation the universe answers on. */
    readonly simulation: Simulation;
    /** The managed machine of each region, with the keychain keeping its key. */
    readonly #machines: ReadonlyMap<RegionCode, DeclaredMachine>;
    /** The machines opened as spaces' hosts, which disposal stops first. */
    readonly #opened = new AsyncDisposableStack();
    /** The universe and its database, which disposal stops and closes after the machines. */
    readonly #disposables: AsyncDisposableStack;
    /** The issuer people sign in with, as native clients reach it. */
    readonly #issuer: Issuer;
    /** The authenticator each stepped-up person enrolled, by person. */
    readonly #authenticators: Map<string, string>;
    /** The browser each person approves sign-ins in, by person. */
    readonly #browsers = new Map<string, TestBrowser>();
    /** The latest approval each person works on, which their next one waits for, by person. */
    readonly #approvals = new Map<string, Promise<string>>();
    /** The last authenticator time step each person used, by person. */
    readonly #steps: Map<string, number>;
    /** The universe keyring's secret. */
    readonly #keyring: string;
    /** Each person signed in, by email. */
    readonly #people: Map<string, TestPerson>;
    /** The operator's joining of the platform organization, once started. */
    #joining: Promise<void> | undefined;

    /** The machine in front of the origin, as the platform's machine stands in production. */
    readonly #front: UniverseFront;

    /** Keep a started universe and its stand-ins. */
    private constructor(
        universe: Universe,
        storage: TestDatabase,
        mail: LocalTransport,
        environment: Environment,
        machines: ReadonlyMap<RegionCode, DeclaredMachine>,
        disposables: AsyncDisposableStack,
        world: Pick<UniverseWorld, "keyring" | "people" | "authenticators" | "steps">,
        simulation: Simulation,
        front: UniverseFront,
    ) {
        // keep the universe and the stand-ins for mail, storage and time
        this.universe = universe;
        this.#front = front;
        this.storage = storage;
        this.mail = mail;
        this.environment = environment;
        this.#machines = machines;
        this.#disposables = disposables;
        this.#keyring = world.keyring;
        this.simulation = simulation;

        // reach the issuer over the network, and index the object types it serves
        this.#issuer = new Issuer(
            TEST_UNIVERSE.issuer,
            (request) => simulation.network.of(CLIENT_NODE).fetch(request),
            environment,
            new Bookmark(),
        );

        // restore the people the world signed in, and the authenticators they enrolled
        this.#authenticators = new Map(Object.entries(world.authenticators));
        this.#steps = new Map(Object.entries(world.steps));
        this.#people = new Map(
            Object.entries(world.people).map(([email, signedIn]) => [
                email,
                new TestPerson(this.#signIn(), signedIn),
            ]),
        );
    }

    /** Put a machine in front of the origin for the paths the universe leaves, until disposed. */
    serve(fetch: (request: Request) => Promise<Response>): Disposable {
        this.#front.machine = fetch;

        return {
            [Symbol.dispose]: () => {
                this.#front.machine = undefined;
            },
        };
    }

    /** Build each builtin every universe serves, as its compiler would. */
    static builtins(
        crypto: Environment["crypto"],
        options?: TestBuildOptions,
    ): Promise<BuildReader[]> {
        return Promise.all(UNIVERSE_BUILTINS.map((handle) => testBuild(handle, crypto, options)));
    }

    /** Ship the universe's builtins as its distribution does: a test build of each, in a layer. */
    static async #distribution(
        opening: AsyncDisposableStack,
        options?: TestBuildOptions,
    ): Promise<Pick<UniverseOptions, "distribution" | "layer">> {
        // store a test build of each builtin as an image of its own, the store open as long as the universe
        const environment = testHost();
        const store = opening.use(await LocalBuildStore.temporary(environment));
        const builds = await TestUniverse.builtins(environment.crypto, options);
        const distribution = await Promise.all(
            builds.map(async (build) => {
                const image = await store.putImage(BuildImage.of(await store.put(build)));

                return { package: BuildManifest.package(build.manifest), image };
            }),
        );

        // write the images' layer once in the run's store, as a distribution ships them
        const images = distribution.map((release) => release.image);
        const directory = await store.cacheLayer(images, []);

        return { distribution, layer: await BuildLayer.open(directory, environment) };
    }

    /** Start a universe over a database of the project's target, mail and storage in memory. */
    static async open(options: TestUniverseOptions = {}): Promise<TestUniverse> {
        // take the given database or migrate one, closed again should the start fail, and keep its mail, keys and call events in memory
        await using opening = new AsyncDisposableStack();
        const simulation = options.simulation ?? TestUniverse.#simulate(opening);
        const environment = simulation.environment(UNIVERSE_NODE);
        const storage =
            options.storage ??
            (await TestDatabase.create(Universe.database, {
                environment,
                isMigrated: true,
                scope: Scope.universe.id,
            }));
        if (options.storage === undefined) {
            opening.defer(() => storage.close());
        }
        const secret = options.world?.keyring ?? LocalKeyring.generate(environment);
        const keyring = await LocalKeyring.read(secret, environment);
        const key = CallKey.of(keyring, environment.crypto);
        const mail = LocalTransport.memory();

        // declare one managed machine per region, keeping its keychain to serve as it, the world's keys when restored
        const regions = options.regions ?? [
            {
                code: TEST_REGION,
                name: "Europe",
                relay: `https://relay-${TEST_REGION}.machine.test`,
                countries: ["DE"],
            },
        ];
        const machines = new Map<RegionCode, DeclaredMachine>();
        const declared = await Promise.all(
            regions.map(async (declaredRegion) => {
                // generate the machine's key, or restore the one the world kept
                const restored = options.world?.machines[declaredRegion.code];
                const id = restored?.id ?? Identifier.create("machine", environment);
                const keychain = new MemoryKeychain(restored?.secrets);
                const publicKey =
                    restored?.key ??
                    (await new MachineKey(id, keychain, environment).generate()).publicKey;
                const origin = `https://${declaredRegion.code}.machine.test/`;
                machines.set(declaredRegion.code, { id, keychain, key: publicKey, origin });

                return {
                    ...TEST_LOCATION,
                    id,
                    name: `${declaredRegion.code}-cloud`,
                    regionId: declaredRegion.code,
                    key: publicKey,
                    origin,
                    rates: {},
                };
            }),
        );
        const definition: UniverseDefinition = {
            regions: [...regions],
            platform: {
                name: "Destack",
                regionId: TEST_REGION,
                operator: OPERATOR_EMAIL,
                transfers: {},
                reserved: [],
                publishers: options.publishers ?? [],
                clients: [],
                handle: PLATFORM_HANDLE,
                domains: [],
                installations: options.installations ?? INSTALLATIONS,
                hostnames: [],
                machines: declared,
            },
        };

        // start the universe, refusing requests to other origins
        const universe = opening.use(
            await Universe.start({
                definition,
                origin: TEST_UNIVERSE,
                database: storage.database,
                keyring,
                callKey: () => key,
                mailCode: async ({ address, code, link }) =>
                    await mail.send({
                        to: address,
                        subject: "Sign in",
                        text: `${code}\n${link.href}`,
                        key: code,
                        date: environment.clock.now(),
                    }),
                providers: {},
                blobs: new MemoryBlobStorage(environment.crypto),
                ipAddress: { disableIpTracking: true },
                environment,
                report: (error) => simulation.scheduler.fail(error),
                ...(options.distribution === undefined
                    ? await TestUniverse.#distribution(opening, options.builtins)
                    : {
                          distribution: options.distribution,
                          layer: options.layer ?? BuildLayer.empty(environment.telemetry),
                      }),
            }),
        );

        // serve once the run applied the definition, failing on the universe's first failure
        await Promise.race([
            Promise.all([...universe.servers.values()].map((server) => server.ready())),
            simulation.scheduler.failed,
        ]);

        // answer at the origin, handing the paths the universe leaves to the machine in front
        const front: UniverseFront = { machine: undefined };
        const listener = simulation.network.server(UNIVERSE_NODE).http({
            hostname: new URL(TEST_ORIGIN).hostname,
            port: HTTPS_PORT,
            ...universe.connections.listen((request) => {
                const isUniverse = TEST_UNIVERSE.serves(request.url) !== undefined;

                return isUniverse || front.machine === undefined
                    ? universe.fetch(request)
                    : front.machine(request);
            }),
        });
        opening.defer(() => listener.stop(true));

        // keep the keyring's secret and the people the world signed in
        const world = {
            keyring: secret,
            people: options.world?.people ?? {},
            authenticators: options.world?.authenticators ?? {},
            steps: options.world?.steps ?? {},
        };

        return new TestUniverse(
            universe,
            storage,
            mail,
            environment,
            machines,
            opening.move(),
            world,
            simulation,
            front,
        );
    }

    /** Send a machine's requests to the universe from its node on the network. */
    #sender(machineId: Identifier<"machine">): (request: Request) => Promise<Response> {
        return (request) => this.simulation.network.of(machineId).fetch(request);
    }

    /** The clock the universe runs at, its environment's. */
    get clock(): Clock {
        return this.environment.clock;
    }

    /** Open a world of its own, its network reaching no other origin. */
    static #simulate(opening: AsyncDisposableStack): Simulation {
        const simulation = opening.use(testSimulation());

        return simulation;
    }

    /** Sign a person up or in with a mailed code, like a native client, on a new client. */
    async signIn(email: string): Promise<TestPerson> {
        // sign the person in, keeping them for the world
        const person = await TestPerson.signIn(this.#signIn(), email);
        this.#people.set(email, person);

        return person;
    }

    /** Sign the operator in as an owner of the platform organization, accepting its invitation. */
    async operator(): Promise<TestPerson> {
        // reuse the operator's sign-in, and join the organization once
        const operator = this.#people.get(OPERATOR_EMAIL) ?? (await this.signIn(OPERATOR_EMAIL));
        this.#joining ??= this.#join(operator);
        await this.#joining;

        return operator;
    }

    /** Accept the operator's invitation to the platform organization, if one is open. */
    async #join(operator: TestPerson): Promise<void> {
        // find the invitation the platform stores for the operator
        const user = schema.identifier("user").parse(operator.subject.id);
        const { items } = await operator.client(accountPackage).user.invitations({ id: user });

        // accept it once, joining the organization as its owner
        const [invited] = items;
        if (invited !== undefined) {
            await operator.client(objectPackage).invitation.accept({
                scope: Scope.universe.id,
                id: invited.id,
            });
            await this.simulation.idle();
        }
    }

    /** Restore a person the world signed in, on the client they signed in on. */
    person(email: string): TestPerson {
        return present(this.#people.get(email), `a sign-in of ${email}`);
    }

    /** Read the universe's keys and its people's sign-ins, to restore the universe later. */
    async world(): Promise<UniverseWorld> {
        // read each person's sign-in with their client's current tokens
        const people = await Promise.all(
            [...this.#people].map(
                async ([email, person]) => [email, await person.record()] as const,
            ),
        );

        // read each declared machine's keychain
        const machines: UniverseWorld["machines"] = {};
        for (const [code, declared] of this.#machines) {
            const secrets = Object.fromEntries(declared.keychain.secrets);
            machines[code] = { id: declared.id, secrets, key: declared.key };
        }

        return {
            keyring: this.#keyring,
            machines,
            people: Object.fromEntries(people),
            authenticators: Object.fromEntries(this.#authenticators),
            steps: Object.fromEntries(this.#steps),
        };
    }

    /** Describe where people sign in as native clients do: issuer, mail and region. */
    #signIn() {
        return {
            issuer: this.#issuer,
            mail: this.mail,
            origin: TEST_ORIGIN,
            fetch: (request: Request) => this.simulation.network.of(CLIENT_NODE).fetch(request),
            environment: this.environment,
            simulation: this.simulation,
            regionId: TEST_REGION,
        };
    }

    /** Step a person up with their authenticator in a browser on a new client, by RFC 9470. */
    async elevate(person: TestPerson): Promise<TestPerson> {
        // ask the issuer to sign the person in again with their second factor
        const clientId = Identifier.create("client", this.environment);
        const authorization = await this.#issuer.authorize(
            clientId,
            STEP_UP_REDIRECT,
            "step-up",
            DEVICE_SCOPES,
            this.clock.now(),
            sudo,
        );
        const next = await this.approve(authorization.url, person);

        // redeem the code for the new client's tokens
        const code = present(new URL(next).searchParams.get("code"), "the authorization code");
        const { tokens } = await this.#issuer.redeem(
            clientId,
            code,
            authorization.verifier,
            STEP_UP_REDIRECT,
        );

        return new TestPerson(this.#signIn(), {
            id: person.id,
            email: person.email,
            handle: person.handle,
            clientId,
            tokens,
        });
    }

    /** Read the home of the platform's account. */
    async platformHome(): Promise<Identifier<"space">> {
        const platform = await Account.byHandle(this.storage.database.snapshot(), PLATFORM_HANDLE);

        return Account.home(present(platform, "the platform's account").id);
    }

    /** Grant an account a feature by an active subscription in the universe's replica. */
    async grant(accountId: Identifier<"account">, granted: FeatureGrant): Promise<void> {
        // stand in for the replica of the platform home's rows
        const home = await this.platformHome();
        const followed = Entitlement.shape("every", home);
        const { database } = this.storage;
        await TestPlan.grant(database, accountId, granted, followed, home, this.environment);
    }

    /** Set where an account's metered usage of a feature stands in finance's replica. */
    async quota(
        account: AccountReference,
        terms: Pick<Quota, "packageId" | "feature" | "limit" | "state">,
    ): Promise<void> {
        // stand in for the replica of the platform home's quota of the feature, replacing an earlier one
        const now = this.clock.now();
        const home = await this.platformHome();
        await TestPlan.follow(this.storage.database, Entitlement.shape("every", home));
        const { database } = this.storage;
        await database.transaction((transaction) =>
            transaction.log.asReplica(async () => {
                await transaction
                    .delete(quota.table)
                    .where(
                        and(
                            eq(quota.table.accountId, account.id),
                            eq(quota.table.packageId, terms.packageId),
                            eq(quota.table.feature, terms.feature),
                        ),
                    );
                await transaction.insert(quota.table).values({
                    id: Identifier.create("quota", this.environment),
                    scope: home,
                    accountScope: account.scope,
                    accountId: account.id,
                    ...terms,
                    usage: 0,
                    periodStart: now,
                    createdAt: now,
                    updatedAt: now,
                });
            }),
        );
    }

    /** Read a person's next authenticator code, the next step's once this step's is used. */
    #authenticatorCode(person: TestPerson, enrolled: string): Promise<string> {
        // take the current step, or the one after the last used, as a person waits for the next code
        const current = Totp.step(this.clock.now());
        const step = Math.max(current, (this.#steps.get(person.id) ?? current - 1) + 1);
        this.#steps.set(person.id, step);

        return authenticatorCode(enrolled, this.environment, step - current);
    }

    /** Approve a sign-in at the issuer as a person stepped up, answering where it sends back. */
    approve(url: string, person: TestPerson): Promise<string> {
        // approve after the person's earlier approval, as a person types one code at a time
        const earlier = this.#approvals.get(person.id);
        const approve = () => this.#approve(url, person);
        const approval = earlier === undefined ? approve() : earlier.then(approve, approve);
        this.#approvals.set(person.id, approval);

        return approval;
    }

    /** Approve one sign-in at the issuer as a person stepped up. */
    async #approve(url: string, person: TestPerson): Promise<string> {
        // enroll an authenticator the first time, then use the person's own browser, which keeps its sign-in
        const enrolled =
            this.#authenticators.get(person.id) ?? (await this.#enroll(person, this.browser()));
        const browser = this.#browsers.get(person.id) ?? this.browser();
        this.#browsers.set(person.id, browser);

        // follow the issuer back to the client, signing in by the mailed and authenticator's codes where asked
        const next = await browser.authorize(
            url,
            {
                email: person.email,
                code: () => this.code(),
                authenticator: () => this.#authenticatorCode(person, enrolled),
            },
            (page) => page.origin !== TEST_ORIGIN,
        );

        return next;
    }

    /** Enroll a person's authenticator in a browser their code signs in, returning its URI. */
    async #enroll(person: TestPerson, browser: TestBrowser): Promise<string> {
        // sign the browser in by the person's code
        await browser.signIn(person.email, () => this.code());

        // enable an authenticator and verify the code it showed a step ago
        const enabled = Enrollment.parse(
            await (await browser.fetch("/two-factor/enable", {})).json(),
        );
        await browser.fetch("/two-factor/verify-totp", {
            code: await authenticatorCode(enabled.totpURI, this.environment, -1),
        });
        this.#authenticators.set(person.id, enabled.totpURI);
        this.#steps.set(person.id, Totp.step(this.clock.now()) - 1);

        return enabled.totpURI;
    }

    /** Open a browser on the issuer's pages, reaching the universe over the network. */
    browser(): TestBrowser {
        return new TestBrowser(
            TEST_UNIVERSE.issuer,
            (request) => this.simulation.network.of(CLIENT_NODE).fetch(request),
            BROWSER_LANGUAGE,
            this.environment,
            this.simulation,
        );
    }

    /** Read the last code the universe mailed. */
    async code(): Promise<string> {
        const codes = await this.mail.codes();

        return present(codes.at(-1), "a mailed code").otp;
    }

    /** Open a region's managed machine following the directory, from a world when restored. */
    async machine(
        code: RegionCode = TEST_REGION,
        restored: Pick<Parameters<typeof TestMachine.open>[0], "storage" | "world"> = {},
    ): Promise<TestMachine> {
        // prove the region's declared machine, calling the universe in process
        const declared = present(this.#machines.get(code), `a managed machine of ${code}`);
        const opened = await TestMachine.open({
            ...restored,
            id: declared.id,
            keychain: declared.keychain,
            origin: TEST_UNIVERSE,
            send: this.#sender(declared.id),
            environment: this.environment,
        });
        this.#opened.use(opened);

        return opened;
    }

    /** Read the URL a region's declared managed machine answers at. */
    machineOrigin(code: RegionCode = TEST_REGION): string {
        return present(this.#machines.get(code), `a managed machine of ${code}`).origin;
    }

    /** Enroll a machine of an account as a person, self-hosted by default, relayed at an origin. */
    async enroll(
        person: TestPerson,
        accountId: Identifier<"account">,
        origin: string,
        declared: MachineDeclaration = SELF_MACHINE,
    ): Promise<TestMachine> {
        // enroll the machine with a new key as the person
        const id = Identifier.create("machine", this.environment);
        const keychain = new MemoryKeychain();
        const identity = new MachineKey(id, keychain, this.environment);
        await identity.enroll(person.client(accountPackage), {
            ...declared,
            accountId,
            name: TestMachine.nameOf(id),
        });

        return await this.#published(id, keychain, accountId, { kind: "relayed", relay: origin });
    }

    /** Declare an account's managed machine at its origin, like the platform. */
    async declare(
        accountId: Identifier<"account">,
        origin: string,
        declared: CloudDeclaration = { region: TEST_REGION, ...TEST_LOCATION },
    ): Promise<TestMachine> {
        // declare the machine with a new key at the universe, as the universe trusting the platform
        const id = Identifier.create("machine", this.environment);
        const keychain = new MemoryKeychain();
        const { publicKey } = await new MachineKey(id, keychain, this.environment).generate();
        const { store } = this.universe;
        const now = this.clock.now();
        const { region: code, ...location } = declared;
        await store.mutate(store.as(machine, now), {
            id: RequestId.create(store.environment),
            calls: [
                machine.call("declare", {
                    ...machine.target({ scope: accountId, id }),
                    name: TestMachine.nameOf(id),
                    kind: "managed",
                    region: Region.reference(code),
                    ...location,
                    publicKey,
                    origin,
                }),
            ],
        });

        return await this.#published(id, keychain, accountId, { kind: "declared" });
    }

    /** Open a machine following the directory as it, published where it answers. */
    async #published(
        id: Identifier<"machine">,
        keychain: MemoryKeychain,
        accountId: Identifier<"account">,
        published:
            | { readonly kind: "declared" }
            | { readonly kind: "relayed"; readonly relay: string },
    ): Promise<TestMachine> {
        // follow the directory as the machine
        const opened = await TestMachine.open({
            id,
            keychain,
            origin: TEST_UNIVERSE,
            send: this.#sender(id),
            environment: this.environment,
        });
        this.#opened.use(opened);

        // follow a managed machine's declared endpoint into the machine's directory
        const now = this.clock.now();
        if (published.kind === "declared") {
            await opened.simulation.idle();
        }
        // record a self-hosted machine's tunnel as the machine, once its relay accepted it
        else {
            const self = principal.machine.reference(Scope.universe.id, id);
            await this.universe.store.mutate(AccessContext.of(Caller.of(self), now), {
                id: RequestId.create(this.universe.store.environment),
                calls: [
                    machine.call("relay", {
                        ...machine.target({ scope: accountId, id }),
                        url: published.relay,
                        lapsesAt: now + TUNNEL_MILLISECONDS,
                    }),
                ],
            });
        }

        return opened;
    }

    /** Stop the machines, then the universe, then remove its database. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#opened.disposeAsync();
        await this.#disposables.disposeAsync();
    }
}

/** The machine in front of a test universe's origin, absent until a platform machine starts. */
interface UniverseFront {
    /** Serve a request the universe does not. */
    machine: ((request: Request) => Promise<Response>) | undefined;
}
