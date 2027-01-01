import { Directory } from "@destack/account/client";
import { testStore } from "@destack/build/test";
import { BlobUpload } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { Distribution } from "@destack/package";
import { Digest } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { BuildCache, type BuildImageRevision } from "./builds.ts";

test("read an image once for the machines of an isolate", async () => {
    // create two machines' caches over one store
    await using simulation = testSimulation({ start: Date.UTC(2026, 11, 28) });
    const world = simulation.environment("machine");
    await using store = await testStore();
    const storage = await TestDatabase.create([], { environment: world });
    onTestFinished(() => storage.close());
    const directory = new Directory(storage.database.snapshot());
    const base = {
        store,
        distribution: new Distribution([], new Set()),
        targets: ["browser"] as const,
        destack: "2026.12.0",
        revisions: BuildCache.revisionCache(world.telemetry),
        scope: TelemetryScope.of(import.meta.destack.package, world.telemetry),
        directory,
        publishers: [] as const,
        now: () => world.clock.now(),
        importModule: async () => undefined,
        session: async () => {
            throw new Error("unused");
        },
        fetch: () => {
            throw new Error("unused");
        },
    };
    const first = new BuildCache(base);
    const second = new BuildCache(base);
    const image = await Digest.json("image-1", world.crypto);
    const linked = await Digest.json("linked-1", world.crypto);

    // read the image's revision, link and import map on each, counting the reads
    const reads: string[] = [];
    const declarations = await BlobUpload.json({ ok: true }, world.crypto);
    const revision: BuildImageRevision = {
        dependencies: [],
        states: [],
        release: "2026.12.211",
        declarations,
    };
    const read = async (cache: BuildCache) => {
        const entry = cache.image(image);

        return [
            await entry.revision(async () => {
                reads.push("revision");

                return revision;
            }),
            await entry.link(async () => {
                reads.push("link");

                return linked;
            }),
            await entry.importMap("browser /", async () => {
                reads.push("import map");

                return { imports: {}, scopes: {} };
            }),
        ];
    };
    const answers = [await read(first), await read(second)];

    // expect one read of each, answered to both
    const answer = [revision, linked, { imports: {}, scopes: {} }];
    expect({ reads, answers }).toEqual({
        reads: ["revision", "link", "import map"],
        answers: [answer, answer],
    });
});

test("load concurrent revision describes once", async () => {
    // create a build cache and a pending revision describe
    await using simulation = testSimulation({ start: Date.UTC(2026, 11, 28) });
    const world = simulation.environment("machine");
    await using store = await testStore();
    const storage = await TestDatabase.create([], { environment: world });
    onTestFinished(() => storage.close());
    const cache = new BuildCache({
        store,
        distribution: new Distribution([], new Set()),
        targets: ["browser"] as const,
        destack: "2026.12.0",
        scope: TelemetryScope.of(import.meta.destack.package, world.telemetry),
        directory: new Directory(storage.database.snapshot()),
        publishers: [] as const,
        now: () => world.clock.now(),
        importModule: async () => undefined,
        session: async () => {
            throw new Error("unused");
        },
        fetch: () => {
            throw new Error("unused");
        },
    });
    const image = await Digest.json("image-concurrent", world.crypto);
    const declarations = await BlobUpload.json({ ok: true }, world.crypto);
    const revision: BuildImageRevision = {
        dependencies: [],
        states: [],
        release: "2026.12.211",
        declarations,
    };

    // run two describes for the same image at the same time
    let calls = 0;
    const gate = Promise.withResolvers<void>();
    const describe = async () => {
        calls += 1;
        await gate.promise;

        return revision;
    };
    const pending = Promise.all([
        cache.image(image).revision(describe),
        cache.image(image).revision(describe),
    ]);
    gate.resolve();
    const answers = await pending;

    expect({ calls, answers }).toEqual({
        calls: 1,
        answers: [revision, revision],
    });
});
