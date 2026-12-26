import { expect, onTestFinished, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { join } from "node:path";
import { nestedFolders, relayWait } from "./launcher.ts";

/** The heading of the kernel's socket tables. */
const HEADING = "  sl  local_address rem_address   st tx_queue rx_queue";

/** Write a row of the kernel's socket tables. */
function row(port: string, state: string): string {
    return `   0: 00000000:${port} 00000000:0000 ${state} 00000000:00000000`;
}

/** Make a temporary folder on the host, removed after the test. */
async function temporary(): Promise<string> {
    const { files } = testHost();
    const directory = await files.realPath(await files.makeTemporaryDirectory("destack-launcher-"));
    onTestFinished(() => files.remove(directory, { recursive: true }));

    return directory;
}

test("wait until both relays listen", async () => {
    // list a listening relay and a connection of the other, each in a table of its own
    const { files, process } = testHost();
    const directory = await temporary();
    const tables = [join(directory, "tcp"), join(directory, "tcp6")] as const;
    await files.writeTextFile(tables[0], `${HEADING}\n${row("0C38", "0A")}\n`);
    await files.writeTextFile(tables[1], `${HEADING}\n${row("0438", "01")}\n`);
    const run = async (checks: number) => {
        const command = `${relayWait({ tables, checks })}echo started`;
        const { code, stdout, stderr } = await process.run(["/bin/sh", "-c", command]);
        const decoder = new TextDecoder();

        return { code, stdout: decoder.decode(stdout), stderr: decoder.decode(stderr) };
    };

    // fail while the other relay does not listen, then start once it does
    const refused = await run(2);
    const waiting = run(1000);
    await files.writeTextFile(tables[1], `${HEADING}\n${row("0438", "0A")}\n`);
    expect([refused, await waiting]).toEqual([
        { code: 1, stdout: "", stderr: "sandbox relays do not listen\n" },
        { code: 0, stdout: "started\n", stderr: "" },
    ]);
});

test("deny the folders of nested writable paths", async () => {
    // write a folder and a file below a readable folder, and a folder beside it
    const environment = testHost();
    const { files } = environment;
    const directory = await temporary();
    const notes = join(directory, "notes");
    const cache = join(notes, "cache");
    const data = join(notes, "data");
    const beside = join(directory, "beside");
    for (const folder of [cache, data, beside]) {
        await files.mkdir(folder, { recursive: true });
    }
    const database = join(data, "notes.db");
    await files.writeTextFile(database, "");

    // deny the folder and the folder around the file, leaving the others and a missing file
    const write = [cache, database, `${database}-wal`, beside];
    expect(await nestedFolders([notes], write, environment)).toEqual([cache, data]);

    // refuse a file in the readable folder itself
    const refused = nestedFolders([notes, data], [database], environment);
    expect(await refusal(refused)).toEqual([
        "INTERNAL_SERVER_ERROR",
        "START_BROKEN",
        `cannot write file '${database}' in the readable folder '${data}' on Linux`,
    ]);
});
