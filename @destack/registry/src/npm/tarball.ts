import type { BuildStore } from "@destack/build/store";
import type { Environment } from "@destack/environment";
import { PackageJson, PackageModule } from "@destack/package";
import { Tarball, TarballEntry } from "@destack/package/archive";
import { PackageFile } from "@destack/package/file";
import { BuildImage, BuildManifest, type BuildReader } from "@destack/package/manifest";
import { type Digest, nth, Ordinal, schema, Version } from "@destack/schema";
import { RegistryError } from "../error/index.ts";
import { NpmRelease } from "./packument.ts";

/** The directory npm clients expect every file of a tarball below. */
const ROOT = "package";

/** The file npm clients read a release's name, version and dependencies from. */
const PACKAGE_FILE = "package.json";

/** A release as npm clients install it: its sources below package/, at released versions. */
export const NpmTarball = {
    /** Store an image's root build as an archive at the versions it links, with its listing. */
    async write(
        store: Pick<BuildStore, "image" | "get" | "contents" | "read" | "blobs">,
        image: Digest,
        { crypto, compression }: Pick<Environment, "crypto" | "compression">,
    ): Promise<{ readonly digest: Digest; readonly listed: NpmRelease }> {
        // read the version each of the root's requirements links
        const opened = await store.image(image);
        const links = Object.entries(BuildImage.links(opened, opened.root));
        const linked = await Promise.all(
            links.map(async ([name, build]) => {
                const { version } = (await store.get(build)).package;

                return [name, version] as const;
            }),
        );

        // write the package file for the release, beside the release's module of its package
        const reader = await store.contents(opened.root);
        const manifest = await manifestOf(reader, Object.fromEntries(linked));
        const written = [
            {
                path: PACKAGE_FILE,
                bytes: new TextEncoder().encode(`${JSON.stringify(manifest, null, 4)}\n`),
            },
            { path: PackageModule.path, bytes: await reader.load(PackageModule.path) },
        ].toSorted((left, right) => Ordinal.compare(left.path, right.path));

        // take the files a developer's node_modules reads, leaving what each runtime runs
        const compiled = Object.values(reader.manifest.outputs).map(
            (output) => `${output.directory}/`,
        );
        const files = (await reader.files())
            .filter(
                (file) =>
                    !compiled.some((directory) => file.path.startsWith(directory)) &&
                    !written.some((each) => each.path === file.path),
            )
            .toSorted((left, right) => Ordinal.compare(left.path, right.path));

        // stream the archive into the store, and hash the stored bytes as npm's subresource integrity
        const archive = Tarball.gzip(entriesOf(store, files, written, crypto), compression);
        const digest = await store.blobs.write(archive);
        const hash = new Uint8Array(await crypto.digest("SHA-512", store.blobs.read(digest)));

        return {
            digest,
            listed: {
                manifest: NpmRelease.installed(manifest),
                integrity: `sha512-${hash.toBase64()}`,
            },
        };
    },
};

/** Read a build's package file at its version, requiring the building engine or later. */
async function manifestOf(
    reader: BuildReader,
    versions: Readonly<Record<string, string>>,
): Promise<ReturnType<typeof PackageJson.release>> {
    // read the package file as the build has it
    const authored = await reader.load(PACKAGE_FILE);
    const source = schema.jsonObject().parse(JSON.parse(new TextDecoder().decode(authored)));

    // require the building engine or later
    const declared = source["engines"];
    const engines = declared === undefined ? undefined : PackageJson.shape.engines.parse(declared);
    const range = engines?.["destack"];
    const required =
        range === undefined
            ? {}
            : {
                  engines: {
                      ...engines,
                      destack: Version.narrow(range, reader.manifest.destack),
                  },
              };

    // release the package file at the build's version
    const { version } = BuildManifest.package(reader.manifest);

    return PackageJson.release({ ...source, ...required, version }, versions);
}

/** Read stored files as archive entries, each verified, with written ones between them by path. */
async function* entriesOf(
    store: Pick<BuildStore, "read">,
    files: readonly PackageFile[],
    written: readonly { readonly path: string; readonly bytes: Uint8Array }[],
    crypto: Environment["crypto"],
): AsyncIterable<TarballEntry> {
    // read the files in order, counting the stored and the written ones archived
    let next = 0;
    let index = 0;
    const objects = files.map(({ digest }) => ({ kind: "file" as const, digest }));
    for await (const entry of store.read(objects)) {
        // require the listed file's bytes
        const file = nth(files, index);
        index += 1;
        const bytes = await TarballEntry.bytes(entry);
        await PackageFile.verify(file, bytes, crypto);

        // archive the written files that sort before the stored one
        for (; next < written.length; next += 1) {
            const { path, bytes: contents } = nth(written, next);
            if (Ordinal.compare(path, file.path) > 0) {
                break;
            }
            yield TarballEntry.of(`${ROOT}/${path}`, contents);
        }

        // archive the stored file
        yield TarballEntry.of(`${ROOT}/${file.path}`, bytes);
    }

    // refuse a read that ends before the last listed file
    if (index !== files.length) {
        throw RegistryError.of(
            "TARBALL_INVALID",
            `npm tarball is invalid: has ${index} of ${files.length} files`,
        );
    }

    // archive the written files that sort last
    for (const { path, bytes } of written.slice(next)) {
        yield TarballEntry.of(`${ROOT}/${path}`, bytes);
    }
}
