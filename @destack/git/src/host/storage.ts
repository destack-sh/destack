import { TelemetryScope } from "@destack/telemetry";
import { fileURLToPath, pathToFileURL } from "node:url";
import { basename, dirname, join } from "node:path";
import { type Environment, FileSystemError, Pipe } from "@destack/environment";
import type { Connector, ContentStore, Lease, LeaseMode } from "@destack/resource";
import { type Digest, found, nth, Uuid, zip } from "@destack/schema";
import { type GitListing, GitReference } from "../storage/index.ts";
import { Git } from "./git.ts";
import { GitError } from "../error/index.ts";
import { RepositorySnapshot } from "./snapshot.ts";

/** The provider and connector code of local Git storage. */
export const LOCAL_PROVIDER = "local";

/** The names a stored repository's directory may take: no separators, no leading dot. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;

/** The prefix of the directories for new repositories, with a leading dot no repository takes. */
const STAGING_PREFIX = ".create-";

/** The prefix of the directories deleted repositories move to before their removal. */
const DELETION_PREFIX = ".delete-";

/** The prefix of the directories with the packs of a snapshot until they are stored. */
const SNAPSHOT_PREFIX = ".snapshot-";

/** The prefixes of the directories a verb works in. */
const PREFIXES = [STAGING_PREFIX, DELETION_PREFIX, SNAPSHOT_PREFIX] as const;

/** The extension of a bare repository's directory. */
const EXTENSION = ".git";

/** The extension of a pack. */
const PACK_EXTENSION = ".pack";

/** The extension of a pack's index. */
const INDEX_EXTENSION = ".idx";

/** The extension of the mark of a pack that git neither repacks nor removes. */
const KEEP_EXTENSION = ".keep";

/** The directory of a repository's packs. */
const PACKS = join("objects", "pack");

/** The blank line ending the headers a CGI program writes before its body (RFC 3875 6.2). */
const CGI_HEADERS_END = new TextEncoder().encode("\r\n\r\n");

/** The status a CGI response without a Status header answers with (RFC 3875 6.3.3). */
const CGI_DEFAULT_STATUS = 200;

/** The user git http-backend sees on writes, which enables receive-pack (git-http-backend(1)). */
const WRITER = "destack";

/** The settings of a repository, as git by default syncs neither small pushes nor references. */
const CONFIGURATION = `[core]
	fsync = all
	fsyncMethod = fsync
`;

/** A reference as git for-each-ref lists it. */
interface ListedReference {
    /** The reference's name. */
    readonly name: string;
    /** The object it points at. */
    readonly object: string;
    /** The type of that object. */
    readonly type: string;
    /** The object an annotated tag points at. */
    readonly tagged: string;
    /** The type of the tagged object. */
    readonly taggedType: string;
}

/** The host capabilities local storage runs git and moves its directories with. */
export type GitEnvironment = Environment<"files" | "process" | "host">;

/** Bare repositories in a host directory, run by the git command line. */
export class GitStorage {
    /** The name of the provider that repositories stored here record. */
    readonly provider = LOCAL_PROVIDER;
    /** The directory with one bare repository per name. */
    readonly directory: string;
    /** The host's files and processes. */
    readonly environment: GitEnvironment;
    /** The spans and durations of the storage's verbs. */
    readonly #scope: TelemetryScope;

    /** Store repositories in a directory of a host. */
    constructor(directory: string, environment: GitEnvironment) {
        // keep the storage's place and transport, instrumenting on the host's telemetry
        this.directory = directory;
        this.environment = environment;
        this.#scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    }

    /** Open storages at their references below a host directory, as the local provider does. */
    static connector(directory: string, environment: GitEnvironment): Connector<GitStorage> {
        return {
            code: LOCAL_PROVIDER,
            connect: async (binding) =>
                Object.assign(new GitStorage(join(directory, binding.reference), environment), {
                    [Symbol.asyncDispose]: async () => {},
                }),
        };
    }

    /** Remove what a stopped process left in the storages below a host directory. */
    static async clean(
        directory: string,
        environment: Pick<GitEnvironment, "files">,
    ): Promise<void> {
        // walk the storages, none before the first
        const { files } = environment;
        const storages = (await files.exists(directory))
            ? await files.readDirectory(directory)
            : [];
        for (const storage of storages.filter((entry) => entry.kind === "directory")) {
            for (const { name } of await files.readDirectory(join(directory, storage.name))) {
                // remove a directory that a verb had not finished with
                const path = join(directory, storage.name, name);
                if (PREFIXES.some((prefix) => name.startsWith(prefix))) {
                    await files.remove(path, { recursive: true, force: true });
                }
                // remove the marks of a repository's packs
                else if (name.endsWith(EXTENSION)) {
                    const packs = await files.readDirectory(join(path, PACKS));
                    for (const pack of packs.filter((entry) =>
                        entry.name.endsWith(KEEP_EXTENSION),
                    )) {
                        await files.remove(join(path, PACKS, pack.name), { force: true });
                    }
                }
            }
        }
    }

    /** Run a storage verb in its span, recording its duration by the provider. */
    #span<Value>(name: string, run: () => Promise<Value>): Promise<Value> {
        const provider = { "destack.git.provider": LOCAL_PROVIDER };

        return this.#scope.span(name, provider, run, { duration: { attributes: provider } });
    }

    /** Create an empty bare repository with HEAD at main, or leave an existing one. */
    create(id: string): Promise<string> {
        return this.#span("destack.git.create", async () => {
            // stage the repository in a directory outside the repository names
            const path = this.#path(id);
            const { files, random } = this.environment;
            const staging = join(this.directory, `${STAGING_PREFIX}${Uuid.v4(random)}`);
            await files.mkdir(staging, { recursive: true });

            // initialize it there and move it into place in one rename, dropping it where another create finished first
            try {
                await Git.run(
                    this.directory,
                    [
                        "init",
                        "--bare",
                        "--quiet",
                        `--initial-branch=${GitReference.initial}`,
                        staging,
                    ],
                    this.environment,
                );

                // sync each push from now on
                const configuration = join(staging, "config");
                const initial = await files.readTextFile(configuration);
                await files.writeTextFile(configuration, `${initial}${CONFIGURATION}`);

                // write the new repository to the device before and after it takes its place
                for (const each of [configuration, join(staging, "HEAD"), staging]) {
                    await files.sync(each, "device");
                }
                await files.rename(staging, path);
                await files.sync(this.directory, "device");
            } catch (error) {
                // drop the staging directory, accepting a repository another create finished
                await files.remove(staging, { recursive: true, force: true });
                if (!FileSystemError.is(error, "FILE_EXISTS")) {
                    throw error;
                }
            }

            return this.#remote(id);
        });
    }

    /** Delete a repository's directory after moving it away in one rename. */
    delete(id: string): Promise<void> {
        return this.#span("destack.git.delete", async () => {
            // move the repository away from its name and skip one already gone
            const { files, random } = this.environment;
            const trash = join(this.directory, `${DELETION_PREFIX}${Uuid.v4(random)}`);
            try {
                await files.rename(this.#path(id), trash);
            } catch (error) {
                if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                    return;
                }
                throw error;
            }

            // remove it where nothing else opens it
            await files.remove(trash, { recursive: true, force: true });
        });
    }

    /** List the names of the stored repositories. */
    async list(): Promise<string[]> {
        const entries = await this.environment.files.readDirectory(this.directory);

        return entries
            .filter((entry) => entry.kind === "directory" && entry.name.endsWith(EXTENSION))
            .map((entry) => entry.name.slice(0, -EXTENSION.length))
            .filter((name) => NAME.test(name))
            .toSorted();
    }

    /** Copy a repository at one moment into a store, while pushes go on. */
    snapshot(id: string, store: Pick<ContentStore, "write">): Promise<Digest> {
        return this.#span("destack.git.snapshot", async () => {
            // read the references first, whose objects git stores before them
            const path = this.#path(id);
            const { files, random } = this.environment;
            const references = await this.#objects(path);
            const head = await Git.run(path, ["symbolic-ref", "HEAD"], this.environment);

            // link their packs into a directory of its own, where no repack removes them
            const staging = join(this.directory, `${SNAPSHOT_PREFIX}${Uuid.v4(random)}`);
            await files.mkdir(staging);
            try {
                while (!(await this.#link(path, Object.values(references), staging))) {
                    await files.remove(staging, { recursive: true, force: true });
                    await files.mkdir(staging);
                }

                // store the packs
                const packs: RepositorySnapshot["packs"] = [];
                const linked = await files.readDirectory(staging);
                const names = linked.map((entry) => entry.name).toSorted();
                for (const each of names.filter((name) => name.endsWith(PACK_EXTENSION))) {
                    const name = each.slice(0, -PACK_EXTENSION.length);
                    const file = await files.open(join(staging, each), { read: true });
                    try {
                        packs.push({ name, blob: await store.write(file.readable()) });
                    } finally {
                        await file.close();
                    }
                }

                return await RepositorySnapshot.write(store, {
                    head: head.trim(),
                    references,
                    packs,
                });
            } finally {
                await files.remove(staging, { recursive: true, force: true });
            }
        });
    }

    /** Return a repository to a snapshot, its objects before its references. */
    restore(
        id: string,
        digest: Digest,
        store: Pick<ContentStore, "read" | "batch">,
    ): Promise<void> {
        return this.#span("destack.git.restore", async () => {
            // create a missing repository
            const path = this.#path(id);
            await this.create(id);

            // mark the packs it has, so that git retains them until a reference reaches their objects
            const { files } = this.environment;
            const snapshot = await RepositorySnapshot.read(store, digest);
            const marks = snapshot.packs.map(({ name }) =>
                join(path, PACKS, `${name}${KEEP_EXTENSION}`),
            );
            try {
                const present = new Set(await this.#packs(join(path, PACKS)));
                const missing = snapshot.packs.filter(({ name }) => !present.has(name));
                for (const [index, { name }] of snapshot.packs.entries()) {
                    if (present.has(name)) {
                        await files.writeTextFile(nth(marks, index), "");
                    }
                }

                // add the others marked, and all of them again where a repack removed one meanwhile
                await this.#add(path, missing, store);
                try {
                    await this.#check(path, snapshot);
                } catch (error) {
                    if (!GitError.is(error, "COMMAND_BROKEN")) {
                        throw error;
                    }
                    await this.#add(path, snapshot.packs, store);
                    await this.#check(path, snapshot);
                }

                // change the references once every object is there
                await this.#point(path, snapshot);
            } finally {
                for (const mark of marks) {
                    await files.remove(mark, { force: true });
                }
            }
        });
    }

    /** Add packs from a store to a repository. */
    async #add(
        path: string,
        packs: RepositorySnapshot["packs"],
        store: Pick<ContentStore, "batch">,
    ): Promise<void> {
        for await (const { body } of store.batch(packs.map(({ blob }) => blob))) {
            await this.#index(path, body);
        }
    }

    /** Check that a repository has every object a snapshot's references reach. */
    async #check(path: string, { references }: RepositorySnapshot): Promise<void> {
        // walk from the references alone, as the repository's own may be damaged
        const objects = Object.values(references);
        if (objects.length > 0) {
            await Git.run(path, ["rev-list", "--objects", "--quiet", "--stdin"], this.environment, {
                input: objects.map((object) => `${object}\n`).join(""),
            });
        }
    }

    /** Point a repository's references and HEAD at a snapshot's, deleting the others. */
    async #point(path: string, { head, references }: RepositorySnapshot): Promise<void> {
        // delete the references that take the place of a restored one's directory, or lie below it
        const stored = Object.keys(await this.#objects(path));
        const gone = stored.filter((name) => references[name] === undefined);
        const directories = new Set(Object.keys(references).flatMap(directoriesOf));
        const blocking = gone.filter(
            (name) =>
                directories.has(name) ||
                directoriesOf(name).some((directory) => references[directory] !== undefined),
        );
        await this.#update(
            path,
            blocking.map((name) => `delete ${name}`),
        );

        // change the others in one transaction
        await this.#update(path, [
            ...gone.filter((name) => !blocking.includes(name)).map((name) => `delete ${name}`),
            ...Object.entries(references).map(([name, object]) => `update ${name} ${object}`),
        ]);
        await Git.run(path, ["symbolic-ref", "HEAD", head], this.environment);
    }

    /** Read the object of each reference by its full name. */
    async #objects(path: string): Promise<Record<string, string>> {
        const listed = await Git.run(
            path,
            ["for-each-ref", "--format=%(objectname) %(refname)"],
            this.environment,
        );
        const lines = listed.split("\n").filter((line) => line !== "");

        return Object.fromEntries(
            lines.map((line) => {
                const separator = line.indexOf(" ");

                return [line.slice(separator + 1), line.slice(0, separator)];
            }),
        );
    }

    /** List the names of the packs in a directory with an index, which git writes last. */
    async #packs(directory: string): Promise<string[]> {
        const entries = await this.environment.files.readDirectory(directory);
        const names = new Set(entries.map(({ name }) => name));

        return [...names]
            .filter((name) => name.startsWith("pack-") && name.endsWith(PACK_EXTENSION))
            .map((name) => name.slice(0, -PACK_EXTENSION.length))
            .filter((name) => names.has(`${name}${INDEX_EXTENSION}`))
            .toSorted();
    }

    /** Link a repository's packs into a directory, answering whether no repack removed one. */
    async #link(path: string, objects: readonly string[], directory: string): Promise<boolean> {
        // pack the loose objects that the given ones reach, alike each time
        const { files } = this.environment;
        const before = await this.#packs(join(path, PACKS));
        if (objects.length > 0) {
            await Git.run(
                path,
                [
                    "pack-objects",
                    "--quiet",
                    "--revs",
                    "--unpacked",
                    "--incremental",
                    "--non-empty",
                    "--threads=1",
                    join(directory, "pack"),
                ],
                this.environment,
                { input: objects.map((object) => `${object}\n`).join("") },
            );
        }

        // link the packs, which a repack may have replaced since
        const after = await this.#packs(join(path, PACKS));
        try {
            for (const name of new Set([...before, ...after])) {
                const file = `${name}${PACK_EXTENSION}`;
                if (!(await files.exists(join(directory, file)))) {
                    await files.link(join(path, PACKS, file), join(directory, file));
                }
            }

            return true;
        } catch (error) {
            if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                return false;
            }
            throw error;
        }
    }

    /** Add a pack to a repository marked, which git checks and indexes as it arrives. */
    async #index(path: string, body: AsyncIterable<Uint8Array>): Promise<void> {
        // stream the pack in
        const child = this.environment.process.spawn(
            ["git", "-C", path, "index-pack", "--stdin", "--keep"],
            {
                variables: Git.variables(this.environment, []),
                stdin: "pipe",
                stdout: "pipe",
                stderr: "pipe",
            },
        );
        const ended = Promise.all([
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
            child.exited,
        ]);

        // stop git once the source fails, whose failure says more than git's
        const failures: unknown[] = [];
        const source = async function* () {
            try {
                yield* body;
            } catch (error) {
                failures.push(error);
                throw error;
            }
        };
        try {
            await Pipe.to(source(), child.stdin);
        } catch (error) {
            child.kill();
            await ended;
            if (failures.includes(error)) {
                throw error;
            }
        }

        // fail with git's message
        const [, message, code] = await ended;
        if (code !== 0) {
            throw GitError.of(
                "COMMAND_BROKEN",
                `git 'index-pack' exited with status '${code}': '${message.trim()}'`,
            );
        }
    }

    /** Change references in one transaction. */
    async #update(path: string, changes: readonly string[]): Promise<void> {
        if (changes.length > 0) {
            const input = changes.map((change) => `${change}\n`).join("");
            await Git.run(path, ["update-ref", "--stdin"], this.environment, { input });
        }
    }

    /** List the branches, tags and checkouts with HEAD. */
    references(id: string): Promise<GitListing> {
        return this.#span("destack.git.references", async () => {
            // list the branches, tags and checkouts beside HEAD's branch
            const path = this.#path(id);
            const [listed, symbolic] = await Promise.all([
                Git.run(
                    path,
                    [
                        "for-each-ref",
                        "--format=%(refname) %(objectname) %(objecttype) %(*objectname) %(*objecttype)",
                        ...Object.values(GitReference.namespaces),
                    ],
                    this.environment,
                ),
                Git.run(path, ["symbolic-ref", "HEAD"], this.environment),
            ]);

            // read each reference with its object and tagged object
            const rows = listed
                .split("\n")
                .filter((line) => line !== "")
                .map((line) => GitStorage.#row(line));

            // peel tags of tags in one batch
            const nested = rows.filter((row) => row.taggedType === "tag").map((row) => row.name);
            const peeled =
                nested.length === 0
                    ? ""
                    : await Git.run(
                          path,
                          ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
                          this.environment,
                          { input: nested.map((name) => `${name}^{commit}\n`).join("") },
                      );

            // map each tag of tags to its final commit or to none
            const answers = peeled.split("\n").filter((line) => line !== "");
            const commits = new Map(
                zip(nested, answers).map(([name, answer]) => {
                    const [object, type] = answer.split(" ");

                    return [
                        name,
                        type === "commit" && object !== undefined ? object : null,
                    ] as const;
                }),
            );

            // resolve each reference to its commit
            const references: GitReference[] = rows.map((row) => ({
                name: row.name,
                object: row.object,
                commit: GitStorage.#commit(row, commits),
            }));
            const head = symbolic.trim();

            return {
                defaultReference: references.some((reference) => reference.name === head)
                    ? head
                    : null,
                references,
            };
        });
    }

    /** Lease a repository through its local path, which needs no credential and never lapses. */
    open(id: string, mode: LeaseMode): Promise<Lease> {
        return this.#span("destack.git.open", async () => {
            return { url: this.#remote(id), mode, headers: {} };
        });
    }

    /** Answer a smart HTTP request below a leased repository with git http-backend. */
    serve(lease: Lease, path: string, request: Request): Promise<Response> {
        return this.#span("destack.git.serve", async () => {
            // run git's smart HTTP server on the repository, enabling receive-pack for writes only
            const repository = fileURLToPath(lease.url);
            const { search } = new URL(request.url);
            const header = (name: string) => request.headers.get(name) ?? "";
            const child = this.environment.process.spawn(["git", "http-backend"], {
                variables: {
                    ...Git.variables(this.environment, []),
                    GIT_PROJECT_ROOT: dirname(repository),
                    GIT_HTTP_EXPORT_ALL: "1",
                    PATH_INFO: `/${basename(repository)}${path}`,
                    REQUEST_METHOD: request.method,
                    QUERY_STRING: search.slice(1),
                    CONTENT_TYPE: header("content-type"),
                    HTTP_CONTENT_ENCODING: header("content-encoding"),
                    GIT_PROTOCOL: header("git-protocol"),
                    ...(lease.mode === "write" ? { REMOTE_USER: WRITER } : {}),
                },
                stdin: "pipe",
                stdout: "pipe",
                stderr: "inherit",
            });

            // stream the request body in while the response streams out
            const written =
                request.body === null ? child.stdin.close() : Pipe.to(request.body, child.stdin);
            written.catch(() => child.kill());

            return GitStorage.#respond(child.stdout);
        });
    }

    /** Read a CGI program's output as a response: its headers, then its body as it streams. */
    static async #respond(output: ReadableStream<Uint8Array>): Promise<Response> {
        // read until the blank line ending the headers
        const reader = output.getReader();
        let buffered: Uint8Array<ArrayBuffer> = new Uint8Array(0);
        let end = -1;
        while (end === -1) {
            const { done, value } = await reader.read();
            if (done) {
                throw GitError.of("COMMAND_BROKEN", "git http-backend ended before its headers");
            }
            buffered = GitStorage.#concat(buffered, value);
            end = GitStorage.#find(buffered, CGI_HEADERS_END);
        }

        // read the status and the headers
        const lines = new TextDecoder().decode(buffered.subarray(0, end)).split("\r\n");
        const headers = new Headers();
        let status = CGI_DEFAULT_STATUS;
        for (const line of lines) {
            const separator = line.indexOf(":");
            const name = line.slice(0, separator).trim();
            const value = line.slice(separator + 1).trim();
            if (name.toLowerCase() === "status") {
                status = Number.parseInt(value, 10);
            } else {
                headers.append(name, value);
            }
        }

        // stream the bytes after the headers, then the rest of the output
        const rest = buffered.subarray(end + CGI_HEADERS_END.length);
        const body = new ReadableStream<Uint8Array>({
            start: (controller) => {
                if (rest.length > 0) {
                    controller.enqueue(rest);
                }
            },
            pull: async (controller) => {
                const { done, value } = await reader.read();
                if (done) {
                    controller.close();
                } else {
                    controller.enqueue(value);
                }
            },
            cancel: (reason) => reader.cancel(reason),
        });

        return new Response(body, { status, headers });
    }

    /** Join two byte arrays. */
    static #concat(first: Uint8Array, second: Uint8Array): Uint8Array<ArrayBuffer> {
        // copy both into one new array
        const joined = new Uint8Array(first.length + second.length);
        joined.set(first);
        joined.set(second, first.length);

        return joined;
    }

    /** Find the first index of a byte sequence, or -1. */
    static #find(bytes: Uint8Array, sequence: Uint8Array): number {
        for (let index = 0; index + sequence.length <= bytes.length; index += 1) {
            if (sequence.every((byte, offset) => bytes[index + offset] === byte)) {
                return index;
            }
        }

        return -1;
    }

    /** Build a repository's directory as a file URL. */
    #remote(id: string): string {
        return pathToFileURL(this.#path(id)).href;
    }

    /** Locate a repository's directory and refuse names outside the storage directory. */
    #path(name: string): string {
        if (!NAME.test(name)) {
            throw GitError.of(
                "NAME_INVALID",
                `repository name '${name}' is invalid: must be letters, digits, '_' and '-', starting with a letter or digit`,
            );
        }

        return join(this.directory, `${name}${EXTENSION}`);
    }

    /** Resolve the commit of a reference. */
    static #commit(
        row: ListedReference,
        peeled: ReadonlyMap<string, string | null>,
    ): string | null {
        // read a branch or lightweight tag's commit
        if (row.type === "commit") {
            return row.object;
        }
        // read an annotated tag's commit
        else if (row.taggedType === "commit") {
            return row.tagged;
        }
        // read a tag of a tag's peeled commit
        else if (row.taggedType === "tag") {
            return found(peeled, row.name);
        }
        // resolve tags of trees and blobs to no commit
        else {
            return null;
        }
    }

    /** Read a for-each-ref line: the name, object and type, and a tag's tagged object and type. */
    static #row(line: string): ListedReference {
        const [name, object, type, tagged, taggedType] = line.split(" ");
        if (
            name === undefined ||
            object === undefined ||
            type === undefined ||
            tagged === undefined ||
            taggedType === undefined
        ) {
            throw new TypeError(
                `git for-each-ref line '${line}' is invalid: has fewer than five fields`,
            );
        }

        return { name, object, type, tagged, taggedType };
    }
}

/** List the directories above a reference's name, as git stores loose references. */
function directoriesOf(name: string): string[] {
    const segments = name.split("/");

    return segments.slice(1).map((_, index) => segments.slice(0, index + 1).join("/"));
}
