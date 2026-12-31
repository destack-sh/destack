import { Digest, type DigestCrypto, found, schema } from "@destack/schema";
import { BuildImage } from "@destack/package/manifest";
import { PackageFile } from "@destack/package/file";
import { Runtime } from "@destack/package/runtime";
import { TarballEntry } from "@destack/package/archive";
import { BuildBundle } from "../bundle/bundle.ts";
import { BuildError } from "../error/index.ts";
import type { BuildStore } from "./store.ts";

/** A file attached to a build, as a transfer sends it: the build it describes and the file. */
export const BuildAttachment = Object.assign(
    schema.object({
        /** The build's manifest digest. */
        subject: Digest,
        /** The attached file, stored before its attachment. */
        file: PackageFile,
    }),
    {
        /** Encode an attachment as the record bytes a transfer sends. */
        bytes(attachment: BuildAttachment): Uint8Array<ArrayBuffer> {
            return new TextEncoder().encode(JSON.stringify(BuildAttachment.parse(attachment)));
        },
    },
);
/** A file attached to a build. */
export type BuildAttachment = schema.Infer<typeof BuildAttachment>;

/** A blob a transfer sends: a file, a build's manifest, or an image. */
export interface BuildObject {
    /** What the blob is: a build's file, manifest, image or attachment, or a file's parts. */
    readonly kind: "file" | "manifest" | "image" | "attachment" | "parts";
    /** The blob's digest. */
    readonly digest: Digest;
    /** The blob's size in bytes. */
    readonly size: number;
}

/** List the manifests of some builds, then the images among their roots. */
async function describeRecords(
    store: Pick<BuildStore, "heads">,
    roots: readonly Pick<BuildObject, "kind" | "digest">[],
    builds: ReadonlySet<Digest>,
): Promise<BuildObject[]> {
    // read all manifest and image heads in one batch
    const imageDigests = roots.filter((root) => root.kind === "image").map((root) => root.digest);
    const heads = await store.heads([...builds, ...imageDigests]);

    return [
        ...[...builds].map((digest): BuildObject => ({
            kind: "manifest",
            digest,
            size: found(heads, digest).size,
        })),
        ...imageDigests.map((digest): BuildObject => ({
            kind: "image",
            digest,
            size: found(heads, digest).size,
        })),
    ];
}

/** The objects transfers send: listing them and their tarball paths. */
export const BuildObject = {
    /** Report whether an object can have attachments: a build or an image. */
    isSubject(object: Pick<BuildObject, "kind">): boolean {
        return object.kind === "manifest" || object.kind === "image";
    },

    /** The shape of an object a store is asked about: its kind and digest. */
    reference: schema.object({ kind: schema.enum(["file", "manifest", "image"]), digest: Digest }),

    /** List every object of images and builds from their indexes: files, manifests, then images. */
    async of(
        store: Pick<BuildStore, "heads" | "image" | "references">,
        roots: readonly Pick<BuildObject, "kind" | "digest">[],
        skip?: ReadonlySet<Digest>,
    ): Promise<BuildObject[]> {
        // take every root's builds once, leaving out skipped ones
        const builds = new Set<Digest>();
        for (const root of roots) {
            const image = root.kind === "image" ? await store.image(root.digest) : undefined;
            for (const build of image === undefined ? [root.digest] : BuildImage.builds(image)) {
                if (skip?.has(build) !== true) {
                    builds.add(build);
                }
            }
        }

        // take every file each build references, from its index, read at once
        const references = await Promise.all([...builds].map((build) => store.references(build)));
        const files = new Map<Digest, BuildObject>();
        for (const file of references.flat()) {
            files.set(file.digest, file);
        }

        return [...files.values(), ...(await describeRecords(store, roots, builds))];
    },

    /** List the objects some runtimes run of roots outside a layer: files, manifests, images. */
    async runtime(
        store: Pick<BuildStore, "readers" | "heads" | "image"> & {
            /** Report whether a layer has what the runtimes run of a build. */
            readonly isShipped: (build: Digest) => boolean;
        },
        roots: readonly Pick<BuildObject, "kind" | "digest">[],
        runtimes: readonly Runtime[],
    ): Promise<BuildObject[]> {
        // load all root images and open every build across all roots in one batch
        const resolved = await Promise.all(
            roots.map(async (root) => ({
                root,
                image: root.kind === "image" ? await store.image(root.digest) : undefined,
            })),
        );
        const builds = new Set<Digest>();
        const unshipped = new Set<Digest>();
        for (const { root, image } of resolved) {
            for (const build of image === undefined ? [root.digest] : BuildImage.builds(image)) {
                builds.add(build);
                if (!store.isShipped(build)) {
                    unshipped.add(build);
                }
            }
        }
        const readers = await store.readers([...builds], ["outputs", "exports"]);
        const read = (build: Digest) => Promise.resolve(found(readers, build));

        // walk the builds each runtime loads from the opened readers
        const imported = new Map<Digest, Set<Runtime>>();
        for (const { root, image } of resolved) {
            for (const runtime of runtimes) {
                const reached =
                    image === undefined
                        ? [root.digest]
                        : await BuildBundle.loads(image, runtime, read);
                for (const build of reached) {
                    imported.set(build, (imported.get(build) ?? new Set()).add(runtime));
                }
            }
        }

        // take what the runtimes loading each build run of it, and what they read beside a bundle
        const bundled = BuildBundle.runtimes(runtimes);
        const files = new Map<Digest, BuildObject>();
        const collected = await Promise.all(
            [...unshipped].map(async (build) => {
                const reader = found(readers, build);
                const run = await reader.runFiles([...(imported.get(build) ?? [])]);

                return [...run, ...(await reader.linkedFiles(bundled))];
            }),
        );
        for (const { digest, size } of collected.flat()) {
            files.set(digest, { kind: "file", digest, size });
        }

        return [...files.values(), ...(await describeRecords(store, roots, unshipped))];
    },

    /** Give files attached to builds as attachment entries for a write, after the files. */
    async *attachments(
        attachments: readonly BuildAttachment[],
        crypto: DigestCrypto,
    ): AsyncIterable<TarballEntry> {
        // hash attachment records in parallel batches to avoid serial digest overhead
        const batchSize = 64;
        for (let start = 0; start < attachments.length; start += batchSize) {
            const entries = await Promise.all(
                attachments.slice(start, start + batchSize).map(async (attachment) => {
                    const bytes = BuildAttachment.bytes(attachment);
                    const digest = await Digest.of(bytes, crypto);

                    return TarballEntry.of(BuildObject.path({ kind: "attachment", digest }), bytes);
                }),
            );
            for (const entry of entries) {
                yield entry;
            }
        }
    },

    /** Give blobs as file entries for a write. */
    async *files(
        blobs: readonly { readonly digest: Digest; readonly bytes: Uint8Array<ArrayBuffer> }[],
    ): AsyncIterable<TarballEntry> {
        for (const { digest, bytes } of blobs) {
            yield TarballEntry.of(BuildObject.path({ kind: "file", digest }), bytes);
        }
    },

    /** Build an object's tarball entry path from its kind and digest. */
    path(object: Pick<BuildObject, "kind" | "digest">): string {
        return `${object.kind}/${object.digest}`;
    },

    /** Read an object's kind and digest from its tarball entry's path. */
    parse(path: string): Pick<BuildObject, "kind" | "digest"> {
        // read the kind and the digest, refusing anything else
        const [kind, named] = path.split("/");
        const digest = Digest.safeParse(named);
        const isKind =
            kind === "file" ||
            kind === "manifest" ||
            kind === "image" ||
            kind === "attachment" ||
            kind === "parts";
        if (!isKind || !digest.success) {
            throw BuildError.of(
                "OBJECT_INVALID",
                `object '${path}' is invalid: must be a kind and a digest`,
            );
        }

        return { kind, digest: digest.data };
    },
};

/** What a pull asks of a root: what it needs, and what it has already. */
export const BuildPull = schema.object({
    /** The runtimes whose files it needs, "all" for every file. */
    runtimes: schema.union([schema.literal("all"), schema.array(Runtime).readonly()]),
    /** The files it has, and the builds and images it has whole. */
    has: schema.array(BuildObject.reference).readonly().default([]),
});
/** What a pull asks of a root: what it needs, and what it has already. */
export type BuildPull = schema.Infer<typeof BuildPull>;
