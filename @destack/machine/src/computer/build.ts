import { checkout } from "./checkout/index.ts";
import { Git } from "./checkout/server/index.ts";
import { eq } from "@destack/db";
import { type LocalGitEnvironment, GitLease } from "@destack/git/local";
import { join } from "node:path";
import {
    type CompilerPool,
    type DevelopmentServer,
    outputsOf,
    Workspace,
    type WorkspacePackage,
} from "@destack/build";
import type { PackageVersion } from "@destack/package";
import type { BuildReader, BuildImage } from "@destack/package/manifest";
import { Digest, type Identifier, Version } from "@destack/schema";
import stackPackage, { PUSH_PATH } from "@destack/stack/package";
import { RemoteBuildStore } from "@destack/build/store";
import { build, type CompileOutput } from "@destack/stack/object";
import { MethodContext } from "@destack/object";
import type { Select } from "@destack/db";
import type { CommitSource } from "../installation/build.ts";
import type { RunnerContext } from "./runner.ts";
import { WorkingTree } from "./checkout/index.ts";
import type { Machine } from "../machine/index.ts";
import type {} from "@destack/package/import-meta";
import { MachineError } from "../error/index.ts";

/** A build's row as the run's actor reads it. */
type BuildRow = Select<typeof build.table>;

/** A build's package directory on this machine, removed on disposal. */
type SourceDirectory = { readonly directory: string } & AsyncDisposable;

/** The machine's builder, which compiles builds and pushes them to their spaces. */
export class Builder {
    /** The machine whose store keeps the builds. */
    readonly #machine: Machine;
    /** The warm compilers. */
    readonly #compilers: CompilerPool;
    /** The host builtins' images, pulled once with all their files. */
    #images: Promise<readonly BuildImage[]> | undefined;
    /** The host the working trees are checked out on. */
    readonly #environment: LocalGitEnvironment;
    /** The end of the last build in each checkout's mirror. */
    readonly #mirrors = new Map<string, Promise<void>>();

    /** Build on a machine with warm compilers on a host. */
    constructor(machine: Machine, compilers: CompilerPool, environment: LocalGitEnvironment) {
        // set the machine, its compilers and the host
        this.#machine = machine;
        this.#compilers = compilers;
        this.#environment = environment;
    }

    /** Compile a build and push it to its space, answering its image. */
    async build(
        id: Identifier<"build">,
        context: Pick<RunnerContext, "scope" | "call" | "signal" | "directory">,
    ): Promise<CompileOutput> {
        // read the build as the run's actor
        const { scope, signal } = context;
        const read = build.call("get", build.target({ scope, id }));
        const [input] = MethodContext.results([build], [read], [await context.call(read)]);

        // open the source and its workspace
        await using opened = await this.#open(input, context.directory, signal);
        const workspacePackage = await this.#package(opened.directory);
        const implied = outputsOf(workspacePackage.root.packageJson);
        const outputs = input.outputs ?? Object.keys(implied);

        // compile the outputs with a warm compiler
        const compiled = await this.#compile(
            workspacePackage,
            opened,
            { outputs, version: input.version },
            signal,
        );
        const root = await compiled.digest();

        // make and link its image
        const built = await workspacePackage.image(root);
        const image = await workspacePackage.link(built, await workspacePackage.hosted());

        // push the image and its graphs to the space
        const endpoint = await this.#machine.options(stackPackage, input.scope);
        const pushing = new RemoteBuildStore(`${endpoint.url}${PUSH_PATH}/`, endpoint.fetch);
        await pushing.push(this.#compilers.store, [image], signal);

        return { image, outputs: [...outputs] };
    }

    /** Serve a package directory live from its compiler, as unreleased code. */
    async serve(directory: string): Promise<DevelopmentServer> {
        return await (await this.#package(directory)).serve({ isUnreleased: true });
    }

    /** Build a package directory's development image and push it to a space. */
    async image(
        directory: string,
        space: Identifier<"space">,
        isStandalone: boolean,
        signal: AbortSignal,
    ): Promise<Digest> {
        // compile every output as unreleased code, then make its image
        const workspacePackage = await this.#package(directory);
        const compiled = await workspacePackage.build({
            outputs: outputsOf(workspacePackage.root.packageJson),
            isUnreleased: true,
            signal,
        });
        const built = await workspacePackage.image(await compiled.digest());

        // link a standalone image
        const image = isStandalone
            ? await workspacePackage.link(built, await workspacePackage.hosted())
            : built;

        // push the image and its graphs to the space
        const endpoint = await this.#machine.options(stackPackage, space);
        const pushing = new RemoteBuildStore(`${endpoint.url}${PUSH_PATH}/`, endpoint.fetch);
        await pushing.push(this.#compilers.store, [image], signal);

        return image;
    }

    /** Compile every output of a package directory as unreleased code. */
    async compile(directory: string, signal: AbortSignal): Promise<void> {
        const workspacePackage = await this.#package(directory);
        await workspacePackage.build({
            outputs: outputsOf(workspacePackage.root.packageJson),
            isUnreleased: true,
            signal,
        });
    }

    /** Open a package directory's workspace with its publisher's members. */
    async #package(directory: string): Promise<WorkspacePackage> {
        const workspace = await Workspace.open(directory, this.#compilers, {
            resolver: (dependency) => this.#release(dependency),
            selection: "account",
            host: await this.#builtins(),
        });

        return workspace.package();
    }

    /** Pull the host builtins' images once with all their files. */
    #builtins(): Promise<readonly BuildImage[]> {
        // reuse a pull in progress
        if (this.#images !== undefined) {
            return this.#images;
        }

        // pull every build of each image with all its files
        const { builtins } = this.#machine.distribution;
        const pulling = Promise.all(
            [...builtins.values()].map(async (release) => {
                // pull the image whole, then read it
                const root = { kind: "image", digest: release.image } as const;
                await this.#machine.pull(release.package.id, root, "all");

                return await this.#machine.builds.image(release.image);
            }),
        );
        this.#images = pulling;
        pulling.catch(() => (this.#images = undefined));

        return pulling;
    }

    /** Pull a required release's image with every build it lists. */
    async #release(dependency: PackageVersion): Promise<Digest> {
        // pull the image whole
        const digest = await this.#machine.resolve(dependency.id, dependency.version);
        await this.#machine.pull(dependency.id, { kind: "image", digest }, "all");

        return digest;
    }

    /** Open a build's source in a checkout's mirror, else fetch the commit. */
    async #open(input: BuildRow, directory: string, signal: AbortSignal): Promise<SourceDirectory> {
        const { source } = input;

        // use a local checkout's mirror, else fetch the commit
        if (source.kind === "commit") {
            const isFrozen = input.version !== null;
            const local = await this.#local(source, isFrozen, signal);
            if (local === undefined && !this.#machine.isRunner) {
                throw MachineError.of(
                    "BUILD_BLOCKED",
                    `cannot build commit '${source.commit}': no checkout of this machine has it, and it runs no space's work`,
                );
            }

            return local ?? (await this.#fetch(source, input.scope, directory, isFrozen, signal));
        }
        // refuse a release, which needs no compile
        else {
            throw MachineError.of(
                "RELEASE_INVALID",
                `build '${input.id}' is invalid: it is a release and compiles nothing`,
            );
        }
    }

    /** Move a local checkout's mirror to a commit, absent without one. */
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

        // wait for the mirror's current build
        const previous = this.#mirrors.get(found) ?? Promise.resolve();
        const ended = Promise.withResolvers<void>();
        this.#mirrors.set(
            found,
            previous.then(() => ended.promise),
        );
        await previous;

        // move the mirror to the commit, reinstalling when unlocked or its lockfiles changed
        try {
            const { path, isLockfileChanged } = await git.mirror(found, source.commit);
            if (isLockfileChanged || !isFrozen) {
                const registry = await this.#machine.registry();
                await Workspace.install(path, this.#environment, { isFrozen, signal, registry });
            }

            return {
                directory: WorkingTree.package(path, source.directory).path,
                [Symbol.asyncDispose]: async () => ended.resolve(),
            };
        } catch (error) {
            ended.resolve();
            throw error;
        }
    }

    /** Fetch a commit into a step's directory and install its dependencies. */
    async #fetch(
        source: CommitSource,
        spaceId: Identifier<"space">,
        directory: string,
        isFrozen: boolean,
        signal: AbortSignal,
    ): Promise<SourceDirectory> {
        // lease the repository and check out the commit
        const lease = await (await this.#machine.space(spaceId)).lease(source.repository);
        const environment = this.#environment;
        const root = join(directory, source.commit);
        await environment.files.mkdir(root, { recursive: true });
        const release = async () => this.#compilers.release(root);
        try {
            await GitLease.checkout(lease, source.commit, root, environment, signal);
            const registry = await this.#machine.registry();
            await Workspace.install(root, environment, { isFrozen, signal, registry });
        } catch (error) {
            await release();
            throw error;
        }

        return {
            directory: WorkingTree.package(root, source.directory).path,
            [Symbol.asyncDispose]: release,
        };
    }

    /** Compile a package directory's outputs into the machine's store. */
    async #compile(
        workspacePackage: WorkspacePackage,
        opened: SourceDirectory,
        built: { readonly outputs: readonly string[]; readonly version: Version | null },
        signal: AbortSignal,
    ): Promise<BuildReader> {
        // stamp the package at the build's version
        const { name, packageJson } = workspacePackage.root;
        const request = {
            outputs: outputsOf(packageJson, built.outputs),
            ...(built.version === null ? {} : { versions: { [name]: built.version } }),
            isUnreleased: built.version === null,
            signal,
        };

        return workspacePackage.build(request);
    }
}
