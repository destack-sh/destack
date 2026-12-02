import { Table } from "@destack/db";
import {
    BearerProtocol,
    type Clock,
    copyRequest,
    type FileSystem,
    FileSystemError,
    untilAborted,
    waitAborted,
    WebSocketUpgrade,
} from "@destack/environment";
import type { Controller } from "@destack/db/database";
import type { NativeClient } from "@destack/account/native";
import type { Session, UserIdentity } from "@destack/account/client";
import { type ObjectClient, type ObjectsOf, ObjectCollection } from "@destack/object/client";
import stackPackage from "@destack/stack/package";
import { RequestId } from "@destack/sync";
import type { Device } from "../../device/index.ts";
import type { Builder } from "../../build.ts";
import { type AccessContext, principal } from "@destack/access";
import type { CommandHost } from "../../process/command.ts";
import { join, sep } from "node:path";
import { GitReference } from "@destack/git";
import { GitLease } from "@destack/git/local";
import * as check from "@destack/check/workspace";
import { canonicalize, Commit, Identifier, present, schema } from "@destack/schema";
import {
    type Checkout,
    type CheckoutInstallation,
    checkout,
    WorkingTree,
    type WorkingTreeSource,
} from "../object/index.ts";
import { Git } from "./git.ts";
import { type CompilerPool, type DevelopmentServer, Workspace } from "@destack/build";
import {
    type Decision,
    Observation,
    ObjectController,
    SYNCED,
    SYNCED_DECISION,
} from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { Failure } from "@destack/error";
import { Template } from "@destack/build/template";
import type { Machine } from "../../../machine/index.ts";
import { BuildImage, BuildManifest } from "@destack/package/manifest";
import type {} from "@destack/package/import-meta";
import { MachineError } from "../../../error/index.ts";

/** The lockfile Bun writes at a workspace's root. */
const LOCKFILE = "bun.lock";

/** How long an install may take: 5 minutes, a cold cache of a few hundred packages. */
const INSTALL_MILLISECONDS = 5 * 60_000;

/** How long a push of a working tree may take: 1 minute, a 100 MB pack at 2 MB/s. */
const PUSH_MILLISECONDS = 60_000;

/** How long a burst of saves stays quiet before a sync. */
const SETTLE_MILLISECONDS = 200;

/** The directories whose changes no build reads: Git's own files and installed dependencies. */
const IGNORED_DIRECTORIES = new Set([".git", "node_modules"]);

/** The machine's checkouts: their working trees' registration and members. */
export class CheckoutServer {
    /** The machine registering the checkouts. */
    readonly machine: Machine;
    /** The machine's warm compilers, released with a checkout's working tree. */
    readonly compilers: CompilerPool;
    /** The host the working trees live on: its files, Git and platform. */
    readonly host: CommandHost;
    /** The builder compiling developed working trees. */
    readonly builder: Builder;
    /** This computer's device. */
    readonly device: Device<NativeClient>;
    /** The development server of each installation this computer serves, with its space. */
    readonly #servers = new Map<
        Identifier<"installation">,
        { readonly server: DevelopmentServer; readonly space: Identifier<"space"> }
    >();
    /** Call as a person signed in on this computer. */
    readonly session: (login: Identifier<"login">) => Promise<Session<UserIdentity>>;

    /** Serve the checkouts of a machine. */
    constructor(
        fields: Pick<
            CheckoutServer,
            "machine" | "compilers" | "host" | "builder" | "device" | "session"
        >,
    ) {
        // set the fields
        this.machine = fields.machine;
        this.compilers = fields.compilers;
        this.host = fields.host;
        this.builder = fields.builder;
        this.device = fields.device;
        this.session = fields.session;
    }

    /** Implement checkouts: their Git working tree registration and their members. */
    checkout() {
        const { compilers, host } = this;

        return checkout.implement({
            methods: {
                create: {
                    prepare: async (context) => {
                        // open the working tree, then write a template's package into it
                        const { directory, source } = context.input;
                        const tree = await new Git(host).open(
                            directory,
                            source,
                            await this.#remote(),
                        );
                        if (source.kind === "template") {
                            await this.#instantiate(directory, source);
                            await this.#introduce(tree.root, source);
                        }

                        return tree;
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
                relocate: {
                    prepare: async (context) => {
                        // require the directory the working tree moved to
                        const { directory } = context.input;
                        if (directory === undefined) {
                            throw MachineError.of(
                                "RELOCATION_TARGET_REQUIRED",
                                "relocation target is required: relocate requires the directory the working tree moved to",
                            );
                        }

                        return new Git(host).relocated(
                            context.target.directory,
                            directory,
                            await this.#remote(),
                        );
                    },
                    handle: (context) =>
                        context.update({
                            directory: context.prepared.root,
                            remote: context.prepared.remote,
                        }),
                },
                delete: {
                    prepare: async (context) => context.target.directory,
                    // close the warm compilers of the unregistered working tree and of its mirror, then remove the mirror
                    confirm: async (_call, prepared) => {
                        await compilers.release(prepared);
                        const mirror = await new Git(host).removeMirror(prepared);
                        if (mirror !== undefined) {
                            await compilers.release(mirror);
                        }
                    },
                },
                push: {
                    prepare: async (context) => {
                        // commit the working tree as it is, refusing uncommitted changes when asked for HEAD
                        const { directory: root, id } = context.target;
                        const { commit, head } = await new Git(host).snapshot(
                            root,
                            `Snapshot ${id}`,
                            context.input.author,
                        );
                        if (context.input.of === "head" && commit !== head) {
                            throw MachineError.of(
                                "CHANGES_BLOCKED",
                                `cannot push the HEAD of '${root}': has uncommitted changes, so commit them first`,
                            );
                        }
                        const reference = GitReference.checkout(this.machine.id, id);

                        // push the commit with the person's lease
                        const { lease } = context.input;
                        const signal = host.clock.timeout(PUSH_MILLISECONDS);
                        await GitLease.set(lease, root, reference, commit, host, signal);

                        return { commit: Commit.parse(commit), reference };
                    },
                    handle: (context) => Promise.resolve(context.prepared),
                },
                follow: {
                    // add the installation, replacing its earlier login
                    handle: (context) => {
                        const { input, target } = context;
                        const others = target.installations.filter(
                            (each) => each.installation !== input.installation,
                        );

                        return context.update({ installations: [...others, input] });
                    },
                },
                unfollow: {
                    // drop the installation
                    handle: (context) => {
                        const { input, target } = context;
                        const left = target.installations.filter(
                            (each) => each.installation !== input.installation,
                        );

                        return context.update({ installations: left });
                    },
                },
                members: {
                    prepare: (context) =>
                        CheckoutServer.#members(context.target.directory, host.files),
                    handle: (context) => Promise.resolve(context.prepared),
                },
            },
        });
    }

    /** Follow each checkout's installations: serve each one live while it runs the checkout. */
    controller(store: ObjectStore): Controller<typeof checkout.table> {
        return {
            name: "destack.checkout.follow",
            table: checkout.table,
            when: {},
            concurrency: Infinity,
            follow: async (rows, following) => {
                // follow each installation, restarting changed ones at each change of the row
                const running = new Map<
                    string,
                    { readonly stop: AbortController; readonly done: Promise<void> }
                >();
                let row: Checkout | undefined = Table.record(
                    checkout.table,
                    present(rows[0], "a followed checkout"),
                );
                const failed = Promise.withResolvers<never>();
                try {
                    while (row !== undefined && !following.signal.aborted) {
                        // stop the installations the row no longer has, as they were
                        const current = row;
                        const wanted = new Map(
                            current.installations.map((installed) => [
                                JSON.stringify(installed),
                                installed,
                            ]),
                        );
                        for (const [key, each] of running) {
                            if (!wanted.has(key)) {
                                each.stop.abort();
                                await each.done;
                                running.delete(key);
                            }
                        }

                        // start the new ones, failing the follow at once with a failed one
                        for (const [key, installed] of wanted) {
                            if (!running.has(key)) {
                                const stop = new AbortController();
                                const signal = AbortSignal.any([following.signal, stop.signal]);
                                const done = this.#follow(current, installed, store, signal);
                                done.catch((error: unknown) => failed.reject(error));
                                running.set(key, { stop, done });
                            }
                        }
                        following.synced();

                        // read the row again at its next change
                        await Promise.race([
                            following.changed(),
                            waitAborted(following.signal),
                            failed.promise,
                        ]);
                        row = await this.machine.database
                            .snapshot()
                            .read(checkout.table)
                            .findFirst({ where: { id: current.id } });
                    }
                } finally {
                    // stop every installation
                    for (const each of running.values()) {
                        each.stop.abort();
                    }
                    await Promise.allSettled([...running.values()].map((each) => each.done));
                }
            },
        };
    }

    /** Serve one installation of a checkout live until stopped. */
    async #follow(
        row: Checkout,
        installed: CheckoutInstallation,
        store: ObjectStore,
        signal: AbortSignal,
    ): Promise<void> {
        // serve the package directory
        const directory = join(row.directory, installed.directory);
        let dependencies: string | undefined;
        let server: DevelopmentServer | undefined;
        let modules: ReadonlySet<string> = new Set();
        const watch = await TreeWatch.open(row.directory, this.host, signal);
        try {
            // sync once, then again after each settled burst of changes
            for (let changed: ReadonlySet<string> | undefined; !signal.aborted;) {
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
                    if (synced === undefined) {
                        break;
                    }
                    ({ server, dependencies, modules } = synced);
                    await CheckoutServer.#observe(store, row.id, SYNCED_DECISION);
                } catch (error) {
                    // pass on a failure a save cannot fix
                    const failure = Failure.of(error);
                    if (!Failure.isDeclared(error) || Failure.isTransient(failure)) {
                        throw error;
                    }

                    // record it, then sync from scratch at the next save
                    await CheckoutServer.#observe(
                        store,
                        row.id,
                        ObjectController.failedCondition(failure),
                    );
                    this.#servers.delete(installed.installation);
                    await server?.[Symbol.asyncDispose]();
                    server = undefined;
                    dependencies = undefined;
                    modules = new Set();
                }
                changed = await watch.settled(signal);
            }
        } finally {
            this.#servers.delete(installed.installation);
            await server?.[Symbol.asyncDispose]();
        }
    }

    /** Record whether a checkout's installations run its working tree, once per change. */
    static async #observe(
        store: ObjectStore,
        id: Identifier<"checkout">,
        decision: Decision,
    ): Promise<void> {
        // read the checkout as it stands, leaving one already recorded
        const row = await store.database
            .snapshot()
            .read(checkout.table)
            .findFirst({ where: { id } });
        const observation = { conditions: { [SYNCED]: decision } };
        if (row === undefined || Observation.isRecorded(row, observation)) {
            return;
        }

        // observe it as the machine
        await store.mutate(store.as(checkout, store.clock.now()), {
            id: RequestId.create(store.environment),
            calls: [Observation.call(checkout, row, observation)],
        });
    }

    /** Sync an installation with its working tree, answering nothing once it runs another. */
    async #sync(
        row: Checkout,
        installed: CheckoutInstallation,
        directory: string,
        changed: ReadonlySet<string> | undefined,
        held: DevelopmentServer | undefined,
        manifests: string | undefined,
        evaluated: ReadonlySet<string>,
        signal: AbortSignal,
    ): Promise<
        | {
              readonly server: DevelopmentServer;
              readonly dependencies: string;
              readonly modules: ReadonlySet<string>;
          }
        | undefined
    > {
        // trace the sync
        const attributes = { "destack.id": row.id, "destack.package.directory": directory };

        return await this.machine.scope.span("destack.checkout.sync", attributes, async () => {
            // stop once the installation runs something else
            const stack = await this.#stack(installed);
            const current = await stack.installation.get({
                scope: installed.space,
                id: installed.installation,
            });
            if (current.selection.kind !== "checkout" || current.selection.checkout !== row.id) {
                return undefined;
            }

            // install dependencies when their manifests change
            let dependencies = await this.#manifests(row.directory, directory);
            const isInstalling = dependencies !== manifests;
            if (isInstalling) {
                await this.machine.scope.span("destack.checkout.install", attributes, async () =>
                    Workspace.install(directory, this.host, {
                        isFrozen: false,
                        signal: AbortSignal.any([
                            signal,
                            this.host.clock.timeout(INSTALL_MILLISECONDS),
                        ]),
                        registry: await this.machine.registry(),
                    }),
                );
                dependencies = await this.#manifests(row.directory, directory);
            }

            // evaluate the declarations again once a module they loaded changed, failing a broken one
            const isEvaluating = [...(changed ?? [])].some((path) => evaluated.has(path));
            const again = held !== undefined && isEvaluating ? await held.evaluate() : undefined;
            const modules = again === undefined ? evaluated : new Set(again.modules);

            // keep the server unless its dependencies or its declarations changed
            const isDeclaring =
                held !== undefined &&
                again !== undefined &&
                canonicalize(again.declarations.map((each) => each.description)) !==
                    canonicalize(held.declarations.map((each) => each.description));
            if (held !== undefined && !isInstalling && !isDeclaring) {
                // rebuild for a workerd deployment
                if ((changed?.size ?? 0) > 0 && (await this.#isOnWorkerd(stack, installed))) {
                    await this.#record(row, installed, stack, directory, true, signal);
                }

                return { server: held, dependencies, modules };
            }
            await held?.[Symbol.asyncDispose]();

            // start the server, then record its build
            this.machine.scope.log.info("destack.checkout.serve", {
                "destack.id": row.id,
                "destack.checkout.installing": isInstalling,
                "destack.checkout.changed": [...(changed ?? [])],
            });
            const server = await this.machine.scope.span("destack.checkout.start", attributes, () =>
                this.builder.serve(directory),
            );
            this.#servers.set(installed.installation, { server, space: installed.space });
            const isStandalone = await this.#isOnWorkerd(stack, installed);
            await this.machine.scope.span("destack.checkout.record", attributes, () =>
                this.#record(row, installed, stack, directory, isStandalone, signal),
            );

            return { server, dependencies, modules: new Set(server.modules) };
        });
    }

    /** Report whether an installation deploys to workerd. */
    async #isOnWorkerd(
        stack: ObjectClient<ObjectsOf<typeof stackPackage>>,
        installed: CheckoutInstallation,
    ): Promise<boolean> {
        const items = await stack.deployment.findMany({
            scope: installed.space,
            where: { installation: { id: installed.installation }, runtime: "workerd" },
            limit: 1,
        });

        return items.length > 0;
    }

    /** Push a development build of the checkout and select it. */
    async #record(
        row: Checkout,
        installed: CheckoutInstallation,
        stack: ObjectClient<ObjectsOf<typeof stackPackage>>,
        directory: string,
        isStandalone: boolean,
        signal: AbortSignal,
    ): Promise<void> {
        // push the image and record its build
        const image = await this.builder.image(directory, installed.space, isStandalone, signal);
        const created = await stack.build.create({
            spaceId: installed.space,
            source: { kind: "checkout", machine: this.machine.id, checkout: row.id, image },
        });

        // select the build
        const current = await stack.installation.get({
            scope: installed.space,
            id: installed.installation,
        });
        if (current.selection.kind === "checkout") {
            await stack.installation.update({
                scope: installed.space,
                id: installed.installation,
                revision: current.revision,
                selection: { ...current.selection, build: created.id },
            });
        }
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
        const served = this.#servers.get(id.data);
        const placed =
            served === undefined ? undefined : await machine.directory.placement(served.space);
        const isServing =
            principal.machine.is(caller.subject) && placed?.placement.machine === caller.subject.id;
        if (served === undefined || !isServing) {
            throw MachineError.of(
                "INSTALLATION_DENIED",
                `development of installation '${id.data}' is forbidden: only the machine serving its space can read it while it develops`,
            );
        }

        // bridge a socket to the development server, dropping the caller's bearer
        const path = `/${rest.join("/")}${url.search}`;
        const upgrade = WebSocketUpgrade.of(request);
        if (upgrade !== undefined) {
            const protocols = upgrade.protocols.filter((protocol) => !BearerProtocol.is(protocol));
            const opened = WebSocketUpgrade.to(
                `ws+unix://${served.server.socket}:${path}`,
                protocols,
            );

            return await present(machine.bridge, "the computer's socket bridge").forward(
                opened.request,
            );
        }

        // forward the rest of the path over the server's socket
        return await this.host.network.fetch(
            copyRequest(request, { headers: request.headers }, `http://localhost${path}`),
            { unix: served.server.socket },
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

    /** Open the stack of an installation's space, as its person. */
    async #stack(
        installed: CheckoutInstallation,
    ): Promise<ObjectClient<ObjectsOf<typeof stackPackage>>> {
        // call as the installation's person at its space
        const session = await this.session(installed.login);
        const space = session.endpoint(stackPackage.id, await this.device.locate(installed.space));

        return ObjectCollection.http(stackPackage, space, this.machine.environment);
    }

    /** Read the name of the remote of the machine's universe in working trees: its host. */
    async #remote(): Promise<string> {
        const { origin } = await this.machine.universe();

        return new URL(origin).hostname;
    }

    /** Install a new package's dependencies, then commit and push it with the person's lease. */
    async #introduce(
        root: string,
        source: Extract<WorkingTreeSource, { readonly kind: "template" }>,
    ): Promise<void> {
        // install the dependencies, which writes the lockfile a frozen install reads
        const { host } = this;
        await Workspace.install(root, host, {
            isFrozen: false,
            signal: host.clock.timeout(INSTALL_MILLISECONDS),
            registry: await this.machine.registry(),
        });

        // commit everything as the person, and push the commit to its branch
        const { commit, branch } = await new Git(host).introduce(
            root,
            `Introduce ${source.name}`,
            source.author,
        );
        const signal = host.clock.timeout(PUSH_MILLISECONDS);
        await GitLease.set(source.lease, root, GitReference.branch(branch), commit, host, signal);
    }

    /** Write a package made from a template's published release into a new directory. */
    async #instantiate(
        directory: string,
        source: Extract<WorkingTreeSource, { readonly kind: "template" }>,
    ): Promise<void> {
        // pull the template's release whole, its source files among them
        const { machine, compilers, host } = this;
        const image = await machine.resolve(source.template, source.release);
        await machine.pull(source.template, { kind: "image", digest: image }, "all");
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
        const template = new Template(new Map(files));

        // make the package, selecting the template's own dependencies at their released versions
        const selected = linked.filter(([name]) => template.dependencies.includes(name));
        const parameters = {
            id: Identifier.create("package", machine.environment),
            name: source.name,
            dependencies: Object.fromEntries(selected),
            versions: Object.fromEntries(linked.map(([name, each]) => [name, each.version])),
        };
        await template.write(directory, parameters, await compilers.toolchain(), host.files);
    }

    /** List the Destack packages of a working tree's workspace, by path below its root. */
    static async #members(root: string, files: FileSystem): Promise<string[]> {
        // read the enclosing workspace
        const workspace = await check.Workspace.read(root, files);
        if (workspace === undefined) {
            return [];
        }

        // take the members below the working tree's root that declare a Destack package
        const members = await Promise.all(
            workspace.members.map(async (member) => {
                // take a member with a destack.json, by its path below the root
                const path = join(workspace.root, member.directory);
                const below = WorkingTree.below(root, path);
                const isMember =
                    below !== undefined && (await files.exists(join(path, "destack.json")));

                return isMember ? [below] : [];
            }),
        );

        return members.flat().toSorted();
    }
}

/** A working tree watched for a whole follow, its changed paths kept until taken. */
class TreeWatch {
    /** The clock the settle window runs on. */
    readonly #clock: Clock;
    /** The changed paths since the last take. */
    readonly #changed = new Set<string>();
    /** Resolved at the next change. */
    #next = Promise.withResolvers<void>();
    /** The failure the watch ended with, absent while it runs. */
    #failure: Error | undefined;

    /** Keep changes on a clock. */
    private constructor(clock: Clock) {
        this.#clock = clock;
    }

    /** Watch a root until the signal aborts, keeping changes outside the ignored directories. */
    static async open(
        root: string,
        host: Pick<CommandHost, "files" | "clock">,
        signal: AbortSignal,
    ): Promise<TreeWatch> {
        // watch the tree, failing the watch once it ends unasked
        const watch = new TreeWatch(host.clock);
        const changes = await host.files.watch(root, { recursive: true, signal });
        void (async () => {
            for await (const { path } of changes) {
                if (!path.split(sep).some((segment) => IGNORED_DIRECTORIES.has(segment))) {
                    watch.#changed.add(join(root, path));
                    watch.#next.resolve();
                }
            }
            if (!signal.aborted) {
                watch.#end(
                    MachineError.of(
                        "CHECKOUT_WATCH_BROKEN",
                        `watching checkout '${root}' is broken: the watch ended unasked`,
                    ),
                );
            }
        })().catch((error: unknown) =>
            watch.#end(error instanceof Error ? error : Failure.error(Failure.of(error))),
        );

        return watch;
    }

    /** Wait for changes, then until none came for the settle window, and take them. */
    async settled(signal: AbortSignal): Promise<ReadonlySet<string>> {
        // wait for a first change, then for a quiet window after the last
        for (;;) {
            this.#refuse();
            if (this.#changed.size === 0) {
                await untilAborted(this.#next.promise, signal);
                this.#next = Promise.withResolvers<void>();
            } else {
                const next = this.#next.promise.then(() => "changed" as const);
                const quiet = this.#clock
                    .sleep(SETTLE_MILLISECONDS, signal)
                    .then(() => "quiet" as const);
                if ((await Promise.race([next, quiet])) === "quiet") {
                    break;
                }
                this.#next = Promise.withResolvers<void>();
            }
            if (signal.aborted) {
                break;
            }
        }

        // take the changes kept so far
        const taken = new Set(this.#changed);
        this.#changed.clear();

        return taken;
    }

    /** End the watch with a failure, which the next wait answers. */
    #end(failure: Error): void {
        this.#failure = failure;
        this.#next.resolve();
    }

    /** Refuse waiting on a watch that ended. */
    #refuse(): void {
        if (this.#failure !== undefined) {
            throw this.#failure;
        }
    }
}
