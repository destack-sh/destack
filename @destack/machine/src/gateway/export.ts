import { PackageModule } from "@destack/package";
import { dirname, extname, join } from "node:path";
import type { LocalBuildStore } from "@destack/build";
import { type Environment, FileSystemError } from "@destack/environment";
import type { PackageFile } from "@destack/package/file";
import {
    type BuildReader,
    ImportMap,
    BuildImage,
    MODULE_TYPE,
    ModuleResolution,
    BuildManifest,
    ViewDescription,
} from "@destack/package/manifest";
import { OriginPath, Sandbox } from "@destack/package";
import type { Digest } from "@destack/schema";
import { MachineError } from "../error/index.ts";
import { HEADERS_FILE, StaticHost, AssetIndex } from "./host.ts";

/** The headers of an image's modules, which never change. */
const BUILD_HEADERS = "  Cache-Control: public, max-age=31536000, immutable";

/** The files whose text refers to other files of the site: pages and stylesheets. */
const REFERRING = new Set([".html", ".css"]);

/** A disk path, asset path or module path a page or stylesheet loads. */
const REFERENCE =
    /(?:\b(?:href|src)=["']|url\(["']?)(file:\/\/[^"'\s)<>]+|\/\.destack\/(?:asset|module)\/[^"'\s)<>?#]+)/gu;

/** A static view written out as files, as a static host serves them and a machine's origin does. */
export class StaticExport {
    /** The directory the files are written below. */
    readonly directory: string;
    /** The store with the view's build and every build its pages import. */
    readonly #builds: Pick<LocalBuildStore, "contents" | "get" | "image">;
    /** The environment whose file system the export writes to. */
    readonly #environment: Environment<"files">;
    /** The media type of each written file's extension, which the host's headers declare. */
    readonly #types = new Map<string, string>();
    /** The paths written, each a file the host answers. */
    readonly #paths = new Set<string>();
    /** The addresses pages and stylesheets refer to, with the first file referring to each. */
    readonly #references = new Map<string, string>();

    /** Export into a directory from a store of builds. */
    constructor(
        directory: string,
        builds: Pick<LocalBuildStore, "contents" | "get" | "image">,
        environment: Environment<"files">,
    ) {
        this.directory = directory;
        this.#builds = builds;
        this.#environment = environment;
    }

    /** Write an image's static view: its pages, its assets and the builds they import. */
    async write(
        image: Digest,
        view: string,
        builtins: ReadonlyMap<string, BuildImage>,
    ): Promise<void> {
        // read the view's build, its public files and its static site, refusing a view without one
        const opened = await this.#builds.image(image);
        const reader = await this.#builds.contents(opened.root);
        const files = StaticHost.publicFiles(reader.manifest, await reader.files());
        const site = await StaticHost.open(reader.manifest, files, view, (file) =>
            reader.load(file.path),
        );
        if (site === undefined) {
            throw MachineError.of("VIEW_NOT_FOUND", `static view '${view}' of the build not found`);
        }

        // resolve the pages' modules
        const prefix = `${OriginPath.build}/`;
        const map = await BuildImage.imports(opened, "browser", prefix, builtins, (digest) =>
            this.#builds.get(digest),
        );
        const builds = new Set([opened.root, ...ImportMap.builds(map, prefix)]);
        const resolution = await ModuleResolution.of(
            map,
            opened.root,
            { builds: prefix, modules: `${OriginPath.module}/` },
            (build) => this.#builds.get(build),
            this.#environment.crypto,
        );
        const page = (text: string) => resolution.document(text, "");

        // write the public files, then the site's files
        for (const file of files.values()) {
            await this.#copy(reader, file, `/${file.path}`);
        }
        for (const { path, file } of [...site.paths(), ...site.configuration()]) {
            await this.#copy(reader, file, path, file.path.endsWith(".html") ? page : undefined);
        }

        // write each build's modules
        for (const digest of builds) {
            await this.#copyBuild(digest, resolution);
        }

        // write each asset the builds emit below the asset path, by its name
        const assets = await AssetIndex.of(builds, (digest) => this.#builds.contents(digest));
        for (const [name, asset] of assets.files) {
            await this.#copy(asset.reader, asset.file, `${OriginPath.asset}/${name}`);
        }

        // refuse a page or stylesheet referring to a disk path, or to an asset or build file the site lacks
        for (const [reference, path] of this.#references) {
            if (!this.#paths.has(reference)) {
                throw MachineError.of(
                    "SITE_INVALID",
                    `static file '${path}' is invalid: refers to '${reference}', which the site does not serve`,
                );
            }
        }

        // add the views' permissions, the builds' caching and the media types to the site's headers
        await this.#writeHeaders(StaticExport.#policy(reader.manifest));
    }

    /** Copy one file of a build to a path, rewriting its text if given. */
    async #copy(
        reader: BuildReader,
        file: PackageFile,
        path: string,
        rewrite?: (text: string) => Promise<string>,
    ): Promise<void> {
        // read the bytes, rewriting a page's or a module's text
        const bytes = await reader.load(file.path);
        const written =
            rewrite === undefined
                ? bytes
                : new TextEncoder().encode(await rewrite(new TextDecoder().decode(bytes)));

        // note the addresses a page or stylesheet refers to, by the first file referring to each
        if (REFERRING.has(extname(path))) {
            for (const [, reference = ""] of new TextDecoder()
                .decode(written)
                .matchAll(REFERENCE)) {
                if (!this.#references.has(reference)) {
                    this.#references.set(reference, path);
                }
            }
        }
        this.#paths.add(path);

        // write them, recording the media type of the extension
        const target = join(this.directory, path);
        await this.#environment.files.mkdir(dirname(target), { recursive: true });
        await this.#environment.files.writeFile(target, written);
        this.#types.set(extname(path), file.mediaType);
    }

    /** Copy a build's browser files to their module URLs, with its package's module. */
    async #copyBuild(digest: Digest, resolution: ModuleResolution): Promise<void> {
        // copy the browser files, rewriting the modules
        const reader = await this.#builds.contents(digest);
        for (const file of StaticExport.#browserFiles(reader.manifest, await reader.files())) {
            const url = resolution.url(digest, file.path);
            const rewrite =
                file.mediaType === MODULE_TYPE
                    ? (text: string) => resolution.rewrite(text, url)
                    : undefined;
            await this.#copy(reader, file, url, rewrite);
        }

        // write a Destack package's module beside its files
        const { manifest } = reader;
        if (BuildManifest.isPackage(manifest)) {
            const path = resolution.url(digest, PackageModule.path);
            const target = join(this.directory, path);
            this.#paths.add(path);
            await this.#environment.files.mkdir(dirname(target), { recursive: true });
            await this.#environment.files.writeTextFile(
                target,
                PackageModule.source(manifest.package),
            );
            this.#types.set(extname(path), MODULE_TYPE);
        }
    }

    /** List the files of a build a browser may load: all but its other runtimes' outputs. */
    static #browserFiles(manifest: BuildManifest, files: readonly PackageFile[]): PackageFile[] {
        const others = Object.values(manifest.outputs)
            .filter((output) => output.runtime !== "browser")
            .map((output) => `${output.directory}/`);

        return files.filter((file) => !others.some((directory) => file.path.startsWith(directory)));
    }

    /** Compose the browser features the build's views allow, as an installation without grants. */
    static #policy(manifest: BuildManifest): string {
        const views = Object.values(ViewDescription.list(manifest));

        return Sandbox.policy(Sandbox.merge(...views.map((view) => view.sandbox)));
    }

    /** Write the host's headers: the site's, the permissions, the caching and the media types. */
    async #writeHeaders(policy: string): Promise<void> {
        // read the site's own rules, written with its pages, none without them
        const path = join(this.directory, HEADERS_FILE);
        const own = await this.#environment.files.readTextFile(path).catch(FileSystemError.absent);

        // declare the builds immutable and each extension's media type, as the origin answers them
        const types = [...this.#types]
            .filter(([extension]) => extension !== "")
            .toSorted(([left], [right]) => left.localeCompare(right))
            .map(([extension, type]) => `/*${extension}\n  Content-Type: ${type}`);
        const rules = [
            `/*\n  Permissions-Policy: ${policy}`,
            `${OriginPath.module}/*\n${BUILD_HEADERS}`,
            ...types,
        ];
        const text = [...(own === undefined ? [] : [own.trimEnd()]), ...rules].join("\n");
        await this.#environment.files.writeTextFile(path, `${text}\n`);
    }
}
