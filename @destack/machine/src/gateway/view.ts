import { BuildBundle } from "@destack/build/bundle";
import { copyRequest, Pipe, type Telemetry } from "@destack/environment";
import { OriginPath } from "@destack/package";
import { MediaType, PackageFile } from "@destack/package/file";
import { BuildManifest } from "@destack/package/manifest";
import { InstallationOrigin } from "@destack/account/address";
import { Failure } from "@destack/error";
import { CallError } from "@destack/object";
import { type Digest, present } from "@destack/schema";
import {
    FailurePage,
    FrameFailure,
    HOST_PARAMETER,
    type PageHead,
    ViewEntry,
    ViewState,
} from "@destack/view/declare";
import { MachineError } from "../error/index.ts";
import type { SpacePartition } from "../space/partition.ts";
import { Memo } from "./memo.ts";
import type { ViewMount } from "./origin.ts";

/** The media types a file is sent gzip-compressed in: text, scripts, JSON, SVG and WebAssembly. */
const COMPRESSIBLE =
    /^(?:text\/|application\/(?:json|javascript|wasm|manifest\+json)|image\/svg\+xml)/u;

/** An `accept-encoding` header listing gzip with a weight above zero (RFC 9110 12.5.3). */
const ACCEPTS_GZIP = /(?:^|,)\s*gzip\s*(?:;\s*q\s*=\s*(?!0(?:\.0*)?\s*(?:,|$))[\d.]+\s*)?(?:,|$)/u;

/** A bundle file's described metadata and lazy loader. */
export interface BundleFile {
    /** The file's digest, media type and length. */
    readonly file: PackageFile;
    /** Read the file's bytes from its bundle. */
    readonly load: () => Promise<Uint8Array<ArrayBuffer>>;
}

/** Serves view bundle assets, heads, ETag/gzip responses and origin path helpers. */
export class OriginView {
    /** The space whose machine cache and builds back view assets. */
    readonly #space: SpacePartition;
    /** Memoized described bundle files by image and path, absent where the image lacks one. */
    readonly #files = new Memo<BundleFile | undefined>();
    /** Memoized page heads by image, base, path and preloaded imports. */
    readonly #heads = new Memo<PageHead>();

    /** Create an origin view asset server bound to a space. */
    constructor(space: SpacePartition) {
        this.#space = space;
    }

    /** Describe a bundle file from a page's image, those it mounts, or what those replaced. */
    async describe(
        image: Digest,
        path: string,
        mounts: () => Promise<readonly { readonly image: Digest }[]>,
        replaced: () => Promise<readonly { readonly image: Digest }[]>,
    ): Promise<BundleFile> {
        // find the file in the page's image, then in each image it mounts
        let file = await this.#describe(image, path);
        for (const each of file === undefined ? await mounts() : []) {
            file ??= await this.#describe(each.image, path);
        }

        // find it among those an open page of an earlier version still loads
        file ??= await this.#earlier(path);
        for (const each of file === undefined ? await replaced() : []) {
            file ??= await this.#describe(each.image, path);
        }

        // refuse a file none of them has
        if (file === undefined) {
            throw MachineError.of("VIEW_NOT_FOUND", `file '${path}' of the pages not found`);
        }

        return file;
    }

    /** Describe a file of an image's browser bundle stack once, absent when the image lacks it. */
    #describe(image: Digest, path: string): Promise<BundleFile | undefined> {
        return this.#files.read(`${image} ${path}`, async () => {
            // locate the file across the image's browser bundle stack
            const { machine } = this.#space;
            const bundles = (await machine.cache.store.bundle(image, "browser")).stack();
            const bundle = bundles.find((each) => each.has(path));
            if (bundle === undefined) {
                return undefined;
            }

            // describe the file once
            const load = async () => present(bundle.file(path), `file '${path}'`);
            const { crypto } = machine.environment;
            const file = await PackageFile.describe(path, MediaType.of(path), await load(), crypto);

            return { file, load };
        });
    }

    /** Describe a file earlier versions of the engine's pages load, absent once it lapsed. */
    #earlier(path: string): Promise<BundleFile | undefined> {
        return this.#files.read(path, async () => {
            // find the file by its path in the layer
            const { layer } = this.#space.machine.cache.store;
            const served = await layer.served(path);
            if (served === undefined) {
                return undefined;
            }

            // describe the file by its digest
            const { digest, size } = served;
            const load = async () => present(await layer.read(digest), `file '${path}'`);

            return { file: { path, digest, size, mediaType: MediaType.of(path) }, load };
        });
    }

    /** Read a page's head below a base from its bundle, once. */
    head(
        image: Digest,
        path: string,
        base: string,
        imports: "static" | "start",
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

    /** Answer a file under its ETag, compressing compressible responses with gzip. */
    async file(
        request: Request,
        file: PackageFile,
        load: () => Promise<Uint8Array<ArrayBuffer>>,
        headers: Readonly<Record<string, string>>,
        rewritten?: {
            readonly rewrite: (text: string) => Promise<string>;
            readonly version?: string;
            readonly status?: number;
        },
    ): Promise<Response> {
        // compute ETag and check conditional GET
        const status = rewritten?.status ?? 200;
        const version = rewritten?.version;
        const isCompressed =
            COMPRESSIBLE.test(file.mediaType) &&
            ACCEPTS_GZIP.test(request.headers.get("accept-encoding") ?? "");
        const tag = [file.digest, ...(version === undefined ? [] : [version])].join(".");
        const etag = isCompressed ? `"${tag}-gzip"` : `"${tag}"`;
        const described = {
            ...headers,
            "content-type": file.mediaType,
            "x-content-type-options": "nosniff",
            vary: "accept-encoding",
            ...(isCompressed ? { "content-encoding": "gzip" } : {}),
            etag,
        };
        if (status === 200 && request.headers.get("if-none-match") === etag) {
            return new Response(null, { status: 304, headers: described });
        }

        // answer headers alone for HEAD
        if (request.method === "HEAD") {
            return new Response(null, { status, headers: described });
        }

        // load and optionally rewrite body
        const body =
            rewritten === undefined
                ? await load()
                : new TextEncoder().encode(
                      await rewritten.rewrite(new TextDecoder().decode(await load())),
                  );

        // stream gzip-compressed response when accepted
        if (isCompressed) {
            const { compression } = this.#space.machine.environment;
            const compressed = Pipe.through(
                new Blob([body]).stream(),
                compression.compress("gzip"),
            );
            const options: ResponseInit & { readonly encodeBody: "manual" } = {
                status,
                headers: described,
                encodeBody: "manual",
            };

            return new Response(compressed, options);
        }
        // otherwise return uncompressed bytes
        else {
            return new Response(body, {
                status,
                headers: { ...described, "content-length": String(body.byteLength) },
            });
        }
    }

    /** Link a checkout's view to its live development module. */
    static live(base: string, name: string): PageHead {
        return {
            script: `${base}${OriginPath.development}/@id/${ViewEntry.entrypoint(name)}`,
            stylesheets: [],
            preloads: [],
        };
    }

    /** Read the origins that may frame a page: its own, and its host in the same space. */
    static ancestors(url: URL): string {
        const host = OriginView.#host(url);

        return host === undefined ? "'self'" : `'self' ${host.origin}`;
    }

    /** Refuse a call with its error, and a page load with a page that tells of the failure. */
    static refuse(request: Request, error: unknown, telemetry: Telemetry): Response {
        // answer a call with its error
        const refusal = CallError.response(error, telemetry);
        const navigation = ViewState.navigation(request);
        if (navigation === undefined) {
            return refusal;
        }

        // allow the page's host to frame it
        const failure = Failure.of(error);
        const url = new URL(request.url);
        const host = OriginView.#host(url);
        const headers = new Headers(refusal.headers);
        headers.set("content-security-policy", `frame-ancestors ${OriginView.ancestors(url)}`);

        // answer a document with the failure's page
        headers.set("content-type", "text/html; charset=utf-8");
        if (navigation === "document") {
            return new Response(FailurePage.document(failure, url), {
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
