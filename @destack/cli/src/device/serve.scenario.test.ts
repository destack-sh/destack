import { join } from "node:path";
import { SUDO_MILLISECONDS } from "@destack/account/authentication";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";
import {
    HttpHandler,
    Process,
    ProcessOpener,
    REQUEST_TIMEOUT_MILLISECONDS,
} from "@destack/environment";
import * as scenarios from "@destack/machine/scenario";
import { HOME, TestWorld } from "@destack/machine/test";
import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import type { CommandEnvironment } from "../command/context.ts";
import { decodeChunks, jsonLines, TestCli } from "../test/cli.ts";
import { mentionHome } from "../test/home.ts";
import { DaemonClient } from "./forward.ts";
import { DaemonServer } from "./serve.ts";

/** The simulated computer a forwarded command's caller runs on. */
const CALLER = "caller";

/** The terminal a person types at. */
const TERMINAL = { columns: 120, rows: 40 };

/** The line that asks a person to confirm. */
const CONFIRMING = "  ◐  Confirm in your browser that it is you\n";

/** Serve the commands of a caller, below the deadline of the machine's requests. */
async function serve(terminal: TestCli, environment: Partial<CommandEnvironment> = {}) {
    // serve them on the caller's computer
    const node = terminal.computer.world.simulation.environment(CALLER);
    const server = new DaemonServer(async () => terminal.device.home, {
        ...node,
        telemetry: testHost().telemetry,
        process: TestCli.process({}, node),
        ...environment,
    });
    const handler = new HttpHandler(terminal.device.environment.telemetry);
    const fetch = (request: Request) =>
        handler.answer(request, undefined, (received) => server.fetch(received, terminal.device));

    // write the endpoint the caller reads
    const directory = await node.files.makeTemporaryDirectory("destack-serve-");
    const machine = JSON.stringify({ port: 4199, token: "secret-token" });
    await node.files.writeTextFile(join(directory, "machine.json"), machine);

    return { node: { ...node, network: { ...node.network, fetch } }, directory };
}

test("ask the person at the terminal of the command that asks", async () => {
    // serve forwarded commands below the deadline of the machine's requests, beside a desk
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const desk = await terminal.space("desk");
    const { node, directory } = await serve(terminal);
    const variables = { DESTACK_DIRECTORY: directory, NO_COLOR: "1" };

    // forward command lines typed at terminals of their own
    const forward = (words: readonly string[], stdin: string) => {
        const process = TestCli.process(variables, node, { stdin, terminal: TERMINAL });
        const exit = DaemonClient.run(words, { ...node, process });

        return { exit, error: () => decodeChunks(process.stderr.chunks) };
    };

    // open the store's connection on an old sign-in, then refuse and confirm the delete
    await world.simulation.jump(world.simulation.clock.now() + SUDO_MILLISECONDS);
    const listed = forward(["spaces"], "");
    const listedExit = await terminal.wait(listed.exit);
    const refused = forward(["space", desk, "delete"], "no\n");
    const refusedExit = await terminal.wait(refused.exit);
    const deleting = forward(["space", desk, "delete"], "yes\n");
    const opened = () => world.simulation.opener.opened(CALLER);
    await world.simulation.until(() => opened().length > 0, 60_000);

    // approve the second factor the delete asks for, after a request's longest timeout
    await world.simulation.sleep(REQUEST_TIMEOUT_MILLISECONDS + 1);
    const [page = ""] = opened();
    const back = await world.universe.approve(page, world.owner);
    await terminal.computer.browse(new Request(back)).then(
        (answered) => answered.body?.cancel(),
        () => undefined,
    );
    const deletedExit = await terminal.wait(deleting.exit);

    // stop at a no, and open the browser at the terminal of the delete confirmed
    expect({
        exits: [listedExit, refusedExit, deletedExit],
        errors: [listed, refused, deleting].map((each) =>
            each.error().replaceAll(/\u001B\[\d+F\u001B\[J/gu, "<erase>"),
        ),
    }).toEqual({
        exits: [0, 130, 0],
        errors: [
            "",
            "",
            `${CONFIRMING}<erase>${CONFIRMING}  ◐  Opening your browser   ${page}\n<erase>`,
        ],
    });
});

test("call a space longer than a request may take", async () => {
    // serve forwarded commands below the deadline of their requests, as a machine does
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const { node, directory } = await serve(terminal);

    // forward the command over an input that stays open
    const input = new TransformStream<Uint8Array, Uint8Array>();
    const writer = input.writable.getWriter();
    const process = TestCli.process({ DESTACK_DIRECTORY: directory }, node, {
        stdin: input.readable,
    });
    const words = ["--space", world.owner.home, "mcp"];
    const exit = DaemonClient.run(words, { ...node, process });
    const output = () => decodeChunks(process.stdout.chunks);
    const ping = async (id: number) => {
        const message = JSON.stringify({ jsonrpc: "2.0", id, method: "ping" });
        await writer.write(new TextEncoder().encode(`${message}\n`));
        await world.simulation.until(() => jsonLines(output()).length === id);
    };

    // call the space at once, and again after a request's longest timeout
    await ping(1);
    await world.simulation.sleep(REQUEST_TIMEOUT_MILLISECONDS + 1);
    await ping(2);
    await writer.close();

    expect({
        exit: await terminal.wait(exit),
        answers: jsonLines(output()),
        errors: decodeChunks(process.stderr.chunks),
    }).toEqual({
        exit: 0,
        answers: [
            { jsonrpc: "2.0", id: 1, result: {} },
            { jsonrpc: "2.0", id: 2, result: {} },
        ],
        errors: "",
    });
});

test("run a command in the directory and browser of its caller", async () => {
    // serve commands from a process that records what it starts
    const world = await TestWorld.open(mentionHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    await terminal.install("mention", "archive");
    const host = world.simulation.environment(CALLER);
    const started: { command: readonly string[]; directory: string | undefined }[] = [];
    const running = Process.with(TestCli.process({}, host), {
        spawn: (command, options) => {
            started.push({ command, directory: options?.workingDirectory });

            return host.process.spawn(["/usr/bin/true"]);
        },
    });
    const { node, directory } = await serve(terminal, {
        process: running,
        opener: new ProcessOpener(running, "darwin"),
    });

    // write the caller's files
    const { files } = node;
    const work = await files.makeTemporaryDirectory("destack-work-");
    await files.writeTextFile(join(work, "card.json"), JSON.stringify({ title: "Launch" }));
    await files.writeTextFile(join(work, "remark.md"), "Bring chairs");

    // forward commands with relative paths, confirming the export in the caller's browser
    const variables = {
        DESTACK_DIRECTORY: directory,
        DESTACK_SPACE: "home",
        NO_COLOR: "1",
        BROWSER: "/bin/browser",
    };
    const forward = async (...words: readonly string[]) => {
        const process = TestCli.process(variables, node);
        const caller = Process.with(process, { workingDirectory: work });
        const code = await DaemonClient.run(words, { ...node, process: caller });

        return code === 0 ? code : decodeChunks(process.stderr.chunks);
    };
    const exits = [
        await terminal.wait(forward("archive:card", "new", "--input", "@card.json")),
        await terminal.wait(
            forward("remark", "new", "--parent", "CARD-1", "--body-file", "remark.md"),
        ),
    ];
    await world.simulation.jump(world.simulation.clock.now() + SUDO_MILLISECONDS);
    const exporting = forward("export", "trip.destack");
    await world.simulation.until(() => started.length > 0, 60_000);
    const [, page = ""] = started[0]?.command ?? [];
    const back = await world.universe.approve(page, world.owner);
    await terminal.computer.browse(new Request(back)).then(
        (answered) => answered.body?.cancel(),
        () => undefined,
    );
    exits.push(await terminal.wait(exporting));

    // expect the file beside the caller's
    const entries = await files.readDirectory(work);
    expect({ exits, started, files: entries.map(({ name }) => name) }).toEqual({
        exits: [0, 0, 0],
        started: [{ command: ["/bin/browser", page], directory: work }],
        files: ["card.json", "remark.md", "trip.destack"],
    });
});
