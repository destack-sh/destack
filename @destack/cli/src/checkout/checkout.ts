import { readPackageJson } from "@destack/build/local";
import { type FileSystem, Telemetry } from "@destack/environment";
import { relative, sep } from "node:path";
import type { PackageJson } from "@destack/package";
import { PackageName } from "@destack/package";
import { InstallationTarget } from "../catalog/installation.ts";
import { reference } from "@destack/registry/object";
import { PackageDirectory } from "@destack/object";
import { GitAuthor } from "@destack/git";
import { type Commit, type Identifier, present } from "@destack/schema";
import { type ObjectReference, RequestId } from "@destack/sync";
import { TelemetryScope } from "@destack/telemetry";
import type { CommandContext } from "../command/context.ts";
import type { WorkingTreeSource } from "@destack/machine/checkout";
import stackPackage from "@destack/stack/package";

/** The path of a repository at the universe's forge: `/@handle/name.git` below its origin. */
const REPOSITORY_PATH = /^\/(@[^/]+\/[^/]+)\.git$/u;

/** How long a package's files stay quiet before a watch pushes them: a save of several files. */
const SETTLE_MILLISECONDS = 200;

/** The directories whose changes no build reads: Git's files and installed dependencies. */
const IGNORED_DIRECTORIES = new Set([".git", "node_modules"]);

/** A directory's checkout on this computer, which pushes its working tree to its repository. */
export class LocalCheckout {
    /** The checkout registered on this computer's machine. */
    readonly id: Identifier<"checkout">;
    /** The machine administering the checkout. */
    readonly machine: Identifier<"machine">;
    /** The directory's path below the checkout's root, `.` for the root. */
    readonly path: PackageDirectory;
    /** The directory's canonical absolute path on this computer. */
    readonly directory: string;
    /** The root of the checkout's working tree on this computer. */
    readonly root: string;
    /** The package the directory declares. */
    readonly package: PackageJson["package"];
    /** The forge repository the working tree's origin points at. */
    readonly repository: Identifier<"repository">;
    /** The name of the repository, such as `@ada/apps`. */
    readonly name: string;
    /** The author of the commits the checkout's pushes make. */
    readonly author: GitAuthor;

    /** Take a checkout's directory and repository. */
    private constructor(
        fields: Pick<
            LocalCheckout,
            | "id"
            | "machine"
            | "path"
            | "directory"
            | "root"
            | "package"
            | "repository"
            | "name"
            | "author"
        >,
    ) {
        // set the checkout, its directory, its package and its repository
        this.id = fields.id;
        this.machine = fields.machine;
        this.path = fields.path;
        this.directory = fields.directory;
        this.root = fields.root;
        this.package = fields.package;
        this.repository = fields.repository;
        this.name = fields.name;
        this.author = fields.author;
    }

    /** Open the checkout of a package directory, registering it once, in a fork when asked. */
    static async open(
        directory: string,
        isFork: boolean,
        context: CommandContext,
    ): Promise<LocalCheckout> {
        // find the checkout of the directory, registering its working tree when none has it
        const client = await context.native();
        const canonical = await context.environment.files.realPath(directory);
        const { machineId } = await client.loopback.computer();
        const register = (source: WorkingTreeSource) =>
            client.machine().checkout.create({
                machineId,
                requestId: RequestId.create(client.environment),
                directory: canonical,
                source,
            });
        const registered = await register({ kind: "existing" });

        // read the package, and the repository of the universe's remote, else the package's or the fork's
        const packageJson = await readPackageJson(canonical, context.environment.files);
        const session = await context.session();
        const universe = new URL(session.universe);
        const personal = await session.personal();
        const author = GitAuthor.of(personal);
        const { handle } = personal;
        const forked = `@${handle}/${PackageName.split(packageJson.package.name).local}`;
        const name =
            LocalCheckout.#repository(registered.remote, universe) ??
            (isFork ? forked : packageJson.package.name);
        const { client: registry, home, accountId } = await context.registry(name);
        const local = PackageName.split(name).local;
        const [listed] = (
            await registry.repository.list({
                spaceId: home,
                where: { accountId, name: local },
                limit: 1,
            })
        ).items;

        // create the repository where it is missing, and point the working tree's remote of the universe at it
        const found =
            listed ??
            (await registry.repository.create({
                spaceId: home,
                accountId,
                requestId: RequestId.create(client.environment),
                name: local,
                hosting: "platform",
            }));
        const remote = new URL(`/${name}.git`, universe).href;
        const opened =
            registered.remote === remote ? registered : await register({ kind: "connect", remote });
        const below = relative(opened.directory, canonical);

        return new LocalCheckout({
            id: opened.id,
            machine: machineId,
            path: PackageDirectory.of(below),
            directory: canonical,
            root: opened.directory,
            package: packageJson.package,
            repository: found.id,
            name,
            author,
        });
    }

    /** Push the working tree as it is, or HEAD with no uncommitted change, to the reference. */
    async push(
        context: CommandContext,
        of: "tree" | "head",
    ): Promise<{
        readonly commit: Commit;
        readonly reference: ObjectReference;
        readonly name: string;
    }> {
        // lease the repository to write as the person, and push with the lease
        const client = await context.native();
        const { client: registry, home } = await context.registry(this.name);
        const lease = await registry.repository.push({ spaceId: home, id: this.repository });
        const pushed = await client.machine().checkout.push({
            machineId: this.machine,
            id: this.id,
            requestId: RequestId.create(client.environment),
            lease,
            of,
            author: this.author,
        });

        // observe the repository's references again, then read the pushed one
        await registry.repository.refresh({
            spaceId: home,
            id: this.repository,
            requestId: RequestId.create(client.environment),
        });
        const [row] = (
            await registry.reference.list({
                spaceId: home,
                where: { parentId: this.repository, name: pushed.reference },
                limit: 1,
            })
        ).items;
        const recorded = present(row, `the reference '${pushed.reference}' of '${this.name}'`);

        return {
            commit: pushed.commit,
            reference: reference.reference(recorded.scope, recorded.id),
            name: pushed.reference,
        };
    }

    /** Build a pushed commit again when its last build in the space failed. */
    async retry(commit: Commit, context: CommandContext): Promise<void> {
        // read the commit's last build in the space
        const space = await context.requireSpace();
        const native = await context.native();
        const stack = await context.package(stackPackage, await native.locate(space));
        const [last] = (
            await stack.build.list({
                spaceId: space,
                where: { commit },
                orderBy: { startedAt: "desc" },
                limit: 1,
            })
        ).items;

        // create it again from the same source when it failed
        if (last?.state === "failed") {
            await stack.build.create({
                spaceId: space,
                requestId: RequestId.create(native.environment),
                source: last.source,
            });
        }
    }

    /** Push the working tree, and describe the installation following its reference. */
    async target(context: CommandContext): Promise<InstallationTarget> {
        // push the working tree, building its commit again when its last build failed
        const { commit, name: followed } = await this.push(context, "tree");
        await this.retry(commit, context);

        // follow the pushed reference
        const { id, name } = this.package;

        return new InstallationTarget({
            packageId: id,
            selection: {
                kind: "repository",
                repository: this.repository,
                reference: followed,
                directory: this.path,
            },
            fallback: PackageName.split(name).local,
            output: { package: name, repository: this.name, commit, directory: this.path },
            detail: `${name} from checkout '${this.path}' · updates on each push`,
        });
    }

    /** Push the working tree again once each burst of changes settles, until stopped. */
    async watch(
        context: CommandContext,
        signal: AbortSignal,
        pushed: (commit: Commit) => Promise<void>,
    ): Promise<void> {
        // stop the watcher and the settling with the watch, however it ends
        const watching = new AbortController();
        let settling = new AbortController();
        try {
            // wake once a burst of changes outside Git's files and dependencies settles, failing with the watcher
            const { files, clock } = context.environment;
            let wake = awake();
            const changed = (path: string) => {
                if (path.split(sep).some((segment) => IGNORED_DIRECTORIES.has(segment))) {
                    return;
                }
                settling.abort();
                const period = new AbortController();
                settling = period;
                clock.sleep(SETTLE_MILLISECONDS, period.signal).then(
                    () => wake.resolve(),
                    () => undefined,
                );
            };
            const stopping = AbortSignal.any([signal, watching.signal]);
            LocalCheckout.#changes(this.root, files, stopping, changed).catch((error: unknown) =>
                wake.reject(error),
            );

            // push after each settled burst until stopped
            const { telemetry } = context.environment;
            const { span } = TelemetryScope.of(import.meta.destack.package, telemetry);
            const save = async () => {
                const { commit } = await this.push(context, "tree");
                await pushed(commit);
            };
            const stopped = aborted(signal);
            while (!signal.aborted) {
                await Promise.race([wake.promise, stopped]);
                if (!signal.aborted) {
                    wake = awake();

                    // save in a trace of its own, linked to the command's
                    const attributes = { "destack.checkout.path": this.path };
                    await Telemetry.detach(telemetry, (links) =>
                        span("destack.checkout.save", attributes, save, { links, level: "info" }),
                    );
                }
            }
        } finally {
            settling.abort();
            watching.abort();
        }
    }

    /** Report each change below a directory until stopped. */
    static async #changes(
        directory: string,
        files: FileSystem,
        signal: AbortSignal,
        changed: (path: string) => void,
    ): Promise<void> {
        for await (const change of await files.watch(directory, { recursive: true, signal })) {
            changed(change.path);
        }
    }

    /** Read the repository a universe's remote points at, as `@handle/name`, absent elsewhere. */
    static #repository(remote: string | null, universe: URL): string | undefined {
        // take a repository below the universe's origin
        const origin = remote === null ? null : URL.parse(remote);

        return origin?.origin === universe.origin
            ? REPOSITORY_PATH.exec(origin.pathname)?.[1]
            : undefined;
    }
}

/** Open a wake of a watch, whose failure counts as handled until awaited. */
function awake(): PromiseWithResolvers<void> {
    const wake = Promise.withResolvers<void>();
    wake.promise.catch(() => undefined);

    return wake;
}

/** Resolve once a signal aborts, at once for an aborted one. */
function aborted(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        if (signal.aborted) {
            resolve();
        }
        signal.addEventListener("abort", () => resolve(), { once: true });
    });
}
