import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Clock, FileSystem } from "@destack/environment";
import { PackageId, PackageName } from "@destack/package";
import { schema } from "@destack/schema";
import { GitAuthor } from "@destack/git";
import { Lease } from "@destack/resource";
import type {} from "@destack/package/import-meta";
import { MachineError } from "../../../error/index.ts";

/** The directories whose changes no build reads: Git's own files and installed dependencies. */
const IGNORED_DIRECTORIES = new Set([".git", "node_modules"]);

/** Where a checkout's working tree comes from. */
export const WorkingTreeSource = schema.discriminatedUnion("kind", [
    schema.object({
        /** Register the Git working tree already at the directory. */
        kind: schema.literal("existing"),
    }),
    schema.object({
        /** Register the Git working tree at the directory, its universe's remote set to a URL. */
        kind: schema.literal("connect"),
        /** The remote Git repository. */
        remote: schema.string().min(1),
    }),
    schema.object({
        /** Initialize an empty Git repository at the directory. */
        kind: schema.literal("empty"),
    }),
    schema.object({
        /** Clone a remote Git repository into the directory. */
        kind: schema.literal("clone"),
        /** The remote Git repository. */
        remote: schema.string().min(1),
        /** The branch, tag or commit to check out, else the remote's default branch. */
        ref: schema.string().min(1).exactOptional(),
    }),
    schema.object({
        /** Track a new, empty repository and write a package from a published template into it. */
        kind: schema.literal("template"),
        /** The empty remote Git repository. */
        remote: schema.string().min(1),
        /** The template package. */
        template: PackageId,
        /** The template's release: a version or a tag. */
        release: schema.string().min(1),
        /** The name of the package made. */
        name: PackageName,
        /** The lease to write the repository, which its first commit is pushed with. */
        lease: Lease,
        /** The author of the first commit. */
        author: GitAuthor,
    }),
]);
/** Where a checkout's working tree comes from. */
export type WorkingTreeSource = schema.Infer<typeof WorkingTreeSource>;

/** The shape of a working tree: its canonical directory, Git root and origin. */
const shape = schema.object({
    /** The registered directory's absolute canonical path. */
    directory: schema.string(),
    /** The root of the directory's Git working tree. */
    root: schema.string(),
    /** The URL of the working tree's origin, null without one. */
    remote: schema.string().nullable(),
});
/** A Git working tree a directory belongs to: its canonical path and the tree's root. */
export type WorkingTree = schema.Infer<typeof shape>;

/** A Git working tree a directory belongs to, and the paths it normalizes. */
export const WorkingTree = Object.assign(shape, {
    /** Resolve a package directory in a working tree, normalized as installations record it. */
    package(
        root: string,
        directory: string,
    ): { readonly path: string; readonly directory: string } {
        // refuse a directory outside the working tree or on another drive
        const path = resolve(root, directory);
        const below = WorkingTree.below(root, path);
        if (below === undefined) {
            throw MachineError.of(
                "OUTSIDE_CHECKOUT_INVALID",
                "package directory is invalid: outside the checkout",
            );
        }

        return { path, directory: below };
    },

    /** Watch a working tree, yielding nothing at once, then the changes of each quiet burst. */
    async *watch(
        root: string,
        debounce: number,
        ignored: () => Promise<readonly string[]>,
        host: { readonly files: Pick<FileSystem, "watch">; readonly clock: Clock },
        signal: AbortSignal,
    ): AsyncGenerator<ReadonlySet<string>> {
        // open the watch before the first batch, so no save goes unseen
        const events = await host.files.watch(root, { recursive: true, signal });
        const changes = events[Symbol.asyncIterator]();
        let next = changes.next();
        let changed = new Set<string>();
        let quiet: Promise<undefined> | undefined;
        let skipped = await ignored();
        try {
            yield changed;
            while (!signal.aborted) {
                // wait for a change, or for a quiet window after the last kept one, as an abort ends the watch
                const step = await Promise.race(quiet === undefined ? [next] : [next, quiet]);

                // yield the burst once the window passed quietly, then read what Git ignores again
                if (step === undefined) {
                    yield changed;
                    changed = new Set();
                    quiet = undefined;
                    skipped = await ignored();
                }
                // refuse a watch that ended unasked
                else if (step.done === true) {
                    if (!signal.aborted) {
                        throw MachineError.of(
                            "CHECKOUT_WATCH_BROKEN",
                            `watching checkout '${root}' is broken: the watch ended unasked`,
                        );
                    }
                }
                // keep a change outside the ignored paths, restarting the quiet window
                else {
                    const path = step.value.path.split(sep).join("/");
                    if (!WorkingTree.isIgnored(path, skipped)) {
                        changed.add(join(root, path));
                        quiet = host.clock.sleep(debounce).then(() => undefined);
                    }
                    next = changes.next();
                }
            }
        } finally {
            await changes.return?.();
        }
    },

    /** Check whether Git's files or an ignored path, or a directory with a slash, cover a path. */
    isIgnored(path: string, ignored: readonly string[]): boolean {
        // skip Git's own files and installed dependencies
        const segments = path.split("/");
        if (segments.some((segment) => IGNORED_DIRECTORIES.has(segment))) {
            return true;
        }

        return ignored.some((each) =>
            each.endsWith("/") ? `${path}/`.startsWith(each) : path === each,
        );
    },

    /** Normalize an absolute path below a working tree's root as installations record it. */
    below(root: string, path: string): string | undefined {
        const below = relative(root, path);
        const isOutside = isAbsolute(below) || below === ".." || below.startsWith(`..${sep}`);

        return isOutside ? undefined : below === "" ? "." : below.split(sep).join("/");
    },
});
