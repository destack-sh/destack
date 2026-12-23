import { join } from "node:path";
import { DESKTOP_OBJECTS } from "@destack/desktop/object";
import * as scenarios from "@destack/machine/scenario";
import { HOME, TestWorld } from "@destack/machine/test";
import { expect, test } from "@destack/test";
import { decodeChunks, TestCli } from "../test/cli.ts";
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

    // open the store's connection with one command, then refuse and confirm the delete with others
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

    // ask, refuse and open the browser at the terminal of each delete alone
    const question = `         ?  Delete space '${desk}'? You cannot undo this. yes/no: `;
    expect({
        exits: [listedExit, refusedExit, deletedExit],
        errors: [listed.error(), refused.error(), deleting.error()],
    }).toEqual({
        exits: [0, 1, 0],
        errors: [
            "",
            `${question}     error  cannot run 'delete' on '${desk}': confirm it with --yes\n`,
            `${question}   Waiting  for you to confirm it is you\n   Opening  ${page}\n`,
        ],
    });
});
