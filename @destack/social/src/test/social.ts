import { testHost } from "@destack/test/host";
import { principal } from "@destack/access";
import * as account from "@destack/account/object";
import { type Simulation, type SimulatedClock } from "@destack/environment/simulation";
import { notification } from "@destack/notification/object";
import { TestNotification } from "@destack/notification/test";
import { ObjectType } from "@destack/object";
import { ObjectReplica } from "@destack/object/device";
import { type TestCaller, testBuild } from "@destack/object/test";
import { PackageVersion } from "@destack/package";
import { MemoryBuild } from "@destack/package/test";
import { nth, schema } from "@destack/schema";
import { ids, TestPackage, TestSpace } from "@destack/machine/test";
import { type Call, Scope, type Subject } from "@destack/sync";
import { Table } from "@destack/db";
import { connectBunSqlite } from "@destack/db/bun";
import { mentioned, presence, reply, thread } from "../object/index.ts";
import socialPackage from "../package.ts";
import socialServer from "../server.ts";
import { articlesPackage, articlesServer } from "./article.ts";

/** When the fixture's simulation starts: 16 October 2026, UTC. */
export const START = Date.UTC(2026, 9, 16);

/** Social as the machine ships it, with its notifications. */
export const SOCIAL: TestPackage = {
    handle: socialPackage,
    build: await testBuild(socialPackage, testHost().crypto, {
        dependencies: [await TestNotification.build(testHost().crypto)],
        declared: [mentioned, thread, reply].map((declared) => ({
            kind: "notification",
            kindPackageId: notification.package.id,
            name: declared.name,
            description: declared.describe(),
        })),
    }),
    server: socialServer,
    connectors: [],
    providers: [],
};

/** The packages the space installs, in dependency order. */
export const PACKAGES: readonly TestPackage[] = [
    ...(await TestNotification.packages(testHost().crypto)),
    SOCIAL,
    {
        handle: articlesPackage,
        build: await testBuild(articlesPackage, testHost().crypto, {
            dependencies: [SOCIAL.build],
        }),
        server: articlesServer,
        connectors: [],
        providers: [],
    },
];

/** The agent package, whose installation comments and reacts beside the people. */
const AGENT = PackageVersion.parse({
    id: "package-019f5530-8000-7000-8000-0000000000e3",
    name: "@example/agent",
    version: "2026.10.0",
});

/** The people reading the space, who share articles with each other, by name. */
const PEOPLE = ["alice", "bob", "carol", "dave"] as const;

/** A page of a list call, its rows read for their identifier and creation time. */
const ListPage = schema.looseObject({
    items: schema.array(schema.looseObject({ id: schema.string(), createdAt: schema.number() })),
});

/** The world the fixture writes on its space once: the agent's installation. */
const SocialWorld = schema.object({
    /** The agent package's installation. */
    agent: schema.string(),
});

/** The world the fixture writes on its space once. */
type SocialWorld = schema.Infer<typeof SocialWorld>;

/** The space the fixture's tests copy: its packages, shipped servers and start. */
const SPACE_OPTIONS = { ...TestPackage.options(PACKAGES), start: START };

/** The template of the fixture's space, which the run writes once and every test copies. */
export const SOCIAL_TEMPLATE = TestSpace.template(SPACE_OPTIONS, {
    name: "social",
    value: SocialWorld,
    write: (space) => TestSocial.write(space),
});

/** A principal the tests act as: a person reading the space, or the agent. */
export type Actor = (typeof PEOPLE)[number] | "agent";

/** A principal as texts mention it. */
export type Mentioned = Subject;

/** A space serving articles with social attachments, used by people and an agent. */
export class TestSocial implements AsyncDisposable {
    /** The space serving social. */
    readonly space: TestSpace;
    /** The simulation the space runs on. */
    readonly simulation: Simulation;
    /** The principals the tests act as: people reading the space, and the agent installation. */
    readonly actors: Readonly<Record<Actor, Mentioned>>;
    /** Each actor's caller: people with their clients' tokens, the agent as its installation. */
    readonly #callers: Readonly<Record<Actor, TestCaller>>;
    /** The space's selection, which every call spreads. */
    readonly scope = { spaceId: ids.space };
    /** The followers reading presence, closed once the fixture closes. */
    readonly #followers: TestFollower[] = [];

    /** Keep the space and its actors. */
    private constructor(fields: {
        readonly space: TestSpace;
        readonly simulation: Simulation;
        readonly actors: Readonly<Record<Actor, Mentioned>>;
        readonly callers: Readonly<Record<Actor, TestCaller>>;
    }) {
        // keep the space and its actors with their callers
        this.space = fields.space;
        this.simulation = fields.simulation;
        this.actors = fields.actors;
        this.#callers = fields.callers;
    }

    /** Write the refusal of an actor without a permission on an object in the space. */
    forbidden(actor: Actor, permission: `${string}.${string}`, id: string): string[] {
        const caller = this.actors[actor];
        const [type, name] = permission.split(".");

        return [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission '${permission}' is forbidden: ${caller.type} '${caller.scope}/${caller.id}' cannot ${name} ${type} '${ids.space}/${id}'`,
        ];
    }

    /** Serve a space with articles, social and an agent, read by four people, in a test's world. */
    static async open(): Promise<TestSocial> {
        // copy the space with its installations, people and roles into a fork of its world
        const { space, world } = await TestSpace.copy(SOCIAL_TEMPLATE, SPACE_OPTIONS);

        // serve it, settling the work under the fork
        return TestSocial.#open(space, world);
    }

    /** Serve a copied space to its people and the agent. */
    static async #open(space: TestSpace, world: SocialWorld): Promise<TestSocial> {
        // serve the space with notifications, read by its people and the agent
        const { simulation } = space;
        await space.serve();
        const people = PEOPLE.map((name) => space.universe.person(TestSocial.#email(name)));
        const actors = {
            alice: TestSocial.#mentioned(principal.user, nth(people, 0).id),
            bob: TestSocial.#mentioned(principal.user, nth(people, 1).id),
            carol: TestSocial.#mentioned(principal.user, nth(people, 2).id),
            dave: TestSocial.#mentioned(principal.user, nth(people, 3).id),
            agent: TestSocial.#mentioned(principal.installation, world.agent),
        };

        // call as the people and the agent's installation
        const callers = {
            alice: space.person(nth(people, 0)),
            bob: space.person(nth(people, 1)),
            carol: space.person(nth(people, 2)),
            dave: space.person(nth(people, 3)),
            agent: space.as(principal.installation.reference(ids.space, world.agent)),
        };

        return new TestSocial({ space, simulation, actors, callers });
    }

    /** Install articles, social and the agent, sign the people up and let them read the space. */
    static async write(space: TestSpace): Promise<SocialWorld> {
        // install each package in dependency order, as the space's stack does, then the agent
        await space.serve();
        for (const installed of PACKAGES) {
            await space.install(installed.build);
        }
        const agent = await space.install(await MemoryBuild.of(AGENT, [], testHost().crypto));

        // serve again, as the machine does once installations change, and sign the people up
        await space.serve();
        const people = await Promise.all(
            PEOPLE.map((name) => space.universe.signIn(TestSocial.#email(name))),
        );

        // let the people and the agent read the space through a role its stack declares
        const readers = [...people.map((person) => person.id), agent];
        await space.apply([], {
            roles: {
                reader: {
                    description: "Read the space",
                    permissions: [account.space.permission("read")],
                },
            },
            relationships: Object.fromEntries(
                readers.map((id, index) => [
                    `reader-${index}`,
                    { role: "reader", subject: { id } },
                ]),
            ),
        });

        return { agent };
    }

    /** Address a person reading the space by name. */
    static #email(name: (typeof PEOPLE)[number]): string {
        return `${name}@example.test`;
    }

    /** Refer to a person or installation as texts mention it. */
    static #mentioned(
        kind: typeof principal.user | typeof principal.installation,
        id: string,
    ): Mentioned {
        const scope = kind === principal.user ? Scope.universe.id : ids.space;

        return kind.reference(scope, id);
    }

    /** Refer to a host as its attachments' parent. */
    static host(object: ObjectType, id: string) {
        return {
            parent: { packageId: object.policy.definition.packageId, type: object.name, id },
        };
    }

    /** Call as an actor through its client, then step the world a millisecond on. */
    async call<Result>(
        actor: Actor,
        called: Call<Result>,
        writerId = `writer-${actor}`,
    ): Promise<Result> {
        // call as the actor, a query, else a mutation, presence as its writer
        const result = await this.#callers[actor].call(called, { writerId });

        // step the world past the call's millisecond, so the next write orders after it by time
        await this.simulation.sleep(1);

        return result;
    }

    /** The clock the space's servers read. */
    get clock(): SimulatedClock {
        return this.simulation.clock;
    }

    /** List the objects of a type an actor may list in the space, oldest first. */
    async list<Type extends ObjectType>(actor: Actor, object: Type, input: object = {}) {
        // list them as the actor
        const listed: ObjectType = object;
        const page = await this.call(actor, listed.call("list", { ...this.scope, ...input }));

        // read each row as callers see it, its text fields resolved
        const rows = ListPage.parse(page).items.toSorted(
            (left, right) => left.createdAt - right.createdAt,
        );

        return rows.map((row) =>
            Table.selectSchema<Type["table"]>(object.table).loose().parse(row),
        );
    }

    /** Follow the space's presence as an actor's client does, replicating it over HTTP. */
    async follow(actor: Actor): Promise<TestFollower> {
        // replicate presence into a local database through the actor's endpoint of social
        const caller = this.#callers[actor];
        const environment = this.simulation.environment(`follower-${actor}`);
        const database = await connectBunSqlite(":memory:", ObjectReplica.tables({ presence }), {
            environment,
        });
        const resources = new AsyncDisposableStack();
        resources.defer(() => database.close());
        const client = await ObjectReplica.open({
            environment,
            database,
            objects: { presence },
            scope: ids.space,
            caller: caller.subject,
            remote: caller.connect(socialPackage, { scope: ids.space }),
        });

        // keep the follower until the fixture closes, reading its rows under the simulation
        const follower = new TestFollower(client, resources, (work) => work);
        this.#followers.push(follower);

        return follower;
    }

    /** End the follows, stop serving the space, then close it. */
    async [Symbol.asyncDispose](): Promise<void> {
        // end the follows before the databases close
        await Promise.all(this.#followers.map((follower) => follower.close()));

        // stop serving, then close the space, under the simulation
        await this.space[Symbol.asyncDispose]();
        await this.space[Symbol.asyncDispose]();
    }
}

/** A client following presence, reading its rows each time they change. */
export class TestFollower {
    /** The client replicating presence. */
    readonly #client: ObjectReplica<{ readonly presence: typeof presence }>;
    /** The resources the client runs on, such as its local database. */
    readonly #resources: AsyncDisposableStack;
    /** The cancellation of the client's run and its watch. */
    readonly #stopping = new AbortController();
    /** The client's run, settled once stopped. */
    readonly #running: Promise<void>;
    /** The presence rows after each local commit. */
    readonly #values: AsyncGenerator<readonly Record<string, unknown>[]>;
    /** The rows read last, as JSON. */
    #last: string | undefined;
    /** Run work under the fixture's simulation. */
    readonly #settle: <Value>(work: Promise<Value>) => Promise<Value>;

    /** Run a client and watch its presence rows. */
    constructor(
        client: ObjectReplica<{ readonly presence: typeof presence }>,
        resources: AsyncDisposableStack,
        settle: <Value>(work: Promise<Value>) => Promise<Value>,
    ) {
        // keep the client, its resources and the settle, then run it and watch its presence rows
        this.#client = client;
        this.#resources = resources;
        this.#settle = settle;
        this.#running = client.$run(this.#stopping.signal);
        this.#values = client.presence.findMany().subscribe().watch(this.#stopping.signal);
    }

    /** Read the rows once they differ from the rows read last, under the simulation. */
    rows(): Promise<Record<string, unknown>[]> {
        return this.#settle(this.#changed());
    }

    /** Read the rows once they differ from the rows read last. */
    async #changed(): Promise<Record<string, unknown>[]> {
        // read values until one differs from the last read, keeping the watch open for the next read
        for (
            let next = await this.#values.next();
            next.done !== true;
            next = await this.#values.next()
        ) {
            const text = JSON.stringify(next.value);
            if (text !== this.#last) {
                this.#last = text;

                return [...next.value];
            }
        }
        throw new TypeError("the presence follow ended before its rows changed");
    }

    /** Stop the client, refusing any failure it reported, and close its database. */
    async close(): Promise<void> {
        // stop the run, then close the client and its database
        this.#stopping.abort();
        await this.#running;
        await this.#client.$close();
        await this.#resources.disposeAsync();
    }
}
