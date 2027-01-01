import { Table } from "@destack/db";
import {
    type FileSystem,
    BearerProtocol,
    copyRequest,
    FileSystemError,
    WebSocketUpgrade,
} from "@destack/environment";
import type { Controller } from "@destack/db/database";
import { assignment, placement } from "@destack/account/object";
import installationPackage from "@destack/installation/package";
import { RequestId } from "@destack/sync";
import { Installation, installation } from "@destack/installation/object";
import type { Builder } from "../../../machine/builder.ts";
import { type AccessContext, principal } from "@destack/access";
import type { CommandHost } from "../../process/command.ts";
import { join } from "node:path";
import { GitReference } from "@destack/git";
import { GitLease } from "@destack/git/host";
import type { Lease } from "@destack/resource";
import { canonicalize, Commit, Digest, Identifier, present, schema } from "@destack/schema";
import {
    type Checkout,
    checkout,
    SYNCED_CONDITION,
    WorkingTree,
    type WorkingTreeSource,
} from "../object/index.ts";
import { Git } from "./git.ts";
import type { CompilerPool, DevelopmentServer } from "@destack/build";
import {
    EVERY_SCOPE,
    ObjectController,
    type ObjectServer,
    Report,
    type RowShape,
    Shape,
    SYNCED,
} from "@destack/object";
import { type ObjectStore, STARTING_RETRY_MILLISECONDS } from "@destack/object/server";
import { Failure } from "@destack/error";
import type { Toolchain } from "@destack/package/toolchain";
import type { Machine } from "../../../machine/index.ts";
import { BuildImage, BuildManifest } from "@destack/package/manifest";
import { DevelopmentPath, OriginPath } from "@destack/package";
import { MachineError } from "../../../error/index.ts";
import { InstallationError } from "@destack/installation/error";

/** The lockfile Bun writes at a workspace's root. */
const LOCKFILE = "bun.lock";

/** The directory of a working tree's Git repository. */
const GIT_DIRECTORY = ".git";

/** The prefix of the temporary directory with the copy of a Git repository. */
const COPY_PREFIX = "destack-git-";

/** The path prefix of a development server's update streams. */
const UPDATES_PATH = `${OriginPath.development}/${DevelopmentPath.events}`;

/** The headers of an update stream, as a development server answers them. */
const UPDATES_HEADERS = { "content-type": "text/event-stream", "cache-control": "no-store" };

/** How long an install may take: 5 minutes, a cold cache of a few hundred packages. */
const INSTALL_MILLISECONDS = 5 * 60_000;

/** How long a push of a working tree may take: 1 minute, a 100 MB pack at 2 MB/s. */
const PUSH_MILLISECONDS = 60_000;

/** Write editor and direct-tool settings for a newly introduced package directory. */
export type PackageConfigurator = (
    directory: string,
    toolchain: Toolchain,
    files: FileSystem,
) => Promise<void>;

/** The machine's checkouts: their working trees' registration and members. */
export class CheckoutServer {
    /** The machine registering the checkouts. */
    readonly machine: Machine;
    /** The machine's warm compilers, opened on first use and released with a working tree. */
    readonly compilers: () => Promise<CompilerPool>;
    /** The host the working trees live on: its files, Git and platform. */
    readonly host: CommandHost;
    /** The builder compiling developed working trees. */
    readonly builder: Builder;
    /** Write tool settings when introducing a template checkout. */
    readonly configure: PackageConfigurator | undefined;
    /** The development of each installation this computer serves. */
    readonly #developments = new Map<Identifier<"installation">, Development>();

    /** Serve the checkouts of a machine. */
    constructor(
        fields: Pick<CheckoutServer, "machine" | "compilers" | "host" | "builder"> &
            Partial<Pick<CheckoutServer, "configure">>,
    ) {
        // set the fields
        this.machine = fields.machine;
        this.compilers = fields.compilers;
        this.host = fields.host;
        this.builder = fields.builder;
        this.configure = fields.configure;
    }

    /** Serve checkouts: their Git working tree registration and their members. */
    checkout(): ObjectServer<typeof checkout> {
        const { compilers, host } = this;

        return {
            methods: {
                create: {
                    prepare: async (context) => {
                        // make a template's package, else open the working tree
                        const { directory, source } = context.input;
                        if (source.kind === "template") {
                            return await this.#make(directory, source);
                        }

                        return await new Git(host).open(directory, source, await this.#remote());
                    },
                    handle: (context, next) =>
                        next(
                            context.with({
                                input: {
                                    ...context.input,
                                    directory: context.prepared.root,
                                    remote: context.prepared.remote,
                                },
                            }),
                        ),
                },
                update: {
                    prepare: async (context) => {
                        // keep the working tree where it is
                        const { directory } = context.input;
                        const { target } = context;
                        if (directory === undefined) {
                            const { remote } = target;

                            return { directory: target.directory, root: target.directory, remote };
                        }

                        // read the directory the working tree moved to
                        return new Git(host).relocated(
                            target.directory,
                            directory,
                            await this.#remote(),
                        );
                    },
                    handle: (context) =>
                        context.update({
                            directory: context.prepared.root,
                            remote: context.prepared.remote,
                            debounce: context.input.debounce ?? context.target.debounce,
                        }),
                },
                delete: {
                    prepare: async (context) => context.target.directory,
                    // release what the machine runs for the working tree
                    confirm: async (_call, prepared) => {
                        // close the warm compilers of the unregistered working tree
                        const opened = await compilers();
                        await opened.release(prepared);

                        // remove its mirror, whose warm compilers close first
                        const mirror = await new Git(host).removeMirror(prepared);
                        if (mirror !== undefined) {
                            await opened.release(mirror);
                        }
                    },
                },
                push: {
                    prepare: async (context) => {
                        // push HEAD to its branch for a release
                        const { directory: root, id } = context.target;
                        const { of, lease, author } = context.input;
                        const git = new Git(host);
                        let commit: string;
                        if (of === "head") {
                            const released = await git.release(root);
                            commit = released.commit;
                            const remote = await this.#remoteOf(root, context.target.remote);
                            await this.#push(root, remote, released.branch, commit, lease);
                            await git.record(root, remote, released.branch, commit);
                        }
                        // else push the working tree as it is to the checkout's reference
                        else {
                            commit = await git.snapshot(root, `Snapshot ${id}`, author);
                            const reference = GitReference.checkout(this.machine.id, id);
                            const signal = host.clock.timeout(PUSH_MILLISECONDS);
                            await GitLease.set(lease, root, reference, commit, host, signal);
                        }

                        return { commit: Commit.parse(commit) };
                    },
                    handle: (context) => Promise.resolve(context.prepared),
                },
                members: {
                    prepare: (context) => new Git(host).members(context.target.directory),
                    handle: (context) => Promise.resolve(context.prepared),
                },
            },
        };
    }

    /** Follow the installations selecting this machine's checkouts. */
    static shapes(machineId: Identifier<"machine">): RowShape[] {
        // follow the installations naming this machine
        const where = { machine: { id: machineId } };
        const queries = [installation.query({ scope: EVERY_SCOPE, where })];

        return [
            // in each space the machine serves
            Shape.per(placement, {
                parameters: async () => undefined,
                where: () => where,
                shape: async (row) => ({ scope: row.space.id, queries }),
            }),
            // in the space of each placement the machine has work in
            Shape.per(assignment, {
                parameters: async () => undefined,
                where: () => where,
                shape: async (row, _parameters, view) => {
                    const placed = await view
                        .read(placement.table)
                        .findFirst({ where: { id: row.placement.id } });

                    return placed === undefined ? undefined : { scope: placed.space.id, queries };
                },
            }),
        ];
    }

    /** Develop each installation selecting a checkout of this machine, until it selects another. */
    controller(store: ObjectStore): Controller<typeof installation.table> {
        return {
            name: "destack.checkout.develop",
            table: installation.table,
            by: ["id"],
            when: { machineId: { isNotNull: true }, deletedAt: { isNull: true } },
            concurrency: Infinity,
            follow: async (rows, following) => {
                // develop the installation, again at each change of its source
                let row: Installation | undefined = Table.record(
                    installation.table,
                    present(rows[0], "a developed installation"),
                );
                while (row !== undefined && !following.signal.aborted) {
                    // develop the selected checkout until the source changes
                    const current = row;
                    const stop = new AbortController();
                    const signal = AbortSignal.any([following.signal, stop.signal]);
                    let isDeveloping = true;
                    const developing = this.#develop(current, store, signal).finally(() => {
                        isDeveloping = false;
                    });
                    following.synced();

                    // read the row again at each change, stopping once it selects another checkout
                    let selected = canonicalize(current.source);
                    while (
                        row !== undefined &&
                        !following.signal.aborted &&
                        selected === canonicalize(current.source)
                    ) {
                        await (isDeveloping
                            ? Promise.race([following.changed(), developing])
                            : following.changed());
                        row = await this.machine.database
                            .snapshot()
                            .read(installation.table)
                            .findFirst({ where: { id: current.id, deletedAt: { isNull: true } } });
                        selected = row === undefined ? "" : canonicalize(row.source);
                    }
                    stop.abort();
                    await developing;
                }
            },
        };
    }

    /** Develop an installation's checkout: its package directory, live until stopped. */
    async #develop(
        installed: Installation,
        store: ObjectStore,
        signal: AbortSignal,
    ): Promise<void> {
        // develop only a checkout of this machine
        const { source } = installed;
        if (source.kind !== "checkout" || source.machine !== this.machine.id) {
            return;
        }

        // read the selected checkout for a consenter who operates this machine
        let row: Checkout;
        try {
            row = await this.#checkout(installed, source.checkout, store, signal);
        } catch (error) {
            // pass on a failure a retry may resolve, or a cancel
            if (!Failure.isRefusal(error)) {
                throw error;
            }
            const failure = Failure.of(error);

            // record it on the installation until it selects another source
            await this.#declare(installed, { outcome: "failed", failure });

            return;
        }

        // follow its package's directory live
        const directory = await new Git(this.host).member(row.directory, installed.packageId);
        await this.#follow(row, installed, directory, store, signal);
    }

    /** Read an installation's checkout, refusing a consenter who does not operate this machine. */
    async #checkout(
        installed: Installation,
        id: Checkout["id"],
        store: ObjectStore,
        signal: AbortSignal,
    ): Promise<Checkout> {
        // refuse a consenter who does not operate this machine
        const space = schema.identifier("space").parse(installed.scope);
        await this.machine.consent(Installation.consenter(installed), space, store, signal);

        // read the checkout
        const row = await this.machine.database
            .snapshot()
            .read(checkout.table)
            .findFirst({ where: { id } });
        if (row === undefined) {
            throw MachineError.of(
                "CHECKOUT_NOT_FOUND",
                `checkout '${id}' not found: installation '${installed.id}' selects it`,
            );
        }

        return row;
    }

    /** Serve one installation of a checkout live until stopped. */
    async #follow(
        row: Checkout,
        installed: Installation,
        directory: string,
        store: ObjectStore,
        signal: AbortSignal,
    ): Promise<void> {
        // serve the package directory, the installation starting until its server serves
        let dependencies: string | undefined;
        let server: DevelopmentServer | undefined;
        let modules: ReadonlySet<string> = new Set();
        const space = schema.identifier("space").parse(installed.scope);
        this.#change(installed.id, space, { status: "starting" });
        try {
            // sync once, then again after each batch of changes
            const { directory: root, debounce } = row;
            const git = new Git(this.host);
            const ignored = () => git.ignored(root);
            for await (const changed of WorkingTree.watch(
                root,
                debounce,
                ignored,
                this.host,
                signal,
            )) {
                // sync, recording the outcome
                try {
                    const synced = await this.#sync(
                        row,
                        installed,
                        directory,
                        changed,
                        server,
                        dependencies,
                        modules,
                        signal,
                    );
                    ({ server, dependencies, modules } = synced);
                    await CheckoutServer.#observe(store, row.id, {
                        decision: { status: "true", reason: SYNCED, message: "" },
                    });
                } catch (error) {
                    // forget the server the failed sync stopped
                    server = undefined;
                    dependencies = undefined;
                    modules = new Set();

                    // pass on a failure a retry may resolve, or a cancel
                    if (!Failure.isRefusal(error)) {
                        throw error;
                    }
                    const failure = Failure.of(error);

                    // record it on the checkout and its installation
                    await CheckoutServer.#observe(store, row.id, ObjectController.failed(failure));
                    await this.#declare(installed, { outcome: "failed", failure });
                }
            }
        } finally {
            this.#developments.get(installed.id)?.ended.abort();
            this.#developments.delete(installed.id);
            await server?.[Symbol.asyncDispose]();
        }
    }

    /** Change an installation's development to a state, ending the one before. */
    #change(
        id: Identifier<"installation">,
        space: Identifier<"space">,
        state: DevelopmentState,
    ): void {
        this.#developments.get(id)?.ended.abort();
        this.#developments.set(id, { space, ended: new AbortController(), ...state });
    }

    /** Record whether a checkout's installations run its working tree, once per change. */
    static async #observe(
        store: ObjectStore,
        id: Identifier<"checkout">,
        report: Report,
    ): Promise<void> {
        // read the checkout as it stands, leaving one already recorded
        const row = await store.database
            .snapshot()
            .read(checkout.table)
            .findFirst({ where: { id } });
        if (row === undefined || Report.isRecorded(row, report, SYNCED_CONDITION)) {
            return;
        }

        // observe it as the machine
        await store.mutate(store.as(checkout, store.clock.now()), {
            id: RequestId.create(store.environment),
            calls: [Report.call(checkout, row, report, SYNCED_CONDITION)],
        });
    }

    /** Sync an installation with its working tree, answering a failure with no server running. */
    async #sync(
        row: Checkout,
        installed: Installation,
        directory: string,
        changed: ReadonlySet<string>,
        held: DevelopmentServer | undefined,
        manifests: string | undefined,
        evaluated: ReadonlySet<string>,
        signal: AbortSignal,
    ): Promise<{
        readonly server: DevelopmentServer;
        readonly dependencies: string;
        readonly modules: ReadonlySet<string>;
    }> {
        // trace the sync
        const attributes = { "destack.id": row.id, "destack.package.directory": directory };

        return await this.machine.scope.span("destack.checkout.sync", attributes, async () => {
            // track the running server: the held one, then none, then the one this sync starts
            const space = schema.identifier("space").parse(installed.scope);
            let running = held;
            try {
                // install dependencies when their manifests change
                let dependencies = await this.#manifests(row.directory, directory);
                const isInstalling = dependencies !== manifests;
                if (isInstalling) {
                    await this.machine.scope.span(
                        "destack.checkout.install",
                        attributes,
                        async () => {
                            const [{ Workspace }, registry] = await Promise.all([
                                import("@destack/build"),
                                this.builder.registry(),
                            ]);

                            return await Workspace.install(directory, this.host, {
                                isFrozen: false,
                                signal: AbortSignal.any([
                                    signal,
                                    this.host.clock.timeout(INSTALL_MILLISECONDS),
                                ]),
                                registry,
                            });
                        },
                    );
                    dependencies = await this.#manifests(row.directory, directory);
                }

                // evaluate the declarations again once a module they loaded changed, failing a broken one
                const isEvaluating = [...changed].some((path) => evaluated.has(path));
                const again =
                    held !== undefined && isEvaluating ? await held.evaluate() : undefined;
                const modules = again === undefined ? evaluated : new Set(again.modules);

                // keep the server unless its dependencies or its declarations changed
                const isDeclaring =
                    held !== undefined &&
                    again !== undefined &&
                    canonicalize(again.declarations.map((each) => each.description)) !==
                        canonicalize(held.declarations.map((each) => each.description));
                if (held !== undefined && !isInstalling && !isDeclaring) {
                    // declare the save to restart failed instances
                    await this.#declare(installed, { outcome: "saved" });

                    return { server: held, dependencies, modules };
                }

                // stop the held server, the installation starting until the new one serves
                this.#change(installed.id, space, { status: "starting" });
                running = undefined;
                await held?.[Symbol.asyncDispose]();

                // start the server, then observe its declarations
                this.machine.scope.log.info("destack.checkout.served", {
                    "destack.id": row.id,
                    "destack.checkout.installing": isInstalling,
                    "destack.checkout.changed": [...changed],
                });
                const server = await this.machine.scope.span(
                    "destack.checkout.start",
                    attributes,
                    () => this.builder.serve(directory),
                );
                running = server;
                this.#change(installed.id, space, { status: "serving", server });
                await this.#declare(installed, {
                    outcome: "served",
                    declarations: await this.#digest(server),
                });

                return { server, dependencies, modules: new Set(server.modules) };
            } catch (error) {
                // answer the failure, then stop the server still running, so a failed sync leaves none
                const failure = Failure.of(error);
                this.#change(installed.id, space, { status: "failed", failure });
                await running?.[Symbol.asyncDispose]();
                throw error;
            }
        });
    }

    /** Digest the declarations a server serves. */
    #digest(server: DevelopmentServer): Promise<Digest> {
        const descriptions = server.declarations.map((each) => each.description);

        return Digest.json(descriptions, this.machine.environment.crypto);
    }

    /** Declare on its installation what a server serves, or the failure it met. */
    async #declare(
        installed: Installation,
        served:
            | { readonly outcome: "served"; readonly declarations: Digest }
            | { readonly outcome: "saved" }
            | { readonly outcome: "failed"; readonly failure: Failure },
    ): Promise<void> {
        // declare it on the installation, calling the space as this machine
        const { scope, id } = installed;
        const space = schema.identifier("space").parse(scope);
        const stack = await this.machine.connect(installationPackage, space);
        await stack.installation.declare({ scope, id, ...served });
    }

    /** Forward a development request to the installation's development server. */
    async development(request: Request, caller: AccessContext): Promise<Response> {
        // read the installation from the path
        const url = new URL(request.url);
        const [, segment = "", ...rest] = url.pathname.split("/");
        const id = schema.identifier("installation").safeParse(segment);
        if (!id.success) {
            throw MachineError.of(
                "TARGET_INVALID",
                `'${url.pathname}' is invalid: missing installation`,
            );
        }

        // allow only the machine serving the installation's space
        const { machine } = this;
        const development = this.#developments.get(id.data);
        const placed =
            development === undefined
                ? undefined
                : await machine.directory.placement(development.space);
        const isServing =
            principal.machine.is(caller.subject) && placed?.placement.machine === caller.subject.id;
        if (development === undefined || !isServing) {
            throw MachineError.of(
                "INSTALLATION_DENIED",
                `development of installation '${id.data}' is forbidden: only the machine serving its space can read it while it develops`,
            );
        }

        // hold the update stream of a development not serving until its next state, which the runner loads anew
        const path = `/${rest.join("/")}${url.search}`;
        if (development.status !== "serving" && path.startsWith(UPDATES_PATH)) {
            const ended = AbortSignal.any([development.ended.signal, request.signal]);
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode(`: ${development.status}\n\n`));
                    ended.addEventListener("abort", () => controller.close(), { once: true });
                },
            });

            return new Response(stream, { headers: UPDATES_HEADERS });
        }
        // ask the serving machine to wait for a development server still starting
        else if (development.status === "starting") {
            throw InstallationError.of(
                "INSTALLATION_UNAVAILABLE",
                `installation '${id.data}' is unavailable: its development server is starting`,
                { retryAfter: STARTING_RETRY_MILLISECONDS },
            );
        }
        // answer its other requests the failure of the sync the next save retries
        else if (development.status === "failed") {
            throw Failure.error(development.failure);
        }
        const { server } = development;

        // log each update stream a runner opens on the server
        if (path.startsWith(UPDATES_PATH)) {
            machine.scope.log.info("destack.checkout.followed", { "destack.id": id.data });
        }

        // bridge a socket to the development server, dropping the caller's bearer
        const upgrade = WebSocketUpgrade.of(request);
        if (upgrade !== undefined) {
            const protocols = upgrade.protocols.filter((protocol) => !BearerProtocol.is(protocol));
            const opened = WebSocketUpgrade.to(`ws+unix://${server.socket}:${path}`, protocols);

            return await machine.bridge.forward(opened.request);
        }

        // forward the rest of the path over the server's socket
        return await this.host.network.fetch(
            copyRequest(request, { headers: request.headers }, `http://localhost${path}`),
            { unix: server.socket },
        );
    }

    /** Read a package's dependency manifests: its and the root's package.json, and the lockfile. */
    async #manifests(root: string, directory: string): Promise<string> {
        // read each, absent when missing
        const { files } = this.host;
        const paths = [
            join(directory, "package.json"),
            join(root, "package.json"),
            join(root, LOCKFILE),
        ];
        const read = await Promise.all(
            paths.map((path) => files.readTextFile(path).catch(FileSystemError.absent)),
        );

        return JSON.stringify(read);
    }

    /** Read the name of the universe's remote in working trees: its host and any port. */
    async #remote(): Promise<string> {
        // join host and port with a dash, since a colon breaks Git refs
        const { origin } = await this.machine.universe();
        const { hostname, port } = new URL(origin);

        return port === "" ? hostname : `${hostname}-${port}`;
    }

    /** Make a template's package in an empty directory: all of it, or nothing when it fails. */
    async #make(directory: string, source: TemplateSource): Promise<WorkingTree> {
        // refuse a directory with files, unless they are its Git repository
        const { host } = this;
        const { files } = host;
        await files.mkdir(directory, { recursive: true });
        const entries = await files.readDirectory(directory);
        const other = entries.find((entry) => entry.name !== GIT_DIRECTORY);
        if (other !== undefined) {
            throw MachineError.of(
                "DIRECTORY_BLOCKED",
                `cannot make '${source.name}' in '${directory}': the directory has '${other.name}'`,
            );
        }

        // refuse a repository with commits, which the package's push would publish
        const git = new Git(host);
        const isRepository = entries.length > 0;
        if (isRepository && (await git.hasCommit(directory))) {
            throw MachineError.of(
                "DIRECTORY_BLOCKED",
                `cannot make '${source.name}' in '${directory}': its Git repository has commits`,
            );
        }

        // refuse a package whose repository has commits
        const signal = host.clock.timeout(PUSH_MILLISECONDS);
        if (!(await GitLease.isEmpty(source.lease, directory, host, signal))) {
            throw MachineError.of("PACKAGE_EXISTS", `package '${source.name}' already exists`);
        }

        // copy the directory's repository, to restore after a failure
        const temporary = await files.makeTemporaryDirectory(COPY_PREFIX);
        const copy = join(temporary, GIT_DIRECTORY);
        if (isRepository) {
            await files.copy(join(directory, GIT_DIRECTORY), copy);
        }

        // write, install and push the package in its place, which its links are relative to
        let tree: WorkingTree;
        try {
            tree = await git.open(directory, source, await this.#remote());
            await this.#instantiate(directory, source);
            await this.#introduce(tree.root, source);
        } catch (error) {
            // leave the directory as it was, else tell where the copy of its repository is
            await this.#restore(directory, isRepository ? copy : undefined).catch(
                (cause: unknown) => {
                    throw MachineError.of(
                        "DIRECTORY_BLOCKED",
                        isRepository
                            ? `cannot restore '${directory}': the copy of its Git repository is '${copy}'`
                            : `cannot clear '${directory}': remove its files`,
                        { cause: new AggregateError([error, cause], "making a package failed") },
                    );
                },
            );
            await files.remove(temporary, { recursive: true });
            throw error;
        }

        // remove the copy
        await files.remove(temporary, { recursive: true });

        return tree;
    }

    /** Empty a directory, then copy its Git repository back when it had one. */
    async #restore(directory: string, copy: string | undefined): Promise<void> {
        // remove everything in the directory
        const { files } = this.host;
        for (const { name } of await files.readDirectory(directory)) {
            await files.remove(join(directory, name), { recursive: true });
        }

        // copy the repository back
        if (copy !== undefined) {
            await files.copy(copy, join(directory, GIT_DIRECTORY));
        }
    }

    /** Install a new package's dependencies, then commit and push it with the person's lease. */
    async #introduce(root: string, source: TemplateSource): Promise<void> {
        // install the dependencies, which writes the lockfile a frozen install reads
        const { host } = this;
        const [{ Workspace }, registry] = await Promise.all([
            import("@destack/build"),
            this.builder.registry(),
        ]);
        await Workspace.install(root, host, {
            isFrozen: false,
            signal: host.clock.timeout(INSTALL_MILLISECONDS),
            registry,
        });

        // write the tool settings, which read the roles of the installed dependencies
        const { configure } = this;
        if (configure === undefined) {
            throw MachineError.of(
                "CONFIGURATION_BROKEN",
                `cannot configure '${source.name}': no package configurator`,
            );
        }

        // run the configurator as long work, since its native tools run outside the world's effects
        const toolchain = await (await this.compilers()).toolchain();
        await host.scheduler.run(() => configure(root, toolchain, host.files), { isLong: true });

        // commit everything as the person
        const git = new Git(host);
        const { commit, branch } = await git.introduce(
            root,
            `Introduce ${source.name}`,
            source.author,
        );

        // track the server's branch, then push the commit last, as nothing may fail after it
        const remote = await this.#remoteOf(root, source.remote);
        await git.record(root, remote, branch, commit);
        await git.track(root, remote, branch);
        await this.#push(root, remote, branch, commit, source.lease);
    }

    /** Read the name of a checkout's remote for the server: the one with its URL, else today's. */
    async #remoteOf(root: string, url: string | null): Promise<string> {
        const found = url === null ? undefined : await new Git(this.host).remote(root, url);

        return found ?? (await this.#remote());
    }

    /** Move the server's branch forward to a commit, refusing one with other commits. */
    async #push(
        root: string,
        remote: string,
        branch: string,
        commit: string,
        lease: Lease,
    ): Promise<void> {
        // move the branch with the person's lease
        const { host } = this;
        const signal = host.clock.timeout(PUSH_MILLISECONDS);
        const isAdvanced = await GitLease.advance(lease, root, branch, commit, host, signal);
        if (!isAdvanced) {
            throw MachineError.of(
                "RELEASE_BLOCKED",
                `cannot release checkout '${root}': branch '${branch}' at '${remote}' has other commits, so pull '${branch}' from '${remote}' first`,
            );
        }
    }

    /** Write a package made from a template's published release into a new directory. */
    async #instantiate(directory: string, source: TemplateSource): Promise<void> {
        // pull the template's release whole, its source files among them
        const { machine, compilers, host } = this;
        const image = await machine.cache.resolve(source.template, source.release);
        await machine.cache.pull(source.template, { kind: "image", digest: image }, "all");
        const opened = await machine.builds.image(image);

        // read the packages the release links, each at the version it released with
        const links = Object.entries(BuildImage.links(opened, opened.root));
        const linked = await Promise.all(
            links.map(async ([name, digest]) => {
                const manifest = await machine.builds.get(digest);

                return [name, BuildManifest.package(manifest)] as const;
            }),
        );

        // read the template's files
        const reader = await machine.builds.contents(opened.root);
        const files = await Promise.all(
            (await reader.files()).map(
                async (file) => [file.path, await reader.load(file.path)] as const,
            ),
        );
        const { Template } = await import("@destack/build/template");
        const template = new Template(new Map(files));

        // make the package, selecting the template's own dependencies at their released versions
        const selected = linked.filter(([name]) => template.dependencies.includes(name));
        const parameters = {
            id: Identifier.create("package", machine.environment),
            name: source.name,
            dependencies: Object.fromEntries(selected),
            versions: Object.fromEntries(linked.map(([name, each]) => [name, each.version])),
        };
        const toolchain = await (await compilers()).toolchain();
        await host.scheduler.run(
            () => template.write(directory, parameters, toolchain, host.files),
            { isLong: true },
        );
    }
}

/** A new package's template, remote and author. */
type TemplateSource = Extract<WorkingTreeSource, { readonly kind: "template" }>;

/** The state of an installation's development: starting, serving, or failed until a save. */
type DevelopmentState =
    | { readonly status: "starting" }
    | { readonly status: "serving"; readonly server: DevelopmentServer }
    | { readonly status: "failed"; readonly failure: Failure };

/** The development of one installation, in its space, ended once its state changes. */
type Development = {
    readonly space: Identifier<"space">;
    readonly ended: AbortController;
} & DevelopmentState;
