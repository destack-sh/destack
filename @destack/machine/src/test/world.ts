import { join } from "node:path";
import { ObjectListing } from "./listing.ts";
import { principal, StepUp, Role } from "@destack/access";
import { ObjectConnection, type TextDocument, ObjectCollection } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { PlacementEndpoint, space } from "@destack/account/object";
import type { DatabaseConnection } from "@destack/db/database";
import { connectBunSqlite } from "@destack/db/bun";
import { TaskGroup, type Environment } from "@destack/environment";
import { ObjectType, PackageMount, relationship, role, SpaceMount } from "@destack/object";
import { type BuildReader, BuildManifest } from "@destack/package/manifest";
import type { PackageId } from "@destack/package";
import type { Scenario, SetStep } from "@destack/scenario";
import { type Identifier, type JsonObject, type JsonValue, present, schema } from "@destack/schema";
import installationPackage from "@destack/installation/package";
import { Scope } from "@destack/sync";
import { type Simulation, SimulationStep } from "@destack/environment/simulation";
import { Driver } from "@destack/test/scenario";
import { onTestFinished } from "@destack/test";
import { testHost } from "@destack/test/host";
import { TestDatabase } from "@destack/db/test";
import { Universe } from "@destack/universe";
import { TestUniverse, UniverseWorld } from "@destack/universe/test";
import { TestTelemetry } from "@destack/telemetry/test";
import { APPROVING, type TestPerson } from "@destack/account/test";
import * as scenarios from "../scenario/home.ts";
import { NpmMirror } from "../computer/test/npm.ts";
import {
    type MachineAction,
    type MachineCall,
    type MachineStep,
    machineInteraction,
    type MachineObservation,
} from "../scenario/interaction.ts";
import { CallStep } from "@destack/object";
import * as accountObject from "@destack/account/object";
import {
    FILES_NODE,
    OWNER_EMAIL,
    REGION,
    TestComputer,
    type TestComputerOptions,
} from "../computer/test/computer.ts";
import { TestComputerImage } from "../computer/test/image.ts";
import { TestDistribution } from "../computer/test/distribution.ts";
import { TestFixture } from "../computer/test/fixture.ts";
import { Session, type SessionHost, type UserIdentity } from "@destack/account/client";
import { SpaceAddress } from "@destack/account/address";
import { ViewAddress } from "@destack/view/declare";
import objectPackage from "@destack/object/package";

/** The most simulated milliseconds a call waits for every device to see its result. */
const VISIBLE_MILLISECONDS = 30_000;

/** The name the universe's keys take in a world's images. */
const UNIVERSE_MOUNT = "universe";

/** The name the universe's database takes in a world's images. */
const UNIVERSE_DATABASE_MOUNT = "database/universe";

/** The name the world's record takes in a world's images. */
const MACHINE_MOUNT = "machine";

/** The name of the owner's home computer in observations. */
export const HOME = "home";

/** A member's name, such as `member0`, holding their joining index. */
const MEMBER = /^member(\d+)$/u;

/** The owner's name among a world's people. */
const OWNER = "owner";

/** The second factor moving a space asks of its owner: assurance two within fifteen minutes. */
const MOVE_STEP_UP = StepUp.schema.parse({ assurance: 2, maxAge: 900_000 });

/** The status a launch's token exchange answers with: See Other to the page (RFC 9110). */
const REDIRECT_STATUS = 303;

/** Milliseconds per second. */
const MILLISECONDS_PER_SECOND = 1000;

/** The module of a fixture package, exporting its handle with its object types. */
const FixturePackage = schema.looseObject({
    /** The package's handle. */
    default: schema.looseObject({
        /** The declared object types, by name. */
        objects: schema.record(schema.string(), schema.unknown()),
    }),
});

/** What a world's resources live as long as: the test, or a scenario's build. */
type Defer = (cleanup: () => Promise<void> | void) => void;

/** What every computer a world opens or restores starts with. */
export type TestWorldOptions = Pick<TestComputerOptions, "localObjects">;

/** A member's device: an object client following the installed objects in its own replica. */
interface MemberDevice {
    /** The device's host in the world, such as `member0.device1`. */
    readonly host: string;
    /** The device's replica. */
    readonly database: DatabaseConnection;
    /** The client following the installed objects. */
    readonly client: DeviceReplica;
    /** The client's follow and push loops. */
    readonly loops: TaskGroup;
}

/** The owner's home in a world: the owner's login. */
interface Served {
    /** The owner's login on the home computer's device. */
    readonly login: Identifier<"login">;
}

/** A member of the world: their login on the home computer, their person and their devices. */
interface Member {
    /** The member's login on the home computer's device. */
    readonly login: Identifier<"login">;
    /** The member's person in the universe. */
    readonly user: Identifier<"user">;
    /** The member's devices, in opening order. */
    readonly devices: MemberDevice[];
}

/** What a machine world restores from an image beside its universe. */
const record = schema.object({
    /** The computers' states, by name, the home's among them. */
    computers: schema.record(schema.string(), TestComputerImage),
    /** The computers that ran when imaged, which run again once restored. */
    running: schema.array(schema.string()),
    /** The served home's login, or null before the home is served. */
    served: schema
        .object({
            /** The owner's login on the home computer's device. */
            login: schema.identifier("login"),
        })
        .nullable(),
    /** The organization publishing the tests' packages, or null before the platform is seeded. */
    publisher: schema.identifier("account").nullable(),
    /** The installed fixtures, in installing order. */
    installed: schema.array(schema.string()),
    /** The members in joining order, with how many devices each opened. */
    members: schema.array(
        schema.object({
            login: schema.identifier("login"),
            user: schema.identifier("user"),
            devices: schema.int(),
        }),
    ),
    /** The outputs each call bound, by name, in call order. */
    bound: schema.record(schema.string(), schema.array(schema.json())),
    /** The invitation each member was sent last, by member. */
    invitations: schema.record(schema.string(), schema.string()),
    /** The spaces the world created, by name. */
    spaces: schema.record(schema.string(), schema.identifier("space")),
});
/** What a machine world restores from an image beside its universe. */
export const MachineWorldRecord = Object.assign(record, {
    /** Read the record of the image the world started from, absent in a fresh world. */
    read(simulation: Simulation): MachineWorldRecord | undefined {
        const restored = simulation.restored(MACHINE_MOUNT);

        return restored === undefined ? undefined : record.parse(restored);
    },

    /** Mount a driver's record in the world's images, written at each image. */
    mount(simulation: Simulation, write: (directory: string) => Promise<MachineWorldRecord>): void {
        simulation.mount(MACHINE_MOUNT, write);
    },
});
/** What a machine world restores from an image beside its universe. */
export type MachineWorldRecord = schema.Infer<typeof record>;

/** A test universe on a simulated network with its computers and people, changed by steps. */
export class TestWorld implements Driver<MachineStep, MachineObservation> {
    /** The interaction the world speaks. */
    static readonly interaction = machineInteraction;
    /** The settings of the worlds: SQLite in WAL with synchronous NORMAL, as in production. */
    static readonly configuration = { durability: "normal" };
    /** Reach a scenario's start by restoring its `from`'s world image. */
    static readonly from = "image";
    /** Leave examples to a rendering driver. */
    static readonly isRendering = false;
    /** Play one scenario at a time. */
    static readonly isConcurrent = false;
    /** Bridge host processes into its worlds, as sandboxed runners reach the network. */
    static readonly isBridged = true;
    /** The observations it saves to files, by file name: on request, and all as a step fails. */
    static readonly files = {
        "world.json": { world: { format: "json" } },
        "world.txt": { world: { format: "text" } },
    };

    /** The simulation whose clock and network every node runs on. */
    readonly simulation: Simulation;
    /** The universe, answering at its origin on the simulated network. */
    readonly universe: TestUniverse;
    /** What the computers ship. */
    readonly distribution: TestDistribution;
    /** The owner, signed up at the universe. */
    readonly owner: TestPerson;
    /** The exceptions the world's nodes captured, which a test takes or fails on. */
    readonly telemetry: TestTelemetry;
    /** The options every computer the world opens or restores starts with. */
    readonly #options: TestWorldOptions;
    /** The owner's login, once the home is served. */
    #served: Served | undefined;
    /** The organization publishing the tests' packages, once the platform is seeded. */
    #publisher: Identifier<"account"> | undefined;
    /** The computers started so far, by name, the home's among them. */
    readonly computers = new Map<string, TestComputer>();
    /** The images of the computers not started yet, by name. */
    readonly #images = new Map<string, TestComputerImage>();
    /** The members, in joining order. */
    readonly members: Member[] = [];
    /** The installed fixtures, in installing order. */
    readonly #installed: string[] = [];
    /** The installed package's object types by name, with the stack's roles and relationships. */
    readonly #objects = new Map<string, { type: ObjectType; packageId: PackageId }>([
        [role.name, { type: role, packageId: installationPackage.id }],
        [relationship.name, { type: relationship, packageId: installationPackage.id }],
    ]);
    /** The identifiers each call bound, by name, in call order. */
    readonly #bound = new Map<string, JsonValue[]>();
    /** The remote calling each object type's package, by type and person. */
    readonly #callers = new Map<string, ObjectConnection>();
    /** The texts the devices follow, by device, object and field. */
    readonly #texts = new Map<string, TextDocument>();
    /** The characters typed into each text so far, by object and field. */
    readonly #typed = new Map<string, number>();
    /** The invitation each member was sent last, by member. */
    readonly #invitations = new Map<string, string>();
    /** The spaces the world created, by name. */
    readonly #spaces = new Map<string, Identifier<"space">>();
    /** The failures the devices' loops reported. */
    readonly #failures: unknown[] = [];
    /** The cleanups of the world's universe and computers, run once the world closes. */
    readonly #stack: AsyncDisposableStack;

    /** Take a started universe. */
    constructor(
        universe: {
            readonly simulation: Simulation;
            readonly universe: TestUniverse;
            readonly distribution: TestDistribution;
            readonly owner: TestPerson;
            readonly telemetry: TestTelemetry;
        },
        options: TestWorldOptions,
        stack: AsyncDisposableStack,
    ) {
        // take the universe's parts, the options and the world's cleanups
        this.simulation = universe.simulation;
        this.universe = universe.universe;
        this.distribution = universe.distribution;
        this.owner = universe.owner;
        this.telemetry = universe.telemetry;
        this.#options = options;
        this.#stack = stack;
    }

    /** The owner's login on the home computer's device. */
    get login(): Identifier<"login"> {
        return present(this.#served, "the served home").login;
    }

    /** The organization publishing the tests' packages. */
    get publisher(): Identifier<"account"> {
        return present(this.#publisher, "the publisher, which seeding the platform organizes");
    }

    /** Open the world a scenario ends in, built once per run, closed with the test. */
    static async open(
        scenario: Scenario = scenarios.universe,
        options: TestWorldOptions = {},
        defer: Defer = onTestFinished,
    ): Promise<TestWorld> {
        // restore the scenario's world, starting no computer until touched
        const simulation = await Driver.world(scenario, TestWorld);
        const world = await TestWorld.#start(simulation, options);
        defer(() => world[Symbol.asyncDispose]());

        return world;
    }

    /** Start a scenario's world on its simulation, as a scenario's driver. */
    static async start(_scenario: Scenario, simulation: Simulation): Promise<TestWorld> {
        return await TestWorld.#start(simulation, {});
    }

    /** Start the universe on a simulation and take what the image recorded. */
    static async #start(simulation: Simulation, options: TestWorldOptions): Promise<TestWorld> {
        const stack = new AsyncDisposableStack();
        try {
            // open the universe's database and the distribution in parallel
            const defer = (cleanup: () => Promise<void> | void) => {
                stack.defer(cleanup);
            };
            const files = simulation.environment(FILES_NODE);
            const [storage, distribution] = await Promise.all([
                TestDatabase.open(Universe.database, {
                    scope: Scope.universe.id,
                    simulation,
                    mount: UNIVERSE_DATABASE_MOUNT,
                    environment: files,
                }).then((opened) => {
                    defer(() => opened.close());

                    return opened;
                }),
                TestDistribution.open(files).then((opened) => {
                    defer(() => opened[Symbol.asyncDispose]());

                    return opened;
                }),
            ]);

            // refuse untaken exceptions
            const telemetry = TestTelemetry.of(simulation.telemetry);
            defer(() => telemetry[Symbol.dispose]());

            // answer as the public npm registry from the host's Bun cache, which host processes install from
            const host = testHost();
            const mirror = new NpmMirror(NpmMirror.cache(host.process.variables), host).serve(
                simulation,
            );
            defer(() => mirror[Symbol.dispose]());

            // start the universe over the database, with the image's keys when restored
            const restored = simulation.restored(UNIVERSE_MOUNT);
            const keys = restored === undefined ? undefined : UniverseWorld.parse(restored);
            const universe = await TestUniverse.open({
                simulation,
                distribution: distribution.distribution,
                layer: distribution.layer,
                installations: distribution.installations,
                storage,
                ...(keys === undefined ? {} : { world: keys }),
            });
            defer(() => universe[Symbol.asyncDispose]());
            simulation.mount(UNIVERSE_MOUNT, async () => await universe.world());

            // sign the owner up, or take the one the image signed in
            const owner =
                keys === undefined
                    ? await universe.signIn(OWNER_EMAIL)
                    : universe.person(OWNER_EMAIL);
            const world = new TestWorld(
                { simulation, universe, distribution, owner, telemetry },
                options,
                stack,
            );

            // take what the image recorded, and write the record into the world's images
            const recorded = MachineWorldRecord.read(simulation);
            if (recorded !== undefined) {
                await world.#restore(recorded);
            }
            MachineWorldRecord.mount(simulation, (directory) => world.#image(directory));

            return world;
        } catch (error) {
            await stack.disposeAsync();
            throw error;
        }
    }

    /** Take what an image recorded, starting the computers that ran and leaving the others. */
    async #restore(restored: MachineWorldRecord): Promise<void> {
        // keep the computers' images, the served home, and the fixtures, bindings, invitations and spaces
        for (const [name, image] of Object.entries(restored.computers)) {
            this.#images.set(name, image);
        }
        this.#served = restored.served ?? undefined;
        this.#publisher = restored.publisher ?? undefined;
        const files = this.simulation.environment(FILES_NODE);
        const builds = await Promise.all(
            restored.installed.map(
                async (fixture) =>
                    [
                        fixture,
                        await TestDistribution.fixture(fixture, files, (cleanup) => {
                            this.#stack.defer(cleanup);
                        }),
                    ] as const,
            ),
        );
        for (const [fixture, build] of builds) {
            await this.#record(fixture, build);
        }
        for (const [name, outputs] of Object.entries(restored.bound)) {
            this.#bound.set(name, outputs);
        }
        for (const [member, invitation] of Object.entries(restored.invitations)) {
            this.#invitations.set(member, invitation);
        }
        for (const [name, spaceId] of Object.entries(restored.spaces)) {
            this.#spaces.set(name, spaceId);
        }

        // start the home computer first, then the personal computers in parallel, and settle their start
        if (restored.running.includes(HOME)) {
            await this.computer(HOME);
        }
        await Promise.all(
            restored.running.filter((name) => name !== HOME).map((name) => this.computer(name)),
        );
        await this.simulation.run(this.simulation.clock.now());

        // reopen each member's devices in parallel, preserving member and device order
        const reopened = restored.members.map(({ login, user, devices }) => {
            // register each member in order before opening their devices
            const member: Member = { login, user, devices: [] };
            const name = `member${this.members.length}`;
            this.members.push(member);

            return { member, name, devices };
        });
        await Promise.all(
            reopened.map(async ({ member, name, devices }) => {
                // open each of the member's devices in parallel
                const opened = await Promise.all(
                    Array.from({ length: devices }, (_, device) =>
                        this.#open(member, `${name}.device${device}`),
                    ),
                );
                member.devices.push(...opened);
            }),
        );
    }

    /** Read a computer of the world by name, starting it from its image on the first touch. */
    async computer(name: string): Promise<TestComputer> {
        // take a started one
        const started = this.computers.get(name);
        if (started !== undefined) {
            return started;
        }

        // start the home from its image until it serves the owner's home, a personal one through its relay
        const image = present(this.#images.get(name), `the computer '${name}'`);
        const defer = (cleanup: () => Promise<void> | void) => {
            this.#stack.defer(cleanup);
        };
        let computer: TestComputer;
        if (name === HOME) {
            computer = await TestComputer.restore(
                this,
                image,
                { ...this.#options, node: HOME, region: REGION },
                defer,
            );
            await computer.ready(this.owner.home);
        } else {
            const relay = { kind: "url", url: (await this.computer(HOME)).relay().url } as const;
            computer = await TestComputer.restore(
                this,
                image,
                { ...this.#options, node: name, relay },
                defer,
            );
        }
        this.#images.delete(name);
        this.computers.set(name, computer);

        return computer;
    }

    /** Seed the platform on the home computer, once: the publisher, then the forge. */
    async seed(): Promise<void> {
        // refuse a second seed
        if (this.#publisher !== undefined) {
            throw new TypeError("the platform is invalid: it is seeded already");
        }
        this.#publisher = await (await this.computer(HOME)).seed(this);
    }

    /** Open a computer: the owner's home in the cloud, else a personal one through the relay. */
    async open(name: string): Promise<TestComputer> {
        // serve the owner's home
        if (name === HOME) {
            await this.#serve();
        }
        // start a personal computer through the relay with the owner signed in
        else {
            const relay = (await this.computer(HOME)).relay();
            const computer = await TestComputer.open(
                {
                    ...this.#options,
                    world: this,
                    node: name,
                    relay: { kind: "url", url: relay.url },
                },
                (cleanup) => {
                    this.#stack.defer(cleanup);
                },
            );
            const signedIn = await computer.signIn(OWNER_EMAIL);
            await computer.enroll(signedIn, this.owner.account);
            this.computers.set(name, computer);
        }

        return await this.computer(name);
    }

    /** Serve the owner's home on the region's cloud computer, once. */
    async #serve(): Promise<void> {
        // build the home in the world, closed with the world
        if (this.#served !== undefined) {
            throw new TypeError("the home is invalid: it is served already");
        }
        const { home, login } = await TestComputer.home(
            this,
            { ...this.#options, node: HOME },
            (cleanup) => {
                this.#stack.defer(cleanup);
            },
        );

        // record it as the world's home computer
        this.#served = { login: login.id };
        this.computers.set(HOME, home);
    }

    /** Write the world's image to a directory. */
    async #image(directory: string): Promise<MachineWorldRecord> {
        // TODO #Incomplete: image texts
        if (this.#texts.size > 0) {
            throw new TypeError("world image is invalid: it has texts");
        }

        // stop the computers as their processes stop, releasing their locks and writing their positions
        await Promise.all([...this.computers.values()].map((computer) => computer.close()));

        // record the computers' states, the unstarted ones as their images, the members and what the steps bound
        const started = await Promise.all(
            [...this.computers].map(
                async ([name, computer]) =>
                    [name, await computer.image(join(directory, name))] as const,
            ),
        );
        const { files, scheduler } = this.simulation.environment(FILES_NODE);
        const unstarted = await Promise.all(
            [...this.#images].map(async ([name, image]) => {
                const state = join(directory, name, "state");
                await scheduler.waitUntil(
                    files
                        .mkdir(join(directory, name), { recursive: true })
                        .then(() => files.copy(image.directory, state)),
                );

                return [name, { ...image, directory: state }] as const;
            }),
        );
        const computers = [...started, ...unstarted];

        return {
            computers: Object.fromEntries(computers),
            running: started.map(([name]) => name),
            served: this.#served ?? null,
            publisher: this.#publisher ?? null,
            installed: [...this.#installed],
            members: this.members.map(({ login, user, devices }) => ({
                login,
                user,
                devices: devices.length,
            })),
            bound: Object.fromEntries(this.#bound),
            invitations: Object.fromEntries(this.#invitations),
            spaces: Object.fromEntries(this.#spaces),
        };
    }

    /** Close the followed texts, the computers that joined, the home's last, then the universe. */
    async [Symbol.asyncDispose](): Promise<void> {
        for (const text of this.#texts.values()) {
            await text.close();
        }
        for (const computer of [...this.computers.values()].toReversed()) {
            await computer[Symbol.asyncDispose]();
        }
        await this.#stack.disposeAsync();
    }

    /** Take one step, moving the world's time only while it runs. */
    async act(step: SetStep | MachineStep): Promise<void> {
        // read the world's simulation
        const { simulation } = this;

        // take one of the simulation's own steps
        if (SimulationStep.is(step)) {
            await simulation.take(step);
        }
        // call an object's method until every device reflects the home
        else if ("call" in step) {
            await this.#call(step);
        }
        // open a computer of the world
        else if ("open" in step) {
            await this.open(step.open);
        }
        // sign a person in, signing them up the first time
        else if ("signIn" in step) {
            await (await this.computer(HOME)).signIn(step.signIn);
        }
        // seed the platform on the home computer
        else if ("seed" in step) {
            await this.seed();
        }
        // publish a fixture package as the platform's operator
        else if ("publish" in step) {
            await (await this.computer(HOME)).publish(TestDistribution.imageOf(step.publish));
        }
        // install a published fixture package in the owner's home
        else if ("install" in step) {
            await this.#install(step.install, step.name ?? step.install);
        }
        // update an installation to a published release
        else if ("update" in step) {
            const build = await TestDistribution.fixture(
                step.to,
                this.simulation.environment(FILES_NODE),
                (cleanup) => {
                    this.#stack.defer(cleanup);
                },
            );
            await (
                await this.computer(HOME)
            ).update(this.login, this.owner.home, step.update, build);
        }
        // move a created space to a computer until it serves the space
        else if ("move" in step) {
            await this.#move(step.move, step.computer);
        }
        // launch a page
        else if ("launch" in step) {
            await this.#launch(step.launch, step.path);
        }
        // restart the home's computer until it serves the home again
        else if ("restart" in step) {
            await this.#restart();
        }
        // invite a member to own a created space, as the owner
        else if ("invite" in step) {
            await this.#invite(step.invite, step.space);
        }
        // accept a member's latest invitation as them
        else if ("accept" in step) {
            await this.#accept(step.accept);
        }
        // sign members in, each following the installed objects on their devices
        else if ("join" in step) {
            await this.#join(step.join.devices);
        }
        // connect more devices of a joined member
        else if ("connect" in step) {
            await this.#connect(step.connect, step.devices);
        }
        // create a space in the owner's account until the machine serves it
        else if ("create" in step) {
            const { account } = this.owner;
            this.#spaces.set(
                step.create,
                await (await this.computer(HOME)).space(this.login, account, step.create),
            );
        }
        // send unstored events and wait until every reader's device has them
        else if ("broadcast" in step) {
            await this.#broadcast(step);
        }
        // type text into a text field, members at once, and wait until every device shows it
        else if ("type" in step) {
            await this.#type(step);
        }
        // refuse the set step, as a world has no properties
        else {
            throw new TypeError("a world takes no properties");
        }

        // end the step once the work it started settles at the current time, failing on a device's failure
        await simulation.run(this.simulation.clock.now());
        if (this.#failures.length > 0) {
            throw new AggregateError(this.#failures.splice(0), "a member's device failed");
        }
    }

    /** Read one observation: the replicas a computer's machine and device databases follow. */
    async observe(observation: MachineObservation): Promise<JsonValue> {
        // list the world, or count a type's rows
        if ("world" in observation) {
            return await this.#world(observation.world.format);
        }

        // read the type's rows in the owner's home, or in a member device's replica
        const { type } = present(
            this.#objects.get(observation.count),
            `an object type ${observation.count}`,
        );
        const database =
            observation.on === undefined
                ? (await (await this.computer(HOME)).machine.space(this.owner.home)).database
                : present(
                      this.members
                          .flatMap((member) => member.devices)
                          .find((device) => device.host === observation.on),
                      `a member device ${observation.on}`,
                  ).database;

        return (await database.select().from(type.table)).length;
    }

    /** List every object of each computer's started spaces, whole as JSON or summed up as text. */
    async #world(format: "json" | "text"): Promise<string> {
        // list each started space's objects on each computer
        const computers = await Promise.all(
            [...this.computers].map(async ([name, computer]) => {
                const spaces = await Promise.all(
                    (await computer.machine.spaces()).map(async (started) => {
                        // list the types the space holds objects of, and read its name from its row
                        const store = await started.store();
                        const listings = (await ObjectListing.list(store)).filter(
                            (listing) => listing.rows.length > 0,
                        );
                        const [row] =
                            listings.find((listing) => listing.type.same(accountObject.space))
                                ?.rows ?? [];
                        const spaceName = row?.["name"];

                        return {
                            id: started.id,
                            name: typeof spaceName === "string" ? spaceName : null,
                            listings,
                        };
                    }),
                );

                return { name, spaces };
            }),
        );

        // write every row whole, by computer, space and type
        if (format === "json") {
            const world = computers.map(({ name, spaces }) => ({
                computer: name,
                spaces: spaces.map(({ id, name: spaceName, listings }) => ({
                    id,
                    name: spaceName,
                    objects: Object.fromEntries(
                        listings.map((listing) => [listing.type.name, listing.json()]),
                    ),
                })),
            }));

            return JSON.stringify(world, null, 2);
        }
        // write each type's summary table under its computer and space
        else {
            return computers
                .flatMap(({ name, spaces }) =>
                    spaces.map(({ id, name: spaceName, listings }) =>
                        [
                            `== ${name} / ${spaceName ?? "-"} (${id})`,
                            ...listings.map((listing) => listing.text()),
                        ].join("\n\n"),
                    ),
                )
                .join("\n\n");
        }
    }

    /** Read the fingerprint of everything the world did so far. */
    fingerprint(): number {
        return this.simulation.fingerprint;
    }

    /** Install a fixture's release under a name in the owner's home, recording its object types. */
    async #install(fixture: string, name: string): Promise<void> {
        // open the build outside the world's time
        const build = await TestDistribution.fixture(
            fixture,
            this.simulation.environment(FILES_NODE),
            (cleanup) => {
                this.#stack.defer(cleanup);
            },
        );

        // publish a release the machine does not ship, then install it as the owner
        const { id } = BuildManifest.package(build.manifest);
        if (!(await this.computer(HOME)).machine.distribution.releases.has(id)) {
            await (await this.computer(HOME)).publish(TestDistribution.imageOf(fixture));
        }
        await (await this.computer(HOME)).install(this.login, this.owner.home, build, name);
        await this.#record(fixture, build);
    }

    /** Record an installed fixture and its build's object types by name. */
    async #record(fixture: string, build: BuildReader): Promise<void> {
        // record the fixture, then its object types by name
        this.#installed.push(fixture);
        const packageId = BuildManifest.package(build.manifest).id;
        const module: unknown = await this.simulation.scheduler.run(
            () => import(`${new TestFixture(fixture).directory}src/package.ts`),
        );
        const handle = FixturePackage.parse(module).default;
        for (const type of Object.values(handle.objects)) {
            if (ObjectType.is(type)) {
                this.#objects.set(type.name, { type, packageId });
            }
        }
    }

    /** Sign the next member in, on devices following the installed objects. */
    async #join(devices: number): Promise<void> {
        // sign the next member in
        const name = `member${this.members.length}`;
        const signedIn = await (await this.computer(HOME)).signIn(`${name}@scenario.test`);
        const member: Member = { login: signedIn.id, user: signedIn.subject.id, devices: [] };
        this.members.push(member);

        // open their devices
        for (let device = 0; device < devices; device += 1) {
            member.devices.push(await this.#open(member, `${name}.device${device}`));
        }
    }

    /** Connect more devices of a joined member. */
    async #connect(member: string, devices: number): Promise<void> {
        // open each device after the member's last
        const joined = this.#member(member);
        for (let device = 0; device < devices; device += 1) {
            joined.devices.push(
                await this.#open(joined, `${member}.device${joined.devices.length}`),
            );
        }
    }

    /** Open a member's device: a client following every installed object in its own replica. */
    async #open(member: Member, node: string): Promise<MemberDevice> {
        // follow the installed objects at their package in the owner's home, as the member from the device's own host
        const environment = this.simulation.environment(node);
        const installed = [...this.#objects.values()].filter(
            ({ packageId }) => packageId !== installationPackage.id,
        );
        const packages = [...new Set(installed.map(({ packageId }) => packageId))];
        const [packageId] = packages;
        if (packageId === undefined || packages.length > 1) {
            throw new TypeError(
                `devices follow one installed package's objects, not ${packages.length}`,
            );
        }
        const { session, place } = await this.#session(member.login, environment);
        const remote = session.connection({ id: packageId }, this.owner.home, place);
        const objects = Object.fromEntries(installed.map(({ type }) => [type.name, type]));
        const database = await connectBunSqlite(":memory:", DeviceReplica.tables(objects), {
            environment,
            images: this.distribution.templates,
        });
        await DeviceReplica.migrate(database, this.owner.home, objects);
        const client = await DeviceReplica.open({
            environment,
            database,
            objects,
            scope: this.owner.home,
            caller: principal.user.reference(Scope.universe.id, member.user),
            remote,
        });

        // follow every object type and run the client's loops until the world ends
        const queries = new Map(
            Object.values(objects).map((type) => {
                return [type.name, client.$collection(type).findMany({}).subscribe()] as const;
            }),
        );
        const loops = new TaskGroup();
        loops.run((signal) => client.$follow(signal));
        loops.run((signal) => client.$push(signal));

        // end once the replica has every followed query
        await Promise.all([...queries.values()].map((live) => live.ready));

        return { host: node, database, client, loops };
    }

    /** Call a method as a person, a burst at a rate, binding its result, until settled. */
    async #call(step: MachineCall): Promise<void> {
        // resolve the input, then start each call on time without waiting for the one before
        const { type: object, method } = CallStep.target(step.call);
        const call = await this.#calling(object, method, step.as);
        const input = CallStep.input(step.input, this.#bound, (person) => this.#principal(person));
        const calls: Promise<unknown>[] = [];
        for (let index = 0; index < (step.repeat ?? 1); index += 1) {
            if (index > 0 && step.rate !== undefined) {
                await this.simulation.sleep(MILLISECONDS_PER_SECOND / step.rate);
            }
            calls.push(call(input));
        }

        // bind the output the last call returns, and settle every device
        const outputs = await Promise.all(calls);
        if (step.bind !== undefined) {
            const { type } = present(this.#objects.get(object), `an object type ${object}`);
            const output = CallStep.output(type, present(outputs.at(-1), "a call's output"));
            this.#bound.set(step.bind, [...(this.#bound.get(step.bind) ?? []), output]);
        }
        await this.#settle();
    }

    /** Call a method as a person, an ephemeral type's from their first device. */
    async #calling(
        object: string,
        method: string,
        person: string,
    ): Promise<(input: JsonObject) => Promise<unknown>> {
        // write an ephemeral type's rows as the person's device's client, which streams as their writer
        const { type } = present(this.#objects.get(object), `an object type ${object}`);
        if (type.storage === "ephemeral") {
            const writer = present(this.#member(person).devices[0], `${person}'s first device`);

            return (input) => writer.client.$call(type, method, input).predicted;
        }

        // call other types through the package's client
        const remote = await this.#caller(object, person);

        return (input) => remote.run(type, method, input);
    }

    /** Wait until every member device's replica reflects the owner's home up to its last commit. */
    async #settle(): Promise<void> {
        // read the home's position, then wait at every device for it
        const { simulation, owner } = this;
        const { database } = await (await this.computer(HOME)).machine.space(owner.home);
        const position = await database.log.position();
        const deadline = this.simulation.clock.timeout(VISIBLE_MILLISECONDS);
        const devices = this.members.flatMap((member) => member.devices);
        const reached = Promise.all(
            devices.map(({ client }) => client.$replica.wait(client.$database, position, deadline)),
        );
        await simulation.wait(reached).catch((error: unknown) => {
            throw new TypeError("a member's device did not reflect the home", {
                cause: [error, this.telemetry.describe(), ...this.#failures],
            });
        });
    }

    /** Send unstored events on an object from a member's device until its holders have them. */
    async #broadcast(step: Extract<MachineAction, { readonly broadcast: string }>): Promise<void> {
        // listen on every device holding the object before the first event
        const { type } = present(
            this.#objects.get(step.broadcast),
            `an object type ${step.broadcast}`,
        );
        const id = this.#resolve(step.on);
        const deadline = this.simulation.clock.timeout(VISIBLE_MILLISECONDS);
        const received = (await this.#holders(type, id)).map(async ({ client }) => {
            // take each event until all arrived, failing once the stream ends first
            const events = client.$broadcasts(type, id, deadline)[Symbol.asyncIterator]();
            for (let count = 0; count < step.repeat; count += 1) {
                if ((await events.next()).done === true) {
                    return false;
                }
            }
            await events.return?.(undefined);

            return true;
        });

        // send the events on time from the member's first device
        const sender = present(this.#member(step.as).devices[0], `${step.as}'s first device`);
        for (let index = 0; index < step.repeat; index += 1) {
            if (index > 0) {
                await this.simulation.sleep(MILLISECONDS_PER_SECOND / step.rate);
            }
            await sender.client.$broadcast(type, id, step.event);
        }

        // require every holder to have every event
        if ((await Promise.all(received)).includes(false)) {
            throw new TypeError(`${step.broadcast} '${id}' events did not reach every device`, {
                cause: [this.telemetry.describe(), ...this.#failures],
            });
        }
    }

    /** Type into an object's text field, members at once, until every holder's device shows it. */
    async #type(step: Extract<MachineAction, { readonly type: string }>): Promise<void> {
        // type each member's characters at the field's end from their first device, members at once
        const { type } = present(this.#objects.get(step.type), `an object type ${step.type}`);
        const id = this.#resolve(step.on);
        const typing = this.members.slice(0, step.members);
        if (typing.length < step.members) {
            throw new TypeError(`'${step.members}' members type, but ${typing.length} joined`);
        }
        await Promise.all(
            typing.map(async (member) => {
                // follow the text on the member's first device
                const device = present(member.devices[0], "a member's device");
                const text = this.#text(device, step.type, id, step.field);
                await text.ready;

                // type key by key, then wait for the edits to land
                const typed = step.text.split("").map((character) =>
                    text.edit((transaction) =>
                        transaction.change({
                            from: transaction.rope.length,
                            to: transaction.rope.length,
                            insert: character,
                        }),
                    ),
                );
                await Promise.all(typed);
            }),
        );

        // wait until every holder's text has every character typed so far
        const key = `${step.type} ${id} ${step.field}`;
        const typed = (this.#typed.get(key) ?? 0) + step.members * step.text.length;
        this.#typed.set(key, typed);
        const deadline = this.simulation.clock.timeout(VISIBLE_MILLISECONDS);
        const shown = await Promise.all(
            (await this.#holders(type, id)).map(async (device) => {
                const text = this.#text(device, step.type, id, step.field);
                try {
                    for await (const rope of text.watch(deadline)) {
                        if (rope.length >= typed) {
                            return true;
                        }
                    }
                } catch (error) {
                    // miss the text at the deadline
                    if (error !== deadline.reason) {
                        throw error;
                    }
                }

                return false;
            }),
        );
        if (shown.includes(false)) {
            throw new TypeError(
                `field '${step.field}' of ${step.type} '${id}' did not reach every device`,
                {
                    cause: [this.telemetry.describe(), ...this.#failures],
                },
            );
        }
    }

    /** List the member devices whose replicas hold an object. */
    async #holders(type: ObjectType, id: string): Promise<MemberDevice[]> {
        const devices = this.members.flatMap((member) => member.devices);
        const held = await Promise.all(
            devices.map(async (device) =>
                (await device.database.select().from(type.table)).some((row) => row["id"] === id),
            ),
        );

        return devices.filter((_device, index) => held[index] === true);
    }

    /** Resolve a reference to a bound object to its identifier. */
    #resolve(reference: string): string {
        const { id } = CallStep.input({ id: reference }, this.#bound, (person) =>
            this.#principal(person),
        );

        return schema.string().parse(id);
    }

    /** Read a member by name, such as `member0`. */
    #member(person: string): Member {
        // refuse anyone but a member, such as the owner, who has no member devices
        const index = MEMBER.exec(person)?.[1];
        if (index === undefined) {
            throw new TypeError(`'${person}' is no member: only members have devices`);
        }

        return present(this.members[Number(index)], `a member ${person}`);
    }

    /** Read a person's login on the home computer: the owner's, or a member's. */
    #login(person: string): Identifier<"login"> {
        return person === OWNER ? this.login : this.#member(person).login;
    }

    /** Read a person's principal: the owner's, or a member's. */
    #principal(person: string): JsonValue {
        const subjectId = person === OWNER ? this.owner.id : this.#member(person).user;

        return principal.user.reference(Scope.universe.id, subjectId);
    }

    /** Read the remote calling a type's package as a person, one per type and person. */
    async #caller(object: string, person: string): Promise<ObjectConnection> {
        // reuse the remote
        const key = `${object} ${person}`;
        const known = this.#callers.get(key);
        if (known !== undefined) {
            return known;
        }

        // sign in as the person, at the object's package in the owner's home
        const { device } = await this.computer(HOME);
        const { packageId } = present(this.#objects.get(object), `an object type ${object}`);
        const session = await device.session(this.#login(person));
        const remote = session.connection({ id: packageId }, this.owner.home, async () =>
            device.host({ space: this.owner.home }),
        );
        this.#callers.set(key, remote);

        return remote;
    }

    /** Launch and load a page of the owner's home. */
    async #launch(installation: string, path: string): Promise<void> {
        // launch the page
        const { computer, device } = await this.computer(HOME);
        const session = await device.session(this.login);
        const home = SpaceAddress.parse(`@${this.owner.handle}`);
        const address = ViewAddress.of({ space: home, installation, path });
        const located = await session.resolve(address, undefined, (each) => device.locate(each));
        const launched = await device.launch(session, located, [], APPROVING);
        const exchanged = await computer.fetch(new Request(launched.url));
        const location = exchanged.headers.get("location");
        const cookie = exchanged.headers.get("set-cookie")?.split(";")[0];
        if (exchanged.status !== REDIRECT_STATUS || location === null || cookie === undefined) {
            throw new TypeError(`launching '${installation}${path}' answered ${exchanged.status}`);
        }

        // load the document with the session, as the browser does
        const headers = { cookie, "sec-fetch-site": "same-origin" };
        const page = await computer.fetch(
            new Request(new URL(location, launched.url).href, { headers }),
        );
        const body = await page.text();
        if (!page.ok) {
            throw new TypeError(`'${installation}${path}' answered ${page.status}: '${body}'`);
        }
    }

    /** Move a created space to a computer as its stepped-up owner, until the computer serves it. */
    async #move(name: string, computerName: string): Promise<void> {
        // step the owner up, and call the space's stack package with a token proving it
        const spaceId = present(this.#spaces.get(name), `a created space ${name}`);
        const target = present(this.computers.get(computerName), `a computer ${computerName}`);
        const { device, endpoint } = await this.computer(HOME);
        const elevated = await (await this.computer(HOME)).elevate(MOVE_STEP_UP);
        const { credential: user } = await device.session(elevated.id);
        const token = await user.token(
            installationPackage.id,
            { partition: spaceId },
            MOVE_STEP_UP,
        );
        const stack = ObjectCollection.http(
            installationPackage,
            {
                url: `${SpaceMount.url(endpoint, spaceId)}${PackageMount.path(installationPackage.id)}`,
                headers: { authorization: `Bearer ${token}` },
            },
            device.environment,
        );

        // move it, until the target computer serves it
        await stack.transfer.create({
            spaceId,
            target: principal.machine.reference(Scope.universe.id, target.machine.id),
        });
        await target.ready(spaceId);
    }

    /** Restart the home's computer, keeping its state, until it serves the owner's home again. */
    async #restart(): Promise<void> {
        // replace the computer, and drop the clients calling the stopped one
        this.computers.set(HOME, await (await this.computer(HOME)).restart());
        this.#callers.clear();

        // wait until it serves the home
        await (await this.computer(HOME)).ready(this.owner.home);
    }

    /** Invite a member to own a created space, as the owner, recording the invitation. */
    async #invite(member: string, name: string): Promise<void> {
        // invite the member's person to the space with the owner role
        const invited = this.#member(member).user;
        const spaceId = present(this.#spaces.get(name), `a created space ${name}`);
        const session = await (await this.computer(HOME)).device.session(this.login);
        const invitation = await session.client(objectPackage).invitation.create({
            object: space.reference(this.owner.account, spaceId),
            role: Role.OWNER,
            subject: principal.user.reference(Scope.universe.id, invited),
        });
        this.#invitations.set(member, invitation.id);
    }

    /** Accept a member's latest invitation as them. */
    async #accept(member: string): Promise<void> {
        // accept as the member through their session
        const session = await (
            await this.computer(HOME)
        ).device.session(this.#member(member).login);
        await session.client(objectPackage).invitation.accept({
            scope: this.owner.account,
            id: present(this.#invitations.get(member), `member ${member}'s invitation`),
        });
    }

    /** Call as a person from a device's own host, reaching the home at its public origin. */
    async #session(
        loginId: Identifier<"login">,
        environment: Environment,
    ): Promise<{
        readonly session: Session<UserIdentity>;
        readonly place: (scope: string) => Promise<SessionHost>;
    }> {
        // place spaces through the home's directory as it runs now, at its public origin
        const proven = await (await this.computer(HOME)).device.signedIn(loginId);
        const place = async (scope: string): Promise<SessionHost> => {
            const located = await (
                await this.computer(HOME)
            ).device.locate(schema.identifier("space").parse(scope));
            const { url } = await (
                await this.computer(HOME)
            ).machine.directory.locate(located.placement.space, this.simulation.clock.now());

            return PlacementEndpoint.host({ ...located, url });
        };

        // prove the person's sign-in to the home's machine, over the device's own network
        const home = new URL((await this.computer(HOME)).machine.origin).origin;
        const send = async (request: Request) => {
            const headers = new Headers(request.headers);
            if (new URL(request.url).origin === home) {
                headers.set("authorization", `Bearer ${await proven.prove()}`);
            }

            return environment.network.fetch(new Request(request, { headers }));
        };
        const { session } = proven;

        return {
            session: new Session(session.credential, {
                universe: session.universe,
                send,
                bookmark: session.bookmark,
                environment,
            }),
            place,
        };
    }

    /** Follow a text field on a device once. */
    #text(device: MemberDevice, object: string, id: string, field: string): TextDocument {
        // open the device's text once, keyed by its replica
        const index = this.members.flatMap((member) => member.devices).indexOf(device);
        const key = `${index} ${object} ${id} ${field}`;
        const known = this.#texts.get(key);
        if (known !== undefined) {
            return known;
        }
        const { type } = present(this.#objects.get(object), `an object type ${object}`);
        const opened = device.client.$text(type, id, field);
        this.#texts.set(key, opened);

        return opened;
    }
}
