import { GitAuthor } from "@destack/git";
import { join } from "node:path";
import { testSimulation } from "@destack/object/test";
import { expect, onTestFinished, test } from "@destack/test";
import { MachineError } from "../../../error/index.ts";
import { WorkingTree } from "../object/index.ts";
import { Git } from "./git.ts";
import { PackageId } from "@destack/package";

/** The name of the universe's remote in the working trees, its host. */
const REMOTE = "destack.localhost";

/** The author of the snapshot commits. */
const AUTHOR = GitAuthor.of({ name: "Ada", handle: "ada" });

/** The JSON Schema address of the fixtures' definitions. */
const SCHEMA = "https://destack.app/schemas/destack.json";

/** The package a fixture workspace's member declares. */
const SITE = PackageId.parse("package-00000000-0000-7000-8000-00000000a001");

/** The root of the fixture's working tree. */
const ROOT = "/work/repository";

/** The host the fixture's working trees live on, a world's node over the host's files and Git. */
const host = testSimulation().environment("git");

/** The host's files. */
const { files } = host;

/** Resolve a package directory, or catch its refusal. */
function locate(directory: string): unknown {
    try {
        return WorkingTree.package(ROOT, directory);
    } catch (error) {
        return error;
    }
}

test("normalize package directories", () => {
    const outside = MachineError.of(
        "OUTSIDE_CHECKOUT_INVALID",
        "package directory is invalid: outside the checkout",
    );

    // record the path below the root with forward slashes and refuse escapes
    expect([
        locate("./pkg/"),
        locate("."),
        locate("packages/../pkg"),
        locate("../x"),
        locate("/elsewhere/pkg"),
        locate(join(ROOT, "pkg")),
    ]).toEqual([
        { path: join(ROOT, "pkg"), directory: "pkg" },
        { path: ROOT, directory: "." },
        { path: join(ROOT, "pkg"), directory: "pkg" },
        outside,
        outside,
        { path: join(ROOT, "pkg"), directory: "pkg" },
    ]);
});

/** Run Git in a fixture working tree as a fixed author, returning its trimmed output. */
async function git(directory: string, ...command: readonly string[]): Promise<string> {
    const child = host.process.spawn(
        [
            "git",
            "-C",
            directory,
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@destack.test",
            ...command,
        ],
        { stdout: "pipe", stderr: "pipe" },
    );
    const [code, output, error] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
    ]);
    expect(code, error).toBe(0);

    return output.trim();
}

test("find members declaring a package", async () => {
    // lay out a workspace whose root holds settings alone and whose member declares a package
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-checkout-"));
    onTestFinished(() => files.remove(root, { recursive: true }));
    await files.writeTextFile(
        join(root, "bun.lock"),
        `{
  "lockfileVersion": 1,
  "workspaces": {
    "": { "name": "@example/workspace" },
    "site": { "name": "@example/site" },
  },
  "packages": {},
}
`,
    );
    await files.writeTextFile(
        join(root, "destack.json"),
        JSON.stringify({ $schema: SCHEMA, workspace: {} }),
    );
    await files.mkdir(join(root, "site"), { recursive: true });
    await files.writeTextFile(
        join(root, "site/destack.json"),
        JSON.stringify({ $schema: SCHEMA, id: SITE, role: "app", language: "typescript" }),
    );

    // list the member alone and find it by its package
    const reader = new Git(host);
    expect({
        members: await reader.members(root),
        member: await reader.member(root, SITE),
    }).toEqual({ members: ["site"], member: join(root, "site") });
});

test("skip what Git ignores", async () => {
    // ignore a build directory and a log file in a new working tree
    const root = await files.realPath(await files.makeTemporaryDirectory("destack-checkout-"));
    onTestFinished(() => files.remove(root, { recursive: true }));
    await git(root, "init", "--quiet", "--initial-branch=main");
    await files.writeTextFile(join(root, ".gitignore"), "target/\n*.log\n");
    await files.mkdir(join(root, "target/releases"), { recursive: true });
    await files.writeTextFile(join(root, "target/releases/store.db"), "");
    await files.writeTextFile(join(root, "serve.log"), "");
    await files.writeTextFile(join(root, "main.ts"), "export {};\n");

    // list the ignored paths, then check sources, builds and Git's own files against them
    const ignored = await new Git(host).ignored(root);
    const paths = ["main.ts", "target/releases/store.db", "target", "serve.log", ".git/index"];
    expect({
        ignored,
        skipped: paths.filter((path) => WorkingTree.isIgnored(path, ignored)),
    }).toEqual({
        ignored: ["serve.log", "target/"],
        skipped: ["target/releases/store.db", "target", "serve.log", ".git/index"],
    });
});

test("snapshot a working tree", async () => {
    // commit one file into a new working tree
    const repository = await files.realPath(
        await files.makeTemporaryDirectory("destack-checkout-"),
    );
    onTestFinished(() => files.remove(repository, { recursive: true }));
    await git(repository, "init", "--quiet", "--initial-branch=main");
    await git(repository, "config", "user.name", "Ada");
    await git(repository, "config", "user.email", "ada@example.com");
    await files.writeTextFile(join(repository, "README.md"), "# Site\n");
    await git(repository, "add", "README.md");
    await git(repository, "commit", "--quiet", "--message=Add README");
    const head = await git(repository, "rev-parse", "HEAD");
    const clean = await new Git(host).snapshot(repository, "Snapshot", AUTHOR);

    // change the committed file, add an untracked one, and snapshot again
    await files.writeTextFile(join(repository, "README.md"), "# Changed\n");
    await files.writeTextFile(join(repository, "new.ts"), "export {};\n");
    const changed = await new Git(host).snapshot(repository, "Snapshot", AUTHOR);
    const read = (path: string) => git(repository, "show", `${changed}:${path}`);

    // resolve the root from a directory inside and refuse a relative one
    const root = await new Git(host).root(repository, REMOTE);
    const relative = await new Git(host)
        .root("repository", REMOTE)
        .catch((error: unknown) => error);

    // leave HEAD and the real index unchanged, and commit the snapshot on HEAD with both files
    expect([
        clean,
        await git(repository, "rev-parse", `${changed}^`),
        await read("README.md"),
        await read("new.ts"),
        await git(repository, "rev-parse", "HEAD"),
        await git(repository, "status", "--porcelain"),
        root,
        relative,
    ]).toEqual([
        head,
        head,
        "# Changed",
        "export {};",
        head,
        "M README.md\n?? new.ts",
        { directory: repository, root: repository, remote: null },
        MachineError.of(
            "RELATIVE_DIRECTORY_INVALID",
            "checkout directory is invalid: must be absolute",
        ),
    ]);
});

test("release only committed working trees", async () => {
    // commit one file into a new working tree
    const repository = await files.realPath(
        await files.makeTemporaryDirectory("destack-checkout-"),
    );
    onTestFinished(() => files.remove(repository, { recursive: true }));
    await git(repository, "init", "--quiet", "--initial-branch=main");
    await git(repository, "config", "user.name", "Ada");
    await git(repository, "config", "user.email", "ada@example.com");
    await files.writeTextFile(join(repository, "README.md"), "# Site\n");
    await git(repository, "add", "README.md");
    await git(repository, "commit", "--quiet", "--message=Add README");

    // change the committed file and add an untracked one, then commit both
    await files.writeTextFile(join(repository, "README.md"), "# Changed\n");
    await files.writeTextFile(join(repository, "new.ts"), "export {};\n");
    const refused = await new Git(host).release(repository).catch((error: unknown) => error);
    await git(repository, "add", "README.md", "new.ts");
    await git(repository, "commit", "--quiet", "--message=Change README");
    const head = await git(repository, "rev-parse", "HEAD");

    // detach HEAD after releasing it on its branch
    const released = await new Git(host).release(repository);
    await git(repository, "switch", "--quiet", "--detach");
    const detached = await new Git(host).release(repository).catch((error: unknown) => error);

    // refuse both uncommitted files, answer HEAD on its branch, then refuse it detached
    expect([refused, released, detached]).toEqual([
        MachineError.of(
            "RELEASE_BLOCKED",
            `cannot release checkout '${repository}': uncommitted changes in 'README.md', 'new.ts'`,
        ),
        { commit: head, branch: "main" },
        MachineError.of(
            "RELEASE_BLOCKED",
            `cannot release checkout '${repository}': HEAD is on no branch, so run 'git switch -c <branch>'`,
        ),
    ]);
});

test("refuse a directory outside every repository", async () => {
    // ask for the working tree of a temporary directory Git never initialized
    const directory = await files.realPath(await files.makeTemporaryDirectory("destack-plain-"));
    onTestFinished(() => files.remove(directory, { recursive: true }));
    const refused = await new Git(host).root(directory, REMOTE).catch((error: unknown) => error);

    expect(refused).toEqual(
        MachineError.of("REPOSITORY_NOT_FOUND", `repository of directory '${directory}' not found`),
    );
});

test("look for a commit", async () => {
    // commit into a repository, beside a directory that Git never initialized
    const repository = await files.realPath(
        await files.makeTemporaryDirectory("destack-checkout-"),
    );
    const plain = await files.realPath(await files.makeTemporaryDirectory("destack-plain-"));
    onTestFinished(() => files.remove(repository, { recursive: true }));
    onTestFinished(() => files.remove(plain, { recursive: true }));
    await git(repository, "init", "--quiet", "--initial-branch=main");
    await git(repository, "commit", "--quiet", "--allow-empty", "--message=Start");
    const head = await git(repository, "rev-parse", "HEAD");

    // find it in its repository alone
    const local = new Git(host);
    expect([
        await local.has(repository, head),
        await local.has(repository, "0".repeat(40)),
        await local.has(plain, head),
        await local.has(join(plain, "moved"), head),
    ]).toEqual([true, false, false, false]);
});

test("mirror snapshots", async () => {
    // commit a file and a lockfile into a new working tree, and mirror its HEAD
    const repository = await files.realPath(
        await files.makeTemporaryDirectory("destack-checkout-"),
    );
    onTestFinished(() => files.remove(repository, { recursive: true }));
    await git(repository, "init", "--quiet", "--initial-branch=main");
    await files.writeTextFile(join(repository, "README.md"), "# Site\n");
    await files.writeTextFile(join(repository, "bun.lock"), "{}\n");
    await git(repository, "add", "--all");
    await git(repository, "commit", "--quiet", "--message=Add README");
    const head = await git(repository, "rev-parse", "HEAD");
    const first = await new Git(host).mirror(repository, head);

    // install into the mirror and leave a stray file, then mirror a snapshot of an edit
    await files.mkdir(join(first, "node_modules"));
    await files.writeTextFile(join(first, "node_modules", "kept.js"), "\n");
    await files.writeTextFile(join(first, "stray.ts"), "\n");
    await files.writeTextFile(join(repository, "README.md"), "# Edited\n");
    const edited = await new Git(host).snapshot(repository, "Snapshot", AUTHOR);
    const second = await new Git(host).mirror(repository, edited);
    const listed = (await files.readDirectory(second)).map((entry) => entry.name).toSorted();
    const readme = await files.readTextFile(join(second, "README.md"));

    // remove the mirror
    const removed = await new Git(host).removeMirror(repository);

    // keep the mirror in the Git directory, and leave the person's HEAD and index unchanged
    expect([
        first,
        second,
        listed,
        readme,
        removed,
        await files.exists(first),
        await git(repository, "rev-parse", "HEAD"),
        await git(repository, "status", "--porcelain"),
    ]).toEqual([
        join(repository, ".git", "destack-build"),
        join(repository, ".git", "destack-build"),
        [".git", "README.md", "bun.lock", "node_modules"],
        "# Edited\n",
        join(repository, ".git", "destack-build"),
        false,
        head,
        "M README.md",
    ]);
});

test("switch a new working tree", async () => {
    // commit a file into a repository, and fetch it into an empty one
    const repository = await files.realPath(
        await files.makeTemporaryDirectory("destack-checkout-"),
    );
    const tree = await files.realPath(await files.makeTemporaryDirectory("destack-tree-"));
    onTestFinished(() => files.remove(repository, { recursive: true }));
    onTestFinished(() => files.remove(tree, { recursive: true }));
    await git(repository, "init", "--quiet", "--initial-branch=main");
    await files.writeTextFile(join(repository, "README.md"), "# Site\n");
    await git(repository, "add", "--all");
    await git(repository, "commit", "--quiet", "--message=Add README");
    const head = await git(repository, "rev-parse", "HEAD");
    await git(tree, "init", "--quiet");
    await git(tree, "fetch", "--quiet", repository, head);

    // switch the new tree to the commit, then to it again
    await new Git(host).switch(tree, head);
    await new Git(host).switch(tree, head);

    // check the commit out
    expect(await files.readTextFile(join(tree, "README.md"))).toBe("# Site\n");
});

test("initialize clone and relocate", async () => {
    // commit one file into a remote and tag it, then commit again
    const scratch = await files.realPath(await files.makeTemporaryDirectory("destack-checkout-"));
    onTestFinished(() => files.remove(scratch, { recursive: true }));
    const remote = join(scratch, "remote");
    await files.mkdir(remote);
    await git(remote, "init", "--quiet", "--initial-branch=main");
    await files.writeTextFile(join(remote, "README.md"), "# First\n");
    await git(remote, "add", "README.md");
    await git(remote, "commit", "--quiet", "--message=First");
    await git(remote, "tag", "first");
    const tagged = await git(remote, "rev-parse", "HEAD");
    await files.writeTextFile(join(remote, "README.md"), "# Second\n");
    await git(remote, "commit", "--quiet", "--all", "--message=Second");

    // initialize a new directory and clone the remote at its tag
    const initialized = await new Git(host).initialize(
        join(scratch, "new", "notes"),
        undefined,
        REMOTE,
    );
    const branch = await git(initialized.root, "symbolic-ref", "HEAD");
    const cloned = await new Git(host).clone(join(scratch, "clone"), remote, "first", REMOTE);
    const commit = await git(cloned.root, "rev-parse", "HEAD");

    // refuse relocating a working tree still in place, then relocate it once moved
    const still = await new Git(host)
        .relocated(cloned.root, cloned.root, REMOTE)
        .catch((error: unknown) => error);
    await files.rename(cloned.root, join(scratch, "moved"));
    const moved = await new Git(host).relocated(cloned.root, join(scratch, "moved"), REMOTE);
    expect([initialized, branch, commit, still, moved]).toEqual([
        {
            directory: join(scratch, "new", "notes"),
            root: join(scratch, "new", "notes"),
            remote: null,
        },
        // start on the branch of a new repository's HEAD at the server
        "refs/heads/main",
        tagged,
        MachineError.of(
            "TREE_BLOCKED",
            `cannot relocate the checkout: the working tree is still at '${cloned.root}', so move it first`,
        ),
        // read the origin a clone tracks
        { directory: join(scratch, "moved"), root: join(scratch, "moved"), remote },
    ]);
});

test("connect a clone by the remote it has", async () => {
    // initialize a repository whose origin is the universe's
    const url = "http://destack.localhost/@ada/notes.git";
    const scratch = await files.realPath(await files.makeTemporaryDirectory("destack-checkout-"));
    onTestFinished(() => files.remove(scratch, { recursive: true }));
    const tree = await new Git(host).initialize(join(scratch, "notes"), url, "origin");

    // connect it to the same URL, which adds no remote
    const connected = await new Git(host).connect(tree.root, url, REMOTE);
    const found = await new Git(host).remote(tree.root, url);
    const other = await new Git(host).remote(tree.root, `${url}?moved`);
    expect([connected, found, other, await git(tree.root, "remote")]).toEqual([
        { directory: tree.root, root: tree.root, remote: url },
        "origin",
        undefined,
        "origin",
    ]);
});

test("connect the universe remote", async () => {
    // initialize a repository without an origin
    const scratch = await files.realPath(await files.makeTemporaryDirectory("destack-checkout-"));
    onTestFinished(() => files.remove(scratch, { recursive: true }));
    const tree = await new Git(host).initialize(join(scratch, "notes"), undefined, REMOTE);

    // connect it to a remote, then to another
    const added = await new Git(host).connect(
        tree.root,
        "http://destack.localhost/@ada/notes.git",
        REMOTE,
    );
    const moved = await new Git(host).connect(
        tree.root,
        "http://destack.localhost/@ada/notes.git?moved",
        REMOTE,
    );
    const origin = await git(tree.root, "remote");

    expect([added.remote, moved.remote, origin]).toEqual([
        "http://destack.localhost/@ada/notes.git",
        "http://destack.localhost/@ada/notes.git?moved",
        REMOTE,
    ]);
});
