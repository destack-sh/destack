import { expect, refusal, test } from "@destack/test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { testSimulation } from "@destack/object/test";
import { testHost } from "@destack/test/host";
import {
    type ContentStore,
    MemoryContentStore,
    ResourceId,
    ResourceRecord,
} from "@destack/resource";
import { type Digest, nth, present, schema } from "@destack/schema";
import { GitLease, gitProvider, GitStorage, RepositorySnapshot } from "../host/index.ts";
import { GitAdvertisement, GitReference, GitStorageKind } from "./index.ts";
import { advertise, git, History, temporary, Worktree } from "../test/index.ts";

/** The host the local repositories live on, a world's node over the host's files and git. */
const host = testSimulation().environment("storage");

/** A process's count of flushes to the device, as git traces it. */
const FLUSH = schema.looseObject({
    event: schema.literal("counter"),
    name: schema.literal("hardware-flush"),
    count: schema.int(),
});

/** Ask a repository's advertisement of a Git service as a Git client does. */
function ask(service: string): Request {
    return new Request(`https://forge.test/info/refs?service=${service}`);
}

test("manage a local repository", async () => {
    const storage = new GitStorage(await temporary("destack-storage-"), host);
    const id = "repository-site";

    // create an empty repository with HEAD at a branch that does not exist yet
    const remote = await storage.create(id);
    expect([remote, await storage.references(id)]).toEqual([
        `file://${storage.directory}/repository-site.git`,
        { defaultReference: null, references: [] },
    ]);

    // push a commit and an annotated tag with plain git, list them, and leave them on a second create
    const access = await storage.open(id, "write");
    const worktree = await Worktree.open();
    const commit = await worktree.commit("README.md", "# Site\n");
    const tag = await worktree.tag("v1");
    await worktree.push(access.url, "main", "v1");
    expect([await storage.create(id), access, await storage.references(id)]).toEqual([
        remote,
        { url: remote, mode: "write", headers: {} },
        {
            defaultReference: "refs/heads/main",
            references: [
                { name: "refs/heads/main", object: commit, commit },
                { name: "refs/tags/v1", object: tag, commit },
            ],
        },
    ]);

    // refuse names leaving the directory, and delete the repository twice
    expect(await refusal(storage.create("../escape"))).toEqual([
        "BAD_REQUEST",
        "NAME_INVALID",
        "repository name '../escape' is invalid: must be letters, digits, '_' and '-', starting with a letter or digit",
    ]);
    await storage.delete(id);
    await storage.delete(id);
    expect(await host.files.readDirectory(storage.directory)).toEqual([]);
});

test("sync a small push to the device", async () => {
    // commit one file
    const storage = new GitStorage(await temporary("destack-storage-"), host);
    const remote = await storage.create("repository-synced");
    const worktree = await Worktree.open();
    await worktree.commit("README.md", "# Site\n");

    // push it while git traces its flushes
    const { process, files } = testHost();
    const trace = join(await temporary("destack-trace-"), "events.jsonl");
    const command = ["git", "-C", worktree.directory, "push", "--quiet", remote, "main"] as const;
    const { code } = await process.run(command, {
        variables: { ...process.variables, GIT_TRACE2_EVENT: trace },
    });
    const events = (await files.readTextFile(trace)).trim().split("\n");
    const flushes = events
        .map((line) => FLUSH.safeParse(JSON.parse(line)).data?.count)
        .filter((count) => count !== undefined);

    // expect flushes for the objects, then for the branch, as many as this git version makes
    const isFlushed = flushes.map((count) => count > 0);
    expect({ code, isFlushed }).toEqual({ code: 0, isFlushed: [true, true] });
});

test("serve smart HTTP", async () => {
    const storage = new GitStorage(await temporary("destack-storage-"), host);
    const id = "repository-served";

    // push a commit and a tag into a new repository
    await storage.create(id);
    const worktree = await Worktree.open();
    await worktree.commit("README.md", "# Served\n");
    await worktree.tag("v1");
    await worktree.push((await storage.open(id, "write")).url, "main", "v1");

    // read the upload-pack advertisement as a Git client asks for it, through a read lease
    const read = await storage.open(id, "read");
    const advertised = await storage.serve(read, "/info/refs", ask("git-upload-pack"));
    const body = new Uint8Array(await advertised.arrayBuffer());

    // answer the references the storage lists, and refuse receive-pack to the read lease
    const refused = await storage.serve(read, "/info/refs", ask("git-receive-pack"));
    expect([
        advertised.status,
        advertised.headers.get("content-type"),
        GitAdvertisement.parse(body),
        refused.status,
    ]).toEqual([
        200,
        "application/x-git-upload-pack-advertisement",
        await storage.references(id),
        403,
    ]);
});

test("parse reference advertisements", async () => {
    // write a branch, an annotated tag and a tag of that tag into a local repository
    const storage = new GitStorage(await temporary("destack-storage-"), host);
    const repository = fileURLToPath(await storage.create("repository-advertised"));
    const history = new History();
    const commit = history.commit("main", "README.md", "# Site\n");
    const tag = history.tag("v1", commit);
    history.tag("signed", tag);
    const [main, v1, signed] = await history.write(repository);

    // read every reference with the commit it resolves to, as the local storage lists them too
    const listing = GitAdvertisement.parse(await advertise(repository));
    expect(listing).toEqual({
        defaultReference: "refs/heads/main",
        references: [
            { name: "refs/heads/main", object: main, commit: main },
            { name: "refs/tags/signed", object: signed, commit: main },
            { name: "refs/tags/v1", object: v1, commit: main },
        ],
    });
    expect(await storage.references("repository-advertised")).toEqual(listing);
});

test("check out one commit", async () => {
    // write two commits on main into a local repository
    const storage = new GitStorage(await temporary("destack-storage-"), host);
    const remote = await storage.create("repository-leased");
    const history = new History();
    history.commit("main", "README.md", "# Site\n");
    history.commit("main", "README.md", "# Site, again\n");
    const written = await history.write(fileURLToPath(remote));
    const first = nth(written, 0);

    // check the first commit out through a read lease, alone
    const lease = await storage.open("repository-leased", "read");
    const directory = await temporary("destack-leased-");
    await GitLease.checkout(lease, first, directory, host, new AbortController().signal);
    expect([
        await host.files.readTextFile(join(directory, "README.md")),
        await git(directory, "rev-parse", "HEAD"),
        await git(directory, "rev-list", "--count", "HEAD"),
    ]).toEqual(["# Site\n", first, "1"]);
});

test("point checkout references", async () => {
    // push two commits on main into a local repository
    const storage = new GitStorage(await temporary("destack-storage-"), host);
    await storage.create("repository-checkout");
    const lease = await storage.open("repository-checkout", "write");
    const worktree = await Worktree.open();
    const first = await worktree.commit("README.md", "# Site\n");
    const second = await worktree.commit("README.md", "# Site, again\n");
    await worktree.push(lease.url, "main");

    // point the checkout's reference at the second commit, then back at the first one
    const reference = GitReference.checkout("machine-1", "checkout-1");
    const signal = new AbortController().signal;
    await GitLease.set(lease, worktree.directory, reference, second, host, signal);
    await GitLease.set(lease, worktree.directory, reference, first, host, signal);

    // list the checkout's reference at the first commit beside main at the second
    expect(await storage.references("repository-checkout")).toEqual({
        defaultReference: "refs/heads/main",
        references: [
            { name: "refs/checkouts/machine-1/checkout-1", object: first, commit: first },
            { name: "refs/heads/main", object: second, commit: second },
        ],
    });
});

test("move a branch forward alone", async () => {
    // commit twice in one working tree, and once elsewhere on its first commit
    const storage = new GitStorage(await temporary("destack-storage-"), host);
    await storage.create("repository-branch");
    const lease = await storage.open("repository-branch", "write");
    const worktree = await Worktree.open();
    const signal = new AbortController().signal;
    const advance = (tree: Worktree, commit: string) =>
        GitLease.advance(lease, tree.directory, "main", commit, host, signal);
    const first = await worktree.commit("README.md", "# Site\n");
    const created = await advance(worktree, first);
    const clone = await Worktree.clone(lease.url);
    const second = await worktree.commit("README.md", "# Site, again\n");
    const other = await clone.commit("other.md", "# Other\n");

    // create it, move it, push it again, and refuse an earlier commit and one beside it
    expect([
        created,
        await advance(worktree, second),
        await advance(worktree, second),
        await advance(worktree, first),
        await advance(clone, other),
        (await storage.references("repository-branch")).references,
    ]).toEqual([
        true,
        true,
        true,
        false,
        false,
        [{ name: "refs/heads/main", object: second, commit: second }],
    ]);
});

test("read checkout machines", () => {
    expect([
        GitReference.machine(GitReference.checkout("machine-1", "checkout-1")),
        GitReference.machine("refs/checkouts/checkout-1"),
        GitReference.machine("refs/checkouts/machine-1/checkout-1/more"),
        GitReference.machine("refs/heads/main"),
        GitReference.machine("refs/tags/v1"),
    ]).toEqual(["machine-1", undefined, undefined, undefined, undefined]);
});

/** Read a repository's references and every object they reach, once git found it whole. */
async function contentOf(storage: GitStorage, id: string) {
    // check every object
    const path = join(storage.directory, `${id}.git`);
    await git(path, "fsck", "--full", "--strict", "--no-dangling");

    return {
        head: await git(path, "symbolic-ref", "HEAD"),
        references: await git(path, "for-each-ref", "--format=%(refname) %(objectname)"),
        objects: (await git(path, "rev-list", "--objects", "--all")).split("\n").toSorted(),
    };
}

/** Store a repository with packed history, a loose commit, a branch and an annotated tag. */
async function openRepository(directory?: string) {
    // push two commits and pack them
    const storage = new GitStorage(directory ?? (await temporary("destack-storage-")), host);
    const id = "repository-site";
    const remote = await storage.create(id);
    const path = join(storage.directory, `${id}.git`);
    const worktree = await Worktree.open();
    await worktree.commit("README.md", "# Site\n");
    await worktree.tag("v1");
    await worktree.push(remote, "main", "main:refs/heads/draft", "v1");
    await git(path, "repack", "-a", "-d", "--quiet");

    // push a commit that stays loose
    await worktree.commit("page.md", "# Page\n");
    await worktree.push(remote, "main");
    const store = new MemoryContentStore(host.crypto);

    return { storage, id, remote, path, worktree, store };
}

test("snapshot and restore a repository", async () => {
    // restore a snapshot as a new repository, and take the same one again
    const { storage, id, remote, worktree, store } = await openRepository();
    const before = await contentOf(storage, id);
    const digest = await storage.snapshot(id, store);
    const target = new GitStorage(await temporary("destack-storage-"), host);
    await target.restore(id, digest, store);
    expect([await contentOf(target, id), await storage.snapshot(id, store)]).toEqual([
        before,
        digest,
    ]);

    // drop the index of a restored pack, as an interrupted write leaves it
    const packs = join(target.directory, `${id}.git`, "objects", "pack");
    const index = (await host.files.readDirectory(packs)).find(({ name }) => name.endsWith(".idx"));
    await host.files.remove(join(packs, present(index, "a pack's index").name), { force: true });
    await target.restore(id, digest, store);
    const files = (await host.files.readDirectory(packs)).map(({ name }) => name);
    expect([await contentOf(target, id), files.filter((name) => name.endsWith(".keep"))]).toEqual([
        before,
        [],
    ]);

    // move, delete and add branches, one below the name of a deleted one
    await worktree.commit("README.md", "# Changed\n");
    await worktree.push(remote, "main", ":refs/heads/draft", ":refs/tags/v1");
    await worktree.push(remote, "main:refs/heads/draft/two", "main:refs/heads/other");
    await storage.restore(id, digest, store);
    expect([
        await contentOf(storage, id),
        await host.files.readDirectory(storage.directory),
    ]).toEqual([before, [{ name: `${id}.git`, kind: "directory" }]]);
});

test("snapshot and restore an empty repository", async () => {
    const storage = new GitStorage(await temporary("destack-storage-"), host);
    const store = new MemoryContentStore(host.crypto);
    await storage.create("repository-empty");
    await storage.restore("copy", await storage.snapshot("repository-empty", store), store);

    expect([await storage.list(), await storage.references("copy")]).toEqual([
        ["copy", "repository-empty"],
        { defaultReference: null, references: [] },
    ]);
});

test("snapshot a repository while pushes and repacks change it", async () => {
    // push commits and repack while snapshots run
    const { storage, id, remote, path, worktree, store } = await openRepository();
    const push = async () => {
        for (let index = 0; index < 6; index++) {
            await worktree.commit("page.md", `# Page ${index}\n`);
            await worktree.push(remote, "main", `main:refs/heads/branch-${index}`);
            await git(path, "repack", "-a", "-d", "--quiet");
        }
    };
    const pushed = push();
    const digests: Digest[] = [];
    for (let index = 0; index < 4; index++) {
        digests.push(await storage.snapshot(id, store));
    }
    await pushed;

    // find each of them whole
    const target = new GitStorage(await temporary("destack-storage-"), host);
    for (const [index, digest] of digests.entries()) {
        await target.restore(`copy-${index}`, digest, store);
        const { references } = await RepositorySnapshot.read(store, digest);
        const listed = Object.entries(references).map(([name, object]) => `${name} ${object}`);
        expect((await contentOf(target, `copy-${index}`)).references).toBe(listed.join("\n"));
    }
});

test("leave the references of a repository whose restore stops", async () => {
    // snapshot a repository, and store another one under its name
    const { storage, id, store } = await openRepository();
    const before = await contentOf(storage, id);
    const digest = await storage.snapshot(id, store);
    const target = new GitStorage(await temporary("destack-storage-"), host);
    const other = await Worktree.open();
    await other.commit("other.md", "# Other\n");
    await other.push(await target.create(id), "main");
    const earlier = await contentOf(target, id);

    // stop within the last pack
    const stopping: Pick<ContentStore, "read" | "batch"> = {
        read: (blob) => store.read(blob),
        async *batch(blobs) {
            for await (const entry of store.batch(blobs)) {
                const isLast = entry.digest === blobs.at(-1);
                yield isLast ? { ...entry, body: broken(entry.body) } : entry;
            }
        },
    };
    const failure = await target.restore(id, digest, stopping).catch((error: unknown) => error);
    const stopped = await contentOf(target, id);
    await target.restore(id, digest, store);

    expect([failure, stopped, await contentOf(target, id)]).toEqual([
        new Error("source stopped"),
        earlier,
        before,
    ]);
});

test("restore a pack that a repack removes meanwhile", async () => {
    // restore a repository, then drop its references and one of its packs
    const { storage, id, store } = await openRepository();
    const before = await contentOf(storage, id);
    const digest = await storage.snapshot(id, store);
    const target = new GitStorage(await temporary("destack-storage-"), host);
    await target.restore(id, digest, store);
    const path = join(target.directory, `${id}.git`);
    for (const reference of (await git(path, "for-each-ref", "--format=%(refname)")).split("\n")) {
        await git(path, "update-ref", "-d", reference);
    }
    const directory = join(path, "objects", "pack");
    const names = (await host.files.readDirectory(directory)).map(({ name }) => name).toSorted();
    const remove = async (pack: string) => {
        for (const name of names.filter((each) => each.startsWith(pack))) {
            await host.files.remove(join(directory, name), { force: true });
        }
    };
    const [first, second] = names
        .filter((name) => name.endsWith(".pack"))
        .map((name) => name.slice(0, -".pack".length));
    await remove(present(first, "the first pack"));

    // remove the other one once the restore reads the first
    const read: number[] = [];
    await target.restore(id, digest, {
        read: (blob) => store.read(blob),
        async *batch(blobs) {
            read.push(blobs.length);
            if (read.length === 1) {
                await remove(present(second, "the second pack"));
            }
            yield* store.batch(blobs);
        },
    });
    expect([read, await contentOf(target, id)]).toEqual([[1, 2], before]);
});

test("leave a repository deleted during a push deleted", async () => {
    // push while the repository is deleted, whichever of them ends first
    const { storage, id, remote, worktree } = await openRepository();
    await worktree.commit("page.md", "# Late\n");
    await Promise.all([worktree.push(remote, "main").catch(() => undefined), storage.delete(id)]);

    expect([await storage.list(), await host.files.readDirectory(storage.directory)]).toEqual([
        [],
        [],
    ]);
});

test("remove what a stopped process left", async () => {
    // leave a directory of each verb and a marked pack beside a repository
    const root = await temporary("destack-storages-");
    await host.files.mkdir(join(root, "storage"));
    const { storage, id, path } = await openRepository(join(root, "storage"));
    const before = await contentOf(storage, id);
    for (const name of [".create-a", ".delete-b", ".snapshot-c"]) {
        await host.files.mkdir(join(storage.directory, name));
        await host.files.writeTextFile(join(storage.directory, name, "file"), "");
    }
    await host.files.writeTextFile(join(path, "objects", "pack", "pack-a.keep"), "");
    await GitStorage.clean(root, host);

    const packs = await host.files.readDirectory(join(path, "objects", "pack"));
    expect({
        content: await contentOf(storage, id),
        directories: await host.files.readDirectory(storage.directory),
        marks: packs.filter(({ name }) => name.endsWith(".keep")),
    }).toEqual({
        content: before,
        directories: [{ name: `${id}.git`, kind: "directory" }],
        marks: [],
    });
});

test("copy and restore the repositories of a storage", async () => {
    // store two repositories
    const root = await temporary("destack-storages-");
    const record = ResourceRecord.of(GitStorageKind, {
        id: ResourceId.parse("git-01a2bc6d-78a5-7000-8000-000000000000"),
        scope: "space",
        spec: {},
        reference: null,
    });
    await host.files.mkdir(join(root, record.id));
    const { storage, id, path, store } = await openRepository(join(root, record.id));
    const before = await contentOf(storage, id);
    await storage.create("repository-other");
    await host.files.rename(path, join(storage.directory, "repository-a.git"));

    // delete the later one while a snapshot copies the first
    const provider = gitProvider(root, {}, host);
    const deleting: ContentStore = {
        read: (blob) => store.read(blob),
        batch: (blobs) => store.batch(blobs),
        fetch: (blobs, source) => store.fetch(blobs, source),
        missing: (blobs) => store.missing(blobs),
        write: async (body) => {
            await storage.delete("repository-other");

            return store.write(body);
        },
    };
    const digest = await provider.snapshot.snapshot(record, [], deleting);

    // restore the storage over a repository the snapshot lacks
    await storage.create("repository-new");
    await storage.delete("repository-a");
    await provider.snapshot.restore(record, [], digest, store);
    expect([await storage.list(), await contentOf(storage, "repository-a")]).toEqual([
        ["repository-a"],
        before,
    ]);
});

/** Read the first bytes of a body, then fail. */
async function* broken(body: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
    for await (const chunk of body) {
        yield chunk.slice(0, 20);
        throw new Error("source stopped");
    }
}
