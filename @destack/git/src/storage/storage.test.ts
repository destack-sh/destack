import { expect, refusal, test } from "@destack/test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { testSimulation } from "@destack/object/test";
import { testHost } from "@destack/test/host";
import { nth, schema } from "@destack/schema";
import { GitLease, GitStorage } from "../host/index.ts";
import { GitAdvertisement, GitReference } from "./index.ts";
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

test("refuse a forced push to a branch", async () => {
    // push two commits, then force the branch back to the first one
    const storage = new GitStorage(await temporary("destack-storage-"), host);
    const remote = await storage.create("site");
    const worktree = await Worktree.open();
    const first = await worktree.commit("README.md", "one\n");
    const second = await worktree.commit("README.md", "two\n");
    await worktree.push(remote, "main", "main:refs/heads/draft");
    const forced = await worktree.push(remote, `+${first}:refs/heads/draft`).then(
        () => "accepted",
        () => "refused",
    );
    const listed = async () =>
        (await storage.references("site")).references.map(({ name, object }) => [name, object]);
    expect([forced, await listed()]).toEqual([
        "refused",
        [
            ["refs/heads/draft", second],
            ["refs/heads/main", second],
        ],
    ]);

    // delete it, as a deletion is no forced push
    await worktree.push(remote, ":refs/heads/draft");
    expect(await listed()).toEqual([["refs/heads/main", second]]);
});
