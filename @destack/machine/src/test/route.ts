import { PLAN_PACKAGE } from "@destack/universe/test";
import accountPackage from "@destack/account/package";
import { TestDns } from "@destack/account/test";
import type { DatabaseConnection } from "@destack/db/database";
import type { Simulation } from "@destack/environment/simulation";
import { ClaimLookup, claimTable } from "@destack/object";
import type { MethodInput } from "@destack/object";
import type { route } from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import { found, type Identifier, nth, present, schema } from "@destack/schema";
import { single } from "@destack/test";
import { Account } from "@destack/account/object";
import { fixtureBuild } from "./build.ts";
import { ids, TestSpace, type AccountSpace, type TestSpaceOptions } from "./space.ts";

/** A route as its creation takes it. */
export type RouteInput = MethodInput<typeof route, "create">;

/** The resolver the universe reads DNS over HTTPS from, Cloudflare's. */
const RESOLVER = "cloudflare-dns.com";

/** The port HTTPS serves at. */
const HTTPS_PORT = 443;

/** The DNS response code of an answered lookup (RFC 1035 4.1.1). */
const NO_ERROR = 0;

/** The resource record type of TXT records (RFC 1035 3.2.2). */
const TXT = 16;

/** The domain each account verifies before serving hostnames below it, by account position. */
const DOMAINS = ["example.com", "example.net"] as const;

/** The account of the third space. */
const OTHER_ACCOUNT = schema
    .identifier("account")
    .parse("account-01996ab0-0000-7000-8000-0000000000c1");

/** The spaces the world hosts: two of the fixture's account and one of the other account. */
const SPACES: readonly AccountSpace[] = [
    { id: ids.space, account: ids.account, name: "space" },
    {
        id: schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000c2"),
        account: ids.account,
        name: "second",
    },
    {
        id: schema.identifier("space").parse("space-01996ab0-0000-7000-8000-0000000000c3"),
        account: OTHER_ACCOUNT,
        name: "rival",
    },
    { id: Account.home(ids.account), account: ids.account, name: "home" },
];

/** What the route world's copies share: each space's installation and each account's hostname. */
const RouteWorld = schema.object({
    /** The installation serving notes in each space. */
    installations: schema.array(
        schema.object({
            spaceId: schema.identifier("space"),
            id: schema.identifier("installation"),
        }),
    ),
    /** The hostname the owner created for each account. */
    hostnames: schema.array(
        schema.object({
            accountId: schema.identifier("account"),
            id: schema.identifier("hostname"),
            name: schema.string(),
        }),
    ),
});

/** What the route world's copies share. */
type RouteWorld = schema.Infer<typeof RouteWorld>;

/** The fixture of the route world, which the run writes once and every route test copies. */
export const ROUTE_FIXTURE = TestSpace.fixture(
    {},
    {
        name: "route",
        value: RouteWorld,
        spaces: SPACES,
        write: (_, __, spaces) => TestRoute.write(spaces),
    },
);

/** Spaces of two accounts, the first one's home among them, each serving notes. */
export class TestRoute implements AsyncDisposable {
    /** The account of the first two spaces. */
    readonly accountId = ids.account;
    /** The account of the third space. */
    readonly otherId = OTHER_ACCOUNT;
    /** The two spaces of the account and the space of the other account. */
    readonly spaceIds: readonly [Identifier<"space">, Identifier<"space">, Identifier<"space">];
    /** The home of the fixture's account, which serves the account's partition beside its own. */
    readonly homeId = Account.home(ids.account);
    /** The hostname the owner created for each account, by account. */
    readonly hostnames = new Map<
        string,
        { readonly id: Identifier<"hostname">; readonly name: string }
    >();
    /** The installation of each space, by space. */
    readonly installations: ReadonlyMap<string, Identifier<"installation">>;
    /** The lookup of the universe's names, which keys every route. */
    readonly lookup: ClaimLookup;
    /** The world the spaces run in, which the fixture's calls move through. */
    readonly simulation: Simulation;
    /** Each space, by space. */
    readonly #spaces: ReadonlyMap<string, TestSpace>;

    /** Store the hosted spaces and their installations. */
    private constructor(
        simulation: Simulation,
        spaces: readonly TestSpace[],
        installations: ReadonlyMap<string, Identifier<"installation">>,
    ) {
        // store the world, the spaces, their installations, and the universe's names
        this.simulation = simulation;
        this.spaceIds = [nth(spaces, 0).id, nth(spaces, 1).id, nth(spaces, 2).id];
        this.#spaces = new Map(spaces.map((space) => [space.id, space]));
        this.installations = installations;
        const { database } = nth(spaces, 0).universe.storage;
        this.lookup = ClaimLookup.of(database.snapshot().read(claimTable));
    }

    /** Open the route world's spaces from its fixture, each served with its notes. */
    static async open(
        options: Pick<TestSpaceOptions, "isServingHostnames"> = {},
    ): Promise<TestRoute> {
        // copy the world into a fork of it, then serve each space
        const { spaces, world } = await TestSpace.copy(ROUTE_FIXTURE, options);
        const { simulation } = present(spaces.get(ids.space), "the fixture's space");

        return await TestRoute.#serve(simulation, spaces, world);
    }

    /** Serve each copied space, with the installations and hostnames the world wrote. */
    static async #serve(
        simulation: Simulation,
        spaces: ReadonlyMap<Identifier<"space">, TestSpace>,
        world: RouteWorld,
    ): Promise<TestRoute> {
        // serve each space
        const served = [];
        for (const space of spaces.values()) {
            served.push(await space.serve());
        }

        // read each space's installation and each account's hostname
        const installations = new Map(world.installations.map((each) => [each.spaceId, each.id]));
        const fixture = new TestRoute(simulation, served, installations);
        for (const { accountId, id, name } of world.hostnames) {
            fixture.hostnames.set(accountId, { id, name });
        }

        return fixture;
    }

    /** Write the route world: notes in each space, and a hostname per verified domain. */
    static async write(spaces: ReadonlyMap<Identifier<"space">, TestSpace>): Promise<RouteWorld> {
        // answer the published TXT records at the world's resolver
        const { simulation } = present(spaces.get(ids.space), "the fixture's space");
        const dns = new TestDns();
        simulation.network.server(RESOLVER).http({
            hostname: RESOLVER,
            port: HTTPS_PORT,
            fetch: async (request) => TestRoute.#answer(dns, request),
        });

        // serve each space with notes installed
        const served = [];
        const installations = new Map<Identifier<"space">, Identifier<"installation">>();
        for (const space of spaces.values()) {
            await space.serve();
            const build = await fixtureBuild(ids.package, "2026.9.0", space.environment.crypto);
            installations.set(space.id, await space.install(build));
            served.push(space);
        }
        const fixture = new TestRoute(simulation, served, installations);

        // verify a domain of each account and serve a hostname below it
        const hostnames = [];
        for (const [index, accountId] of [ids.account, OTHER_ACCOUNT].entries()) {
            const domain = nth(DOMAINS, index);
            await fixture.#verify(dns, accountId, domain);
            const hostname = await fixture.#hostname(accountId, `notes-${index}.${domain}`);
            hostnames.push({ accountId, ...hostname });
        }

        return {
            installations: [...installations].map(([spaceId, id]) => ({ spaceId, id })),
            hostnames,
        };
    }

    /** The database of one of the spaces. */
    database(spaceId: string): DatabaseConnection {
        return found(this.#spaces, spaceId).database;
    }

    /** Create routes in a space as its owner, settled once the world idles. */
    async create(spaceId: Identifier<"space">, routes: readonly RouteInput[]): Promise<void> {
        // create each as the space's owner
        const space = found(this.#spaces, spaceId);
        const stacks = space.as(space.owner.subject).client(installationPackage);
        for (const each of routes) {
            await stacks.route.create({ spaceId, ...each });
        }

        // settle the world
        await this.simulation.idle();
    }

    /** Create a route in a space as its owner, answering its refusal. */
    async submit(
        spaceId: Identifier<"space">,
        input: RouteInput,
    ): Promise<readonly [string, string, string] | undefined> {
        const refusals = await TestSpace.refusals(this.create(spaceId, [input]));

        return refusals.length === 0 ? undefined : single(refusals);
    }

    /** Create a hostname of an account as its owner, settled into each space replicating it. */
    serve(
        accountId: Identifier<"account">,
        name: string,
    ): Promise<{ readonly id: Identifier<"hostname">; readonly name: string }> {
        return this.#hostname(accountId, name);
    }

    /** Create a hostname at the universe, and settle the spaces replicating it. */
    async #hostname(
        accountId: Identifier<"account">,
        name: string,
    ): Promise<{ readonly id: Identifier<"hostname">; readonly name: string }> {
        // create the hostname at the universe as the account's owner
        const space = found(this.#spaces, this.spaceIds[0]);
        const created = await space.owner.client(accountPackage).hostname.create({
            accountId,
            name,
        });

        // run the world idle while each space follows its account's hostnames
        await this.simulation.idle();

        return { id: created.id, name };
    }

    /** Claim a domain for an account as its owner and verify it by its published TXT record. */
    async #verify(dns: TestDns, accountId: Identifier<"account">, name: string): Promise<void> {
        // let the account's plan allow custom domains
        const space = found(this.#spaces, this.spaceIds[0]);
        await space.universe.grant(accountId, {
            packageId: PLAN_PACKAGE,
            feature: "domain",
            value: null,
            kind: "boolean",
            resource: "domain",
        });

        // claim the domain, then publish its challenge record
        const accounts = space.owner.client(accountPackage);
        const claimed = await accounts.domain.create({
            scope: accountId,
            name,
        });
        dns.publish({ scope: accountId, name });

        // verify it once the resolver answers the record
        await accounts.domain.verify({
            scope: accountId,
            id: claimed.id,
        });
    }

    /** Answer a DNS over HTTPS lookup of TXT records in JSON from the published records. */
    static async #answer(dns: TestDns, request: Request): Promise<Response> {
        const name = new URL(request.url).searchParams.get("name") ?? "";
        const records = await dns.txt(name);

        return Response.json({
            Status: NO_ERROR,
            Answer: records.map((data) => ({ name, type: TXT, data: JSON.stringify(data) })),
        });
    }

    /** Close the spaces in their world. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#close();
    }

    /** Close each space. */
    async #close(): Promise<void> {
        for (const space of this.#spaces.values()) {
            await space[Symbol.asyncDispose]();
        }
    }
}
