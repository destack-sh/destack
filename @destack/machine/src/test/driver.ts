import { join } from "node:path";
import { ObjectListing } from "./listing.ts";
import { principal, StepUp, Role } from "@destack/access";
import { ObjectConnection, type TextDocument, ObjectCollection } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { PlacementEndpoint, space } from "@destack/account/object";
import type { DatabaseConnection } from "@destack/db/database";
import { connectBunSqlite } from "@destack/db/bun";
import { TaskGroup, type Clock, type Environment } from "@destack/environment";
import { ObjectType, PackageMount, role, SpaceMount } from "@destack/object";
import { type BuildReader, BuildManifest } from "@destack/package/manifest";
import type { PackageId } from "@destack/package";
import type { Scenario, SetStep } from "@destack/scenario";
import { type Identifier, type JsonObject, type JsonValue, present, schema } from "@destack/schema";
import installationPackage from "@destack/installation/package";
import { Scope } from "@destack/sync";
import {
    type SimulatedTelemetry,
    type Simulation,
    SimulationStep,
} from "@destack/environment/simulation";
import type { Driver } from "@destack/test/scenario";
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
    type TestWorld,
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

/** The name the driver's record takes in a world's images. */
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

/** The owner's home in a world: its managed computer, the owner's login and the publisher. */
interface Served {
    /** The managed computer serving the home. */
    readonly home: TestComputer;
    /** The owner's login on the home computer's device. */
    readonly login: Identifier<"login">;
    /** The organization publishing the tests' packages. */
    readonly publisher: Identifier<"account">;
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
    /** The served home's login and publisher, none before the home is served. */
    served: schema
        .object({
            /** The owner's login on the home computer's device. */
            login: schema.identifier("login"),
            /** The organization publishing the tests' packages. */
            publisher: schema.identifier("account"),
        })
        .nullable(),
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

/** A driver that plays world scenarios and benchmarks over the owner's home and its members. */
export class MachineDriver implements Driver<MachineStep, MachineObservation> {
    /** The interaction the driver speaks. */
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

    /** The world: its universe, its distribution and its owner. */
    readonly world: TestWorld;
    /** The served home: its managed computer, the owner's login and the publisher, once served. */
    #served: Served | undefined;
    /** The computers that joined, by name, the home's among them. */
    readonly computers: Map<string, TestComputer>;
    /** The members, in joining order. */
    readonly members: Member[] = [];
    /** The installed fixtures, in installing order. */
    readonly #installed: string[] = [];
    /** The installed package's object types by name, with the stack's role. */
    readonly #objects = new Map<string, { type: ObjectType; packageId: PackageId }>([
        [role.name, { type: role, packageId: installationPackage.id }],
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
    /** The cleanups of the world's universe and computers, run once the driver closes. */
    readonly #stack: AsyncDisposableStack;

    /** Take a started world. */
    constructor(world: TestWorld, served: Served | undefined, stack: AsyncDisposableStack) {
        // take the world, the served home and the world's cleanups
        this.world = world;
        this.#served = served;
        this.computers = new Map(served === undefined ? [] : [[HOME, served.home]]);
        this.#stack = stack;
    }

    /** The managed computer serving the owner's home, a new one after each restart. */
    get home(): TestComputer {
        return present(this.#served, "the served home").home;
    }

    /** The owner's login on the home computer's device. */
    get login(): Identifier<"login"> {
        return present(this.#served, "the served home").login;
    }

    /** The organization publishing the tests' packages. */
    get publisher(): Identifier<"account"> {
        return present(this.#served, "the served home").publisher;
    }

    /** The world's clock, moved by the world's loop. */
    get clock(): Clock {
        return this.world.simulation.clock;
    }

    /** Start the owner's home in the world, restored from its image or built. */
    static async start(_scenario: Scenario, simulation: Simulation): Promise<MachineDriver> {
        // start the universe in the world, closing what started on a failure
        const stack = new AsyncDisposableStack();
        const defer = (cleanup: () => Promise<void> | void) => {
            stack.defer(cleanup);
        };
        try {
            const world = await TestComputer.world({ simulation }, defer);

            // restore the home and its members from the image, else build the home
            const restored = MachineWorldRecord.read(simulation);
            const driver =
                restored === undefined
                    ? new MachineDriver(world, undefined, stack)
                    : await MachineDriver.#restore(world, restored, stack);

            // mount the driver's record in the world's images
            MachineWorldRecord.mount(simulation, (directory) => driver.#image(directory));

            return driver;
        } catch (error) {
            await stack.disposeAsync();
            throw error;
        }
    }

    /** Restore a world from its image. */
    static async #restore(
        world: TestWorld,
        restored: MachineWorldRecord,
        stack: AsyncDisposableStack,
    ): Promise<MachineDriver> {
        // start the served home from its image
        const defer = (cleanup: () => Promise<void> | void) => {
            stack.defer(cleanup);
        };
        const { [HOME]: image, ...personal } = restored.computers;
        const driver = new MachineDriver(
            world,
            restored.served === null
                ? undefined
                : {
                      ...restored.served,
                      home: await MachineDriver.#restoreHome(world, image, defer),
                  },
            stack,
        );

        // start the personal computers from their images, through the home's relay
        for (const [name, computer] of Object.entries(personal)) {
            const relay = { kind: "url", url: driver.home.relay().url } as const;
            const opened = await TestComputer.restore(
                world,
                computer,
                { node: name, relay },
                defer,
            );
            driver.computers.set(name, opened);
        }

        // take the fixtures, bindings, invitations and spaces the image recorded
        for (const fixture of restored.installed) {
            const files = world.simulation.environment(FILES_NODE);
            const build = await TestDistribution.fixture(fixture, files, defer);
            await driver.#record(fixture, build);
        }
        for (const [name, outputs] of Object.entries(restored.bound)) {
            driver.#bound.set(name, outputs);
        }
        for (const [member, invitation] of Object.entries(restored.invitations)) {
            driver.#invitations.set(member, invitation);
        }
        for (const [name, spaceId] of Object.entries(restored.spaces)) {
            driver.#spaces.set(name, spaceId);
        }

        // reopen each member's devices, which sync again from the home as after a restart
        for (const { login, user, devices } of restored.members) {
            const member: Member = { login, user, devices: [] };
            const name = `member${driver.members.length}`;
            driver.members.push(member);
            for (let device = 0; device < devices; device += 1) {
                member.devices.push(await driver.#open(member, `${name}.device${device}`));
            }
        }

        return driver;
    }

    /** Start the home computer from its image, until it serves the owner's home. */
    static async #restoreHome(
        world: TestWorld,
        image: TestComputerImage | undefined,
        defer: (cleanup: () => Promise<void> | void) => void,
    ): Promise<TestComputer> {
        const home = await TestComputer.restore(
            world,
            present(image, "the home computer's image"),
            { node: HOME, region: REGION },
            defer,
        );
        await home.ready(world.owner.home);

        return home;
    }

    /** Serve the owner's home on the region's cloud computer, once. */
    async #serve(): Promise<void> {
        // build the home in the world, closed with the world
        if (this.#served !== undefined) {
            throw new TypeError("the home is invalid: it is served already");
        }
        const { home, login, publisher } = await TestComputer.home(
            { world: this.world, node: HOME },
            (cleanup) => {
                this.#stack.defer(cleanup);
            },
        );

        // record it as the world's home computer
        this.#served = { home, login, publisher };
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

        // record the computers' states, the members and what the steps bound
        const computers = await Promise.all(
            [...this.computers].map(
                async ([name, computer]) =>
                    [name, await computer.image(join(directory, name))] as const,
            ),
        );

        return {
            computers: Object.fromEntries(computers),
            served:
                this.#served === undefined
                    ? null
                    : { login: this.login, publisher: this.publisher },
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
        const { simulation } = this.world;

        // take one of the simulation's own steps
        if (SimulationStep.is(step)) {
            await simulation.take(step);
        }
        // call an object's method until every device reflects the home
        else if ("call" in step) {
            await this.#call(step);
        }
        // serve the owner's home on the region's cloud computer
        else if ("open" in step && step.open === HOME) {
            await this.#serve();
        }
        // start a personal computer through the relay with the owner signed in
        else if ("open" in step) {
            const relay = this.home.relay();
            const computer = await TestComputer.open(
                { world: this.world, node: step.open, relay: { kind: "url", url: relay.url } },
                (cleanup) => {
                    this.#stack.defer(cleanup);
                },
            );
            const signedIn = await computer.signIn(OWNER_EMAIL);
            await computer.enroll(signedIn, this.world.owner.account);
            this.computers.set(step.open, computer);
        }
        // sign a person in, signing them up the first time
        else if ("signIn" in step) {
            await this.home.signIn(step.signIn);
        }
        // publish a fixture package as the platform's operator
        else if ("publish" in step) {
            await this.home.publish(TestDistribution.imageOf(step.publish));
        }
        // install a published fixture package in the owner's home
        else if ("install" in step) {
            await this.#install(step.install, step.name ?? step.install);
        }
        // update an installation to a published release
        else if ("update" in step) {
            const { world } = this.home;
            const build = await TestDistribution.fixture(
                step.to,
                world.simulation.environment(FILES_NODE),
                (cleanup) => {
                    this.#stack.defer(cleanup);
                },
            );
            await this.home.update(this.login, world.owner.home, step.update, build);
        }
        // move a created space to a computer until it serves the space
        else if ("move" in step) {
            await this.#move(step.move, step.computer);
        }
        // launch a view as the owner until its document loads
        else if ("launch" in step) {
            await this.#launch(step.launch, step.view);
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
            await this.#join(step.join.members, step.join.devices);
        }
        // connect more devices of a joined member
        else if ("connect" in step) {
            await this.#connect(step.connect, step.devices);
        }
        // create a space in the owner's account until the machine serves it
        else if ("create" in step) {
            const { account } = this.world.owner;
            this.#spaces.set(step.create, await this.home.space(this.login, account, step.create));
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
        await simulation.run(this.clock.now());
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
                ? (await this.home.machine.space(this.world.owner.home)).database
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
        return this.world.simulation.fingerprint;
    }

    /** The telemetry the world records. */
    get telemetry(): SimulatedTelemetry {
        return this.world.simulation.telemetry;
    }

    /** Install a fixture's release under a name in the owner's home, recording its object types. */
    async #install(fixture: string, name: string): Promise<void> {
        // open the build outside the world's time
        const { world } = this.home;
        const build = await TestDistribution.fixture(
            fixture,
            world.simulation.environment(FILES_NODE),
            (cleanup) => {
                this.#stack.defer(cleanup);
            },
        );

        // publish a release the machine does not ship, then install it as the owner
        const { id } = BuildManifest.package(build.manifest);
        if (!this.home.machine.distribution.releases.has(id)) {
            await this.home.publish(TestDistribution.imageOf(fixture));
        }
        await this.home.install(this.login, world.owner.home, build, name);
        await this.#record(fixture, build);
    }

    /** Record an installed fixture and its build's object types by name. */
    async #record(fixture: string, build: BuildReader): Promise<void> {
        // record the fixture, then its object types by name
        const { world } = this.home;
        this.#installed.push(fixture);
        const packageId = BuildManifest.package(build.manifest).id;
        const module: unknown = await world.simulation.scheduler.run(
            () => import(`${new TestFixture(fixture).directory}src/package.ts`),
        );
        const handle = FixturePackage.parse(module).default;
        for (const type of Object.values(handle.objects)) {
            if (ObjectType.is(type)) {
                this.#objects.set(type.name, { type, packageId });
            }
        }
    }

    /** Sign new members in, each on devices following the installed objects. */
    async #join(members: number, devices: number): Promise<void> {
        // sign each new member in on their devices
        for (let index = 0; index < members; index += 1) {
            const name = `member${this.members.length}`;
            const signedIn = await this.home.signIn(`${name}@scenario.test`);
            const member: Member = { login: signedIn.id, user: signedIn.subject.id, devices: [] };
            this.members.push(member);
            for (let device = 0; device < devices; device += 1) {
                member.devices.push(await this.#open(member, `${name}.device${device}`));
            }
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
        const { world } = this.home;
        const environment = world.simulation.environment(node);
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
        const remote = session.connection({ id: packageId }, world.owner.home, place);
        const objects = Object.fromEntries(installed.map(({ type }) => [type.name, type]));
        const database = await connectBunSqlite(":memory:", DeviceReplica.tables(objects), {
            environment,
        });
        const client = await DeviceReplica.open({
            environment,
            database,
            objects,
            scope: world.owner.home,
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
                await this.world.simulation.sleep(MILLISECONDS_PER_SECOND / step.rate);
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
        const { simulation, owner } = this.world;
        const { database } = await this.home.machine.space(owner.home);
        const position = await database.log.position();
        const deadline = this.clock.timeout(VISIBLE_MILLISECONDS);
        const devices = this.members.flatMap((member) => member.devices);
        const reached = Promise.all(
            devices.map(({ client }) => client.$replica.wait(client.$database, position, deadline)),
        );
        await simulation.wait(reached).catch((error: unknown) => {
            throw new TypeError("a member's device did not reflect the home", {
                cause: [error, this.world.telemetry.describe(), ...this.#failures],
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
        const deadline = this.clock.timeout(VISIBLE_MILLISECONDS);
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
                await this.world.simulation.sleep(MILLISECONDS_PER_SECOND / step.rate);
            }
            await sender.client.$broadcast(type, id, step.event);
        }

        // require every holder to have every event
        if ((await Promise.all(received)).includes(false)) {
            throw new TypeError(`${step.broadcast} '${id}' events did not reach every device`, {
                cause: [this.world.telemetry.describe(), ...this.#failures],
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
        const deadline = this.clock.timeout(VISIBLE_MILLISECONDS);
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
                    cause: [this.world.telemetry.describe(), ...this.#failures],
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
        const subjectId = person === OWNER ? this.world.owner.id : this.#member(person).user;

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
        const { device, world } = this.home;
        const { packageId } = present(this.#objects.get(object), `an object type ${object}`);
        const session = await device.session(this.#login(person));
        const remote = session.connection({ id: packageId }, world.owner.home, async () =>
            device.host({ space: world.owner.home }),
        );
        this.#callers.set(key, remote);

        return remote;
    }

    /** Launch a view of the owner's home, then load it. */
    async #launch(installation: string, view: string): Promise<void> {
        // launch the view, then exchange its token
        const { computer, device, world } = this.home;
        const session = await device.session(this.login);
        const home = SpaceAddress.parse(`@${world.owner.handle}`);
        const address = ViewAddress.of({ space: home, installation, view, path: "/" });
        const located = await session.resolve(address, undefined, (each) => device.locate(each));
        const launched = await device.launch(session, located);
        const exchanged = await computer.fetch(new Request(launched.url));
        const location = exchanged.headers.get("location");
        const cookie = exchanged.headers.get("set-cookie")?.split(";")[0];
        if (exchanged.status !== REDIRECT_STATUS || location === null || cookie === undefined) {
            throw new TypeError(`launching '${installation}/${view}' answered ${exchanged.status}`);
        }

        // load the document with the session, as the browser does
        const headers = { cookie, "sec-fetch-site": "same-origin" };
        const page = await computer.fetch(
            new Request(new URL(location, launched.url).href, { headers }),
        );
        const body = await page.text();
        if (!page.ok) {
            throw new TypeError(`'${installation}/${view}' answered ${page.status}: '${body}'`);
        }
    }

    /** Move a created space to a computer as its stepped-up owner, until the computer serves it. */
    async #move(name: string, computerName: string): Promise<void> {
        // step the owner up, and call the space's stack package with a token proving it
        const spaceId = present(this.#spaces.get(name), `a created space ${name}`);
        const target = present(this.computers.get(computerName), `a computer ${computerName}`);
        const { device, endpoint } = this.home;
        const elevated = await this.home.elevate(MOVE_STEP_UP);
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
        const served = present(this.#served, "the served home");
        this.#served = { ...served, home: await served.home.restart() };
        this.computers.set(HOME, this.home);
        this.#callers.clear();

        // wait until it serves the home
        await this.home.ready(this.world.owner.home);
    }

    /** Invite a member to own a created space, as the owner, recording the invitation. */
    async #invite(member: string, name: string): Promise<void> {
        // invite the member's person to the space with the owner role
        const { world } = this.home;
        const invited = this.#member(member).user;
        const spaceId = present(this.#spaces.get(name), `a created space ${name}`);
        const session = await this.home.device.session(this.login);
        const invitation = await session.client(objectPackage).invitation.create({
            scope: world.owner.account,
            object: space.reference(world.owner.account, spaceId),
            relationship: {
                role: Role.OWNER,
                subject: principal.user.reference(Scope.universe.id, invited),
            },
        });
        this.#invitations.set(member, invitation.id);
    }

    /** Accept a member's latest invitation as them. */
    async #accept(member: string): Promise<void> {
        // accept as the member through their session
        const { world } = this.home;
        const session = await this.home.device.session(this.#member(member).login);
        await session.client(objectPackage).invitation.accept({
            scope: world.owner.account,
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
        const proven = await this.home.device.signedIn(loginId);
        const place = async (scope: string): Promise<SessionHost> => {
            const located = await this.home.device.locate(schema.identifier("space").parse(scope));
            const { url } = await this.home.machine.directory.locate(
                located.placement.space,
                this.clock.now(),
            );

            return PlacementEndpoint.host({ ...located, url });
        };

        // prove the person's sign-in to the home's machine, over the device's own network
        const home = new URL(this.home.machine.origin).origin;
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
