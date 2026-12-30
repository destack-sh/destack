import { join } from "node:path";
import { MemoryBucket } from "@destack/bucket";
import { BucketError } from "@destack/bucket/error";
import { SimulatedRandom } from "@destack/environment/simulation";
import { MemoryContentStore } from "@destack/resource";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { GitManifest } from "./bucket.ts";
import { Git } from "./git.ts";
import { GitStorage } from "./storage.ts";

test("persist packs, refs, and deletions in bucket", async () => {
    // set up a temporary server directory, client working tree, and in-memory regional bucket
    const environment = testHost();
    const directory = await environment.files.makeTemporaryDirectory("destack-git-bucket-");
    onTestFinished(() => environment.files.remove(directory, { recursive: true, force: true }));
    const serverDirectory = join(directory, "server");
    const workDirectory = join(directory, "work");
    await environment.files.mkdir(serverDirectory, { recursive: true });
    await environment.files.mkdir(workDirectory, { recursive: true });

    const bucket = new MemoryBucket(environment);
    const storage = new GitStorage(serverDirectory, environment, bucket, "git/space-1");
    await storage.create("repo-1");

    // serve the bare repo over smart HTTP so real git push exercises receive-pack and manifest sync
    const lease = await storage.open("repo-1", "write");
    const listener = environment.server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => {
            const url = new URL(request.url);
            const path = url.pathname.replace(/^\/repo-1\.git/u, "");

            return storage.serve(lease, path, request);
        },
    });
    onTestFinished(() => listener.stop(true));
    const remoteUrl = `${listener.url.origin}/repo-1.git`;

    // create two branches, push both, then delete feature and run git gc on the server
    const run = (arguments_: readonly [string, ...string[]], cwd = workDirectory) =>
        Git.run(cwd, arguments_, environment);
    await run(["init", "--initial-branch=main"]);
    await run(["config", "user.email", "test@destack.app"]);
    await run(["config", "user.name", "Destack Test"]);
    await environment.files.writeTextFile(join(workDirectory, "README.md"), "hello\n");
    await run(["add", "README.md"]);
    await run(["commit", "-m", "initial"]);
    await run(["checkout", "-b", "feature"]);
    await environment.files.writeTextFile(join(workDirectory, "feature.txt"), "wip\n");
    await run(["add", "feature.txt"]);
    await run(["commit", "-m", "feature"]);
    await run(["remote", "add", "origin", remoteUrl]);
    await run(["push", "origin", "main", "feature"]);

    // advance main, create an annotated tag, delete feature on remote, and pack refs with git gc
    await run(["checkout", "main"]);
    await environment.files.writeTextFile(join(workDirectory, "README.md"), "hello v2\n");
    await run(["add", "README.md"]);
    await run(["commit", "-m", "v2"]);
    await run(["tag", "-a", "v1.0", "-m", "first release"]);
    await run(["push", "origin", "main", "v1.0"]);
    await run(["push", "origin", ":feature"]);
    const expectedHead = (await run(["rev-parse", "HEAD"])).trim();
    const lsBefore = (await run(["ls-remote", remoteUrl])).trim();
    await Git.run(join(serverDirectory, "repo-1.git"), ["gc", "--quiet"], environment);

    // wipe the entire server directory and hydrate on a fresh disk
    await environment.files.remove(serverDirectory, { recursive: true, force: true });
    await environment.files.mkdir(serverDirectory, { recursive: true });
    const restored = new GitStorage(serverDirectory, environment, bucket, "git/space-1");
    const listing = await restored.references("repo-1");
    const lsAfter = (
        await Git.run(
            workDirectory,
            ["ls-remote", join(serverDirectory, "repo-1.git")],
            environment,
        )
    ).trim();

    // verify deleted branch stays gone, main and annotated tag match, and packs were used
    const manifestObject = await bucket.get("git/space-1/repo-1/manifest.json");
    const manifest =
        manifestObject === null
            ? undefined
            : GitManifest.parse(JSON.parse(await manifestObject.text()));

    // delete the repository: manifest and objects are deleted
    await restored.delete("repo-1");
    const remaining = await bucket.list({ prefix: "git/space-1/repo-1/" });

    expect({
        branches: listing.references.map((reference) => [reference.name, reference.commit]),
        defaultReference: listing.defaultReference,
        lsAfter,
        packCount: manifest?.packs.length,
        looseCount: manifest?.loose.length,
        remainingKeys: remaining.files.map((file) => file.key),
    }).toEqual({
        branches: [
            ["refs/heads/main", expectedHead],
            ["refs/tags/v1.0", expectedHead],
        ],
        defaultReference: "refs/heads/main",
        lsAfter: lsBefore,
        packCount: 4,
        looseCount: 0,
        remainingKeys: [],
    });
});

test("refuse missing pack in bucket manifest", async () => {
    // seed a manifest pointing to a missing pack and confirm hydrate refuses loudly
    const environment = testHost();
    const directory = await environment.files.makeTemporaryDirectory("destack-git-broken-");
    onTestFinished(() => environment.files.remove(directory, { recursive: true, force: true }));
    const bucket = new MemoryBucket(environment);
    await bucket.put(
        "git/space-1/repo-broken/manifest.json",
        JSON.stringify({
            head: "ref: refs/heads/main\n",
            references: {},
            packs: ["pack-missing.pack"],
            loose: [],
        }),
    );
    const storage = new GitStorage(directory, environment, bucket, "git/space-1");
    const error = await refusal(storage.open("repo-broken", "read"));
    expect(error).toEqual([
        "INTERNAL_SERVER_ERROR",
        "REMOTE_BROKEN",
        "git repository 'repo-broken' is broken: missing object 'git/space-1/repo-broken/objects/pack/pack-missing.pack' in bucket",
    ]);
});

test("store pushes across two servers", async () => {
    // run randomized pushes, takeovers, repeated creates, and upload failures across two storages
    const environment = testHost();
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("destack-git-two-servers-");
    onTestFinished(() => files.remove(directory, { recursive: true, force: true }));
    const serverDirectories = [join(directory, "server-a"), join(directory, "server-b")] as const;
    const workDirectory = join(directory, "work");
    await files.mkdir(serverDirectories[0], { recursive: true });
    await files.mkdir(serverDirectories[1], { recursive: true });
    await files.mkdir(workDirectory, { recursive: true });

    let shouldFailUpload = false;
    let holdNextPush:
        | {
              readonly entered: PromiseWithResolvers<void>;
              readonly release: PromiseWithResolvers<void>;
          }
        | undefined;
    /** Memory bucket that fails manifest writes on demand to test rollback on failed push. */
    class FaultyBucket extends MemoryBucket {
        /** Reject manifest writes while failure injection is enabled. */
        override async put(...arguments_: Parameters<MemoryBucket["put"]>) {
            const [key] = arguments_;
            if (shouldFailUpload && key.endsWith("/manifest.json")) {
                throw BucketError.of(
                    "BUCKET_UNAVAILABLE",
                    "bucket 'faulty' is unavailable: simulated upload failure",
                );
            }

            return await super.put(...arguments_);
        }
    }
    const bucket = new FaultyBucket(environment);
    const storages = [
        new GitStorage(serverDirectories[0], environment, bucket, "git/space-1"),
        new GitStorage(serverDirectories[1], environment, bucket, "git/space-1"),
    ] as const;

    // expose both storages over HTTP so git push hits real receive-pack on either server
    const listeners = await Promise.all(
        storages.map(async (storage) => {
            const listener = environment.server.http({
                hostname: "127.0.0.1",
                port: 0,
                fetch: async (request) => {
                    try {
                        const url = new URL(request.url);
                        const path = url.pathname.replace(/^\/repo\.git/u, "");
                        const lease = await storage.open("repo", "write");
                        let servedRequest = request;
                        if (
                            holdNextPush !== undefined &&
                            path === "/git-receive-pack" &&
                            request.method === "POST" &&
                            request.body !== null
                        ) {
                            const gate = holdNextPush;
                            holdNextPush = undefined;
                            const original = request.body;
                            const paused = new ReadableStream<Uint8Array>({
                                async start(controller) {
                                    gate.entered.resolve();
                                    await gate.release.promise;
                                    const reader = original.getReader();
                                    for (;;) {
                                        const chunk = await reader.read();
                                        if (chunk.done) {
                                            break;
                                        }
                                        controller.enqueue(chunk.value);
                                    }
                                    controller.close();
                                },
                            });
                            servedRequest = new Request(request.url, {
                                method: request.method,
                                headers: request.headers,
                                body: paused,
                            });
                        }

                        return await storage.serve(lease, path, servedRequest);
                    } catch (error) {
                        return new Response(String(error), { status: 500 });
                    }
                },
            });
            onTestFinished(() => listener.stop(true));

            return `${listener.url.origin}/repo.git`;
        }),
    );

    const run = (arguments_: readonly [string, ...string[]]) =>
        Git.run(workDirectory, arguments_, environment);
    await run(["init", "--initial-branch=main"]);
    await run(["config", "user.email", "test@destack.app"]);
    await run(["config", "user.name", "Destack Test"]);
    await storages[0].create("repo");

    // deterministic SimulatedRandom driving takeovers, repeated create calls, and failed uploads
    const seeds = [42] as const;
    const random = new SimulatedRandom(seeds[0]);
    const nextInt = (limit: number) => {
        const bytes = random.bytes(4);

        return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, false) % limit;
    };

    let active: 0 | 1 = 0;
    let lastCommittedHead = "";
    const succeededCommits: string[] = [];
    const steps: string[] = [];

    try {
        for (let step = 0; step < 10; step += 1) {
            // sometimes switch to the other server (including returning to stale disk on server A)
            if (nextInt(2) === 0) {
                active = active === 0 ? 1 : 0;
            }
            steps.push(`step-${step}:server-${active}`);
            // sometimes call create on a server whose local directory is missing or stale
            if (step === 2) {
                await files.remove(join(serverDirectories[active], "repo.git"), {
                    recursive: true,
                    force: true,
                });
                await storages[active].create("repo");
            }

            // create a commit and attempt to push to the active server
            await files.writeTextFile(join(workDirectory, "counter.txt"), `step-${step}\n`);
            await run(["add", "counter.txt"]);
            await run(["commit", "-m", `step ${step}`]);
            const commit = (await run(["rev-parse", "HEAD"])).trim();

            // inject an upload failure on step 5 and verify local refs roll back to lastCommittedHead
            const activeRemote = listeners[active];
            if (activeRemote === undefined) {
                throw new Error("missing active listener");
            }
            if (step === 5) {
                shouldFailUpload = true;
                await expect(run(["push", activeRemote, "main"])).rejects.toThrow();
                shouldFailUpload = false;
                const referencesAfterFailure = await storages[active].references("repo");
                const mainAfterFailure = referencesAfterFailure.references.find(
                    (reference) => reference.name === "refs/heads/main",
                );
                expect(mainAfterFailure?.commit).toBe(lastCommittedHead);
                // reset local working tree back to lastCommittedHead before continuing
                await run(["reset", "--hard", lastCommittedHead]);
                continue;
            }

            await run(["push", activeRemote, "main"]);
            lastCommittedHead = commit;
            succeededCommits.push(commit);

            // on step 6, pause the push mid-body so open and fetch deterministically meet it in the queue
            if (step === 6) {
                await files.writeTextFile(join(workDirectory, "counter.txt"), "concurrent-push\n");
                await run(["add", "counter.txt"]);
                await run(["commit", "-m", "concurrent push"]);
                const concurrentCommit = (await run(["rev-parse", "HEAD"])).trim();
                const entered = Promise.withResolvers<void>();
                const release = Promise.withResolvers<void>();
                holdNextPush = { entered, release };
                const pushing = run(["push", activeRemote, "main"]);
                await entered.promise;
                const opening = storages[active].open("repo", "read");
                const fetching = run(["ls-remote", activeRemote]);
                release.resolve();
                await Promise.all([pushing, opening, fetching]);
                lastCommittedHead = concurrentCommit;
                succeededCommits.push(concurrentCommit);
            }
        }
    } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`seed '${seeds[0]}' failed after '${steps.join(" -> ")}': ${detail}`, {
            cause: error,
        });
    }

    // verify BOTH storages see the exact final commit and full history of every succeeded push
    for (const storage of storages) {
        const listing = await storage.references("repo");
        const mainReference = listing.references.find(
            (reference) => reference.name === "refs/heads/main",
        );
        expect(mainReference?.commit).toBe(lastCommittedHead);
    }
    const log = (await run(["log", "--format=%H"])).trim().split("\n");
    expect(log).toEqual(succeededCommits.toReversed());
});

test("repack past threshold and retry hydrate", async () => {
    // push once, seed 49 extra packfiles so the next push hits REPACK_PACK_THRESHOLD (50), and test concurrent hydrate retry
    const environment = testHost();
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("destack-git-repack-");
    onTestFinished(() => files.remove(directory, { recursive: true, force: true }));
    const serverOne = join(directory, "server-1");
    const serverTwo = join(directory, "server-2");
    const workDirectory = join(directory, "work");
    const cloneDirectory = join(directory, "clone");
    await files.mkdir(serverOne, { recursive: true });
    await files.mkdir(serverTwo, { recursive: true });
    await files.mkdir(workDirectory, { recursive: true });

    let shouldInjectUpdate = false;
    /** Bucket that triggers a manifest update mid-hydrate once to exercise the ETag retry path. */
    class RacingBucket extends MemoryBucket {
        /** Trigger a concurrent manifest update on the first pack read. */
        override async get(key: string) {
            if (shouldInjectUpdate && key.endsWith(".pack")) {
                shouldInjectUpdate = false;
                // simulate a concurrent repack having already replaced manifest.json and deleted the old pack
                const latest = await super.get("git/space-repack/repo/manifest.json");
                if (latest !== null) {
                    const text = await latest.text();
                    await super.put("git/space-repack/repo/manifest.json", `${text} `, {
                        httpMetadata: { contentType: "application/json" },
                    });
                }

                return null;
            }

            return await super.get(key);
        }
    }

    const bucket = new RacingBucket(environment);
    const primary = new GitStorage(serverOne, environment, bucket, "git/space-repack");
    await primary.create("repo");

    const listener = environment.server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => {
            const url = new URL(request.url);
            const path = url.pathname.replace(/^\/repo\.git/u, "");
            const lease = await primary.open("repo", "write");

            return await primary.serve(lease, path, request);
        },
    });
    onTestFinished(() => listener.stop());
    const remote = `${listener.url.origin}/repo.git`;

    const run = (cwd: string, arguments_: readonly [string, ...string[]]) =>
        Git.run(cwd, arguments_, environment);
    await run(workDirectory, ["init", "--initial-branch=main"]);
    await run(workDirectory, ["config", "user.email", "test@destack.app"]);
    await run(workDirectory, ["config", "user.name", "Destack Test"]);
    await files.writeTextFile(join(workDirectory, "count.txt"), "1\n");
    await run(workDirectory, ["add", "count.txt"]);
    await run(workDirectory, ["commit", "-m", "push 1"]);
    await run(workDirectory, ["push", remote, "main"]);

    // create 49 small empty packfiles in the bare repo so push 2 crosses the 50-pack threshold
    const bareRepository = join(serverOne, "repo.git");
    const packDirectory = join(bareRepository, "objects/pack");
    const initialPack = (await files.readDirectory(packDirectory)).find((entry) =>
        entry.name.endsWith(".pack"),
    );
    if (initialPack === undefined) {
        throw new Error("missing initial pack");
    }
    const baseName = initialPack.name.slice(0, -".pack".length);
    const packBytes = await files.readFile(join(packDirectory, `${baseName}.pack`));
    const indexBytes = await files.readFile(join(packDirectory, `${baseName}.idx`));
    for (let index = 1; index <= 49; index += 1) {
        const fake = `pack-${String(index).padStart(40, "0")}`;
        await files.writeFile(join(packDirectory, `${fake}.pack`), packBytes);
        await files.writeFile(join(packDirectory, `${fake}.idx`), indexBytes);
    }

    await files.writeTextFile(join(workDirectory, "count.txt"), "2\n");
    await run(workDirectory, ["add", "count.txt"]);
    await run(workDirectory, ["commit", "-m", "push 2"]);
    await run(workDirectory, ["push", remote, "main"]);
    const head = (await run(workDirectory, ["rev-parse", "HEAD"])).trim();

    const manifestObject = await bucket.get("git/space-repack/repo/manifest.json");
    if (manifestObject === null) {
        throw new Error("missing manifest");
    }
    const afterManifest = GitManifest.parse(JSON.parse(await manifestObject.text()));
    const packsAfter = afterManifest.packs.filter((name) => name.endsWith(".pack"));

    // hydrate on a second disk while simulating a concurrent manifest update mid-download
    shouldInjectUpdate = true;
    const secondary = new GitStorage(serverTwo, environment, bucket, "git/space-repack");
    const listenerTwo = environment.server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => {
            const url = new URL(request.url);
            const path = url.pathname.replace(/^\/repo\.git/u, "");
            const lease = await secondary.open("repo", "read");

            return await secondary.serve(lease, path, request);
        },
    });
    onTestFinished(() => listenerTwo.stop());
    await run(directory, ["clone", `${listenerTwo.url.origin}/repo.git`, cloneDirectory]);
    const clonedHead = (await run(cloneDirectory, ["rev-parse", "HEAD"])).trim();
    const commitCount = (await run(cloneDirectory, ["rev-list", "--count", "HEAD"])).trim();

    expect({
        packsAfterCount: packsAfter.length,
        clonedHead,
        commitCount,
        retriedAfterConcurrentUpdate: !shouldInjectUpdate,
    }).toEqual({
        packsAfterCount: 1,
        clonedHead: head,
        commitCount: "2",
        retriedAfterConcurrentUpdate: true,
    });
});

test("compare a snapshot with a bucket", async () => {
    // set up a bucket-backed server, a cold peer on an empty disk, and a working tree
    const environment = testHost();
    const { files } = environment;
    const directory = await files.makeTemporaryDirectory("destack-git-lacks-");
    onTestFinished(() => files.remove(directory, { recursive: true, force: true }));
    const serverDirectory = join(directory, "server");
    const coldDirectory = join(directory, "cold");
    const workDirectory = join(directory, "work");
    await files.mkdir(serverDirectory, { recursive: true });
    await files.mkdir(coldDirectory, { recursive: true });
    await files.mkdir(workDirectory, { recursive: true });

    const bucket = new MemoryBucket(environment);
    const storage = new GitStorage(serverDirectory, environment, bucket, "git/space-lacks");
    await storage.create("repo");
    const lease = await storage.open("repo", "write");
    const listener = environment.server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => {
            const url = new URL(request.url);
            const path = url.pathname.replace(/^\/repo\.git/u, "");

            return storage.serve(lease, path, request);
        },
    });
    onTestFinished(() => listener.stop(true));
    const remoteUrl = `${listener.url.origin}/repo.git`;

    // push an initial commit and snapshot it
    const run = (arguments_: readonly [string, ...string[]]) =>
        Git.run(workDirectory, arguments_, environment);
    await run(["init", "--initial-branch=main"]);
    await run(["config", "user.email", "test@destack.app"]);
    await run(["config", "user.name", "Destack Test"]);
    await files.writeTextFile(join(workDirectory, "file.txt"), "v1\n");
    await run(["add", "file.txt"]);
    await run(["commit", "-m", "v1"]);
    await run(["remote", "add", "origin", remoteUrl]);
    await run(["push", "origin", "main"]);
    const store = new MemoryContentStore(environment.crypto);
    const firstSnapshot = (await storage.snapshot("repo", store)) ?? {};

    // equal refs answer false on a cold disk without hydrating
    const cold = new GitStorage(coldDirectory, environment, bucket, "git/space-lacks");
    const lacksEqual = await cold.lacks("repo", firstSnapshot, store, "2026-12-30");

    // push a second commit and snapshot it, then compare both snapshots on a fresh cold disk
    await files.writeTextFile(join(workDirectory, "file.txt"), "v2\n");
    await run(["add", "file.txt"]);
    await run(["commit", "-m", "v2"]);
    await run(["push", "origin", "main"]);
    const secondSnapshot = (await storage.snapshot("repo", store)) ?? {};
    const lacksOlderAfterPush = await cold.lacks("repo", firstSnapshot, store, "2026-12-30");

    // delete a branch that was present in a snapshot: lacks must hydrate and report true
    await run(["checkout", "-b", "feature"]);
    await files.writeTextFile(join(workDirectory, "feature.txt"), "f\n");
    await run(["add", "feature.txt"]);
    await run(["commit", "-m", "feature"]);
    await run(["push", "origin", "feature"]);
    const featureSnapshot = (await storage.snapshot("repo", store)) ?? {};
    await run(["push", "origin", ":feature"]);
    const lacksDeletedBranch = await cold.lacks("repo", featureSnapshot, store, "2026-12-30");
    const lacksCurrent = await cold.lacks("repo", secondSnapshot, store, "2026-12-30");

    expect({
        lacksEqual,
        lacksOlderAfterPush,
        lacksDeletedBranch,
        lacksCurrent,
    }).toEqual({
        lacksEqual: false,
        lacksOlderAfterPush: false,
        lacksDeletedBranch: true,
        lacksCurrent: false,
    });
});

test("heal repository creation after a bucket failure", async () => {
    // fail the first bucket write during create, then succeed on retry
    const environment = testHost();
    const root = await environment.files.makeTemporaryDirectory("destack-git-create-heal-");
    onTestFinished(() => environment.files.remove(root, { recursive: true, force: true }));
    let shouldFail = true;
    /** Memory bucket failing the first put to simulate a transient upload error. */
    class FailOnceBucket extends MemoryBucket {
        /** Fail the first upload, then delegate to the parent bucket. */
        override async put(...arguments_: Parameters<MemoryBucket["put"]>) {
            if (shouldFail) {
                shouldFail = false;
                throw new Error("simulated bucket write failure");
            }

            return await super.put(...arguments_);
        }
    }
    const bucket = new FailOnceBucket(environment);
    const storage = new GitStorage(root, environment, bucket, "git/heal");

    // first create leaves the local repository without a manifest; second create heals it
    await expect(storage.create("repo")).rejects.toThrow("simulated bucket write failure");
    const listedAfterFailure = await storage.list();
    await storage.create("repo");
    const listedAfterRetry = await storage.list();

    expect({ listedAfterFailure, listedAfterRetry }).toEqual({
        listedAfterFailure: [],
        listedAfterRetry: ["repo"],
    });
});

test("finish a paused clone beside a push and hydration", async () => {
    // serve two servers sharing one bucket, with a proxy that pauses the first upload-pack stream
    const environment = testHost();
    const { files } = environment;
    const root = await files.makeTemporaryDirectory("destack-git-concurrent-clone-");
    onTestFinished(() => files.remove(root, { recursive: true, force: true }));
    const directoryA = join(root, "server-a");
    const directoryB = join(root, "server-b");
    const workDirectory = join(root, "work");
    const cloneOneDirectory = join(root, "clone-1");
    const cloneTwoDirectory = join(root, "clone-2");
    await Promise.all([
        files.mkdir(directoryA, { recursive: true }),
        files.mkdir(directoryB, { recursive: true }),
        files.mkdir(workDirectory, { recursive: true }),
    ]);

    const bucket = new MemoryBucket(environment);
    const storageA = new GitStorage(directoryA, environment, bucket, "git/concurrent");
    const storageB = new GitStorage(directoryB, environment, bucket, "git/concurrent");
    await storageA.create("repo");

    const paused = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let shouldPauseNextUpload = false;

    const listenerA = environment.server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => {
            const url = new URL(request.url);
            const path = url.pathname.replace(/^\/repo\.git/u, "");
            const lease = await storageA.open("repo", "write");
            const response = await storageA.serve(lease, path, request);
            if (shouldPauseNextUpload && path === "/git-upload-pack" && response.body !== null) {
                shouldPauseNextUpload = false;
                const reader = response.body.getReader();
                const stream = new ReadableStream<Uint8Array>({
                    async pull(controller) {
                        const first = await reader.read();
                        if (first.done) {
                            controller.close();

                            return;
                        }
                        controller.enqueue(first.value);
                        paused.resolve();
                        await release.promise;
                        while (true) {
                            const next = await reader.read();
                            if (next.done) {
                                controller.close();

                                return;
                            }
                            controller.enqueue(next.value);
                        }
                    },
                });

                return new Response(stream, {
                    status: response.status,
                    headers: response.headers,
                });
            }

            return response;
        },
    });
    const listenerB = environment.server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => {
            const lease = await storageB.open("repo", "write");

            return await storageB.serve(
                lease,
                new URL(request.url).pathname.replace(/^\/repo\.git/u, ""),
                request,
            );
        },
    });
    onTestFinished(() => listenerA.stop(true));
    onTestFinished(() => listenerB.stop(true));

    // push an initial commit to server A
    const run = (directory: string, arguments_: readonly [string, ...string[]]) =>
        Git.run(directory, arguments_, environment);
    await run(workDirectory, ["init", "--initial-branch=main"]);
    await run(workDirectory, ["config", "user.email", "test@destack.app"]);
    await run(workDirectory, ["config", "user.name", "Destack Test"]);
    await files.writeTextFile(join(workDirectory, "file.txt"), "v1\n");
    await run(workDirectory, ["add", "file.txt"]);
    await run(workDirectory, ["commit", "-m", "v1"]);
    await run(workDirectory, ["push", `${listenerA.url.origin}/repo.git`, "main"]);

    // start clone 1 on server A and pause its upload-pack mid-stream
    shouldPauseNextUpload = true;
    const cloningOne = run(root, ["clone", `${listenerA.url.origin}/repo.git`, cloneOneDirectory]);
    await paused.promise;

    // push v2 to server B and complete clone 2 on server A (triggering in-place hydration)
    await files.writeTextFile(join(workDirectory, "file.txt"), "v2\n");
    await run(workDirectory, ["add", "file.txt"]);
    await run(workDirectory, ["commit", "-m", "v2"]);
    await run(workDirectory, ["push", `${listenerB.url.origin}/repo.git`, "main"]);
    await run(root, ["clone", `${listenerA.url.origin}/repo.git`, cloneTwoDirectory]);

    // resume clone 1 and verify both clones pass git fsck
    release.resolve();
    await cloningOne;
    await run(cloneOneDirectory, ["fsck", "--full"]);
    await run(cloneTwoDirectory, ["fsck", "--full"]);
    const oneContent = (await files.readTextFile(join(cloneOneDirectory, "file.txt"))).trim();
    const twoContent = (await files.readTextFile(join(cloneTwoDirectory, "file.txt"))).trim();

    expect({ oneContent, twoContent }).toEqual({
        oneContent: "v1",
        twoContent: "v2",
    });
});

test("retry bucket upload when restore fails after writing local refs", async () => {
    // set up a bucket that fails the first manifest upload during restore
    const environment = testHost();
    const { files } = environment;
    const root = await files.makeTemporaryDirectory("destack-git-restore-retry-");
    onTestFinished(() => files.remove(root, { recursive: true, force: true }));
    const serverOne = join(root, "server-1");
    const serverTwo = join(root, "server-2");
    const workDirectory = join(root, "work");
    await files.mkdir(serverOne, { recursive: true });
    await files.mkdir(serverTwo, { recursive: true });
    await files.mkdir(workDirectory, { recursive: true });

    let shouldFailManifestPut = false;
    /** Bucket that injects one transient error on manifest.json upload. */
    class FlakyManifestBucket extends MemoryBucket {
        /** Reject the first manifest upload when armed. */
        override async put(
            key: string,
            value: Parameters<MemoryBucket["put"]>[1],
            options?: Parameters<MemoryBucket["put"]>[2],
        ) {
            if (shouldFailManifestPut && key.endsWith("/manifest.json")) {
                shouldFailManifestPut = false;
                throw new Error("simulated manifest upload failure");
            }

            return await super.put(key, value, options);
        }
    }

    const bucket = new FlakyManifestBucket(environment);
    const primary = new GitStorage(serverOne, environment, bucket, "git/space-restore-retry");
    await primary.create("repo");

    // push one commit so the repo has an initial manifest in the bucket
    const listener = environment.server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => {
            const lease = await primary.open("repo", "write");

            return await primary.serve(
                lease,
                new URL(request.url).pathname.replace(/^\/repo\.git/u, ""),
                request,
            );
        },
    });
    onTestFinished(() => listener.stop(true));
    const run = (directory: string, arguments_: readonly [string, ...string[]]) =>
        Git.run(directory, arguments_, environment);
    await run(workDirectory, ["init", "--initial-branch=main"]);
    await run(workDirectory, ["config", "user.email", "test@destack.app"]);
    await run(workDirectory, ["config", "user.name", "Destack Test"]);
    await files.writeTextFile(join(workDirectory, "file.txt"), "v1\n");
    await run(workDirectory, ["add", "file.txt"]);
    await run(workDirectory, ["commit", "-m", "v1"]);
    await run(workDirectory, ["push", `${listener.url.origin}/repo.git`, "main"]);
    // snapshot a second branch from a separate repository so restore adds a missing ref
    const sourceDirectory = join(root, "source");
    await files.mkdir(sourceDirectory, { recursive: true });
    const sourceStorage = new GitStorage(sourceDirectory, environment);
    await sourceStorage.create("repo");
    const sourceListener = environment.server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => {
            const lease = await sourceStorage.open("repo", "write");

            return await sourceStorage.serve(
                lease,
                new URL(request.url).pathname.replace(/^\/repo\.git/u, ""),
                request,
            );
        },
    });
    onTestFinished(() => sourceListener.stop(true));
    await run(workDirectory, [
        "push",
        `${sourceListener.url.origin}/repo.git`,
        "main:refs/heads/restored",
    ]);
    const store = new MemoryContentStore(environment.crypto);
    const snapshot = (await sourceStorage.snapshot("repo", store)) ?? {};

    // restore the new ref while the bucket upload fails, then retry restore
    shouldFailManifestPut = true;
    await expect(primary.restore("repo", snapshot, store, "2026-12-30")).rejects.toThrow(
        "simulated manifest upload failure",
    );
    await primary.restore("repo", snapshot, store, "2026-12-30");

    // verify a fresh server hydrating from the bucket sees the restored ref
    const secondary = new GitStorage(serverTwo, environment, bucket, "git/space-restore-retry");
    const listing = await secondary.references("repo");
    const names = listing.references.map((reference) => reference.name).toSorted();
    expect(names).toEqual(["refs/heads/main", "refs/heads/restored"]);
});
