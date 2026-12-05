import { testSimulationOptions } from "@destack/test/world";
import { testHost } from "@destack/test/host";
import { Terminal } from "../terminal/index.ts";
import { SpaceAddress } from "@destack/account/address";
import type { Login } from "@destack/account/native";
import { Device, type LoopbackCredential } from "@destack/machine/device";
import {
    type TestHomeOptions,
    type TestInstall,
    TestComputer,
    TestDistribution,
    OWNER_EMAIL,
} from "@destack/machine/computer/test";
import type { ObjectType } from "@destack/object";
import { Installation, installation } from "@destack/installation/object";
import { type Identifier, type JsonObject, present, schema } from "@destack/schema";
import { onTestFinished } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import type { Scheduler, TerminalSize } from "@destack/environment";
import { type Simulation, SimulatedProcess } from "@destack/environment/simulation";
import { CommandLineClient } from "../command/client.ts";
import { LocalClientFiles } from "../command/files.ts";
import { CommandLine } from "../command/line.ts";
import { CommandContext } from "../command/context.ts";
import { DESKTOP_OBJECTS } from "@destack/desktop/object";

/** The node this computer's command lines and their device run as. */
const TERMINAL_NODE = "terminal";

/** The process identifier of a terminal's command lines. */
const TERMINAL_PROCESS = 1;

/** The user a terminal's command lines run as: the first regular user on Linux. */
const TERMINAL_USER = 1000;

/** How long a command line may take to print a line: 10 s, far above its milliseconds. */
const PRINT_MILLISECONDS = 10_000;

/** How long an installation may take to meet a check: 2 min, a space pulling a closure in ~30 s. */
const INSTALLED_MILLISECONDS = 120_000;

/** The input a command line runs on: its standard input and whether it runs on a terminal. */
export interface TerminalInput {
    /** The text or stream standard input reads, none by default. */
    readonly stdin?: string | ReadableStream<Uint8Array>;
    /** The terminal the command line runs on, a pipe when absent. */
    readonly terminal?: TerminalSize;
}

/** What a command line printed and how it exited. */
export interface Printed {
    /** The exit status. */
    readonly code: number;
    /** The standard output. */
    readonly output: string;
    /** The standard error. */
    readonly error: string;
}

/** A terminal on the computer serving the owner's home, its command lines calling its machine. */
export class TerminalFixture {
    /** The computer serving the owner's home, the owner signed in on its device. */
    readonly computer: TestComputer;
    /** The computer's device as its command lines open it, a client of its machine. */
    readonly device: Device<LoopbackCredential>;
    /** The owner's login on the computer. */
    readonly login: Login["row"];
    /** The environment variables each command line runs with. */
    readonly #variables: Readonly<Record<string, string>>;

    /** Take the computer, its client device and the owner's login. */
    private constructor(
        computer: TestComputer,
        device: Device<LoopbackCredential>,
        login: Login["row"],
        variables: Readonly<Record<string, string>>,
    ) {
        // set the computer, its client device, the owner's login and the variables
        this.computer = computer;
        this.device = device;
        this.login = login;
        this.#variables = variables;
    }

    /** Open a terminal on the owner's home computer, with variables and installed fixtures. */
    static async open(
        variables: Readonly<Record<string, string>> = {},
        installs: readonly TestInstall[] = [],
        prepared: Pick<TestHomeOptions, "organizations" | "published"> = {},
    ): Promise<TerminalFixture> {
        // start the owner's home with the desktop's local objects, then open its device as command lines do
        const { home, login } = await TestComputer.home({
            localObjects: DESKTOP_OBJECTS,
            execute: runCommandLine,
            installs,
            ...prepared,
        });
        const { world } = home;
        const device = await Device.open({
            home: home.directory,
            environment: world.simulation.environment(TERMINAL_NODE),
            universe: world.universe.origin,
        });
        onTestFinished(() => device[Symbol.asyncDispose]());

        // read the owner's login as the command lines read it
        const row = await device.local.login.findFirst({ where: { id: login } });
        if (row === undefined) {
            throw new TypeError(`the home's device has no login '${login}'`);
        }

        return new TerminalFixture(home, device, row, variables);
    }

    /** Open a terminal on the owner's own computer in the home's world, enrolled with its space. */
    static async personal(
        variables: Readonly<Record<string, string>> = {},
        prepared: Pick<TestHomeOptions, "organizations" | "published"> = {},
    ): Promise<TerminalFixture> {
        // start the owner's home, then enroll their own computer through its relay
        const { home } = await TestComputer.home({ localObjects: DESKTOP_OBJECTS, ...prepared });
        const { world } = home;
        const computer = await TestComputer.open({
            world,
            relay: home.relay().url,
            localObjects: DESKTOP_OBJECTS,
            execute: runCommandLine,
        });
        const login = await computer.signIn(OWNER_EMAIL);
        await computer.enroll(login, world.owner.account);

        // open its device as command lines do
        const device = await Device.open({
            home: computer.directory,
            environment: world.simulation.environment(TERMINAL_NODE),
            universe: world.universe.origin,
        });
        onTestFinished(() => device[Symbol.asyncDispose]());
        const row = await device.local.login.findFirst({ where: { id: login.id } });
        if (row === undefined) {
            throw new TypeError(`the computer's device has no login '${login.id}'`);
        }

        return new TerminalFixture(computer, device, row, variables);
    }

    /** Close the computer's client device, then the computer. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.device[Symbol.asyncDispose]();
        await this.computer[Symbol.asyncDispose]();
    }

    /** Read the address of one of the owner's spaces by its name. */
    address(space: string): SpaceAddress {
        const { handle } = this.computer.world.owner;

        return SpaceAddress.parse(SpaceAddress.of({ space, handle }));
    }

    /** Create a space of the owner's on the computer, waiting until it serves it. */
    space(name: string): Promise<Identifier<"space">> {
        const { owner } = this.computer.world;

        return this.computer.space(this.login.id, owner.account, name);
    }

    /** Open a terminal without colour of a size, else a program's pipe. */
    static terminal(size?: TerminalSize): Terminal {
        const input = size === undefined ? {} : { terminal: size };
        const running = TerminalFixture.process({ NO_COLOR: "1" }, testHost().scheduler, input);

        return new Terminal(running, { timeZone: "UTC", locale: "en-US" });
    }

    /** Make a terminal's process with only some environment variables, writing into its chunks. */
    static process(
        variables: Readonly<Record<string, string>>,
        scheduler: Scheduler,
        input: TerminalInput = {},
    ): SimulatedProcess {
        return new SimulatedProcess(
            {
                stdin:
                    input.stdin instanceof ReadableStream
                        ? input.stdin
                        : new TextEncoder().encode(input.stdin ?? ""),
                ...(input.terminal === undefined ? {} : { terminal: input.terminal }),
                arguments: [],
                variables,
                workingDirectory: "/",
                id: TERMINAL_PROCESS,
                userId: TERMINAL_USER,
                executable: "destack",
                script: "destack.js",
                runtime: { revision: "0".repeat(40), isStandalone: false },
            },
            scheduler,
            testSimulationOptions().runtime,
        );
    }

    /** Publish a fixture of the run into its account's forge as the platform's operator. */
    async publish(fixture: string): Promise<void> {
        await this.computer.publish(TestDistribution.imageOf(fixture));
    }

    /** Install a published fixture under a name in a space, the owner's home by default. */
    async install(
        fixture: string,
        name: string,
        space: Identifier<"space"> = this.computer.world.owner.home,
    ): Promise<void> {
        const build = await TestDistribution.fixture(fixture);
        await this.computer.install(this.login.id, space, build, name);
    }

    /** Read an object of an installation in the owner's home as the owner, as JSON prints it. */
    async object(type: ObjectType, name: string, id: string): Promise<JsonObject> {
        // follow the installation's objects as the owner, until the object replicates
        await using stack = new AsyncDisposableStack();
        const session = await this.device.session(this.login.id);
        const { home } = this.computer.world.owner;
        const objects = await this.wait(
            this.device.open(session, { space: home, installation: name }, { type }, stack),
        );
        const live = objects.type.findFirst({ where: { id } }).subscribe();
        stack.defer(() => live.close());
        await live.ready;
        await this.computer.waitUntil(
            objects.$database,
            async () => (await live.read()) !== undefined,
            INSTALLED_MILLISECONDS,
        );
        const row = present(await live.read(), `the ${type.name} ${id}`);

        return schema.jsonObject().parse(JSON.parse(JSON.stringify(row)));
    }

    /** Wait until an installation meets a check and read it, in the owner's home by default. */
    async installation(
        id: Identifier<"installation">,
        isMet: (target: Installation) => boolean,
        space: Identifier<"space"> = this.computer.world.owner.home,
    ): Promise<Installation> {
        // wait at each commit of the space's database until the installation meets the check
        const { database } = await this.computer.machine.space(space);
        const read = () =>
            database.snapshot().read(installation.table).findFirst({ where: { id } });
        await this.computer
            .waitUntil(
                database,
                async () => {
                    const row = await read();

                    return row !== undefined && isMet(row);
                },
                INSTALLED_MILLISECONDS,
            )
            .catch(async (cause: unknown) => {
                // name the installation's reason
                const row = await read();
                throw new TypeError(
                    `installation '${id}' fell short of the check at version ${JSON.stringify(row?.version ?? null)} and served revision ${JSON.stringify(row?.servedRevision ?? null)}, its reason '${row?.reason ?? null}': ${row?.message ?? ""}`,
                    { cause },
                );
            });

        return present(await read(), `the installation ${id}`);
    }

    /** Open a command line's context acting in a space, as a command line opens it. */
    context(space: string | undefined): CommandContext {
        // run on the terminal's node with a process of the terminal's variables
        const { simulation } = this.computer.world;
        const node = simulation.environment(TERMINAL_NODE);
        const process = TerminalFixture.process(this.#variables, node.scheduler);

        return new CommandContext(async () => this.device, space, {
            ...node,
            process,
            clientFiles: new LocalClientFiles(node.files),
        });
    }

    /** Wait for work the test started outside a command line, running the world meanwhile. */
    wait<Value>(work: Promise<Value>): Promise<Value> {
        return this.computer.world.simulation.wait(work);
    }

    /** Run a mail sign-in's command line, typing the answers, then a line for the mailed code. */
    signIn(
        words: readonly string[],
        email: string,
        answers: readonly string[],
        type: (code: string) => string,
    ): Promise<Printed> {
        // type each answer as the command line reads it, then the line for the last code mailed
        const { mail } = this.computer.world.universe;
        const lines = [...answers];
        const keyboard = new ReadableStream<Uint8Array>(
            {
                async pull(controller) {
                    const mailed = (await mail.codes()).filter((code) => code.email === email);
                    const line = lines.shift() ?? type(present(mailed.at(-1), "a code").otp);
                    controller.enqueue(new TextEncoder().encode(`${line}\n`));
                },
            },
            { highWaterMark: 0 },
        );

        return this.printed(words, { stdin: keyboard });
    }

    /** Run a command line with no machine behind its device, as the commands needing none run. */
    static async printed(words: readonly string[], input: TerminalInput = {}): Promise<Printed> {
        // run the command line in a world of its own, refusing to open a device
        const node = testSimulation().environment(TERMINAL_NODE);
        const running = TerminalFixture.process({}, node.scheduler, input);
        const code = await CommandLine.run(
            words,
            () => Promise.reject(new TypeError(`'${words.join(" ")}' opened the device`)),
            { ...node, process: running, clientFiles: new LocalClientFiles(node.files) },
        );

        return {
            code,
            output: decodeChunks(running.stdout.chunks),
            error: decodeChunks(running.stderr.chunks),
        };
    }

    /** Run a command line on its input, returning what it printed and its exit status. */
    printed(words: readonly string[], input: TerminalInput = {}): Promise<Printed> {
        return this.start(words, input).printed;
    }

    /** Start a command line on its input as a job of the terminal, which runs until it ends. */
    start(words: readonly string[], input: TerminalInput = {}): TerminalJob {
        // run the command line on the terminal's node through the computer's client device
        const { simulation } = this.computer.world;
        const node = simulation.environment(TERMINAL_NODE);
        const process = TerminalFixture.process(this.#variables, node.scheduler, input);
        const ended = CommandLine.run(words, async () => this.device, {
            ...node,
            process,
            clientFiles: new LocalClientFiles(node.files),
        });

        return new TerminalJob(process, simulation, ended);
    }

    /** Send a command line to the machine on its input, returning what it printed here. */
    sent(words: readonly string[], input: TerminalInput = {}): Promise<Printed> {
        // run the words on the machine from the terminal's node, as its thin client does
        const { simulation } = this.computer.world;
        const node = simulation.environment(TERMINAL_NODE);
        const process = TerminalFixture.process(this.#variables, node.scheduler, input);
        const ended = CommandLineClient.run(words, this.device.loopback, { ...node, process });

        return new TerminalJob(process, simulation, ended).printed;
    }

    /** List the URLs the terminal's command lines opened in the person's browser, in order. */
    opened(): readonly string[] {
        return this.computer.world.simulation.opener.opened(TERMINAL_NODE);
    }
}

/** A command line running on the terminal as a shell job: its output, interrupt and end. */
export class TerminalJob {
    /** What it printed and how it exited, once it ends. */
    readonly printed: Promise<Printed>;
    /** The process it runs as. */
    readonly #process: SimulatedProcess;
    /** The world it runs in. */
    readonly #simulation: Simulation;
    /** Whether it ended. */
    #isEnded = false;

    /** Follow a command line's process until its run ends. */
    constructor(process: SimulatedProcess, simulation: Simulation, ended: Promise<number>) {
        // read what it wrote to standard output and standard error once it ends
        this.#process = process;
        this.#simulation = simulation;
        this.printed = simulation.wait(ended).then((code) => {
            this.#isEnded = true;

            return {
                code,
                output: decodeChunks(process.stdout.chunks),
                error: decodeChunks(process.stderr.chunks),
            };
        });
    }

    /** Read what it printed to standard output so far. */
    output(): string {
        return decodeChunks(this.#process.stdout.chunks);
    }

    /** Run the world until it printed some lines or ended, refusing a late one. */
    async waitLines(count: number): Promise<void> {
        await this.waitOutput((output) => output.split("\n").length - 1 >= count);
    }

    /** Run the world until its output passes a check or it ended, refusing a late one. */
    async waitOutput(isDone: (output: string) => boolean): Promise<void> {
        const deadline = this.#simulation.clock.now() + PRINT_MILLISECONDS;
        await this.#simulation.waitUntil(() => this.#isEnded || isDone(this.output()), deadline);
    }

    /** Interrupt it, as Ctrl-C sends SIGINT to the terminal's foreground job. */
    interrupt(): void {
        this.#process.kill(this.#process.id, "SIGINT");
    }
}

/** Read the JSON lines a watch printed, one value per line. */
export function jsonLines(output: string): unknown[] {
    return output
        .split("\n")
        .filter((each) => each !== "")
        .map((each): unknown => JSON.parse(each));
}

/** Decode the chunks a process wrote to one of its standard streams. */
function decodeChunks(chunks: readonly Uint8Array[]): string {
    return chunks.map((chunk) => new TextDecoder().decode(chunk)).join("");
}

/** Run a command line a client sends to the machine, as the program's machine does. */
function runCommandLine(
    ...line: Parameters<typeof CommandLine.run>
): ReturnType<typeof CommandLine.run> {
    return CommandLine.run(...line);
}
