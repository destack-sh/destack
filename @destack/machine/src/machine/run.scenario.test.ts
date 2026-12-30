import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { schema } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";

/** Child process serving SQLite writes over HTTP via serveProcess, draining cleanly on SIGTERM. */
const CHILD_SERVER = `
import { Database } from "bun:sqlite";
import { BunEnvironment } from ${JSON.stringify(import.meta.resolve("@destack/environment/bun"))};
import { serveProcess } from ${JSON.stringify(import.meta.resolve("@destack/object/workload"))};

const environment = BunEnvironment.system;
const path = environment.process.variables["TEST_DB"];
if (path === undefined) {
    throw new Error("TEST_DB is required");
}
const db = new Database(path);
db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
db.exec("CREATE TABLE IF NOT EXISTS entry (id TEXT PRIMARY KEY);");
const insert = db.query("INSERT INTO entry (id) VALUES (?)");
const list = db.query("SELECT id FROM entry ORDER BY id");

const stopping = new AbortController();
let isDraining = false;

await serveProcess({
    endpoints: [
        {
            hostname: "127.0.0.1",
            port: 0,
            fetch: async (request) => {
                const url = new URL(request.url);
                if (url.pathname === "/readyz") {
                    return new Response(isDraining ? "draining" : "ok", {
                        status: isDraining ? 503 : 200,
                    });
                }
                if (request.method === "POST" && url.pathname === "/write") {
                    if (isDraining) {
                        return new Response("draining", { status: 503 });
                    }
                    const id = await request.text();
                    insert.run(id);

                    return new Response("ok", { status: 200 });
                }
                if (request.method === "GET" && url.pathname === "/list") {
                    const rows = list.all().map((row) => row.id);

                    return Response.json(rows);
                }

                return new Response(null, { status: 404 });
            },
        },
    ],
    environment,
    signal: stopping.signal,
    shutdown: () => {
        isDraining = true;
        stopping.abort();
    },
    ready: ([address]) => {
        if (address !== undefined) {
            environment.process.parent?.send(address.href);
        }
    },
    close: async () => {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
        db.close();
    },
});
`;

test("lose zero confirmed writes across SIGTERM and SIGKILL in a real process", async () => {
    // write the child server script and open a temporary SQLite path
    const { files, network, process: host } = testHost();
    const directory = await files.makeTemporaryDirectory("destack-durability-");
    onTestFinished(() => files.remove(directory, { recursive: true, force: true }));
    const script = join(directory, "server.ts");
    const dbPath = join(directory, "space.sqlite");
    await files.writeTextFile(script, CHILD_SERVER);
    const preload = fileURLToPath(import.meta.resolve("@destack/package/bun/preload"));

    const startChild = async () => {
        const child = host.fork([host.executable, "run", "--preload", preload, script], {
            workingDirectory: directory,
            variables: { ...host.variables, TEST_DB: dbPath },
            stdout: "pipe",
            stderr: "pipe",
        });
        const ready = Promise.withResolvers<string>();
        using _subscription = child.channel.on((message) => {
            if (typeof message === "string") {
                ready.resolve(message);
            }
        });
        const url = await ready.promise;

        return { child, url };
    };

    const confirmed: string[] = [];
    const writeOne = async (url: string, id: string) => {
        const response = await network.fetch(
            new Request(new URL("/write", url).href, { method: "POST", body: id }),
        );
        if (response.status === 200) {
            confirmed.push(id);
        }
    };
    const writeUntilKilled = async (url: string, prefix: string, kill: () => void) => {
        // confirm an initial batch, then fire concurrent writes while triggering the signal mid-stream
        for (let index = 0; index < 5; index += 1) {
            await writeOne(url, `${prefix}-pre-${String(index).padStart(3, "0")}`);
        }
        const tasks: Promise<void>[] = [];
        for (let index = 0; index < 30; index += 1) {
            const id = `${prefix}-${String(index).padStart(3, "0")}`;
            tasks.push(writeOne(url, id).catch(() => {}));
            if (index === 5) {
                kill();
            }
        }
        await Promise.all(tasks);
    };

    // phase 1: SIGTERM during concurrent writes -> clean exit 0
    const first = await startChild();
    await writeUntilKilled(first.url, "term", () => first.child.kill("SIGTERM"));
    const termExit = await first.child.exited;

    // phase 2: SIGKILL (kill -9) during concurrent writes -> hard crash
    const second = await startChild();
    await writeUntilKilled(second.url, "kill", () => second.child.kill("SIGKILL"));
    await second.child.exited;

    // phase 3: restart and read back every committed row
    const third = await startChild();
    const stored = schema
        .array(schema.string())
        .parse(await (await network.fetch(new Request(new URL("/list", third.url).href))).json());
    third.child.kill("SIGTERM");
    await third.child.exited;

    // every confirmed write from both phases must survive
    const storedSet = new Set(stored);
    const missing = confirmed.filter((id) => !storedSet.has(id));
    expect({ termExit, confirmedCount: confirmed.length > 0, missing }).toEqual({
        termExit: 0,
        confirmedCount: true,
        missing: [],
    });
});
