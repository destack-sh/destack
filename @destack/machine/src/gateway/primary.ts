import { Forwarded } from "@destack/environment";
import { type PackageVersion, PackageId } from "@destack/package";
import {
    BODY_BYTES,
    CONNECTION_SCOPE_PARAMETER,
    InstallationMount,
    PackageMount,
    PART_BYTES,
    PUSH_BYTES,
    SpaceMount,
    RequestBody,
    ObjectStorePath,
    ScopePath,
} from "@destack/object";
import { MachineError } from "../error/index.ts";

/** The headers bound to the page's own origin: its credentials, its host and the forwarded one. */
const PAGE_HEADERS = ["cookie", "authorization", "host", "forwarded"];

/** Where a page's calls to a scope go through its origin: a space's machine, or the universe. */
export class ScopePrimary {
    /** The scope. */
    readonly scope: string;
    /** The package of the scope's rows: a space's stack, or the universe's account package. */
    readonly package: PackageVersion;
    /** The URL of that package's store at the scope's primary. */
    readonly url: string;
    /** Where the scope's primary lives. */
    readonly home:
        | {
              /** A space, served by a machine. */
              readonly kind: "space";
              /** The origin of the machine serving the space. */
              readonly origin: string;
          }
        | {
              /** The universe. */
              readonly kind: "universe";
          };
    /** Send a request to a package at the primary as the page's person. */
    readonly #send: (request: Request, audience: PackageId) => Promise<Response>;

    /** Take the primary of a scope, sending as the page's person. */
    constructor(
        fields: Pick<ScopePrimary, "scope" | "package" | "url" | "home">,
        send: (request: Request, audience: PackageId) => Promise<Response>,
    ) {
        // set the scope, its store and the machine serving it
        this.scope = fields.scope;
        this.package = fields.package;
        this.url = fields.url;
        this.home = fields.home;
        this.#send = send;
    }

    /** Read the scope a request's path names, refusing a path below no scope. */
    static scopeOf(url: URL): string {
        return ScopePrimary.#parse(url).scope;
    }

    /** Read a request's scope and the path below it, refusing a path below no scope. */
    static #parse(url: URL): { readonly scope: string; readonly path: string } {
        const scoped = ScopePath.parse(url.pathname);
        if (scoped === undefined) {
            throw MachineError.of(
                "SCOPE_PATH_NOT_FOUND",
                `scope path not found: '${url.pathname}' names no scope`,
            );
        }

        return scoped;
    }

    /** Forward a page's request below the scope's path to its primary, as its person. */
    async forward(request: Request, url: URL): Promise<Response> {
        // read the path below the scope
        const { path } = ScopePrimary.#parse(url);

        // connect or push to the scope's store, confined to the scope's rows
        if (path === ObjectStorePath.connect || path === ObjectStorePath.push) {
            const confined = new URL(`${this.url}${path}`);
            confined.searchParams.set(CONNECTION_SCOPE_PARAMETER, this.scope);

            return this.#forward(
                request,
                confined.href,
                this.package.id,
                ScopePrimary.#limit(path),
            );
        }
        // call an installation's package, or a package the space's store serves, by its mount
        else if (this.home.kind === "space") {
            const called = new Request(new URL(`${path}${url.search}`, this.home.origin).href);
            const installed = InstallationMount.of(called);
            const mounted = PackageMount.of(installed?.request ?? called);
            const below = installed === undefined ? SpaceMount.path(this.scope) : "";
            const target = new URL(`${below}${path}${url.search}`, this.home.origin).href;
            if (
                (installed !== undefined && installed.spaceId !== this.scope) ||
                mounted === undefined
            ) {
                throw MachineError.of(
                    "SCOPE_PATH_NOT_FOUND",
                    `scope path not found: a page must call '${this.scope}' packages below '${ScopePath.of(this.scope)}'`,
                );
            }
            const { pathname } = new URL(mounted.request.url);
            const packageId = PackageId.parse(mounted.packageId);

            return this.#forward(request, target, packageId, ScopePrimary.#limit(pathname));
        }

        // send and read files of the universe's rows, and refuse anything else of it
        const mounted = PackageMount.parse(path);
        const isFile =
            mounted?.path === ObjectStorePath.file ||
            mounted?.path.startsWith(`${ObjectStorePath.file}/`);
        if (mounted?.packageId !== this.package.id || isFile !== true) {
            throw MachineError.of(
                "SCOPE_PATH_NOT_FOUND",
                "scope path not found: a page must connect to the universe's primary at its store",
            );
        }
        const target = `${this.url}${mounted.path}${url.search}`;

        return this.#forward(request, target, this.package.id, ScopePrimary.#limit(mounted.path));
    }

    /** Read the most bytes a page sends to a path: of a file's part, a push or a call. */
    static #limit(path: string): number {
        if (path.startsWith(`${ObjectStorePath.file}/`)) {
            return PART_BYTES;
        } else if (path === ObjectStorePath.push) {
            return PUSH_BYTES;
        }

        return BODY_BYTES;
    }

    /** Forward a request to a package at the primary, without the page's own credentials. */
    async #forward(
        request: Request,
        target: string,
        audience: PackageId,
        limit: number = BODY_BYTES,
    ): Promise<Response> {
        // read a call's body within the store's limit, which the target reads whole too
        const isBodiless = request.method === "GET" || request.method === "HEAD";
        const body = isBodiless
            ? undefined
            : await RequestBody.bytes(request, "a page's call", limit);

        return this.#send(
            new Request(target, {
                method: request.method,
                headers: ScopePrimary.#headers(request),
                ...(body === undefined ? {} : { body }),
                signal: request.signal,
            }),
            audience,
        );
    }

    /** Copy a page's request headers without those bound to its origin. */
    static #headers(request: Request): Headers {
        // drop the page's credentials and host
        const headers = new Headers(request.headers);
        for (const name of PAGE_HEADERS) {
            headers.delete(name);
        }

        // hand on the address of the page's client
        const { for: client } = Forwarded.first(request);
        if (client !== undefined) {
            headers.set("forwarded", Forwarded.format([{ for: client }]));
        }

        return headers;
    }
}
