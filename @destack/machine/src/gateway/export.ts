import { PackageModule } from "@destack/package";
import { dirname, extname, join } from "node:path";
import type { LocalBuildStore } from "@destack/build";
import { BuildBundle } from "@destack/build/bundle";
import { type Environment, FileSystemError } from "@destack/environment";
import { FileResponse, MediaType, type PackageFile } from "@destack/package/file";
import { type BuildReader, BuildManifest, ViewDescription } from "@destack/package/manifest";
import { OriginPath, Sandbox } from "@destack/package";
import { type Digest, present } from "@destack/schema";
import { MachineError } from "../error/index.ts";
import { HEADERS_FILE, StaticHost } from "@destack/view/static/host";
import { PageHead } from "@destack/view/declare";
import { Catalog } from "@destack/locale";

/** The headers of the bundles' chunks and assets, immutable under their names. */
const IMMUTABLE_HEADERS = `  Cache-Control: ${FileResponse.cacheControl("immutable", "public")}`;

/** The headers of the package module, its name kept across releases. */
const PACKAGE_MODULE_HEADERS = `  ! Cache-Control\n  Cache-Control: ${FileResponse.cacheControl("revalidate")}`;

/** The files whose text refers to other files of the site: pages and stylesheets. */
const REFERRING = new Set([".html", ".css"]);

/** A disk path, asset path or module path a page or stylesheet loads. */
const REFERENCE =
    /(?:\b(?:href|src)=["']|url\(["']?)(file:\/\/[^"'\s)<>]+|\/\.destack\/(?:asset|chunk)\/[^"'\s)<>?#]+)/gu;

/** A released static view written out as files. */
export class StaticExport {
    /** The directory the files are written below. */
    readonly directory: string;
    /** The store with the view's build and every build its pages import. */
    readonly #builds: Pick<LocalBuildStore, "contents" | "get" | "image">;
    /** The environment whose file system the export writes to. */
    readonly #environment: Environment<"files">;
    /** The media type of each written file's extension, for the host's headers. */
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

    /** Write an image's static view: its pages and files, and the bundles its pages load. */
    async write(image: Digest, view: string, bundle: BuildBundle): Promise<void> {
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

        // inject the view entry's head into each page's placeholder
        const described = present(ViewDescription.list(reader.manifest)[view], `view '${view}'`);
        const { name } = BuildManifest.package(reader.manifest);
        const key = BuildBundle.path(name, described.entrypoint);
        const head = bundle.head(key, "", "static");
        const page = async (text: string) => PageHead.inject(text, head);

        // write the build's catalogs, then the site's files
        for (const file of [...files.values()].filter(
            (each) => Catalog.at(each.path) !== undefined,
        )) {
            await this.#copy(reader, file, `/${file.path}`);
        }
        for (const { path, file } of [...site.paths(), ...site.configuration()]) {
            await this.#copy(reader, file, path, file.path.endsWith(".html") ? page : undefined);
        }

        // write the catalogs its islands read
        for (const catalog of bundle.catalogs(key)) {
            const path = BuildBundle.catalog(catalog);
            const bytes = await present(
                bundle
                    .stack()
                    .find((each) => each.has(path))
                    ?.file(path),
                `catalog '${path}' of the bundle`,
            );
            await this.#write(`/${path}`, bytes, MediaType.of(path));
        }

        // write what the view's entry loads and every asset the site's bundle publishes
        const bundles = bundle.stack();
        const published = [...bundle.assets.keys()].filter((path) =>
            path.startsWith(BuildBundle.published("")),
        );
        for (const path of new Set([...bundle.loads(key), ...published])) {
            const holder = bundles.find((each) => each.has(path));
            await this.#take(path, present(holder, `file '${path}' of the bundle`));
        }

        // write the package's module beside its chunks
        if (await reader.has(PackageModule.path)) {
            const file = await reader.file(PackageModule.path);
            const moduleFile = PackageModule.file(BuildManifest.package(reader.manifest).id);
            await this.#copy(reader, file, `${OriginPath.chunk}/${moduleFile}`);
        }

        // refuse a page or stylesheet referring to a disk path, or to a file the site lacks
        for (const [reference, path] of this.#references) {
            if (!this.#paths.has(reference)) {
                throw MachineError.of(
                    "SITE_INVALID",
                    `static file '${path}' is invalid: refers to '${reference}', which the site does not serve`,
                );
            }
        }

        // add the views' permissions, the bundles' caching and the media types to the site's headers
        await this.#writeHeaders(StaticExport.#policy(reader.manifest));
    }

    /** Write a bundle's file at its address, once. */
    async #take(path: string, bundle: BuildBundle): Promise<void> {
        const pathname = BuildBundle.pathname(path, "");
        if (!this.#paths.has(pathname)) {
            const bytes = await present(bundle.file(path), `file '${path}' of the bundle`);
            await this.#write(pathname, bytes, MediaType.of(path));
        }
    }

    /** Copy one file of a build to a path, rewriting its text if given. */
    async #copy(
        reader: BuildReader,
        file: PackageFile,
        path: string,
        rewrite?: (text: string) => Promise<string>,
    ): Promise<void> {
        // read the bytes, rewriting a page's text
        const bytes = await reader.load(file.path);
        const written =
            rewrite === undefined
                ? bytes
                : new TextEncoder().encode(await rewrite(new TextDecoder().decode(bytes)));

        await this.#write(path, written, file.mediaType);
    }

    /** Write a file at a path, noting what it refers to and its media type. */
    async #write(path: string, bytes: Uint8Array, mediaType: string): Promise<void> {
        // note the addresses a page or stylesheet refers to, by the first file referring to each
        if (REFERRING.has(extname(path))) {
            for (const [, reference = ""] of new TextDecoder().decode(bytes).matchAll(REFERENCE)) {
                if (!this.#references.has(reference)) {
                    this.#references.set(reference, path);
                }
            }
        }
        this.#paths.add(path);

        // write them, recording the media type of the extension
        const target = join(this.directory, path);
        await this.#environment.files.mkdir(dirname(target), { recursive: true });
        await this.#environment.files.writeFile(target, bytes);
        this.#types.set(extname(path), mediaType);
    }

    /** Compose the browser features the build's views allow, without grants. */
    static #policy(manifest: BuildManifest): string {
        const views = Object.values(ViewDescription.list(manifest));

        return Sandbox.policy(Sandbox.merge(...views.map((view) => view.sandbox)));
    }

    /** Write the host's headers: the site's, the permissions, the caching and the media types. */
    async #writeHeaders(policy: string): Promise<void> {
        // read the site's own rules, written with its pages, none without them
        const path = join(this.directory, HEADERS_FILE);
        const own = await this.#environment.files.readTextFile(path).catch(FileSystemError.absent);

        // declare the builds immutable, with each extension's media type
        const types = [...this.#types]
            .filter(([extension]) => extension !== "")
            .toSorted(([left], [right]) => left.localeCompare(right))
            .map(([extension, type]) => `/*${extension}\n  Content-Type: ${type}`);
        const rules = [
            `/*\n  Permissions-Policy: ${policy}`,
            `${OriginPath.chunk}/*\n${IMMUTABLE_HEADERS}`,
            `${OriginPath.asset}/*\n${IMMUTABLE_HEADERS}`,
            `${OriginPath.chunk}/${PackageModule.file("*")}\n${PACKAGE_MODULE_HEADERS}`,
            ...types,
        ];
        const text = [...(own === undefined ? [] : [own.trimEnd()]), ...rules].join("\n");
        await this.#environment.files.writeTextFile(path, `${text}\n`);
    }
}
