import { BuildBundle, type BundleLocation } from "@destack/build/bundle";
import { copyRequest, type Telemetry } from "@destack/environment";
import { OriginPath, PackageModule } from "@destack/package";
import { MediaType, PackageFile } from "@destack/package/file";
import { BuildManifest, type ViewDescription } from "@destack/package/manifest";
import { InstallationOrigin } from "@destack/account/address";
import { Failure } from "@destack/error";
import { CallError } from "@destack/object";
import { Catalog } from "@destack/locale";
import { type Digest, present } from "@destack/schema";
import {
    FrameFailure,
    HOST_PARAMETER,
    type PageHead,
    ViewEntry,
    ViewState,
} from "@destack/view/declare";
import { FailurePage } from "@destack/view/static/failure";
import { MachineError } from "../error/index.ts";
import type { Space } from "../space/space.ts";
import { OriginFile } from "./file.ts";
import { Memo } from "./memo.ts";
import type { ViewMount } from "./origin.ts";

/** The platform's module that runs as the pages' service worker. */
const SERVICE_MODULE = "@destack/view/service";

/** Serves view bundle assets, heads and origin path helpers. */
export class OriginView {
    /** The space whose machine cache and builds back view assets. */
    readonly #space: Space;
    /** The files of bundles by bundle and path, absent where it lacks one. */
    readonly #files = new Memo<OriginFile | undefined>();
    /** The catalogs pages load, by image and entry. */
    readonly #catalogs = new Memo<Pick<PackageFile, "path" | "digest">[]>();
    /** The addresses of the files a module loads, by image, base and path. */
    readonly #addresses = new Memo<string[]>();
    /** Memoized page heads by image, base, path and preloaded imports. */
    readonly #heads = new Memo<PageHead>();

    /** Create an origin view asset server bound to a space. */
    constructor(space: Space) {
        this.#space = space;
    }

    /** Find a file of an image's bundle or its host, absent when neither has it. */
    find(image: Digest, path: string): Promise<OriginFile | undefined> {
        const { store } = this.#space.machine.cache;

        return this.#read(image, path, async () => (await store.bundle(image, "browser")).stack());
    }

    /** Describe a bundle file from a page's image, those it mounts, or what those replaced. */
    async describe(
        image: Digest,
        path: string,
        mounts: () => Promise<readonly { readonly image: Digest }[]>,
        revisions: () => Promise<readonly { readonly image: Digest }[]>,
    ): Promise<OriginFile> {
        // find the file in the page's image, then in each image it mounts
        let file = await this.find(image, path);
        for (const each of file === undefined ? await mounts() : []) {
            file ??= await this.find(each.image, path);
        }

        // find it in the platform's earlier bundles
        file ??= await this.platform(path);

        // find it in each image the space ran
        for (const each of file === undefined ? await revisions() : []) {
            file ??= await this.find(each.image, path);
        }

        // refuse a file none of them has
        if (file === undefined) {
            throw MachineError.of("VIEW_NOT_FOUND", `file '${path}' of the pages not found`);
        }

        return file;
    }

    /** Find a file of the platform's bundle or its earlier ones, absent when none has it. */
    async platform(path: string): Promise<OriginFile | undefined> {
        // find the platform's bundle
        const { store } = this.#space.machine.cache;
        const { digest: current } = await store.platform("browser");

        // find the file in it, then in each earlier one
        let file: OriginFile | undefined;
        for (const digest of [current, ...store.layer.history.map((each) => each.digest)]) {
            file ??= await this.#read(digest, path, async () => [
                await BuildBundle.layered(digest, store.layer, store.environment.crypto),
            ]);
        }

        return file;
    }

    /** Find a file of a bound bundle, absent when the machine lacks its platform. */
    async bundled({ image, host, path }: BundleLocation): Promise<OriginFile | undefined> {
        // read the module of the image's package from its build
        const { machine, builds } = this.#space;
        const { store } = machine.cache;
        if (PackageModule.isFile(path)) {
            const reader = await builds.contents((await machine.builds.image(image)).root);
            const { id } = BuildManifest.package(reader.manifest);
            const file = await reader.file(PackageModule.path);

            return path === PackageModule.file(id)
                ? new OriginFile(file, () => reader.load(file.path))
                : undefined;
        }

        // refuse a platform the machine lacks
        const { digest: current } = await store.platform("browser");
        const isKnown =
            host === current || store.layer.history.some(({ digest }) => digest === host);
        if (!isKnown) {
            return undefined;
        }

        // read any other from the bundle bound to that platform
        return await this.#read(`${image} ${host}`, path, async () => {
            const bundle = await store.bundle(image, "browser");
            const platform = await BuildBundle.layered(host, store.layer, store.environment.crypto);

            return [bundle.bind(platform)];
        });
    }

    /** Read a file of the bundles under a key once, absent when they lack it. */
    #read(
        key: string,
        path: string,
        stack: () => Promise<readonly BuildBundle[]>,
    ): Promise<OriginFile | undefined> {
        return this.#files.read(`${key} ${path}`, async () => {
            // locate the file across the stack
            const bundle = (await stack()).find((each) => each.has(path));
            if (bundle === undefined) {
                return undefined;
            }

            // describe the file once
            const load = async () => present(bundle.file(path), `file '${path}'`);
            const { crypto } = this.#space.machine.environment;
            const file = await PackageFile.describe(path, MediaType.of(path), await load(), crypto);

            return new OriginFile(file, load);
        });
    }

    /** Describe the pages' service worker, linked alone in the platform bundle. */
    async service(): Promise<OriginFile> {
        // serve the service worker chunk directly, refusing one with chunk imports
        const bundle = await this.#space.machine.cache.store.platform("browser");
        const { crypto } = this.#space.machine.environment;
        const exported = present(bundle.exports.get(SERVICE_MODULE), `export '${SERVICE_MODULE}'`);
        const chunk = present(bundle.chunks.get(exported.chunk), `chunk '${exported.chunk}'`);
        if (chunk.imports.length > 0) {
            throw MachineError.of(
                "MODULE_INVALID",
                `service worker '${SERVICE_MODULE}' is invalid: has ${chunk.imports.length} chunk imports`,
            );
        }
        const module = new TextEncoder().encode(await bundle.code(exported.chunk));

        // describe it
        const path = OriginPath.service.slice(1);
        const file = await PackageFile.describe(path, MediaType.of(path), module, crypto);

        return new OriginFile(file, async () => module);
    }

    /** Read the path of the platform's chunk that a request reads, absent for any other. */
    static chunk(request: Request): string | undefined {
        // read the path below the chunks
        const { pathname } = new URL(request.url);
        const isRead = request.method === "GET" || request.method === "HEAD";
        const path = pathname.slice(`${OriginPath.chunk}/`.length);
        const isChunk = pathname.startsWith(`${OriginPath.chunk}/`);

        return isRead && isChunk && !path.startsWith(BuildBundle.published("")) ? path : undefined;
    }

    /** Read a page's head below a base from its bundle, once. */
    head(
        image: Digest,
        path: string,
        base: string,
        imports: "static" | "mount" | "start",
    ): Promise<PageHead> {
        return this.#heads.read(`${image} ${base} ${path} ${imports}`, async () => {
            // resolve the page's bundle head over its host
            const { machine } = this.#space;
            const bundle = await machine.cache.store.bundle(image, "browser");
            const root = await this.#space.builds.get((await machine.builds.image(image)).root);

            return bundle.head(
                BuildBundle.path(BuildManifest.package(root).name, path),
                base,
                imports,
            );
        });
    }

    /** List the addresses of the files of a page's module. */
    addresses(image: Digest, path: string, base: string): Promise<string[]> {
        return this.#addresses.read(`${image} ${base} ${path}`, async () => {
            // read the export of the module
            const { machine } = this.#space;
            const bundle = await machine.cache.store.bundle(image, "browser");
            const root = await this.#space.builds.get((await machine.builds.image(image)).root);
            const { id, name } = BuildManifest.package(root);

            // add the module of the package, which the build has beside the bundle
            const identity = bundle.pathname(PackageModule.file(id), base);

            return [...bundle.addresses(BuildBundle.path(name, path), base), identity];
        });
    }

    /** List the catalogs a page loads once, its own package's at their own paths. */
    catalogs(image: Digest, path: string): Promise<Pick<PackageFile, "path" | "digest">[]> {
        return this.#catalogs.read(`${image} ${path}`, async () => {
            // read the page's entry in its bundle
            const { machine } = this.#space;
            const bundle = await machine.cache.store.bundle(image, "browser");
            const root = await this.#space.builds.get((await machine.builds.image(image)).root);
            const { id, name } = BuildManifest.package(root);

            return bundle
                .catalogs(BuildBundle.path(name, path))
                .map((catalog) => ({ path: Catalog.path(catalog, id), digest: catalog.digest }));
        });
    }

    /** Link a checkout's view to its live module, over the stylesheets of its last build. */
    async live(
        image: Digest,
        view: Pick<ViewDescription, "entrypoint">,
        base: string,
        name: string,
    ): Promise<PageHead> {
        const { stylesheets } = await this.head(image, view.entrypoint, base, "static");

        return {
            script: `${base}${OriginPath.development}/@id/${ViewEntry.entrypoint(name)}`,
            stylesheets,
            preloads: [],
        };
    }

    /** Read the origins that may frame a page: its own and its host's, none at the universe's. */
    static ancestors(url: URL, universe: string): string {
        if (url.origin === universe) {
            return "'none'";
        }
        const host = OriginView.#host(url);

        return host === undefined ? "'self'" : `'self' ${host.origin}`;
    }

    /** Refuse a call with its error, and a page load with a page that tells of the failure. */
    static refuse(request: Request, error: unknown, telemetry: Telemetry): Response {
        // answer a call with its error, by who ended it
        const ended = CallError.end(error, request.signal);
        const refusal = CallError.response(ended, telemetry);
        refusal.headers.set("cache-control", "no-store");
        const navigation = ViewState.navigation(request);
        if (navigation === undefined) {
            return refusal;
        }

        // allow the page's host to frame it
        const failure = Failure.of(ended);
        const url = new URL(request.url);
        const host = OriginView.#host(url);
        const headers = new Headers(refusal.headers);
        const ancestors = host === undefined ? "'self'" : `'self' ${host.origin}`;
        headers.set("content-security-policy", `frame-ancestors ${ancestors}`);

        // answer a document with the failure's page
        headers.set("content-type", "text/html; charset=utf-8");
        if (navigation === "document") {
            return new Response(FailurePage.document(failure, request), {
                status: refusal.status,
                headers,
            });
        }
        // answer a frame with a page that posts the failure to its host
        else if (host !== undefined) {
            return new Response(FrameFailure.page(failure, host), {
                status: refusal.status,
                headers,
            });
        }
        // answer a frame of another site with an empty body
        else {
            headers.delete("content-type");

            return new Response(null, { status: refusal.status, headers });
        }
    }

    /** Read the host a page names in its own space. */
    static #host(url: URL): URL | undefined {
        const host = URL.parse(url.searchParams.get(HOST_PARAMETER) ?? "");

        return host !== null && InstallationOrigin.isSameSpace(url, host) ? host : undefined;
    }

    /** Write a same-origin redirect location, collapsing leading slashes. */
    static location(path: string): string {
        return `/${path.replace(/^[/\\]+/u, "")}`;
    }

    /** Copy a request below a route's base as at the origin's root. */
    static below(given: Request, mount: ViewMount): Request {
        // leave requests at an origin's root unchanged
        if (mount.base === "") {
            return given;
        }

        // strip the matched route base from the pathname
        const below = new URL(given.url);
        const { base } = mount;
        if (below.pathname !== base && !below.pathname.startsWith(`${base}/`)) {
            throw MachineError.of(
                "ROUTE_BASE_BROKEN",
                `'${below.pathname}' is outside the route's path '${base}'`,
            );
        }
        below.pathname = below.pathname.slice(base.length) || "/";

        return copyRequest(given, {}, below.href);
    }

    /** Decode a URL pathname, refusing encoded slashes or malformed escapes. */
    static decoded(url: URL): string {
        try {
            return url.pathname
                .split("/")
                .map((segment) => {
                    const decoded = decodeURIComponent(segment);
                    if (decoded.includes("/") || decoded.includes("\\")) {
                        throw new URIError(`'${segment}' encodes a separator`);
                    }

                    return decoded;
                })
                .join("/");
        } catch (error) {
            throw MachineError.of(
                "PATH_INVALID",
                `path '${url.pathname}' is invalid: does not decode`,
                { cause: error },
            );
        }
    }
}
