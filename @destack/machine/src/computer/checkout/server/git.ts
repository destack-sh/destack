import { type GitAuthor, GitReference } from "@destack/git";
import { Uuid } from "@destack/schema";
import { dirname, isAbsolute, join } from "node:path";
import { FileSystemError } from "@destack/environment";
import { Command, type CommandHost } from "../../process/command.ts";
import { WorkingTree, type WorkingTreeSource } from "../object/tree.ts";
import { Definition, type PackageDefinition, type PackageId } from "@destack/package";
import { Workspace } from "@destack/package/bun";
import { MachineError } from "../../../error/index.ts";

/** The exit code Git ends a fatal error with, such as a directory outside every repository. */
const GIT_FATAL_CODE = 128;

/** How long a Git command calling a remote may take: 10 minutes, six 1 GB clones at 10 MB/s. */
const REMOTE_GIT_MILLISECONDS = 10 * 60_000;

/** The prefix of the index a snapshot stages a working tree in, inside the Git directory. */
const SNAPSHOT_INDEX = "destack-snapshot-index";

/** The directory of a working tree's build mirror, inside its repository's Git directory. */
const MIRROR_DIRECTORY = "destack-build";

/** How long writing a mirror's files may take: 1 minute, 100k files at about 2k files a second. */
const MIRROR_MILLISECONDS = 60_000;

/** The null device of each operating system, Git's global configuration file. */
const NULL_DEVICE = { darwin: "/dev/null", linux: "/dev/null", win32: "\\\\.\\nul" } as const;

/** The Git verbs reading and creating a checkout's working tree on a host. */
export class Git {
    /** The host running Git: its files, processes and platform. */
    readonly host: CommandHost;

    /** Run Git on a host. */
    constructor(host: CommandHost) {
        this.host = host;
    }

    /** List the members of a working tree declaring a Destack package, by path below its root. */
    async members(root: string): Promise<string[]> {
        const packages = await this.#packages(root);

        return packages.map(({ member }) => member);
    }

    /** Find the directory of the member declaring a package, refusing a missing one. */
    async member(root: string, packageId: PackageId): Promise<string> {
        // find the member by its declared package
        const packages = await this.#packages(root);
        const found = packages.find(({ definition }) => definition.id === packageId);
        if (found === undefined) {
            throw MachineError.of(
                "CHECKOUT_PACKAGE_NOT_FOUND",
                `package '${packageId}' not found: no member of checkout '${root}' declares it`,
            );
        }

        return join(root, found.member);
    }

    /** Read the packages a working tree's members declare, skipping a workspace root's settings. */
    async #packages(
        root: string,
    ): Promise<{ readonly member: string; readonly definition: PackageDefinition }[]> {
        // read the enclosing workspace
        const { files } = this.host;
        const workspace = await Workspace.read(root, files);
        if (workspace === undefined) {
            return [];
        }

        // read each member below the root with a destack.json defining a package
        const packages = await Promise.all(
            workspace.members.map(async (each) => {
                // skip a member outside the root or without a destack.json
                const path = join(workspace.root, each.directory);
                const member = WorkingTree.below(root, path);
                const file = join(path, "destack.json");
                if (member === undefined || !(await files.exists(file))) {
                    return [];
                }

                // keep a package's definition
                const definition = Definition.package(
                    Definition.read(await files.readTextFile(file), file),
                );

                return definition === undefined ? [] : [{ member, definition }];
            }),
        );

        return packages.flat().toSorted((left, right) => (left.member < right.member ? -1 : 1));
    }

    /** List the untracked paths Git ignores below a root, with a slash after directories. */
    async ignored(root: string): Promise<string[]> {
        const output = await this.#git(
            root,
            "ls-files",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
            "-z",
        );

        return output.split("\0").filter((path) => path !== "");
    }

    /** Resolve a directory to its canonical path, its Git root and its universe's remote. */
    async root(directory: string, name: string): Promise<WorkingTree> {
        // require an absolute path before asking Git
        Git.#requireAbsolute(directory);
        const canonical = await this.host.files.realPath(directory).catch((error: unknown) => {
            if (!FileSystemError.is(error, "FILE_NOT_FOUND")) {
                throw error;
            }
            throw MachineError.of("DIRECTORY_NOT_FOUND", `directory '${directory}' not found`);
        });

        // ask Git for the working tree's root, which it refuses with exit code 128 outside a repository
        const toplevel = await this.#run(canonical, ["rev-parse", "--show-toplevel"], {
            outcomes: [GIT_FATAL_CODE],
        });
        if (toplevel.code === GIT_FATAL_CODE) {
            throw MachineError.of(
                "REPOSITORY_NOT_FOUND",
                `repository of directory '${directory}' not found`,
            );
        }
        const root = toplevel.output.trim();

        // ask Git for the remote of the name, which Git leaves unset with exit code 1
        const { code, output } = await Command.run(
            this.host,
            ["git", "-C", canonical, "config", "--get", `remote.${name}.url`],
            { outcomes: [1] },
        );

        return {
            directory: canonical,
            root: await this.host.files.realPath(root),
            remote: code === 0 ? output.trim() : null,
        };
    }

    /** Open a checkout's working tree from its source, tracking the remote of the name. */
    open(directory: string, source: WorkingTreeSource, name: string): Promise<WorkingTree> {
        // register the working tree already there
        if (source.kind === "existing") {
            return this.root(directory, name);
        }
        // register the working tree already there, pointing the remote of the name at the source's
        else if (source.kind === "connect") {
            return this.connect(directory, source.remote, name);
        }
        // clone the remote
        else if (source.kind === "clone") {
            return this.clone(directory, source.remote, source.ref, name);
        }
        // initialize a new repository, tracking a template's empty remote as a clone of it does
        else {
            return this.initialize(
                directory,
                source.kind === "template" ? source.remote : undefined,
                name,
            );
        }
    }

    /** Create a directory with a Git repository, or take the one there, tracking a given remote. */
    async initialize(
        directory: string,
        remote: string | undefined,
        name: string,
    ): Promise<WorkingTree> {
        // create the directory and the repository in it
        Git.#requireAbsolute(directory);
        await this.host.files.mkdir(directory, { recursive: true });
        await this.#git(directory, "init", "--quiet", `--initial-branch=${GitReference.initial}`);

        return remote === undefined
            ? this.root(directory, name)
            : this.connect(directory, remote, name);
    }

    /** Clone a remote repository into a new directory as the remote of the name, at a reference. */
    async clone(
        directory: string,
        remote: string,
        reference: string | undefined,
        name: string,
    ): Promise<WorkingTree> {
        // clone into the new directory, then check out the reference
        Git.#requireAbsolute(directory);
        const cloning = ["clone", "--quiet", "--origin", name, "--", remote, directory];
        await this.#remote(dirname(directory), ...cloning);
        if (reference !== undefined) {
            await this.#remote(directory, "checkout", "--quiet", reference, "--");
        }

        return this.root(directory, name);
    }

    /** Find the name of a working tree's remote that has a URL, absent without one. */
    async remote(root: string, url: string): Promise<string | undefined> {
        // list the URL of each remote, which Git answers with exit code 1 without any
        const listing = ["config", "--get-regexp", String.raw`^remote\..*\.url$`];
        const { output } = await this.#run(root, listing, { outcomes: [1] });
        const found = output.split("\n").find((line) => line.endsWith(`.url ${url}`));

        return found?.slice("remote.".length, -`.url ${url}`.length);
    }

    /** Connect a working tree to a URL: the remote that has it, else the one of the name. */
    async connect(directory: string, remote: string, name: string): Promise<WorkingTree> {
        // keep a remote that has the URL, such as the origin of a clone
        const tree = await this.root(directory, name);
        if ((await this.remote(tree.root, remote)) !== undefined) {
            return { ...tree, remote };
        }

        // set the URL of the name's remote, else add it
        const verb = tree.remote === null ? "add" : "set-url";
        await this.#git(tree.root, "remote", verb, name, remote);

        return this.root(directory, name);
    }

    /** Resolve the directory a checkout's working tree moved to. */
    async relocated(previous: string, directory: string, name: string): Promise<WorkingTree> {
        // require the working tree moved away from its earlier directory
        if (await this.host.files.exists(previous)) {
            throw MachineError.of(
                "TREE_BLOCKED",
                `cannot relocate the checkout: the working tree is still at '${previous}', so move it first`,
            );
        }

        return this.root(directory, name);
    }

    /** Commit a working tree as it is on its HEAD, answering HEAD for a clean tree. */
    async snapshot(root: string, message: string, author: GitAuthor): Promise<string> {
        // read HEAD and the working tree's tree
        const head = await this.#head(root);
        const tree = await this.tree(root);

        // answer HEAD when the working tree is its tree, else commit the tree on HEAD as the person
        const isClean = tree === (await this.#git(root, "rev-parse", `${head}^{tree}`));

        return isClean
            ? head
            : await this.#local(
                  root,
                  {},
                  ...Git.#identity(author),
                  "commit-tree",
                  tree,
                  "-p",
                  head,
                  "-m",
                  message,
              );
    }

    /** Read HEAD and its branch for a release, refusing uncommitted changes and a detached HEAD. */
    async release(root: string): Promise<{ readonly commit: string; readonly branch: string }> {
        // list the files where the working tree differs from HEAD, untracked ones included
        const head = await this.#head(root);
        const tree = await this.tree(root);
        const changed = await this.#git(root, "diff-tree", "-r", "--name-only", head, tree);

        // refuse uncommitted changes, since a release is a commit
        if (changed !== "") {
            const files = changed.split("\n").join("', '");
            throw MachineError.of(
                "RELEASE_BLOCKED",
                `cannot release checkout '${root}': uncommitted changes in '${files}'`,
            );
        }

        // refuse a HEAD on no branch, where nobody finds the release's commit
        const branch = await this.#branch(root);
        if (branch === undefined) {
            throw MachineError.of(
                "RELEASE_BLOCKED",
                `cannot release checkout '${root}': HEAD is on no branch, so run 'git switch -c <branch>'`,
            );
        }

        return { commit: head, branch };
    }

    /** Report whether a repository has a commit on any reference, a stash or HEAD. */
    async hasCommit(root: string): Promise<boolean> {
        return (await this.#git(root, "rev-list", "--all", "--max-count=1")) !== "";
    }

    /** Commit every file of a new working tree as the person, answering the commit and branch. */
    async introduce(
        root: string,
        message: string,
        author: GitAuthor,
    ): Promise<{ readonly commit: string; readonly branch: string }> {
        // commit every file on the working tree's branch
        await this.#local(root, {}, "add", "--all");
        await this.#local(root, {}, ...Git.#identity(author), "commit", "--quiet", "-m", message);
        const branch = await this.#git(root, "symbolic-ref", "--short", "HEAD");

        return { commit: await this.#git(root, "rev-parse", "HEAD"), branch };
    }

    /** Record the commit a remote's branch is at, as Git does after a push. */
    async record(root: string, remote: string, branch: string, commit: string): Promise<void> {
        await this.#git(root, "update-ref", `refs/remotes/${remote}/${branch}`, commit);
    }

    /** Make a branch track the remote's branch of its name. */
    async track(root: string, remote: string, branch: string): Promise<void> {
        const upstream = `--set-upstream-to=${remote}/${branch}`;
        await this.#git(root, "branch", "--quiet", upstream, branch);
    }

    /** Write a working tree's files as they are into a Git tree, answering the tree's name. */
    async tree(root: string): Promise<string> {
        // stage every file on a fresh copy of the index, leaving the real index and HEAD unchanged
        const path = (name: string) =>
            this.#git(root, "rev-parse", "--path-format=absolute", "--git-path", name);
        const index = await path(`${SNAPSHOT_INDEX}-${Uuid.v4(this.host.random)}`);
        const real = await path("index");
        if (await this.host.files.exists(real)) {
            await this.host.files.copyFile(real, index);
        }

        // write the tree, removing the copy after
        try {
            const staged = { GIT_INDEX_FILE: index };
            await this.#local(root, staged, "add", "--all");

            return await this.#local(root, staged, "write-tree");
        } finally {
            await this.host.files.remove(index, { force: true });
        }
    }

    /** Report whether a working tree's repository has a commit. */
    async has(root: string, commit: string): Promise<boolean> {
        // leave a working tree that moved away, or a directory without a repository
        if (!(await this.host.files.exists(join(root, ".git")))) {
            return false;
        }

        // ask Git, which answers a missing commit with exit code 1
        const verify = ["rev-parse", "--verify", "--quiet", `${commit}^{commit}`];
        const { code } = await this.#run(root, verify, {
            outcomes: [1],
        });

        return code === 0;
    }

    /** Move a working tree's build mirror to a commit, creating it once. */
    async mirror(root: string, commit: string): Promise<string> {
        // place the mirror in the repository's Git directory
        const path = await this.#mirrorPath(root);

        // create it once as a detached worktree without hooks
        if (!(await this.host.files.exists(path))) {
            await this.#run(
                root,
                [...this.#hooks, "worktree", "add", "--detach", "--force", path, commit],
                { timeout: MIRROR_MILLISECONDS },
            );
        }
        // move it to the commit
        else {
            await this.switch(path, commit);
        }

        return path;
    }

    /** Check a working tree out at a commit. */
    async switch(path: string, commit: string): Promise<void> {
        // move it to the commit, removing the files the commit lacks except installed dependencies
        const writing = { timeout: MIRROR_MILLISECONDS };
        const checkout = [...this.#hooks, "checkout", "--quiet", "--force", "--detach", commit];
        await this.#run(path, checkout, writing);
        await this.#run(path, ["clean", "-ffdxq", "--exclude=node_modules"], writing);
    }

    /** Remove a working tree's build mirror, answering its path, absent without one. */
    async removeMirror(root: string): Promise<string | undefined> {
        // leave a working tree that moved away, or one without a repository or a mirror
        if (!(await this.host.files.exists(join(root, ".git")))) {
            return undefined;
        }
        const path = await this.#mirrorPath(root);
        if (!(await this.host.files.exists(path))) {
            return undefined;
        }

        // remove the worktree and its files
        await this.#run(root, ["worktree", "remove", "--force", path], {
            timeout: MIRROR_MILLISECONDS,
        });

        return path;
    }

    /** Read the path of a working tree's build mirror. */
    #mirrorPath(root: string): Promise<string> {
        return this.#git(
            root,
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            MIRROR_DIRECTORY,
        );
    }

    /** Refuse a checkout directory that is no absolute path. */
    static #requireAbsolute(directory: string): void {
        if (!isAbsolute(directory)) {
            throw MachineError.of(
                "RELATIVE_DIRECTORY_INVALID",
                "checkout directory is invalid: must be absolute",
            );
        }
    }

    /** Write the configuration of a commit's author and committer. */
    static #identity(author: GitAuthor): readonly string[] {
        return ["-c", `user.name=${author.name}`, "-c", `user.email=${author.email}`];
    }

    /** Read the HEAD commit of a working tree, refusing a working tree without a commit. */
    async #head(root: string): Promise<string> {
        // read HEAD, refusing a working tree without a commit
        const { code, output } = await Command.run(
            this.host,
            ["git", "-C", root, "rev-parse", "--verify", "--quiet", "HEAD"],
            { outcomes: [1] },
        );
        if (code !== 0) {
            throw MachineError.of(
                "HEAD_NOT_FOUND",
                `HEAD of '${root}' not found: the working tree has no commit, so commit first`,
            );
        }

        return output.trim();
    }

    /** Read the branch HEAD is on, absent for a detached HEAD. */
    async #branch(root: string): Promise<string | undefined> {
        const read = ["symbolic-ref", "--quiet", "--short", "HEAD"];
        const { code, output } = await this.#run(root, read, { outcomes: [1] });

        return code === 0 ? output.trim() : undefined;
    }

    /** Run a local Git command as the person running the machine, with more variables. */
    async #local(
        directory: string,
        variables: Readonly<Record<string, string>>,
        ...command: readonly string[]
    ): Promise<string> {
        const { output } = await Command.run(this.host, ["git", "-C", directory, ...command], {
            variables: { ...this.host.process.variables, ...variables },
        });

        return output.trim();
    }

    /** Run a Git command that calls a remote as the person running the machine. */
    async #remote(directory: string, ...command: readonly string[]): Promise<void> {
        // run Git in the person's environment, without prompting, its remote maybe answering from the world
        await Command.run(this.host, ["git", "-C", directory, ...command], {
            variables: { ...this.host.process.variables, GIT_TERMINAL_PROMPT: "0" },
            timeout: REMOTE_GIT_MILLISECONDS,
        });
    }

    /** The options that keep Git from running a repository's hooks. */
    get #hooks(): readonly string[] {
        return ["-c", `core.hooksPath=${NULL_DEVICE[this.host.host.os]}`];
    }

    /** Run a Git command in a directory without user or system configuration. */
    async #git(directory: string, ...command: readonly string[]): Promise<string> {
        const { output } = await this.#run(directory, command, {});

        return output.trim();
    }

    /** Run a Git command without user or system configuration, answering its code and output. */
    async #run(
        directory: string,
        command: readonly string[],
        options: { readonly timeout?: number; readonly outcomes?: readonly number[] },
    ): Promise<{ readonly code: number; readonly output: string }> {
        // run Git with the host's search path alone, and read its output and diagnostic
        const { variables } = this.host.process;
        const system = Object.fromEntries(
            ["PATH", "SystemRoot"].flatMap((name) => {
                const value = variables[name];

                return value === undefined ? [] : [[name, value]];
            }),
        );

        return await Command.run(this.host, ["git", "-C", directory, ...command], {
            variables: {
                ...system,
                GIT_CONFIG_NOSYSTEM: "1",
                GIT_CONFIG_GLOBAL: NULL_DEVICE[this.host.host.os],
            },
            ...options,
        });
    }
}
