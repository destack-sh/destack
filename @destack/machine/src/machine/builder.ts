import { Once } from "@destack/environment";
import { checkout } from "../computer/checkout/index.ts";
import { Git } from "../computer/checkout/server/index.ts";
import { eq, type SelectRecord } from "@destack/db";
import { type GitEnvironment, GitLease } from "@destack/git/host";
import { join } from "node:path";
import type {
    CompilerPool,
    DevelopmentServer,
    WorkspaceMemberOptions,
    WorkspacePackage,
    WorkspaceRegistry,
} from "@destack/build";
import type { PackageVersion } from "@destack/package";
import type { BuildImage } from "@destack/package/manifest";
import type { BundleMode } from "@destack/package/build";
import { Digest, type Identifier, present } from "@destack/schema";
import type { Subject } from "@destack/sync";
import installationPackage, { PUSH_PATH } from "@destack/installation/package";
import { RemoteBuildStore } from "@destack/build/store";
import {
    build,
    type CompileOutput,
    Installation,
    installation,
} from "@destack/installation/object";
import { MethodCall } from "@destack/object";
import type { CommitSource } from "../installation/build.ts";
import type { JobContext } from "./runner.ts";
import { WorkingTree } from "../computer/checkout/index.ts";
import type { Machine } from "./machine.ts";
import { MachineError } from "../error/index.ts";

/** A build's row as the run's actor reads it. */
type BuildRow = SelectRecord<typeof build.table>;

/** A build's package directory on this machine, released on disposal. */
type SourceDirectory = { readonly directory: string } & AsyncDisposable;

/** The machine's builder, which compiles builds and pushes them to their spaces. */
export class Builder {
    /** The machine whose store keeps the builds. */
    readonly #machine: Machine;
    /** The registry of its machine's universe, created on the first build. */
    readonly #registry = new Once<WorkspaceRegistry>();
    /** The warm compilers, opened on first build. */
    readonly #compilers: () => Promise<CompilerPool>;
    /** Host builtin images pulled on demand, cached per package name. */
    readonly #images = new Map<string, Promise<BuildImage>>();
    /** The host the working trees are checked out on. */
    readonly #environment: GitEnvironment;
    /** The end of the last build in each working tree. */
    readonly #trees = new Map<string, Promise<void>>();

    /** Build on a machine with warm compilers and its spaces' repository trees. */
    constructor(
        machine: Machine,
        compilers: () => Promise<CompilerPool>,
        environment: GitEnvironment,
    ) {
        // set the machine, its compilers and the host
        this.#machine = machine;
        this.#compilers = compilers;
        this.#environment = environment;
    }

    /** Read the registry of the machine's universe, which builds resolve Destack packages from. */
    registry(): Promise<WorkspaceRegistry> {
        return this.#registry.get(async () => {
            const { WorkspaceRegistry } = await import("@destack/build");

            return new WorkspaceRegistry(
                () => this.#machine.npm(),
                (request) => this.#machine.send(request),
            );
        });
    }

    /** Compile a build and push it to its space, answering its image. */
    async build(
        id: Identifier<"build">,
        context: Pick<JobContext, "scope" | "call" | "consent" | "signal">,
    ): Promise<CompileOutput> {
        // read the build as the run's actor
        const { scope, signal } = context;
        const read = build.call("get", build.target({ scope, id }));
        const [input] = MethodCall.results([build], [read], [await context.call(read)]);

        // compile only for subjects who operate this machine
        for (const subject of await this.#consenters(input)) {
            await context.consent(subject);
        }

        // open the source and its workspace, unreleased code in development and a version in release
        await using opened = await this.#open(input, signal);
        const [{ BuildLinker, outputsOf }, compilers] = await Promise.all([
            import("@destack/build"),
            this.#compilers(),
        ]);
        const mode = input.version === null ? "development" : "release";
        const workspacePackage = await this.#package(opened.directory, mode);
        const implied = outputsOf(workspacePackage.root.packageJson);
        const outputs = input.outputs ?? Object.keys(implied);

        // compile the outputs with a warm compiler, stamping the package at the build's version
        const { name } = workspacePackage.root;
        const stamping: WorkspaceMemberOptions =
            input.version === null ? {} : { versions: { [name]: input.version } };
        const compiled = await workspacePackage.build({
            outputs: outputsOf(workspacePackage.root.packageJson, outputs),
            ...stamping,
            signal,
        });
        const root = await compiled.digest();

        // make its image
        const image = await workspacePackage.image(root, stamping, "root");

        // link the app's bundles
        await new BuildLinker(compilers.store, mode).app(image, this.#machine.builds);

        // push it to the space
        const endpoint = await this.#machine.options(installationPackage, input.scope);
        const pushing = new RemoteBuildStore(`${endpoint.url}${PUSH_PATH}/`, endpoint.fetch);
        await pushing.push(compilers.store, [image], signal);

        return { image, outputs: [...outputs] };
    }

    /** Serve a package directory live from its compiler, as unreleased code. */
    async serve(directory: string): Promise<DevelopmentServer> {
        return await (await this.#package(directory, "development")).serve();
    }

    /** Compile every output of a package directory as unreleased code. */
    async compile(directory: string, signal: AbortSignal): Promise<void> {
        const [{ outputsOf }, workspacePackage] = await Promise.all([
            import("@destack/build"),
            this.#package(directory, "development"),
        ]);
        await workspacePackage.build({
            outputs: outputsOf(workspacePackage.root.packageJson),
            signal,
        });
    }

    /** Open a package directory's workspace with its publisher's members, in a mode. */
    async #package(directory: string, mode: BundleMode): Promise<WorkspacePackage> {
        // open the engine of the compilers' toolchain, at the versions the distribution ships
        const [{ Workspace }, compilers] = await Promise.all([
            import("@destack/build"),
            this.#compilers(),
        ]);
        const toolchain = await compilers.toolchain();
        const resolver = await toolchain.engine(
            compilers.store.environment.files,
            this.#machine.distribution.versions(),
        );

        // open the workspace on it
        const workspace = await Workspace.open(directory, compilers, {
            pull: (dependency) => this.#release(dependency),
            selection: "account",
            host: (name) => this.#builtin(name),
            resolver,
        });

        return workspace.package(directory, mode);
    }

    /** Pull one host builtin image on demand with all its files. */
    #builtin(name: string): Promise<BuildImage | undefined> {
        // skip packages the host distribution does not ship as builtins
        const release = [...this.#machine.distribution.builtins.values()].find(
            (entry) => entry.package.name === name,
        );
        if (release === undefined) {
            return Promise.resolve(undefined);
        }
        const cached = this.#images.get(name);
        if (cached !== undefined) {
            return cached;
        }

        // pull the builtin image once and cache the in-flight promise
        const pulling = (async () => {
            const root = { kind: "image", digest: release.image } as const;
            await this.#machine.cache.pull(release.package.id, root, "all");

            return await this.#machine.builds.image(release.image);
        })();
        this.#images.set(name, pulling);
        pulling.catch(() => this.#images.delete(name));

        return pulling;
    }

    /** Pull a required release's image with every build it lists. */
    async #release(dependency: PackageVersion): Promise<Digest> {
        // pull the image whole
        const digest = await this.#machine.cache.resolve(dependency.id, dependency.version);
        await this.#machine.cache.pull(dependency.id, { kind: "image", digest }, "all");

        return digest;
    }

    /** List who a build compiles for: its creator, or its checkout's installations' consenters. */
    async #consenters(input: BuildRow): Promise<Subject[]> {
        const { source } = input;

        // compile a commit for its build's creator
        if (source.kind === "commit") {
            return [present(input.createdBy, `the creator of build '${input.id}'`)];
        }
        // compile a checkout for the installations here selecting it, refusing one none selects
        else if (source.kind === "checkout") {
            const rows = await this.#machine.database
                .snapshot()
                .read(installation.table)
                .findMany({
                    where: {
                        scope: input.scope,
                        machine: { id: this.#machine.id },
                        deletedAt: { isNull: true },
                    },
                });
            const selecting = rows.filter(
                (row) => row.source.kind === "checkout" && row.source.checkout === source.checkout,
            );
            if (selecting.length === 0) {
                throw MachineError.of(
                    "RUNNER_DENIED",
                    `build '${input.id}' is forbidden: no installation selects checkout '${source.checkout}'`,
                );
            }

            return selecting.map((row) => Installation.consenter(row));
        }
        // leave a release, which needs no compile
        else {
            return [];
        }
    }

    /** Open a build's source in a checkout's mirror, else fetch the commit. */
    async #open(input: BuildRow, signal: AbortSignal): Promise<SourceDirectory> {
        const { source } = input;

        // use a local checkout's mirror, else fetch the commit
        if (source.kind === "commit") {
            const isFrozen = input.version !== null;
            const local = await this.#local(source, isFrozen, signal);
            if (local === undefined && !this.#machine.isRunner) {
                throw MachineError.of(
                    "BUILD_BLOCKED",
                    `cannot build commit '${source.commit}': missing checkout and space work`,
                );
            }

            return local ?? (await this.#fetch(source, input.scope, isFrozen, signal));
        }
        // compile a checkout of this machine from its working tree as it is
        else if (source.kind === "checkout") {
            const row = await this.#machine.database
                .snapshot()
                .read(checkout.table)
                .findFirst({ where: { id: source.checkout, scope: this.#machine.id } });
            if (row === undefined) {
                throw MachineError.of(
                    "CHECKOUT_NOT_FOUND",
                    `checkout '${source.checkout}' not found: build '${input.id}' compiles it`,
                );
            }

            const git = new Git(this.#environment);
            const member = await git.member(row.directory, source.package);

            return { directory: member, [Symbol.asyncDispose]: async () => {} };
        }
        // refuse a release, which needs no compile
        else {
            throw MachineError.of(
                "RELEASE_INVALID",
                `build '${input.id}' is invalid: already a release`,
            );
        }
    }

    /** Switch a local checkout's mirror to a commit, absent without one. */
    async #local(
        source: CommitSource,
        isFrozen: boolean,
        signal: AbortSignal,
    ): Promise<SourceDirectory | undefined> {
        // find a checkout with the commit
        const git = new Git(this.#environment);
        const checkouts = await this.#machine.database
            .select({ root: checkout.table.directory })
            .from(checkout.table)
            .where(eq(checkout.table.scope, this.#machine.id));
        let found: string | undefined;
        for (const { root } of checkouts) {
            if (found === undefined && (await git.has(root, source.commit))) {
                found = root;
            }
        }
        if (found === undefined) {
            return undefined;
        }

        // switch the checkout's mirror to the commit
        return await this.#switch(found, source, isFrozen, signal, () =>
            git.mirror(found, source.commit),
        );
    }

    /** Switch a space's repository tree to a fetched commit. */
    async #fetch(
        source: CommitSource,
        spaceId: Identifier<"space">,
        isFrozen: boolean,
        signal: AbortSignal,
    ): Promise<SourceDirectory> {
        // keep the tree in the space's folder
        const environment = this.#environment;
        const tree = join(this.#machine.spaceDirectory(spaceId), "repositories", source.repository);

        return await this.#switch(tree, source, isFrozen, signal, async () => {
            // fetch the commit, switch the tree to it and install
            const lease = await (await this.#machine.space(spaceId)).lease(source.repository);
            await GitLease.fetch(lease, source.commit, tree, environment, signal);
            await new Git(environment).switch(tree, source.commit);

            return tree;
        });
    }

    /** Switch a working tree to a commit after its last build. */
    async #switch(
        key: string,
        source: CommitSource,
        isFrozen: boolean,
        signal: AbortSignal,
        switchTree: () => Promise<string>,
    ): Promise<SourceDirectory> {
        // wait for the tree's current build
        const end = await this.#enter(key);

        // switch it and install every time, so the build reads the commit's dependencies
        try {
            const tree = await switchTree();
            const [{ Workspace }, registry] = await Promise.all([
                import("@destack/build"),
                this.registry(),
            ]);
            await Workspace.install(tree, this.#environment, {
                isFrozen,
                signal,
                registry,
            });

            return {
                directory: WorkingTree.package(tree, source.directory).path,
                [Symbol.asyncDispose]: async () => end.resolve(),
            };
        } catch (error) {
            end.resolve();
            throw error;
        }
    }

    /** Wait for the last build in a working tree, and return this build's end. */
    async #enter(tree: string): Promise<PromiseWithResolvers<void>> {
        // queue this build's end after the last one
        const previous = this.#trees.get(tree) ?? Promise.resolve();
        const end = Promise.withResolvers<void>();
        this.#trees.set(
            tree,
            previous.then(() => end.promise),
        );
        await previous;

        return end;
    }
}
