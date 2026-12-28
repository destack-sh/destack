import { AUTHORIZATION_REQUEST_PATH } from "../authentication/path.ts";
import { Bookmark } from "@destack/object/client";
import type { Environment, HostCapability } from "@destack/environment";
import { eq, defineDatabase } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { TestDatabase, type TestRun } from "@destack/db/test";
import { Scope, Subject, RequestId } from "@destack/sync";
import { InstallationId, type Policy, principal, type Relationship } from "@destack/access";
import {
    Jwks,
    Jwt,
    type JwtClaims,
    type Keychain,
    type Keyring,
    LocalKeyring,
    MemoryKeychain,
} from "@destack/identity";
import { claim } from "../object/claim.ts";
import { placement } from "../object/placement.ts";
import objectPackage from "@destack/object/package";
import objectServer, { ObjectStore } from "@destack/object/server";
import {
    testLocal,
    testEvents,
    testCallKey,
    type TestCaller,
    TestObjectStore,
    type TestSigner,
} from "@destack/object/test";
import { PackageVersion, PackageId } from "@destack/package";
import { TestEntitlement } from "./entitlement.ts";
import type { BuildReader } from "@destack/package/manifest";
import { found, Identifier, type JsonValue, present, schema } from "@destack/schema";
import { CallError, type Fetch, PackageMount, type InstanceOf, tablesOf } from "@destack/object";
import { serveSetting } from "@destack/setting/server";
import settingPackage from "@destack/setting/package";
import {
    AccountAuthentication,
    BetterAuthAuthenticator,
    type BetterAuthAuthenticatorOptions,
    type SignUp,
} from "../better-auth/index.ts";
import { MachineKey, DEVICE_SCOPES, Issuer, TokenSet } from "../client/index.ts";
import { IdentityKeystore, IdentityRegistry, type Identity } from "../identity/index.ts";
import {
    account,
    Account,
    machine,
    type Membership,
    organization,
    ProviderCode,
    REGION_MERCHANT,
    Region,
    type RegionCode,
    type RegionDefinition,
    HOME_INSTALLATION,
    Installations,
} from "../object/index.ts";
import accountPackage from "../package.ts";
import { UniverseOrigin } from "../address/address.ts";
import { serveAccount, Platform, PlatformDefinition } from "../server/index.ts";
import { TestBrowser } from "./browser.ts";
import { TestDns } from "./dns.ts";
import type { DnsResolver } from "../server/dns-resolver.ts";
import { freshHandle, TestPerson, type TestSignIn } from "./person.ts";
import { authenticatorCode, Enrollment } from "./authenticator.ts";
import { sudo } from "../authentication/sudo.ts";
import { LocalTransport } from "@destack/email/local";
import {
    Simulation,
    type SimulatedClock,
    type SimulationImage,
} from "@destack/environment/simulation";
import { Pkce } from "@destack/access/token";
import { testSimulation, testSimulationOptions } from "@destack/test/world";
import { testImageStore } from "@destack/test/scenario";
import { testHost } from "@destack/test/host";
import { join } from "node:path";
import { ANY_NUMBER } from "./fixture.ts";

/** The universe's origin. */
export const ORIGIN = "http://localhost:3210";

/** The loopback redirect a stepped-up native client returns to, which the step-up stops at. */
const STEP_UP_REDIRECT = "http://127.0.0.1:53682/callback";

/** The seed of the simulated world a fixture runs in. */
const WORLD_SEED = 1;

/** The moment a fixture's world starts at, paused: 2026-10-01T00:00:00Z. */
const WORLD_START = Date.UTC(2026, 9, 1);

/** The node the universe's calls run as in the fixture's world. */
const WORLD_NODE = "universe";

/** The mount of a fixture's universe database in its world's images. */
const DATABASE_MOUNT = "database/universe";

/** The mount of what a fixture's copies share in its world's images. */
const VALUE_MOUNT = "world";

/** The parent domains of the universe's names. */
export const DOMAINS: UniverseOrigin["domains"] = {
    space: "destack.space",
    machine: "destack.computer",
    site: "destack.sh",
};

/** The universe's address. */
export const UNIVERSE = new UniverseOrigin(ORIGIN, DOMAINS);

/** The universe's identifier, fixed so tests read one npm address. */
export const UNIVERSE_ID = schema
    .identifier("universe")
    .parse("universe-01996ab0-0000-7000-8000-000000000001");

/** The universe's issuer. */
export const ISSUER = UNIVERSE.issuer;

/** The email of the person operating the fixture's universe. */
export const OPERATOR_EMAIL = "operator@example.com";

/** The email of the person owning the fixture's accounts, the handle example's. */
export const OWNER_EMAIL = "example@example.test";

/** The email of a person outside the fixture's accounts. */
export const STRANGER_EMAIL = "stranger@example.test";

/** The time zone and locale the fixture's people sign up with. */
export const SIGN_UP: Pick<SignUp, "timeZone" | "locale"> = {
    timeZone: "Europe/Zurich",
    locale: "en",
};

/** The handle of the platform's account, whose home serves its region. */
export const PLATFORM_HANDLE = "destack";

/** The owner of the fixture's accounts. */
const OWNER = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-00000000000a");

/** The identities the account package stores from its start. */
export const ids = {
    owner: OWNER,
    stranger: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-00000000000b"),
    operator: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-00000000000c"),
    founder: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-00000000000d"),
    administrator: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-00000000000e"),
    member: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-00000000000f"),
    assistant: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000010"),
    partner: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000011"),
    person: schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000012"),
    account: Account.personal(OWNER),
    other: schema.identifier("account").parse("account-01996ab0-0000-7000-8000-000000000002"),
    machine: schema.identifier("machine").parse("machine-01996ab0-0000-7000-8000-000000000004"),
    usMachine: schema.identifier("machine").parse("machine-01996ab0-0000-7000-8000-000000000006"),
};

/** Who serves the platform's homes: the fixture as their managed machines, or a real machine. */
export type HomeServer = "fixture" | "machine";

/** The stand-in Home's package. */
export const HOME_PACKAGE = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000b2");

/** The stand-in installations every space has: Home alone. */
export const INSTALLATIONS: Installations = [
    {
        name: HOME_INSTALLATION,
        packageId: HOME_PACKAGE,
        source: { kind: "distribution" },
    },
];

/** The provider running the platform's managed machines. */
const PROVIDER = ProviderCode.parse("cloudflare");

/** The provider location of the platform's managed machines. */
const LOCATION = "eu";

/** The operating system and hardware of the personal machines the fixture enrolls. */
const SELF_MACHINE = {
    kind: "self",
    platform: "macOS",
    architecture: "arm64",
    model: "Mac14,2",
} as const;

/** The regions of the universe, as the platform's bootstrap declares them. */
const REGIONS: readonly RegionDefinition[] = [
    {
        code: "eu",
        name: "European Union",
        relay: "https://relay-eu.machine.test",
        countries: ["DE"],
    },
    {
        code: "us",
        name: "United States",
        relay: "https://relay-us.machine.test",
        countries: ["US"],
    },
];

/** The people who sign up at the account package's start, and whether they step up. */
export const PEOPLE = [
    { id: ids.owner, name: "Owner", email: OWNER_EMAIL, handle: "example", isEnrolled: true },
    {
        id: ids.stranger,
        name: "Stranger",
        email: STRANGER_EMAIL,
        handle: "stranger",
        isEnrolled: false,
    },
    {
        id: ids.operator,
        name: "Platform",
        email: OPERATOR_EMAIL,
        handle: "operator",
        isEnrolled: true,
    },
    {
        id: ids.founder,
        name: "Founder",
        email: "founder@example.com",
        handle: "founder",
        isEnrolled: true,
    },
    {
        id: ids.administrator,
        name: "Administrator",
        email: "administrator@example.com",
        handle: "administrator",
        isEnrolled: true,
    },
    {
        id: ids.member,
        name: "Member",
        email: "member@example.com",
        handle: "member",
        isEnrolled: true,
    },
    {
        id: ids.assistant,
        name: "Assistant",
        email: "assistant@example.com",
        handle: "assistant",
        isEnrolled: true,
    },
    {
        id: ids.partner,
        name: "Partner",
        email: "partner@example.com",
        handle: "partner",
        isEnrolled: false,
    },
    {
        id: ids.person,
        name: "Person",
        email: "person@example.com",
        handle: "person",
        isEnrolled: false,
    },
] as const;

/** A decided authorization request: where the browser goes next. */
const Decided = schema.object({
    /** The client's redirect with a code or a denial. */
    location: schema.string(),
});

/** A person's client, which their sign-ins refresh, and the authenticator they step up with. */
const TestSession = schema.object({
    /** The person's user. */
    userId: schema.identifier("user"),
    /** The handle of the person's personal account. */
    handle: schema.string(),
    /** The client the person signed in on. */
    clientId: schema.identifier("client"),
    /** The client's current refresh token. */
    refreshToken: schema.string(),
    /** The URI the person's authenticator enrolled from. */
    authenticator: schema.string(),
});
/** A person's client, which their sign-ins refresh, and the authenticator they step up with. */
type TestSession = schema.Infer<typeof TestSession>;

/** The owner's further accounts the account package stores from its start. */
const ACCOUNTS = [{ id: ids.other, handle: "rival", kind: "shared" }] as const;

/** How a test serves the account package. */
export interface TestAccountOptions {
    /** Open the release declaring a setting value. */
    readonly openRelease?: (packageId: PackageId, version: string) => Promise<BuildReader>;
    /** The policies of other packages' types. */
    readonly policies?: readonly Policy[];
    /** The sign-in options the test changes. */
    readonly signIn?: Partial<BetterAuthAuthenticatorOptions>;
    /** The DNS domain claims verify through, none answering by default. */
    readonly resolver?: DnsResolver;
}

/** How a test serves the account package over its fixture's Home and homes, in its world. */
type ServeOptions = TestAccountOptions & {
    /** The world the store runs in. */
    readonly simulation: Simulation;
    /** The packages every space installs. */
    readonly installations: Installations;
    /** Who serves the platform's homes. */
    readonly homes: HomeServer;
};

/** An account fixture: the rows it writes, and the world a further write puts on them. */
export interface AccountFixture<World extends JsonValue> {
    /** The fixture's name in its run. */
    readonly name: string;
    /** The packages every space installs, INSTALLATIONS by default. */
    readonly installations?: Installations;
    /** Who serves the platform's homes, the fixture by default. */
    readonly homes?: HomeServer;
    /** How the fixture's write serves the account package. */
    readonly serve?: TestAccountOptions;
    /** Write a world on the fixture's rows, returning what its copies share. */
    readonly world: {
        /** What the world's copies share, as its JSON form crosses to the tests. */
        readonly value: schema.Schema<World>;
        /** Write the world over the served fixture, storing files in a run's directory. */
        readonly write: (accounts: TestAccount, directory: string) => Promise<World>;
    };
}

/** What an account fixture's copies share: its write's keys, Home and homes, and its world. */
export type AccountFixtureValue<World extends JsonValue> = {
    /** The keychains' secrets the write ended with. */
    readonly keys: AccountKeysValue;
    /** The sessions of the people with an authenticator, by email. */
    readonly sessions: Readonly<Record<string, TestSession>>;
    /** The packages every space installs. */
    readonly installations: Installations;
    /** Who serves the platform's homes. */
    readonly homes: HomeServer;
    /** What the world's write returned. */
    readonly world: World;
};

/** The universe's store, sign-in and servers, as one fixture serves them. */
interface Served {
    /** The universe's object store. */
    readonly store: ObjectStore;
    /** The universe's sign-in. */
    readonly authenticator: BetterAuthAuthenticator;
    /** Open another sign-in over the same store and mail with a keyring. */
    readonly authenticate: (keyring: Keyring) => Promise<BetterAuthAuthenticator>;
    /** The universe's packages served over HTTP to bearers, signed by each caller's key. */
    readonly served: TestObjectStore;
    /** The machines tests act as, by machine. */
    readonly machines: Map<string, MachineKey>;
    /** The people signed in, by user. */
    readonly people: Map<string, TestPerson>;
    /** The published releases declaring settings, by package and version. */
    readonly releases: Map<string, Promise<BuildReader>>;
    /** The email sign-in mailed. */
    readonly mail: LocalTransport;
    /** The accounts' plans the universe decides tenancies and domains by. */
    readonly entitlement: TestEntitlement;
    /** The issuer as native clients call it. */
    readonly issuer: Issuer;
    /** Route a request of the universe's origin to the package mounted at its path. */
    readonly fetch: (request: Request) => Promise<Response>;
}

/** The account package in one database, served as the universe serves it, with its people. */
export class TestAccount implements AsyncDisposable {
    /** The universe's database: the account package and the core packages it serves beside. */
    static readonly database = defineDatabase({
        name: "account",
        ...tablesOf({
            packages: [accountPackage, objectPackage, settingPackage],
            follows: [],
            tables: [],
        }),
    });

    /** The account package's test database. */
    readonly storage: TestDatabase;
    /** The account database. */
    readonly database: DatabaseConnection;
    /** The sign-in over the database. */
    readonly authenticator: BetterAuthAuthenticator;
    /** The account and setting packages served over HTTP, running their controllers. */
    readonly served: TestObjectStore;
    /** The universe's object store. */
    readonly store: ObjectStore;
    /** The world the store runs in, its clock flowing from the system's time until paused. */
    readonly simulation: Simulation;
    /** The keys of the universe and of the platform's home spaces, signing their tokens. */
    readonly keystore: IdentityKeystore;
    /** The issuer as native clients call it: sign-in, refresh and token exchange. */
    readonly issuer: Issuer;
    /** The published releases declaring settings, by package and version. */
    readonly releases: Map<string, Promise<BuildReader>>;
    /** The accounts' plans the universe decides by, which tests allow uses of. */
    readonly entitlement: TestEntitlement;
    /** The platform's account, whose home serves its region. */
    readonly platform: Identifier<"account">;
    /** Who serves the platform's homes. */
    readonly homes: HomeServer;
    /** The email sign-in mailed. */
    readonly #mail: LocalTransport;
    /** The authenticator enrollments of the people who step up, by user. */
    readonly #authenticators: Map<Identifier<"user">, string>;
    /** The sessions of the people with an authenticator, by email, refreshed at each sign-in. */
    readonly #sessions: Map<string, TestSession>;
    /** The machines tests act as: the declared and the enrolled ones, by machine. */
    readonly #machines: Map<string, MachineKey>;
    /** The people signed in, by user. */
    readonly #people: Map<string, TestPerson>;
    /** The keychains storing the keys of the declared managed machines, by machine. */
    readonly #managedKeychains: ReadonlyMap<Identifier<"machine">, Keychain>;
    /** The keychain of the universe's keyring. */
    readonly #keychain: MemoryKeychain;
    /** Open another sign-in over the same store and mail with a keyring. */
    readonly #authenticate: (keyring: Keyring) => Promise<BetterAuthAuthenticator>;
    /** Route a request of the universe's origin to the package mounted at its path. */
    readonly #fetch: (request: Request) => Promise<Response>;

    /** Store a served account package. */
    private constructor(
        storage: TestDatabase,
        served: Served,
        state: {
            /** The platform's account. */
            readonly platform: Identifier<"account">;
            /** Who serves the platform's homes. */
            readonly homes: HomeServer;
            /** The world the store runs in. */
            readonly simulation: Simulation;
            /** The keychains storing the keys of the declared managed machines, by machine. */
            readonly managedKeychains: ReadonlyMap<Identifier<"machine">, Keychain>;
            /** The keychain of the universe's keyring. */
            readonly keychain: MemoryKeychain;
            /** The sessions of the people with an authenticator, by email. */
            readonly sessions: Readonly<Record<string, TestSession>>;
        },
    ) {
        // store the served store, sign-in and servers over the database
        this.storage = storage;
        this.database = storage.database;
        this.store = served.store;
        this.authenticator = served.authenticator;
        this.served = served.served;
        this.keystore = served.authenticator.keystore;

        // store what tests read and change
        this.issuer = served.issuer;
        this.releases = served.releases;
        this.entitlement = served.entitlement;
        this.platform = state.platform;
        this.homes = state.homes;
        this.simulation = state.simulation;
        this.#mail = served.mail;
        this.#machines = served.machines;
        this.#people = served.people;
        this.#managedKeychains = state.managedKeychains;
        this.#keychain = state.keychain;
        this.#sessions = new Map(Object.entries(state.sessions));
        this.#authenticators = new Map(
            Object.values(state.sessions).map((session) => [session.userId, session.authenticator]),
        );
        this.#authenticate = served.authenticate;
        this.#fetch = served.fetch;
    }

    /** The clock the store runs at, its world's. */
    get clock(): SimulatedClock {
        return this.simulation.clock;
    }

    /** The world the store's calls run in, as the universe's node. */
    get environment(): Environment<HostCapability> {
        return this.simulation.environment(WORLD_NODE);
    }

    /** Read a fixture's image in a run, writing its rows and world the first time. */
    static async image<World extends JsonValue>(
        fixture: AccountFixture<World>,
        run: TestRun,
    ): Promise<SimulationImage> {
        return await run.store.image(`world/${fixture.name}`, async (directory) => {
            // open the universe's database in a fresh world, mounted in its images
            await using simulation = new Simulation({
                ...testSimulationOptions(),
                seed: WORLD_SEED,
                start: WORLD_START,
            });
            const storage = await TestDatabase.open(TestAccount.database, {
                simulation,
                mount: DATABASE_MOUNT,
                environment: simulation.environment(WORLD_NODE),
                ...(run.dialect === undefined ? {} : { dialect: run.dialect }),
            });

            // write and serve the fixture's rows, then the world over them
            const installations = fixture.installations ?? INSTALLATIONS;
            const homes = fixture.homes ?? "fixture";
            const served = { ...fixture.serve, installations, homes, simulation };
            const { keys, sessions } = await TestAccount.#write(storage, served);
            const accounts = await TestAccount.#over(
                storage,
                await TestAccount.#serve(storage, keys, served),
                keys,
                { ...served, sessions },
            );
            const files = join(directory, "files");
            await testHost().files.mkdir(files, { recursive: true });
            const world = await fixture.world.write(accounts, files);
            await accounts.close();

            // image the world once its work settled, with what its copies share
            const value: AccountFixtureValue<World> = {
                keys: keys.value(),
                sessions,
                installations,
                homes,
                world,
            };
            simulation.mount(VALUE_MOUNT, async () => value);
            await simulation.idle();

            return await simulation.image(directory);
        });
    }

    /** Write and serve the fixture's rows in a fresh database, as a simulation builds one. */
    static async create(
        options: TestAccountOptions &
            Partial<Pick<AccountFixture<null>, "installations" | "homes">> = {},
    ): Promise<TestAccount> {
        // write the fixture's rows with the given installations and homes, the defaults when absent
        const simulation = TestAccount.#world();
        const storage = await TestDatabase.create(TestAccount.database, {
            environment: simulation.environment(WORLD_NODE),
            isMigrated: true,
        });
        const { installations = INSTALLATIONS, homes = "fixture", ...rest } = options;
        const served = { ...rest, installations, homes, simulation };
        const { keys, sessions } = await TestAccount.#write(storage, served);

        // serve them
        return await TestAccount.#over(
            storage,
            await TestAccount.#serve(storage, keys, served),
            keys,
            { ...served, sessions },
        );
    }

    /** Serve the account package with the owner's accounts and the platform's organization. */
    static async open(options: TestAccountOptions = {}): Promise<TestAccount> {
        return (await TestAccount.copy(ACCOUNT_FIXTURE, options)).accounts;
    }

    /** Serve a copy of a fixture's rows, with the world its write put on them. */
    static async copy<World extends JsonValue>(
        fixture: AccountFixture<World>,
        options: TestAccountOptions = {},
    ): Promise<{ readonly accounts: TestAccount; readonly world: World }> {
        // restore the fixture's world and its universe's database
        const image = await TestAccount.image(fixture, {
            store: await testImageStore(),
            variables: {},
        });
        const simulation = testSimulation({ image });
        const value = schema
            .object({
                keys: AccountKeys.schema,
                sessions: schema.record(schema.string(), TestSession),
                installations: Installations,
                homes: schema.enum(["fixture", "machine"]),
                world: fixture.world.value,
            })
            .parse(simulation.restored(VALUE_MOUNT));
        const storage = await TestDatabase.open(TestAccount.database, {
            simulation,
            mount: DATABASE_MOUNT,
            environment: simulation.environment(WORLD_NODE),
        });

        // serve it with the keys, installations and homes the fixture's write ended with
        const keys = AccountKeys.of(value.keys);
        const { installations, homes, sessions } = value;
        const serving = { ...options, installations, homes, simulation };
        const served = await TestAccount.#serve(storage, keys, serving);

        return {
            accounts: await TestAccount.#over(storage, served, keys, { ...serving, sessions }),
            world: value.world,
        };
    }

    /** Read a region by its code. */
    region(code: RegionCode): Promise<Region> {
        return Region.require(this.database.snapshot(), code);
    }

    /** Read the home of the platform's account. */
    async platformHome(): Promise<Identifier<"space">> {
        const platform = await Account.byHandle(this.database.snapshot(), PLATFORM_HANDLE);

        return Account.home(present(platform, "the platform's account").id);
    }

    /** Route a request of the universe's origin to the package mounted at its path. */
    fetch(request: Request): Promise<Response> {
        return this.#fetch(request);
    }

    /** Match the universe watermark the issuer stamps on each token, at any sequence. */
    async watermarks(): Promise<unknown> {
        const { log, epoch } = await this.database.log.position();

        return [{ scope: Scope.universe.id, log, epoch, sequence: ANY_NUMBER }];
    }

    /** Sign a person in on their stored client, else up or in with a mailed code on a new one. */
    async signIn(email: string): Promise<TestPerson> {
        // read the stored client of a person with an authenticator
        const session = this.#sessions.get(email);

        // sign a person without an authenticator up or in with a mailed code, as the CLI does
        let person: TestPerson;
        if (session === undefined) {
            person = await TestPerson.signIn(this.#signIn(), email);
        }
        // refresh the client of a person with one, whom a mailed code no longer signs in
        else {
            const tokens = await this.issuer.refresh(session.clientId, session.refreshToken);
            const refreshToken = TokenSet.refreshToken(tokens);
            this.#sessions.set(email, { ...session, refreshToken });
            person = new TestPerson(this.#signIn(), {
                id: session.userId,
                email,
                handle: session.handle,
                clientId: session.clientId,
                tokens,
            });
        }

        // sign calls as them
        this.#people.set(person.id, person);

        return person;
    }

    /** Sign a person in by a mailed code in a new browser, signing them up in the eu if new. */
    async signInBrowser(
        email: string,
        handle: string = freshHandle(this.environment),
    ): Promise<{ readonly person: TestPerson; readonly browser: TestBrowser }> {
        // sign in by the mailed code
        const browser = this.browser();
        await browser.signUp(email, () => this.code(), {
            ...SIGN_UP,
            name: email,
            handle,
            regionId: "eu",
        });

        // sign the same person in on a native client too, for calls beside the browser's pages
        return { person: await this.signIn(email), browser };
    }

    /** Start a space's identity as the machine serving it, its keys in the fixture's keystore. */
    async startIdentity(spaceId: Identifier<"space">, serving: TestCaller): Promise<void> {
        const registry = IdentityRegistry.client(serving.client(accountPackage));
        const keystore = new IdentityKeystore(this.keystore.keyring, registry, this.environment);
        await keystore.start(this.database, spaceId);
    }

    /** Act as a space or installation by its space's key, as the machine serving it does. */
    identityOf(subject: Subject): Identity {
        return this.keystore.identityOf(this.database, subject, {
            environment: this.environment,
            issuer: ISSUER,
            send: (request) => this.fetch(request),
        });
    }

    /** Step a person up with their authenticator in a browser on a new client, as RFC 9470 does. */
    async elevate(person: TestPerson, browser: TestBrowser = this.browser()): Promise<TestPerson> {
        // enroll an authenticator the first time, in a browser the person's code signs in
        const enrolled =
            this.#authenticators.get(person.id) ?? (await this.#enroll(person, this.browser()));

        // ask the issuer to sign the person in again with their second factor, as a step-up does
        const clientId = Identifier.create("client", this.environment);
        const authorization = await this.issuer.authorize(
            clientId,
            STEP_UP_REDIRECT,
            "step-up",
            DEVICE_SCOPES,
            this.store.clock.now(),
            sudo,
        );

        // follow the issuer back to the new client, signing in by the mailed and authenticator's codes
        const next = await browser.authorize(
            authorization.url,
            {
                email: person.email,
                code: () => this.code(),
                authenticator: () => authenticatorCode(enrolled, this.environment),
            },
            (url) => url.href.startsWith(STEP_UP_REDIRECT),
        );

        // redeem the code for the new client's tokens
        const code = present(new URL(next).searchParams.get("code"), "the authorization code");
        const { tokens } = await this.issuer.redeem(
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

    /** Enroll a person's authenticator in a browser their code signs in, returning its URI. */
    async #enroll(person: TestPerson, browser: TestBrowser): Promise<string> {
        // sign the browser in by the person's code
        await browser.signIn(person.email, () => this.code());

        // enable an authenticator and verify the code it showed a step ago, leaving the current code to sign in with
        const enabled = Enrollment.parse(
            await (await browser.fetch("/two-factor/enable", {})).json(),
        );
        await browser.fetch("/two-factor/verify-totp", {
            code: await authenticatorCode(enabled.totpURI, this.environment, -1),
        });
        this.#authenticators.set(person.id, enabled.totpURI);

        return enabled.totpURI;
    }

    /** Open another sign-in over the database, the universe's root key rotated, for browsers. */
    async rotate(): Promise<Fetch> {
        // open the sign-in on the rotated root key
        const keyring = await LocalKeyring.rotate(this.#keychain, "account", this.environment);
        const authenticator = await this.#authenticate(keyring);

        // send each request with its path below the issuer's, as the oauth mount serves it
        const prefix = new URL(ISSUER).pathname;

        return (request) => {
            const url = new URL(request.url);
            const below = `${ORIGIN}${url.pathname.slice(prefix.length)}${url.search}`;

            return authenticator.handler(new Request(below, request));
        };
    }

    /** Read the sign-in links mailed so far, oldest first. */
    links(): ReturnType<LocalTransport["links"]> {
        return this.#mail.links();
    }

    /** Read the one-use codes mailed so far, oldest first. */
    codes(): ReturnType<LocalTransport["codes"]> {
        return this.#mail.codes();
    }

    /** Read the last one-use code the issuer mailed. */
    async code(): Promise<string> {
        const codes = await this.#mail.codes();

        return present(codes.at(-1), "a mailed code").otp;
    }

    /** Open a browser of the issuer's pages, sent through the universe or another sign-in. */
    browser(
        language: string = SIGN_UP.locale,
        send: Fetch = (request) => this.fetch(request),
    ): TestBrowser {
        return new TestBrowser(ISSUER, send, language, this.environment, this.simulation);
    }

    /** Authorize a client with PKCE in a signed-in browser, approve it, and redeem its code. */
    async authorize(browser: TestBrowser, client: TestAuthorization): Promise<Response> {
        // authorize with a fresh verifier, which sends the signed-in browser to the consent page
        const verifier = Pkce.verifier(this.environment.random);
        const resource = client.resource === null ? {} : { resource: client.resource };
        const query = new URLSearchParams({
            response_type: "code",
            client_id: client.clientId,
            redirect_uri: client.redirectUri,
            scope: client.scope,
            state: client.state,
            code_challenge: await Pkce.challenge(verifier, this.environment.crypto),
            code_challenge_method: "S256",
            ...resource,
        });
        const consent = new URL(
            TestBrowser.location(await browser.fetch(`/oauth2/authorize?${query}`)),
        );

        // approve the stored request as the consent view does, which answers the client's redirect with a code
        const requestUri = present(
            consent.searchParams.get("request_uri"),
            "the request's reference",
        );
        const decided = await browser.fetch(AUTHORIZATION_REQUEST_PATH, {
            requestUri,
            decision: "approve",
        });
        const callback = new URL(Decided.parse(await decided.json()).location);
        const code = present(callback.searchParams.get("code"), "the authorization code");

        // redeem the code with its verifier as the client
        const form = new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: client.redirectUri,
            client_id: client.clientId,
            code_verifier: verifier,
            ...resource,
        });

        return this.fetch(new Request(`${ISSUER}/oauth2/token`, { method: "POST", body: form }));
    }

    /** Verify an ID token with the keys the issuer publishes, returning its claims. */
    async verifyIdToken(token: string): Promise<JwtClaims> {
        // verify it by the issuer's keys at the store's time
        const { crypto } = this.environment;
        const keys = Jwks.local(await this.authenticator.keys(), crypto);
        const options = { algorithms: ["ES256"], issuer: ISSUER, now: this.clock.now() } as const;

        return (await Jwt.verify(token, keys, options, crypto)).claims;
    }

    /** Create a new shared account of a person in a region. */
    async createAccount(
        person: TestPerson,
        regionId: RegionCode = "eu",
    ): Promise<InstanceOf<typeof account>> {
        return await person.client(accountPackage).account.create({
            kind: "shared",
            scope: person.id,
            handle: freshHandle(this.environment),
            name: "Account",
            region: Region.reference(regionId),
        });
    }

    /** Place a new space in a new shared account of a person, on a machine enrolled in it. */
    async createSpace(person: TestPerson, regionId: RegionCode = "eu") {
        const created = await this.createAccount(person, regionId);

        return this.place(person, created, Identifier.create("space", this.environment));
    }

    /** Read a person's home, placed at sign-up, with the managed machine serving it as a caller. */
    async personalHome(person: TestPerson) {
        const spaceId = Account.home(person.account);

        return {
            accountId: person.account,
            spaceId,
            machine: this.as(await this.machine(spaceId)),
        };
    }

    /** Act as the managed machine a space is placed on. */
    async machine(spaceId: Identifier<"space">): Promise<MachineKey> {
        const placed = present(
            await this.database
                .snapshot()
                .read(placement.table)
                .findFirst({ where: { space: { id: spaceId } } }),
            `the placement of ${spaceId}`,
        );

        return this.managed(placed.machine.id);
    }

    /** Read the platform's merchant, the finance installation its home declares. */
    async merchant(): Promise<Subject> {
        // derive the installation the platform's home has under the merchant's name
        const snapshot = this.database.snapshot();
        const home = await Scope.object(snapshot, await this.platformHome());
        const id = await InstallationId.of(home, REGION_MERCHANT, this.environment.crypto);

        return principal.installation.reference(home.id, id);
    }

    /** Act as a managed machine the platform declares, such as one of a region's shared pool. */
    managed(machineId: Identifier<"machine">): MachineKey {
        return found(this.#machines, machineId);
    }

    /** Read the keychain storing a declared managed machine's key. */
    managedKeychain(machineId: Identifier<"machine">): Keychain {
        return found(this.#managedKeychains, machineId);
    }

    /** Add a person to an organization through an accepted invitation, returning the membership. */
    async join(
        inviter: TestPerson,
        person: TestPerson,
        organizationId: string,
        relation: Membership,
    ): Promise<Relationship> {
        // invite the person to the relation on the organization, and accept as them
        const object = organization.reference(Scope.universe.id, organizationId);
        const invitation = await inviter.client(objectPackage).invitation.create({
            object,
            relation,
            subject: person.subject,
        });

        return await person.client(objectPackage).invitation.accept({
            scope: Scope.universe.id,
            id: invitation.id,
        });
    }

    /** Enroll a new machine of an account as a person, and act as it from then on. */
    async enroll(
        accountId: Identifier<"account">,
        person: TestPerson,
        options: MachineEnrollment = {},
    ): Promise<MachineKey> {
        // enroll a new identity, acting as it from then on
        const identity = new MachineKey(
            Identifier.create("machine", this.environment),
            new MemoryKeychain(),
            this.environment,
        );
        await identity.enroll(person.client(accountPackage), {
            accountId,
            name: options.name ?? `machine-${identity.machineId.slice(-12)}`,
            ...(options.regionId === undefined
                ? SELF_MACHINE
                : {
                      kind: "managed",
                      region: Region.reference(options.regionId),
                      providerCode: PROVIDER,
                      location: LOCATION,
                  }),
        });
        this.#machines.set(identity.machineId, identity);

        return identity;
    }

    /** Declare an account's dedicated managed machine at an origin under its plan. */
    async declareManagedMachine(
        accountId: Identifier<"account">,
        regionId: RegionCode,
        origin?: string,
    ): Promise<MachineKey> {
        // allow the account dedicated tenancy, which the platform requires to declare its machine
        this.entitlement.allow(accountId, { kind: "tenancy", tenancy: "dedicated" });

        // store a new identity's machine as the universe with its key
        const identity = new MachineKey(
            Identifier.create("machine", this.environment),
            new MemoryKeychain(),
            this.environment,
        );
        const { publicKey } = await identity.generate();
        const name = `managed-${identity.machineId.slice(-12)}`;
        await this.store.mutate(this.store.as(machine), {
            id: RequestId.create(this.store.environment),
            calls: [
                machine.call("declare", {
                    ...machine.target({ scope: accountId, id: identity.machineId }),
                    name,
                    kind: "managed",
                    region: Region.reference(regionId),
                    providerCode: PROVIDER,
                    location: LOCATION,
                    publicKey,
                    origin: origin ?? `https://${name}.machine.test/`,
                }),
            ],
        });
        this.#machines.set(identity.machineId, identity);

        return identity;
    }

    /** Act as a machine a test enrolled outside the fixture, by the identity holding its key. */
    register(identity: MachineKey): void {
        this.#machines.set(identity.machineId, identity);
    }

    /** Call as a registered machine, a space or an installation, signed by its key. */
    as(caller: MachineKey | string | Subject): TestCaller {
        return this.served.as(caller instanceof MachineKey ? caller.machineId : caller);
    }

    /** Stop serving the packages. */
    async close(): Promise<void> {
        await this.served[Symbol.asyncDispose]();
    }

    /** Open a fixture over a storage the account package serves with some keys. */
    static async #over(
        storage: TestDatabase,
        served: Served,
        keys: AccountKeys,
        options: Pick<ServeOptions, "homes" | "simulation"> & {
            /** The sessions of the people with an authenticator, by email. */
            readonly sessions: Readonly<Record<string, TestSession>>;
        },
    ): Promise<TestAccount> {
        return new TestAccount(storage, served, {
            platform: await TestAccount.#platform(storage.database),
            homes: options.homes,
            simulation: options.simulation,
            managedKeychains: keys.managed,
            keychain: keys.universe,
            sessions: options.sessions,
        });
    }

    /** Store the regions, the people, the platform, its homes and the owner's accounts. */
    static async #write(
        storage: TestDatabase,
        options: ServeOptions,
    ): Promise<{
        readonly keys: AccountKeys;
        readonly sessions: Readonly<Record<string, TestSession>>;
    }> {
        // serve the account package with new keys, storing the platform before the universe's identity
        const keys = AccountKeys.create();
        const definition = await TestAccount.#platformDefinition(
            options.installations,
            keys.managed,
            options.simulation.environment(WORLD_NODE),
        );
        const served = await TestAccount.#serve(storage, keys, options, definition);
        const fixture = await TestAccount.#over(storage, served, keys, {
            ...options,
            sessions: {},
        });

        // sign the people up, add the operator, start the homes' identities and store the owner's accounts
        await fixture.#signUpPeople();
        await fixture.#joinOperator();
        if (options.homes === "fixture") {
            await fixture.#serveHome();
        }
        await fixture.#createAccounts();

        // enroll the authenticators of the people who step up, then stop serving
        const sessions = await fixture.#enrollPeople();
        await fixture.close();

        return { keys, sessions };
    }

    /** Sign up the fixture's people, as sign-up stores them. */
    async #signUpPeople(): Promise<void> {
        const context = await this.authenticator.auth.$context;
        for (const { isEnrolled: _, ...person } of PEOPLE) {
            // seed each person proven, as no mailbox answers the fixture's write
            await context.internalAdapter.createUser(
                { ...person, emailVerified: true, ...SIGN_UP, regionId: "eu" },
                { method: "email-otp" },
            );
        }
    }

    /** Sign the people who step up in on a client each, and enroll their authenticators. */
    async #enrollPeople(): Promise<Record<string, TestSession>> {
        // sign each in with a mailed code first, which no longer signs them in once enrolled
        const sessions: Record<string, TestSession> = {};
        for (const { email } of PEOPLE.filter((person) => person.isEnrolled)) {
            const person = await this.signIn(email);
            const authenticator = await this.#enroll(person, this.browser());
            sessions[email] = {
                userId: person.id,
                handle: person.handle,
                clientId: person.clientId,
                refreshToken: TokenSet.refreshToken(await person.tokens()),
                authenticator,
            };
        }

        return sessions;
    }

    /** Declare the platform with its installations and a managed machine per region. */
    static async #platformDefinition(
        installations: Installations,
        managedKeychains: Map<Identifier<"machine">, MemoryKeychain>,
        environment: Environment,
    ): Promise<PlatformDefinition> {
        return {
            name: "Destack",
            regionId: "eu",
            operator: OPERATOR_EMAIL,
            reserved: [],
            transfers: {},
            publishers: [],
            clients: [],
            handle: PLATFORM_HANDLE,
            domains: [],
            installations,
            hostnames: [],
            machines: [
                await managedMachine(
                    managedKeychains,
                    environment,
                    ids.machine,
                    "eu-central",
                    "eu",
                ),
                await managedMachine(managedKeychains, environment, ids.usMachine, "us-east", "us"),
            ],
        };
    }

    /** Serve the account and setting packages over a database with some keys. */
    static async #serve(
        storage: TestDatabase,
        keys: AccountKeys,
        options: ServeOptions,
        platform?: PlatformDefinition,
    ): Promise<Served> {
        // compose the universe's store of the account and setting packages, signing in once it exists
        const { database } = storage;
        const { clock } = options.simulation;
        const environment = options.simulation.environment(WORLD_NODE);
        const releases = new Map<string, Promise<BuildReader>>();
        const signIn = Promise.withResolvers<BetterAuthAuthenticator>();
        const entitlement = new TestEntitlement();
        const events = await testEvents(database, environment);
        const keyring = await LocalKeyring.open(keys.universe, "account", environment);
        const opening = options.openRelease ?? TestAccount.#opening(releases);
        const store = new ObjectStore({
            servers: [
                objectServer,
                serveAccount({
                    universe: UNIVERSE,
                    keyring,
                    resolver: options.resolver ?? new TestDns(),
                    installations: options.installations,
                    signIn: signIn.promise,
                    entitlement: (accountId) => entitlement.of(accountId),
                    entitlementWatches: [],
                }),
                serveSetting({ after: [] }),
            ].map((implementation) => testLocal(implementation)),
            // open the version a value names, as the universe installs no release
            release: async (_view, _scope, packageId, version) =>
                version === undefined ? undefined : await opening(packageId, version),
            chain: async () => ({ kind: "follower", parent: Scope.universe.id }),
            principal: Scope.universe,
            partitions: [Scope.universe.id],
            policies: options.policies ?? [],
            directory: { claim },
            environment,
            callKey: testCallKey,
            events,
            origin: { package: PackageVersion.of(accountPackage) },
        });

        // store the platform before the universe's identity
        if (platform !== undefined) {
            await Region.apply(store, REGIONS);
            await new Platform(store, platform).apply(clock.now());
        }

        // sign in with the universe's identity, mailing links and codes to the test mail
        const mail = LocalTransport.memory();
        const authenticate = async (root: Keyring) =>
            BetterAuthAuthenticator.create({
                keystore: await IdentityKeystore.universe(
                    root,
                    database,
                    IdentityRegistry.of(store),
                    environment,
                ),
                database,
                callKey: testCallKey,
                universe: UNIVERSE,
                universeId: UNIVERSE_ID,
                ipAddress: { disableIpTracking: true },
                providers: {},
                objects: store,
                events,
                mailCode: async ({ address, code, link }) =>
                    await mail.send({
                        to: address,
                        subject: "Sign in",
                        text: `${code}\n${link.href}`,
                        key: code,
                        date: environment.clock.now(),
                    }),
                ...options.signIn,
            });
        const authenticator = await authenticate(keyring);
        signIn.resolve(authenticator);

        // act as the declared managed machines with their keys
        const people = new Map<string, TestPerson>();
        const machines = new Map(
            [...keys.managed].map(([id, keychain]) => [
                id,
                new MachineKey(id, keychain, environment),
            ]),
        );

        // serve each package to bearers, signing machines by their keys and spaces by their space's
        const fetch = (request: Request) => TestAccount.#route(store, served, request);
        const issuer = new Issuer(ISSUER, fetch, environment, new Bookmark());
        const identities = new Map<string, Identity>();
        const verifier = AccountAuthentication.universe(database.snapshot(), ISSUER, environment);
        const served: TestObjectStore = TestObjectStore.serve(store, {
            credential: {
                sign: async (request, signer) => {
                    // send the token the caller's key proves
                    const token = await TestAccount.#token(signer, {
                        machines,
                        people,
                        identities,
                        keystore: authenticator.keystore,
                        database,
                        environment,
                        send: fetch,
                    });
                    const headers = new Headers(request.headers);
                    headers.set("authorization", `Bearer ${token}`);

                    return new Request(request, { headers });
                },
                authenticate: async (request, audience) => {
                    // take a bearer token, else the session of the universe's own pages at the issuer's package
                    const bearer = await AccountAuthentication.bearer(request, verifier, {
                        audience,
                        now: clock.now(),
                    });
                    const isIssuer = audience === accountPackage.id;

                    return (
                        bearer ??
                        (isIssuer ? await authenticator.authenticate(request, audience) : undefined)
                    );
                },
            },
        });
        await served.ready();

        return {
            store,
            authenticator,
            authenticate,
            served,
            machines,
            people,
            releases,
            mail,
            issuer,
            fetch,
            entitlement,
        };
    }

    /** Route a request of the universe's origin to the served package mounted at its path. */
    static #route(
        store: ObjectStore,
        served: TestObjectStore,
        request: Request,
    ): Promise<Response> {
        // answer the issuer through the account package, as the universe does
        if (new URL(request.url).pathname.startsWith(new URL(ISSUER).pathname)) {
            return served.server(accountPackage).fetch(request);
        }

        // find the mounted package, refusing a path of none served
        const mount = PackageMount.of(request);
        const handler = store.packages.find(
            (implementation) => implementation.package.id === mount?.packageId,
        );
        if (mount === undefined || handler === undefined) {
            return Promise.resolve(new Response(null, { status: 404 }));
        }

        return served.server(handler.package).fetch(mount.request);
    }

    /** Read a machine's, space's or installation's token for a package, signed by its key. */
    static async #token(
        signer: TestSigner,
        keys: {
            /** The machines tests act as, by machine. */
            readonly machines: ReadonlyMap<string, MachineKey>;
            /** The people signed in, by user. */
            readonly people: ReadonlyMap<string, TestPerson>;
            /** The identities of the spaces and installations tests act as, by subject. */
            readonly identities: Map<string, Identity>;
            /** The keystore storing the spaces' keys. */
            readonly keystore: IdentityKeystore;
            /** The account database. */
            readonly database: DatabaseConnection;
            /** The world the calls run in. */
            readonly environment: Environment;
            /** Send a request to the universe's packages. */
            readonly send: (request: Request) => Promise<Response>;
        },
    ): Promise<string> {
        // refuse a second factor, which keys do not prove
        const { subject, audience, isSteppedUp } = signer;
        if (isSteppedUp) {
            throw new TypeError(`'${subject.id}' signs with a key, which proves no second factor`);
        }

        // sign a machine with its key
        if (principal.machine.is(subject)) {
            const identity = found(keys.machines, subject.id);

            return identity.at(ISSUER, keys.send).token(audience, {});
        }

        // sign a person with their exchanged token
        if (principal.user.is(subject)) {
            return (await found(keys.people, subject.id).exchange(audience)).accessToken;
        }

        // sign a space or installation with its space's key, keeping its granted tokens
        const key = Subject.key(subject);
        const identity =
            keys.identities.get(key) ??
            keys.keystore.identityOf(keys.database, subject, {
                environment: keys.environment,
                issuer: ISSUER,
                send: keys.send,
            });
        keys.identities.set(key, identity);

        return identity.granted.token(audience, {});
    }

    /** Open the releases a test publishes, by package and version, refusing any other. */
    static #opening(
        releases: ReadonlyMap<string, Promise<BuildReader>>,
    ): (packageId: PackageId, version: string) => Promise<BuildReader> {
        return async (packageId, version) => {
            const reader = releases.get(`${packageId}@${version}`);
            if (reader === undefined) {
                throw CallError.http("NOT_FOUND", {
                    message: `release '${version}' of this package not found`,
                });
            }

            return reader;
        };
    }

    /** Read the platform's account, which the seed stores. */
    static async #platform(database: DatabaseConnection): Promise<Identifier<"account">> {
        const [row] = await database
            .select({ id: account.table.id })
            .from(account.table)
            .where(eq(account.table.handle, PLATFORM_HANDLE));

        return present(row, "the platform's account").id;
    }

    /** Place a space in an account of a person on a machine the person enrolls in it. */
    async place(
        person: TestPerson,
        target: { readonly id: Identifier<"account">; readonly handle: string },
        spaceId: Identifier<"space">,
    ) {
        // enroll a machine, then create the space in the account, placed on it as creation places it
        const enrolled = await this.enroll(target.id, person);
        await person.client(accountPackage).space.create({
            accountId: target.id,
            id: spaceId,
            name: `space-${spaceId.slice(-12)}`,
            title: `space-${spaceId.slice(-12)}`,
            machine: enrolled.machineId,
        });

        return {
            accountId: target.id,
            handle: target.handle,
            spaceId,
            machine: this.as(enrolled),
        };
    }

    /** Create the owner's eu accounts as the owner. */
    async #createAccounts(): Promise<void> {
        const owner = (await this.signIn(OWNER_EMAIL)).client(accountPackage);
        for (const declared of ACCOUNTS) {
            await owner.account.create({
                scope: ids.owner,
                id: declared.id,
                handle: declared.handle,
                name: declared.handle,
                kind: declared.kind,
                region: Region.reference("eu"),
            });
        }
    }

    /** Add the operator as the platform organization's owner through the invitation it stores. */
    async #joinOperator(): Promise<void> {
        // sign the operator in
        const operator = await this.signIn(OPERATOR_EMAIL);

        // accept the invitation the platform stores for the operator
        const [invitation] = (
            await operator.client(accountPackage).user.invitations({ id: ids.operator })
        ).items;
        await operator.client(objectPackage).invitation.accept({
            scope: Scope.universe.id,
            id: present(invitation, "the invitation to operate").id,
        });
    }

    /** Start the identity of the platform's home as the machine serving it. */
    async #serveHome(): Promise<void> {
        // let the scheduler place the home once the pool hosts its account
        await this.simulation.idle();

        // start the home's identity as the machine it runs on
        const home = await this.platformHome();
        await this.startIdentity(home, this.as(await this.machine(home)));
    }

    /** Read where people sign in: the issuer, its mail, the origin, the world and the region. */
    #signIn(): TestSignIn {
        return {
            issuer: this.issuer,
            mail: this.#mail,
            origin: ORIGIN,
            fetch: (request) => this.fetch(request),
            environment: this.environment,
            simulation: this.simulation,
            regionId: "eu",
        };
    }

    /** Open the simulated world a fixture runs in, paused at its start. */
    static #world(): Simulation {
        return testSimulation({ seed: WORLD_SEED, start: WORLD_START });
    }

    /** Stop serving the packages, then close the database. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.close();
        await this.storage.close();
    }
}

/** How a test enrolls a machine: its name and the region a managed machine serves. */
export interface MachineEnrollment {
    /** The proposed name. */
    readonly name?: string;
    /** The region a managed machine serves. */
    readonly regionId?: RegionCode;
}

/** A client a test authorizes with PKCE: its redirect, scopes, state and package. */
export interface TestAuthorization {
    /** The client. */
    readonly clientId: string;
    /** The page the client receives its code at. */
    readonly redirectUri: string;
    /** The scopes it asks for, space separated. */
    readonly scope: string;
    /** The state it gets back with its code. */
    readonly state: string;
    /** The package its tokens are for as a resource, none for a registered client's own tokens. */
    readonly resource: string | null;
}

/** Declare a managed machine of the universe serving a region, storing its keychain. */
async function managedMachine(
    keychains: Map<Identifier<"machine">, MemoryKeychain>,
    environment: Environment,
    id: Identifier<"machine">,
    name: string,
    regionId: RegionCode,
): Promise<PlatformDefinition["machines"][number]> {
    // generate its key, storing its keychain for tests to act as it and run it
    const keychain = new MemoryKeychain();
    const { publicKey } = await new MachineKey(id, keychain, environment).generate();
    keychains.set(id, keychain);

    return {
        id,
        name,
        regionId,
        providerCode: PROVIDER,
        location: LOCATION,
        key: publicKey,
        origin: `https://${name}.machine.test/`,
        rates: {},
    };
}

/** The keys of the universe and the declared managed machines, which each seed copy shares. */
class AccountKeys {
    /** The keychains' secrets, as an account fixture's value stores them. */
    static readonly schema = schema.object({
        /** The universe keychain's secrets, by name. */
        universe: schema.record(schema.string(), schema.string()),
        /** Each managed machine's keychain secrets, by machine and name. */
        managed: schema.record(schema.string(), schema.record(schema.string(), schema.string())),
    });

    /** The keychain of the universe's keyring. */
    readonly universe: MemoryKeychain;
    /** The keychains of the declared managed machines, by machine. */
    readonly managed: Map<Identifier<"machine">, MemoryKeychain>;

    /** Store the keychains. */
    constructor(universe: MemoryKeychain, managed: Map<Identifier<"machine">, MemoryKeychain>) {
        this.universe = universe;
        this.managed = managed;
    }

    /** Start empty keychains. */
    static create(): AccountKeys {
        return new AccountKeys(new MemoryKeychain(), new Map());
    }

    /** Open keychains with the secrets of a fixture's value. */
    static of(value: AccountKeysValue): AccountKeys {
        const managed = Object.entries(value.managed).map(
            ([machineId, secrets]) =>
                [
                    schema.identifier("machine").parse(machineId),
                    AccountKeys.#keychain(secrets),
                ] as const,
        );

        return new AccountKeys(AccountKeys.#keychain(value.universe), new Map(managed));
    }

    /** Read the keychains' secrets as a fixture's value stores them. */
    value(): AccountKeysValue {
        return {
            universe: Object.fromEntries(this.universe.secrets),
            managed: Object.fromEntries(
                [...this.managed].map(([machineId, keychain]) => [
                    machineId,
                    Object.fromEntries(keychain.secrets),
                ]),
            ),
        };
    }

    /** Open a keychain with some secrets. */
    static #keychain(secrets: Readonly<Record<string, string>>): MemoryKeychain {
        const keychain = new MemoryKeychain();
        for (const [name, secret] of Object.entries(secrets)) {
            keychain.secrets.set(name, secret);
        }

        return keychain;
    }
}

/** The keychains' secrets, as an account fixture's value stores them. */
type AccountKeysValue = schema.Infer<typeof AccountKeys.schema>;

/** The account fixture's rows with the default Home and the fixture's homes, which tests copy. */
export const ACCOUNT_FIXTURE: AccountFixture<null> = {
    name: "account",
    world: { value: schema.null(), write: async () => null },
};
