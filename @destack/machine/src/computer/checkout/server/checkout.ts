import { type FileSystem, FileSystemError, waitAborted } from "@destack/environment";
import type { Select } from "@destack/db";
import type { Controller, Following } from "@destack/db/database";
import type { NativeClient } from "@destack/account/native";
import type { Session, UserIdentity } from "@destack/account/client";
import { type ClientOf, createClient } from "@destack/object/client";
import { GitAuthor } from "@destack/git";
import registryPackage from "@destack/registry/package";
import stackPackage from "@destack/stack/package";
import { RequestId } from "@destack/sync";
import type { Device } from "../../device/index.ts";
import type { Builder } from "../../build.ts";
import { CheckoutDevelopment, type CheckoutFollower } from "../object/index.ts";
import { type AccessContext, principal } from "@destack/access";
import { ViewDescription } from "@destack/package/manifest";
import type { CommandHost } from "../../process/command.ts";
import { join, sep } from "node:path";
import { GitReference } from "@destack/git";
import { GitLease } from "@destack/git/local";
import * as check from "@destack/check/workspace";
import { Commit, type Digest, Identifier, present, schema } from "@destack/schema";
import { checkout, WorkingTree, type WorkingTreeSource } from "../object/index.ts";
import { Git } from "./git.ts";
import { type CompilerPool, Workspace } from "@destack/build";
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

/** How long a burst of changes in a developed working tree stays quiet before it compiles again. */
const SETTLE_MILLISECONDS = 200;

/** The directories whose changes no build reads: Git's own files and installed dependencies. */
const IGNORED_DIRECTORIES = new Set([".git", "node_modules"]);

/** How long a machine's wait for a newer development build holds: 25 s, below the idle limit. */
const DEVELOPMENT_WAIT_MILLISECONDS = 25_000;

/** The output a page loads live from a developed working tree. */
const BROWSER_OUTPUT = "browser";

/** A checkout as its table stores it. */
type CheckoutRow = Select<typeof checkout.table>;

/** A follower's person's session and clients of its repository's forge and installation's space. */
interface FollowerClients {
    /** The person's session on this computer. */
    readonly session: Session<UserIdentity>;
    /** The registry of the repository's forge. */
    readonly registry: ClientOf<typeof registryPackage>;
    /** The stack of the installation's space. */
    readonly stack: ClientOf<typeof stackPackage>;
}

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
    /** This computer's device, which locates the spaces developed installations live in. */
    readonly device: Device<NativeClient>;
    /** Call as a person signed in on this computer, as development does for them. */
    readonly session: (login: Identifier<"login">) => Promise<Session<UserIdentity>>;

    /** Serve the checkouts of a machine. */
    constructor(
        fields: Pick<
            CheckoutServer,
            "machine" | "compilers" | "host" | "builder" | "device" | "session"
        >,
    ) {
        // set the machine, its compilers, its host, its builder and the people's sessions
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
                    prepare: (context) =>
                        this.#push(
                            context.target,
                            context.input.lease,
                            context.input.author,
                            context.input.of,
                        ),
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

    /** Develop each checkout while installations run it: compile on change, serve and deploy. */
    controller(): Controller<typeof checkout.table> {
        return {
            name: "destack.checkout.develop",
            table: checkout.table,
            when: {},
            concurrency: Infinity,
            follow: async (rows, following) => {
                // develop the checkout as it stands, again after each change of its row
                const { signal } = following;
                let row: CheckoutRow | undefined = present(rows[0], "a developed checkout");
                while (row !== undefined && !signal.aborted) {
                    // develop until the row changes, idle while nothing runs it, then read it again
                    await this.#developUntilChanged(row, following);
                    row = await this.machine.database
                        .snapshot()
                        .read(checkout.table)
                        .findFirst({ where: { id: row.id } });
                }
            },
        };
    }

    /** Develop each installation of a checkout until its row changes or the follow stops. */
    async #developUntilChanged(row: CheckoutRow, following: Following): Promise<void> {
        // develop each installation, reporting the follow caught up once started
        const changed = following.changed();
        const stopping = new AbortController();
        const signal = AbortSignal.any([following.signal, stopping.signal]);
        const developing = Promise.all(
            row.installations.map((follower) => this.#develop(row, follower, signal)),
        );
        following.synced();

        // stop at the row's next change or the follow's end, failing at once with a failed development
        const ended = Promise.race([changed, waitAborted(following.signal)]);
        await Promise.race([ended, developing.then(() => ended)]);
        stopping.abort();
        await developing;
    }

    /** Develop one installation of a checkout: compile each settled change, until stopped. */
    async #develop(
        row: CheckoutRow,
        follower: CheckoutFollower,
        signal: AbortSignal,
    ): Promise<void> {
        // compile the package's browser output live and deploy its server output once it changes
        const directory = join(row.directory, follower.directory);
        let deployed: { readonly server: Digest | undefined | null } | undefined;
        let dependencies: string | undefined;
        const compile = async () => {
            // stop once the installation runs something else, as its selection is the person's to change
            const clients = await this.#clients(follower);
            const installed = await clients.stack.installation.get({
                scope: follower.space,
                id: follower.installation,
            });
            const { selection } = installed;
            if (selection.kind !== "checkout" || selection.checkout !== row.id) {
                return false;
            }

            // install the dependencies first, and again once their manifests change
            const manifests = await this.#manifests(row.directory, directory);
            if (manifests !== dependencies) {
                await Workspace.install(directory, this.host, {
                    isFrozen: false,
                    signal: AbortSignal.any([
                        signal,
                        this.host.clock.timeout(INSTALL_MILLISECONDS),
                    ]),
                    registry: await this.machine.registry(),
                });
                dependencies = await this.#manifests(row.directory, directory);
            }

            // compile the browser output for its pages and the server output, deploying a failure for the installation to report
            const outputs = await this.builder.outputs(directory);
            const compiled = await this.#compile(follower, directory, outputs, signal).catch(
                () => null,
            );
            const server = compiled === null ? null : compiled.server;
            if (deployed === undefined || server === null || server !== deployed.server) {
                await this.#deploy(row, follower, clients);
                deployed = { server };
            }

            return true;
        };

        // compile at the start and after each settled burst of changes, failing loudly but for a failed compile
        const { scope } = this.machine;
        const attributes = { "destack.id": row.id, "destack.package.directory": directory };
        let isFollowing = true;
        for (let isFirst = true; isFollowing && !signal.aborted; isFirst = false) {
            if (!isFirst) {
                await this.#settled(row.directory, signal);
            }
            if (!signal.aborted) {
                isFollowing = await scope.span("destack.checkout.develop", attributes, compile);
            }
        }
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

    /** Compile a package's browser output for its pages, then its server output's digest. */
    async #compile(
        follower: CheckoutFollower,
        directory: string,
        outputs: readonly string[],
        signal: AbortSignal,
    ): Promise<{ readonly server: Digest | undefined }> {
        // serve the browser output's newest build to the installation's pages
        if (outputs.includes(BROWSER_OUTPUT)) {
            const browser = await this.builder.compile(directory, [BROWSER_OUTPUT], signal);
            this.machine.develop(follower.installation, await browser.digest());
        }

        // compile the server output, none for a package without one
        const server = outputs.filter((name) => name !== BROWSER_OUTPUT);
        const compiled =
            server.length === 0 ? undefined : await this.builder.compile(directory, server, signal);

        return { server: await compiled?.digest() };
    }

    /** Wait until a burst of changes below a working tree settles, or the signal aborts. */
    async #settled(root: string, signal: AbortSignal): Promise<void> {
        // watch the tree until the first change outside Git's files and dependencies
        const watching = new AbortController();
        const stopping = AbortSignal.any([signal, watching.signal]);
        try {
            const changes = await this.host.files.watch(root, {
                recursive: true,
                signal: stopping,
            });
            for await (const change of changes) {
                if (!change.path.split(sep).some((segment) => IGNORED_DIRECTORIES.has(segment))) {
                    break;
                }
            }

            // wait for the burst to settle
            await this.host.clock.sleep(SETTLE_MILLISECONDS, signal).catch(() => undefined);
        } finally {
            watching.abort();
        }
    }

    /** Open a follower's clients of its repository's forge and its installation's space. */
    async #clients(follower: CheckoutFollower): Promise<FollowerClients> {
        // call as the follower's person, at the forge's home and the installation's space
        const { environment } = this.machine;
        const session = await this.session(follower.login);
        const forge = session.endpoint(registryPackage.id, await this.device.locate(follower.home));
        const space = session.endpoint(stackPackage.id, await this.device.locate(follower.space));

        return {
            session,
            registry: createClient(registryPackage, forge, environment),
            stack: createClient(stackPackage, space, environment),
        };
    }

    /** Push the working tree, build it in the installation's space and run it, as the person. */
    async #deploy(
        row: CheckoutRow,
        follower: CheckoutFollower,
        clients: FollowerClients,
    ): Promise<void> {
        // lease the repository from its forge and push the working tree as it is
        const { environment } = this.machine;
        const { session, registry, stack } = clients;
        const lease = await registry.repository.push({
            spaceId: follower.home,
            id: follower.repository,
        });
        const author = GitAuthor.of(await session.personal());
        const { commit } = await this.#push(row, lease, author, "tree");

        // build the commit in the installation's space
        const created = await stack.build.create({
            spaceId: follower.space,
            requestId: RequestId.create(environment),
            source: {
                kind: "commit",
                repository: follower.repository,
                commit,
                directory: follower.directory,
            },
        });

        // select the build, which the installation runs once it succeeds, or reports as failed
        const current = await stack.installation.get({
            scope: follower.space,
            id: follower.installation,
        });
        if (current.selection.kind === "checkout") {
            await stack.installation.update({
                scope: follower.space,
                id: follower.installation,
                requestId: RequestId.create(environment),
                revision: current.revision,
                selection: { ...current.selection, build: created.id },
            });
        }
    }

    /** Commit a working tree as it is and push it to its reference with a person's lease. */
    async #push(
        row: Pick<CheckoutRow, "id" | "directory">,
        lease: Parameters<typeof GitLease.set>[0],
        author: GitAuthor,
        of: "tree" | "head",
    ): Promise<{ readonly commit: Commit; readonly reference: string }> {
        // commit the working tree as it is, refusing uncommitted changes when asked for HEAD
        const { host } = this;
        const { directory: root, id } = row;
        const { commit, head } = await new Git(host).snapshot(root, `Snapshot ${id}`, author);
        if (of === "head" && commit !== head) {
            throw MachineError.of(
                "CHANGES_BLOCKED",
                `cannot push the HEAD of '${root}': it has uncommitted changes, so commit them first`,
            );
        }
        const reference = GitReference.checkout(this.machine.id, id);

        // push the commit with the person's lease
        const signal = host.clock.timeout(PUSH_MILLISECONDS);
        await GitLease.set(lease, root, reference, commit, host, signal);

        return { commit: Commit.parse(commit), reference };
    }

    /** Answer a developed installation's space's machine its development build or a file of it. */
    async development(request: Request, caller: AccessContext): Promise<Response> {
        // read the installation and the file asked below the mount, refusing a path naming none
        const { pathname, searchParams } = new URL(request.url);
        const [, segment = "", kind, ...path] = pathname.split("/");
        const installed = schema.identifier("installation").safeParse(segment);
        if (!installed.success) {
            throw MachineError.of(
                "TARGET_INVALID",
                `'${pathname}' is invalid: it names no installation`,
            );
        }

        // refuse a caller other than the machine serving the space of an installation this computer develops
        const { machine } = this;
        const rows = await machine.database.snapshot().read(checkout.table).findMany({});
        const follower = rows
            .flatMap((row) => row.installations)
            .find((each) => each.installation === installed.data);
        const placed =
            follower === undefined ? undefined : await machine.directory.placement(follower.space);
        const isServing =
            principal.machine.is(caller.subject) && placed?.placement.machine === caller.subject.id;
        if (follower === undefined || !isServing) {
            throw MachineError.of(
                "INSTALLATION_DENIED",
                `development of installation '${installed.data}' is forbidden: only the machine serving its space can read it`,
            );
        }

        // answer a file of its newest build, else the build once it differs from the one the caller has
        const build = machine.developed(installed.data);
        if (kind === "files") {
            return await this.#developmentFile(build, path.join("/"));
        }
        const after = searchParams.get("after");
        if (after !== null && after === (build ?? "")) {
            const waited = AbortSignal.any([
                request.signal,
                this.host.clock.timeout(DEVELOPMENT_WAIT_MILLISECONDS),
            ]);
            await machine.developedChange(installed.data, waited);
        }

        return Response.json(await this.#developmentOf(machine.developed(installed.data)));
    }

    /** Describe a development build: its digest and its browser output's views. */
    async #developmentOf(build: Digest | undefined): Promise<CheckoutDevelopment> {
        // answer none before the first build, else its browser output's views
        if (build === undefined) {
            return { build: null, views: {} };
        }
        const reader = await this.compilers.store.contents(build);
        const views = Object.fromEntries(
            Object.entries(ViewDescription.list(reader.manifest)).map(([name, view]) => [
                name,
                { entrypoint: view.entrypoint, stylesheets: [...view.stylesheets] },
            ]),
        );

        return { build, views };
    }

    /** Answer a file of a development build, refusing one it lacks. */
    async #developmentFile(build: Digest | undefined, path: string): Promise<Response> {
        // find the file in the build, refusing a path it lacks
        const reader = build === undefined ? undefined : await this.compilers.store.contents(build);
        const file = (await reader?.files())?.find((each) => each.path === path);
        if (reader === undefined || file === undefined) {
            throw MachineError.of("VIEW_NOT_FOUND", `development file '${path}' not found`);
        }

        return new Response(await reader.load(file.path), {
            headers: { "content-type": file.mediaType, "cache-control": "no-store" },
        });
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
