import { join } from "node:path";
import { SUDO_MILLISECONDS } from "@destack/account/authentication";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";
import { HttpHandler, REQUEST_TIMEOUT_MILLISECONDS } from "@destack/environment";
import * as scenarios from "@destack/machine/scenario";
import { HOME, TestWorld } from "@destack/machine/test";
import { expect, test } from "@destack/test";
import { decodeChunks, jsonLines, TestCli } from "../test/cli.ts";
import { DaemonClient } from "./forward.ts";
import { DaemonServer } from "./serve.ts";

/** The simulated computer a forwarded command's caller runs on. */
const CALLER = "caller";

/** The terminal a person types at. */
const TERMINAL = { columns: 120, rows: 40 };

test("ask the person at the terminal of the command that asks", async () => {
    // serve forwarded commands on the owner's computer, beside a desk
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const desk = await terminal.space("desk");
    const node = world.simulation.environment(CALLER);
    const running = TestCli.process({}, node);
    const server = new DaemonServer(async () => terminal.device.home, {
        ...node,
        process: running,
    });

    // write the endpoint the callers read
    const directory = await node.files.makeTemporaryDirectory("destack-serve-");
    const machine = JSON.stringify({ port: 4199, token: "secret-token" });
    await node.files.writeTextFile(join(directory, "machine.json"), machine);
    const variables = { DESTACK_DIRECTORY: directory, NO_COLOR: "1" };
    const fetch = (request: Request) => server.fetch(request, terminal.device);
    const network = { ...node.network, fetch };

    // forward command lines typed at terminals of their own
    const forward = (words: readonly string[], stdin: string) => {
        const process = TestCli.process(variables, node, { stdin, terminal: TERMINAL });
        const exit = DaemonClient.run(words, { ...node, process, network });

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

    // approve the second factor the delete asks for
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
        errors: [listed.error(), refused.error(), deleting.error()],
    }).toEqual({
        exits: [0, 130, 0],
        errors: [
            "",
            "",
            `  ◐  Confirm in your browser that it is you\n  ◐  Opening your browser   ${page}\n`,
        ],
    });
});

test("call a space longer than a request may take", async () => {
    // serve forwarded commands below the deadline of their requests, as a machine does
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const node = world.simulation.environment(CALLER);
    const running = TestCli.process({}, node);
    const server = new DaemonServer(async () => terminal.device.home, {
        ...node,
        process: running,
    });
    const handler = new HttpHandler(node.telemetry);
    const fetch = (request: Request) =>
        handler.answer(request, undefined, (received) => server.fetch(received, terminal.device));

    // write the endpoint the caller reads
    const directory = await node.files.makeTemporaryDirectory("destack-serve-");
    const machine = JSON.stringify({ port: 4199, token: "secret-token" });
    await node.files.writeTextFile(join(directory, "machine.json"), machine);

    // forward the command over an input that stays open
    const input = new TransformStream<Uint8Array, Uint8Array>();
    const writer = input.writable.getWriter();
    const process = TestCli.process({ DESTACK_DIRECTORY: directory }, node, {
        stdin: input.readable,
    });
    const network = { ...node.network, fetch };
    const words = ["--space", world.owner.home, "mcp"];
    const exit = DaemonClient.run(words, { ...node, process, network });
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
