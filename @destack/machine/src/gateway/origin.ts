import { Catalog } from "@destack/locale";
import * as accountObject from "@destack/account/object";
import { AccountError } from "@destack/account/error";
import { Failure, HTTP_DOMAIN } from "@destack/error";
import { OriginPath, PackageId, PackageModule, PackageVersion, Sandbox } from "@destack/package";
import { Digest, schema, type Identifier, present, Uuid } from "@destack/schema";
import { InstallationOrigin, SpaceAddress } from "@destack/account/address";
import { bearer, type Credential, Issuer, Session, UserIdentity } from "@destack/account/client";
import { ConsentRequest, type GrantRequest } from "@destack/account/authentication";
import { Bearer, type ExchangeSubject, PersonCredential, TokenCache } from "@destack/access/token";
import {
    InstallationMount,
    InstallationName,
    PackageDescription,
    PackageMount,
    SpaceMount,
    CallFrame,
    RequestBody,
    ObjectStorePath,
} from "@destack/object";
import {
    Build,
    InstallationRevision,
    InstallationView,
    Installation,
    installation,
} from "@destack/installation/object";
import type { Gateway, GatewaySpace } from "./gateway.ts";
import { OTLP_EXPORT_BYTES, OtlpSignal } from "@destack/telemetry/otlp";
import {
    ANONYMOUS,
    Authentication,
    PermissionReference,
    principal,
    StepUp,
    LinkSecret,
} from "@destack/access";
import { IdentityError, Jwt, type JwtClaims, Proof, PROOF_HEADER } from "@destack/identity";
import {
    BearerProtocol,
    copyRequest,
    Forwarded,
    HostAddress,
    Pipe,
    WebSocketUpgrade,
} from "@destack/environment";
import installationPackage from "@destack/installation/package";
import { ObjectReference, Scope, Subject } from "@destack/sync";
import accountPackage from "@destack/account/package";
import {
    type BuildReader,
    ImportMap,
    MODULE_SCRIPT,
    MODULE_TYPE,
    ModuleResolution,
    SOURCE_ATTRIBUTE,
    BuildManifest,
    ViewDescription,
    ViewScreen,
    ViewPath,
} from "@destack/package/manifest";
import { MediaType, PackageFile } from "@destack/package/file";
import { BuildBundle } from "@destack/build/bundle";
import { Bookmark, type ObjectClient, type ObjectsOf } from "@destack/object/client";
import {
    BUILD_PARAMETER,
    HOST_PARAMETER,
    LINK_PARAMETER,
    RELOAD_EVENT,
    ScopePath,
    TOKEN_PARAMETER,
    ADDRESS_PARAMETER,
    OpenPath,
    ViewAddress,
    type ViewAddressParts,
    PageHead,
    SCENARIO_VIEW,
    ViewContext,
    ViewEntry,
    AUTHORIZE_WINDOW,
    ViewState,
} from "@destack/view/declare";
import { LINK_SECRET_HEADER } from "@destack/object/server";
import { PARTITION_HEADER, PARTITION_PARAMETER } from "@destack/object/workload";
import { ScopePrimary } from "./primary.ts";
import { MachineError } from "../error/index.ts";
import { Memo } from "./memo.ts";
import machinePackage from "../package.ts";
import { DEVELOPMENT_PATH } from "../computer/checkout/index.ts";
import { OriginCookie } from "./cookie.ts";
import { StaticHost, AssetIndex } from "@destack/view/static/host";

/** The cookie with the origin's session, as a backend for frontend. */
export const SESSION_COOKIE = "destack-session";

/** How long a browser caches a preflight: two hours, the most Chromium keeps. */
const PREFLIGHT_SECONDS = 2 * 60 * 60;

/** The authorization detail type of a grant an installation asks (RFC 9396 2). */
const GRANT_DETAIL = "destack_grant";

/** The server-sent event a reload stream ends with, as live reload servers send it. */
const RELOAD_FRAME = `event: ${RELOAD_EVENT}\ndata:\n\n`;

/** The comment a reload stream sends to keep its idle connection open, which readers skip. */
const KEEPALIVE_FRAME = ":\n\n";

/** How often a reload stream sends its comment: half the machine's idle timeout of 31 s. */
const KEEPALIVE_MILLISECONDS = 15_000;

/** The cache policy of a file named by its content: a year, never revalidated (RFC 8246). */
const IMMUTABLE = "public, max-age=31536000, immutable";

/** The cookie remembering a sign-in an origin started at the issuer, until it returns. */
const SIGN_IN_COOKIE = "destack-sign-in";

/** How long a sign-in waits for the person: ten minutes, as the issuer keeps the request. */
const SIGN_IN_SECONDS = 10 * 60;

/** The scopes an origin signs a person in with: who they are and their profile. */
const ORIGIN_SCOPES = ["openid", "profile"];

/** The cookie with the secrets of the links a visitor opened the origin's views by. */
export const LINK_COOKIE = "destack-link";

/** The label the space's key deriver derives the key signing its pages' sessions under. */
const SESSION_LABEL = { label: "@destack/machine/page-session", context: "" } as const;

/** The label the key telling a space's anonymous visitors apart derives under. */
const VISITOR_LABEL = { label: "@destack/machine/visitor", context: "" } as const;

/** The bytes of a visitor's HMAC its key takes, 128 bits. */
const VISITOR_KEY_BYTES = 16;

/** The largest client registration a page sends, in bytes. */
const REGISTRATION_BYTES = 16 * 1024;

/** The status a bind of a client the person removed answers, RFC 9110 15.5.11. */
const GONE = 410;

/** The most bytes of a posted launch form, which has one token: 16 KiB. */
const LAUNCH_FORM_BYTES = 16 * 1024;

/** How long an origin's session lasts from its launch: two weeks, as GitHub's sign-in. */
const SESSION_SECONDS = 14 * 24 * 60 * 60;

/** The lifetime of a launch token in seconds: one redirect on a slow network. */
const LAUNCH_SECONDS = 60;

/** The most link secrets a visitor's cookie has: 32 secrets of 65 bytes fit its 4 KiB. */
const MAX_LINKS = 32;

/** The methods a page's files and documents answer, as static hosts answer them. */
const FILE_METHODS = "GET, HEAD";

/** The media types a file is sent gzip-compressed in: text, scripts, JSON, SVG and WebAssembly. */
const COMPRESSIBLE =
    /^(?:text\/|application\/(?:json|javascript|wasm|manifest\+json)|image\/svg\+xml)/u;

/** An `accept-encoding` header listing gzip with a weight above zero (RFC 9110 12.5.3). */
const ACCEPTS_GZIP = /(?:^|,)\s*gzip\s*(?:;\s*q\s*=\s*(?!0(?:\.0*)?\s*(?:,|$))[\d.]+\s*)?(?:,|$)/u;

/** A bundle file a page loads. */
interface BundleFile {
    /** The file. */
    readonly file: PackageFile;
    /** Read its bytes. */
    readonly load: () => Promise<Uint8Array<ArrayBuffer>>;
}

/** A page's head. */
interface BundleHead {
    /** The entry chunk's file. */
    readonly script: string;
    /** The statically imported chunks. */
    readonly preloads: readonly string[];
    /** The stylesheets it links. */
    readonly stylesheets: readonly string[];
}

/** The origins of a space's installations: their views' launch, pages' session and calls. */
export class InstallationOriginServer {
    /** The space whose installations' origins it serves. */
    readonly #space: GatewaySpace;
    /** The gateway routing a page's calls into the space, exchanging its person's tokens. */
    readonly #gateway: Pick<Gateway, "serve" | "record" | "exchange" | "act" | "render" | "refuse">;
    /** The static site of each build served so far, none for a build without, by build and view. */
    readonly #sites = new Memo<StaticHost | undefined>();
    /** The build of each revision served so far, which a revision never changes, by revision. */
    readonly #builds = new Memo<Pick<Page, "image" | "reader">>();
    /** The browser import map of each image served so far, by image and base. */
    readonly #maps = new Memo<ImportMap>();
    /** The module URLs of each image's builds, by image and base. */
    readonly #resolutions = new Memo<ModuleResolution>();
    /** The builds each image's page loads, its own and its map's, by image and base. */
    readonly #loaded = new Memo<ReadonlySet<Digest>>();
    /** The assets of the builds each image's map points into, by mount base, indexed once. */
    readonly #assets = new Memo<AssetIndex>();
    /** The bundle files pages load, by image and path. */
    readonly #files = new Memo<BundleFile>();
    /** Whether each image's bundles hold a chunk, by image and path. */
    readonly #held = new Memo<boolean>();
    /** The heads of pages, by image and path. */
    readonly #heads = new Memo<BundleHead>();
    /** The catalog paths each build's pages load, by build and base. */
    readonly #catalogs = new Memo<string[]>();
    /** The reader of each build a served page reaches, opened once, by build. */
    readonly #readers = new Memo<BuildReader>();

    /** Serve the origins of a space's installations through its gateway. */
    constructor(
        space: GatewaySpace,
        gateway: Pick<Gateway, "serve" | "record" | "exchange" | "act" | "render" | "refuse">,
    ) {
        this.#space = space;
        this.#gateway = gateway;
    }

    /** Serve an installation's origin to any other origin, as bearer sessions need no cookies. */
    async serve(given: Request, found: Installation, at: ServedAt): Promise<Response> {
        // answer a preflight with the method and headers it asks
        const method = given.headers.get("access-control-request-method");
        if (given.method === "OPTIONS" && method !== null) {
            return new Response(null, {
                status: 204,
                headers: {
                    "access-control-allow-origin": "*",
                    "access-control-allow-methods": method,
                    "access-control-allow-headers":
                        given.headers.get("access-control-request-headers") ?? "",
                    "access-control-max-age": String(PREFLIGHT_SECONDS),
                },
            });
        }

        // share any other answer, except a socket's
        const served = await this.#serve(given, found, at);
        if (served.status === 101) {
            return served;
        }
        const shared = new Response(served.body, served);
        shared.headers.set("access-control-allow-origin", "*");

        return shared;
    }

    /** Serve an installation's origin, or its views below a route, to a person or a visitor. */
    async #serve(given: Request, found: Installation, at: ServedAt): Promise<Response> {
        const mount = at.kind === "mount" ? at.mount : undefined;
        try {
            // serve the request below a route's base as at the origin's root
            const request = InstallationOriginServer.#below(given, mount);
            const url = new URL(request.url);

            // complete a sign-in the issuer returns to the open path with its code
            const code = url.searchParams.get("code");
            if (request.method === "GET" && url.pathname === OriginPath.open && code !== null) {
                return await this.#complete(request, url, code, found, mount);
            }

            // close a request's window
            if (request.method === "GET" && url.pathname === OriginPath.close) {
                return this.#close();
            }

            // take a launch's token outside development paths
            const isDevelopment = url.pathname.startsWith(`${OriginPath.development}/`);
            const launch = isDevelopment ? undefined : await this.#launchToken(request, url);
            if (launch !== undefined) {
                return await this.#exchange(request, url, found, launch, mount);
            }

            // store a link's secret in the origin's cookie, sending the visitor on without it
            const link = url.searchParams.get(LINK_PARAMETER);
            if (link !== null) {
                return await this.#link(request, url, link, mount);
            }

            // serve a page's own paths as its visitor, and the installation's own package
            const page = await this.#page(request, url, found, mount);
            const scoped = ScopePath.parse(url.pathname);
            if (scoped !== undefined) {
                return await this.#call(request, url, page, scoped);
            }
            // request the page's person's permission a call needs, or a fresh sign-in
            else if (url.pathname === OriginPath.request) {
                return await this.#request(url, page);
            }
            // register or bind the page's client
            else if (
                url.pathname === OriginPath.session ||
                url.pathname.startsWith(`${OriginPath.session}/`)
            ) {
                return await this.#client(request, url, page);
            }
            // stream a reload once the origin serves another build than the page's
            else if (url.pathname === OriginPath.reload) {
                return await this.#reload(request, url, page);
            }
            // append the page's telemetry
            else if (OtlpSignal.at(url.pathname) !== undefined) {
                return await this.#pageTelemetry(request, url, page);
            }
            // open another installation's view, or a space's front, at its own origin
            else if (url.pathname === OriginPath.open && url.searchParams.has(ADDRESS_PARAMETER)) {
                return await this.#open(request, url, page);
            }

            // serve a file of the installation's build, else the document of the view its path names
            return await this.#view(request, url, page);
        } catch (error) {
            // refuse, clearing a session cookie the space did not sign
            const refused = this.#gateway.refuse(given, error);
            if (MachineError.is(error, "SESSION_UNAUTHENTICATED")) {
                const url = new URL(given.url);
                for (const [name, value] of new OriginCookie(SESSION_COOKIE, url).clear()) {
                    refused.headers.append(name, value);
                }
            }

            return refused;
        }
    }

    /** Serve the page that closes a request's window: one script that tells its opener first. */
    #close(): Response {
        // allow the page's one script alone
        const nonce = Uuid.v4(this.#space.machine.environment.random);
        const message = JSON.stringify({ destack: AUTHORIZE_WINDOW });
        const script = `opener?.postMessage(${message}, location.origin); close();`;

        return new Response(
            `<!doctype html><title>Destack</title><script nonce="${nonce}">${script}</script>`,
            {
                headers: {
                    "content-type": "text/html; charset=utf-8",
                    "cache-control": "no-store",
                    "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'`,
                },
            },
        );
    }

    /** Answer the address of a view at its origin, launched for the page's person. */
    async #open(request: Request, url: URL, page: Page): Promise<Response> {
        // read the installation's view, else the space, the path's address names
        const address = OpenPath.read(url);
        const view = address === undefined ? undefined : ViewAddress.parts(address);
        const front = SpaceAddress.safeParse(address);
        const space = view?.space ?? (front.success ? front.data : undefined);
        if (space === undefined) {
            throw MachineError.of(
                "REQUEST_INVALID",
                "request is invalid: must address a space, or an installation's view in a space",
            );
        }

        // find the machine serving the space, then the installation's origin on it
        const { machine } = this.#space;
        const name = view?.installation ?? accountObject.HOME_INSTALLATION;
        const located = await machine.directory.resolve(
            accountObject.space,
            space,
            machine.clock.now(),
        );
        const origin = this.#space.universe.installation(
            { ...SpaceAddress.origin(space), name },
            located.url,
        );

        // open the view, else the main installation, with the asking origin as host
        const opened = new URL(view === undefined ? `${origin}/` : ViewAddress.url(view, origin));
        opened.searchParams.set(HOST_PARAMETER, url.origin);

        // launch a view of this space as the page's person
        const { visitor } = page;
        const isHere = located.placement.space === this.#space.id;
        if (view !== undefined && visitor.kind === "person" && isHere) {
            const session = this.#session(page, visitor);
            const launched = await this.#launch(view, session, visitor).catch((error: unknown) => {
                // pass on any failure but a missing grant
                if (ConsentRequest.grant(error) === undefined) {
                    throw error;
                }

                throw MachineError.of(
                    "VIEW_GRANT_DENIED",
                    `view of '${view.installation}' is forbidden: its person has not granted it`,
                    { data: { installation: view.installation }, cause: error },
                );
            });
            opened.searchParams.set(TOKEN_PARAMETER, launched);
        }
        const location = opened.href;
        const headers = { "cache-control": "no-store" };

        // answer a call with the address, and redirect a page load to it
        return request.headers.get("accept") === "application/json"
            ? Response.json({ location }, { headers })
            : new Response(null, { status: 303, headers: { ...headers, location } });
    }

    /** Open the space's stack package as a session's person. */
    #stack(session: Session) {
        const { id, machine } = this.#space;

        return session.client(installationPackage, {
            partition: id,
            url: SpaceMount.url(machine.origin, id),
        });
    }

    /** Sign a person's launch of a view. */
    async #launch(
        view: ViewAddressParts,
        session: Session,
        person: PagePerson,
        further: readonly PermissionReference[] = [],
    ): Promise<string> {
        // open the view through the session
        const spaceId = this.#space.id;
        const { machine } = this.#space;
        const { installation: found, grant: requested } = await InstallationView.open(
            this.#stack(session),
            spaceId,
            view,
            further,
        );
        const delegate = requested.delegate;
        const audience = PackageId.parse(found.packageId);
        const { credential } = session;
        let token: string;

        // exchange the person's token
        if (credential instanceof UserIdentity) {
            token = await credential.token(audience, { partition: spaceId, requested });
        }
        // exchange as the installation for the person
        else {
            token = await this.#space.identityOf(delegate).exchange(audience, {
                subject: person.subject,
                partition: spaceId,
                credential: person.credential,
                requested,
            });
        }
        const now = machine.clock.now();
        const verified = await machine.verifier.verify(token, {
            audience,
            partition: spaceId,
            now,
        });
        const [grant] = verified.caller.grants;

        // sign a short launch session for the installation's origin
        return await this.#sign(OriginSession, {
            sub: schema.identifier("user").parse(person.subject.id),
            credential: person.credential,
            grant: present(grant, "the person's grant to the installation").id,
            installation: found.id,
            revision: found.current === null ? null : found.current.id,
            exp: Math.floor(now / 1000) + LAUNCH_SECONDS,
        });
    }

    /** Read a launch's token from its address, or from a form a remote sign-in posts. */
    async #launchToken(request: Request, url: URL): Promise<string | undefined> {
        // take the token in a launch's address
        const addressed = url.searchParams.get(TOKEN_PARAMETER);
        if (addressed !== null) {
            return addressed;
        }

        // take the token a sign-in posts to the open path as a form (OpenID form_post)
        if (request.method !== "POST" || url.pathname !== OriginPath.open) {
            return undefined;
        }
        const form = await RequestBody.text(request, "a launch form", LAUNCH_FORM_BYTES);
        const posted = new URLSearchParams(form).get(TOKEN_PARAMETER);
        if (posted === null) {
            throw MachineError.of(
                "LAUNCH_TOKEN_REQUIRED",
                `launch request '${TOKEN_PARAMETER}' is required`,
            );
        }

        return posted;
    }

    /** Request a page's person's declared permission or a fresh sign-in, then return. */
    async #request(url: URL, page: Page): Promise<Response> {
        // read where to return, refusing another origin's address
        const back = ViewPath.safeParse(url.searchParams.get("return") ?? "/");
        if (!back.success) {
            throw MachineError.of(
                "REQUEST_INVALID",
                "request is invalid: must return to a path of its own origin",
            );
        }

        // request a permission by its package, type and name, or a fresh sign-in at an assurance
        const query = Object.fromEntries(url.searchParams);
        const permission = PermissionReference.safeParse({
            packageId: query["package"],
            type: query["type"],
            name: query["name"],
        });
        const stepUp = StepUp.schema.safeParse({
            assurance: Number(query["assurance"]),
            ...(query["max-age"] === undefined ? {} : { maxAge: Number(query["max-age"]) }),
        });
        const launched = InstallationName.safeParse(query["installation"]);
        // request a permission
        if (permission.success) {
            return this.#signIn(url.origin, back.data, page, { requested: [permission.data] });
        }
        // request a fresh sign-in
        else if (stepUp.success) {
            return this.#signIn(url.origin, back.data, page, {
                requested: [],
                stepUp: stepUp.data,
            });
        }
        // request the grant a launch of the installation's view asks its person for
        else if (launched.success && page.visitor.kind === "person") {
            const view = { space: await this.#address(), installation: launched.data, path: "/" };
            const stack = this.#stack(this.#session(page, page.visitor));
            const { grant } = await InstallationView.open(stack, this.#space.id, view, []);

            return this.#signIn(url.origin, back.data, page, { grant, requested: [] });
        }
        // sign a visitor in, who requests the grant after
        else if (launched.success) {
            return this.#signIn(url.origin, back.data, page, { requested: [] });
        }
        // refuse any other request
        else {
            throw MachineError.of(
                "REQUEST_INVALID",
                "request is invalid: must ask for a permission, an assurance or an installation",
            );
        }
    }

    /** Send a page load to the issuer, signed by the space, asking for a grant or a step-up. */
    async #signIn(
        origin: string,
        path: string,
        page: Page,
        requesting: {
            /** The grant the view's launch needs, signed into the request. */
            readonly grant?: GrantRequest;
            /** The permissions the page's calls request beyond its view's. */
            readonly requested: readonly PermissionReference[];
            /** The fresh sign-in a call requests. */
            readonly stepUp?: StepUp;
        },
    ): Promise<Response> {
        // require the installation's own origin, as a route serves anonymous visitors
        if (page.mount !== ROOT) {
            throw MachineError.of(
                "INSTALLATION_ORIGIN_DENIED",
                "view is forbidden: a route serves anonymous visitors, so open the view at its installation's origin",
            );
        }

        // start an authorization as the origin's own client, signed by its space, proven by PKCE
        const { grant, requested, stepUp } = requesting;
        const { environment } = this.#space.machine;
        const state = Uuid.v4(environment.random);
        const issuer = this.#issuer();
        const own = principal.installation.reference(this.#space.id, page.installation.id);
        const identity = this.#space.identityOf(grant?.delegate ?? own);
        const details =
            grant === undefined
                ? {}
                : { authorization_details: [{ type: GRANT_DETAIL, ...grant }] };
        const authorization = await issuer.authorizeSigned(
            origin,
            `${origin}${OriginPath.open}`,
            state,
            ORIGIN_SCOPES,
            environment.clock.now(),
            (parameters) => identity.request(issuer.url, { ...parameters, ...details }),
            stepUp,
        );

        // remember the attempt in the origin's cookie, then send the browser to the issuer
        const attempt = await this.#sign(SignInAttempt, {
            state,
            verifier: authorization.verifier,
            path,
            requested: [...requested],
            exp: Math.floor(environment.clock.now() / 1000) + SIGN_IN_SECONDS,
        });
        const cookie = new OriginCookie(SIGN_IN_COOKIE, new URL(origin));

        return new Response(null, {
            status: 302,
            headers: [
                ["location", authorization.url],
                ["cache-control", "no-store"],
                ...cookie.write(attempt, SIGN_IN_SECONDS),
            ],
        });
    }

    /** Complete a sign-in the issuer returns with a code: launch the asked page as the person. */
    async #complete(
        request: Request,
        url: URL,
        code: string,
        found: Installation,
        mount: ViewMount | undefined,
    ): Promise<Response> {
        // read the attempt the origin's cookie remembers, refusing another state and the issuer's refusal
        const cookie = new OriginCookie(SIGN_IN_COOKIE, url);
        const remembered = cookie.read(request);
        const attempt =
            remembered === undefined ? undefined : await this.#read(SignInAttempt, remembered);
        const refused = url.searchParams.get("error");
        if (attempt === undefined || attempt.state !== url.searchParams.get("state")) {
            throw MachineError.of(
                "SIGN_IN_UNAUTHENTICATED",
                "authentication required: the sign-in returned without the attempt this origin started",
            );
        } else if (refused !== null) {
            throw MachineError.of(
                "SIGN_IN_UNAUTHENTICATED",
                `authentication required: the issuer refused the sign-in with '${url.searchParams.get("error_description") ?? refused}'`,
            );
        }

        // redeem the code for the person's account token, which lives within their session at the issuer
        const issuer = this.#issuer();
        const redirect = `${url.origin}${OriginPath.open}`;
        const signedIn = await issuer.redeem(url.origin, code, attempt.verifier, redirect);
        const { environment } = this.#space.machine;
        const user = new UserIdentity(
            signedIn.userId,
            issuer,
            { cache: new TokenCache(), issue: () => Promise.resolve(signedIn.tokens.accessToken) },
            environment,
        );
        const { machine } = this.#space;
        const session = new Session(user, {
            universe: new URL(issuer.url).origin,
            // serve this machine's own hosts in process, and send to any other
            send: (sent) =>
                new URL(sent.url).origin === new URL(machine.origin).origin
                    ? machine.serve(sent)
                    : machine.send(sent),
            bookmark: new Bookmark(),
            environment,
        });

        // read the person's sign-in session
        const verified = await machine.verifier.verify(signedIn.tokens.accessToken, {
            audience: accountPackage.id,
            now: environment.clock.now(),
        });
        const person: PagePerson = {
            kind: "person",
            subject: principal.user.reference(Scope.universe.id, signedIn.userId),
            grants: [],
            credential: PersonCredential.parse(verified.credential.id),
        };

        // launch the view, then exchange its token
        const page = await this.#page(request, url, found, mount);
        try {
            const view = await this.#resolve(found, page, attempt.path);
            const token = await this.#launch(view, session, person, attempt.requested);
            const address = new URL(ViewAddress.url(view, url.origin));
            const response = await this.#exchange(request, address, found, token, mount);

            // forget the attempt
            for (const [name, value] of cookie.clear()) {
                response.headers.append(name, value);
            }

            return response;
        } catch (error) {
            // ask the person for a grant the view needs, signed in already
            const grant = ConsentRequest.grant(error);
            if (grant === undefined) {
                throw error;
            }

            return await this.#signIn(url.origin, attempt.path, page, {
                grant,
                requested: attempt.requested,
            });
        }
    }

    /** Call the issuer of the machine's universe through the machine's network. */
    #issuer(): Issuer {
        const { universe, machine } = this.#space;

        return new Issuer(
            universe.issuer,
            (sent) => machine.send(sent),
            machine.environment,
            new Bookmark(),
        );
    }

    /** Resolve a path's view. */
    async #resolve(found: Installation, page: Page, asked: string): Promise<ViewAddressParts> {
        // read the path's view
        const url = new URL(asked, LAUNCH_BASE);
        const views = ViewDescription.list(page.reader.manifest);
        const [, segment = ""] = url.pathname.split("/");
        const isNamed = Object.hasOwn(views, segment);
        const rest = isNamed ? url.pathname.slice(segment.length + 1) : url.pathname;

        return {
            space: await this.#address(),
            installation: found.name,
            ...(isNamed ? { view: segment } : {}),
            path: ViewPath.parse(`${rest === "" ? "/" : rest}${url.search}`),
        };
    }

    /** Read the space's address. */
    async #address(): Promise<SpaceAddress> {
        // read the space and the account it belongs to
        const snapshot = this.#space.database.snapshot();
        const space = await accountObject.Space.read(snapshot, this.#space.id);
        const owner = await accountObject.Account.of(snapshot, space.scope);

        return SpaceAddress.of({ space: space.name, handle: owner.handle });
    }

    /** Exchange a launch's token for the origin's session: a bearer for JSON, else a cookie. */
    async #exchange(
        request: Request,
        url: URL,
        found: Installation,
        token: string,
        mount: ViewMount | undefined,
    ): Promise<Response> {
        // require the installation's own origin, as a route's hostname serves other installations too
        if (mount !== undefined) {
            throw MachineError.of(
                "INSTALLATION_ORIGIN_DENIED",
                "view is forbidden: a route serves anonymous visitors, so open the view at its installation's origin",
            );
        }

        // take a launch or a universe token
        const launched = await this.#read(OriginSession, token);
        const claims =
            launched?.installation === found.id
                ? launched
                : await this.#granted(request, token, found);

        // sign the origin's session
        const now = Math.floor(this.#space.machine.clock.now() / 1000);
        const session = await this.#sign(OriginSession, { ...claims, exp: now + SESSION_SECONDS });

        // answer a fetch asking JSON with the session as its bearer
        if (request.headers.get("accept") === "application/json") {
            return Response.json({ session }, { headers: { "cache-control": "no-store" } });
        }

        // set it in the origin's cookie and send the person on without the token
        url.searchParams.delete(TOKEN_PARAMETER);
        const path = url.pathname === OriginPath.open ? "/" : `${url.pathname}${url.search}`;

        return new Response(null, {
            status: 303,
            headers: [
                ["location", InstallationOriginServer.#location(path)],
                ["cache-control", "no-store"],
                ...new OriginCookie(SESSION_COOKIE, url).write(session, SESSION_SECONDS),
            ],
        });
    }

    /** Read the session of a universe token. */
    async #granted(
        request: Request,
        token: string,
        found: Installation,
    ): Promise<Omit<OriginSession, "exp">> {
        // require one grant
        const { caller, credential } = await this.#verify(request, token, found);
        const [grant, ...further] = caller.grants;
        const within = PersonCredential.safeParse(credential.id);
        const isWithin = credential.kind === "client" || credential.kind === "session";
        if (!isWithin || !within.success || grant === undefined || further.length > 0) {
            throw MachineError.of(
                "VIEW_GRANT_DENIED",
                "view is forbidden: a person can only open a view under their grant, within their session or client",
                { data: { installation: found.name } },
            );
        }

        return {
            sub: schema.identifier("user").parse(caller.subject.id),
            credential: within.data,
            grant: grant.id,
            installation: found.id,
            revision: found.current === null ? null : found.current.id,
        };
    }

    /** Open a build a served page reaches once, keeping its reader while the space serves. */
    #reader(digest: Digest): Promise<BuildReader> {
        return this.#readers.read(digest, () => this.#space.builds.contents(digest));
    }

    /** Read a page's request: its installation at its revision, and its visitor. */
    async #page(
        request: Request,
        url: URL,
        found: Installation,
        mount: ViewMount | undefined,
    ): Promise<Page> {
        // serve a route's visitors anonymously, else the person whose session the cookie has
        const visitor =
            mount === undefined ? await this.#visitor(request, url, found) : ANONYMOUS_VISITOR;
        const linkSecrets =
            mount === undefined ? InstallationOriginServer.#linkSecrets(request, url) : [];

        // serve the image of the revision the installation follows
        const { image, reader } = await this.#image(found);

        return { installation: found, image, reader, visitor, linkSecrets, mount: mount ?? ROOT };
    }

    /** Read the image an installation serves and its root, once per revision. */
    async #image(
        found: Installation,
    ): Promise<{ readonly image: Digest; readonly reader: BuildReader }> {
        // refuse an installation the space serves no revision of yet
        const following = found.current;
        if (following === null) {
            throw MachineError.of(
                "REVISION_UNAVAILABLE",
                `'${found.name}' is unavailable: missing revision to serve yet`,
            );
        }

        // read the revision's image and its root once per revision, as revisions never change
        const followed = following.id;

        return await this.#builds.read(followed, async () => {
            // pull the revision's image and open its root
            const revision = present(
                await InstallationRevision.followed(this.#space.database, found),
                `the revision ${followed}`,
            );
            const built = await Build.require(
                this.#space.database.snapshot(),
                this.#space.id,
                revision.build.id,
            );
            const packageId = PackageId.parse(found.packageId);
            const root = await this.#space.root(packageId, built.image);

            return { image: built.image, reader: root };
        });
    }

    /** Stream a change once the origin serves another build than the page's. */
    async #reload(request: Request, url: URL, page: Page): Promise<Response> {
        // compare the build the origin serves with the page's, at once and after each change of its installation
        const loaded = Digest.parse(url.searchParams.get(BUILD_PARAMETER));
        const { database } = this.#space;
        const { sequence } = await database.log.position();
        const target = { spaceId: this.#space.id, installation: page.installation.id };
        const isLoaded = async () => {
            const current = await Installation.requireServed(database, target);

            return (await this.#image(current)).image === loaded;
        };

        // send one change event once the served build differs, ending with the page's request
        const changes = database.log.follow(
            { tables: [installation.table], after: sequence },
            request.signal,
        );
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
            start: async (controller) => {
                // keep the idle stream open until it ends
                const ended = new AbortController();
                const keeping = this.#keepAlive(
                    () => controller.enqueue(encoder.encode(KEEPALIVE_FRAME)),
                    AbortSignal.any([ended.signal, request.signal]),
                );
                try {
                    // wait while the page's build is still the served one
                    if (await isLoaded()) {
                        for await (const changed of changes) {
                            if (changed.changes.length > 0 && !(await isLoaded())) {
                                break;
                            }
                        }
                    }
                    controller.enqueue(encoder.encode(RELOAD_FRAME));
                    controller.close();
                } catch (error) {
                    // end quietly once the page leaves, failing the stream otherwise
                    if (request.signal.aborted) {
                        controller.close();
                    } else {
                        controller.error(error);
                    }
                } finally {
                    ended.abort();
                    await keeping;
                }
            },
        });

        return new Response(body, {
            headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
        });
    }

    /** Send a stream's keep-alive at each period on the machine's clock until a signal aborts. */
    async #keepAlive(send: () => void, signal: AbortSignal): Promise<void> {
        const { clock } = this.#space.machine;
        for (;;) {
            await clock.sleep(KEEPALIVE_MILLISECONDS, signal);
            send();
        }
    }

    /** Read the person of the origin's session, anonymous on a page load without a valid one. */
    async #visitor(request: Request, url: URL, found: Installation): Promise<PageVisitor> {
        // serve an anonymous visitor without a session, as Kubernetes serves a request without credentials
        const token =
            InstallationOriginServer.#bearer(request.headers) ??
            new OriginCookie(SESSION_COOKIE, url).read(request);
        if (token === undefined) {
            return ANONYMOUS_VISITOR;
        }

        // read the session the space signed for this installation
        const session = await this.#read(OriginSession, token);
        const isForeign = session === undefined || session.installation !== found.id;
        const revision = found.current?.id ?? null;
        const isOutdated = session !== undefined && session.revision !== revision;

        // load a page or a frame with an expired or foreign session as a visitor, who signs in again
        if (isForeign && ViewState.navigation(request) !== undefined) {
            return ANONYMOUS_VISITOR;
        }
        // load a page or a frame launched under an earlier revision as a visitor, who signs in again
        else if (isOutdated && ViewState.navigation(request) !== undefined) {
            return ANONYMOUS_VISITOR;
        }
        // refuse any other request with it
        else if (session === undefined || session.installation !== found.id) {
            throw MachineError.of(
                "SESSION_UNAUTHENTICATED",
                "authentication required: the origin's session is invalid or expired",
            );
        }

        return {
            kind: "person",
            subject: principal.user.reference(Scope.universe.id, session.sub),
            grants: [session.grant],
            credential: session.credential,
        };
    }

    /** Verify a person's token toward an installation's package in the space. */
    async #verify(request: Request, token: string, found: Installation): Promise<Authentication> {
        // verify the token as the request's bearer, without the session cookie a reopened browser sends beside it
        const headers = new Headers(request.headers);
        headers.delete("cookie");
        headers.set("authorization", `Bearer ${token}`);
        const authentication = await this.#space.machine.authenticate(
            new Request(request.url, { headers }),
            PackageId.parse(found.packageId),
            this.#space.id,
        );

        // refuse any caller but a person
        if (authentication === undefined || !principal.user.is(authentication.caller.subject)) {
            throw MachineError.of(
                "PERSON_DENIED",
                "view is forbidden: only a person can open a view",
            );
        }

        return authentication;
    }

    /** Call a scope's packages under the page's grant: in-process here, else at its primary. */
    async #call(
        request: Request,
        url: URL,
        page: Page,
        scoped: { readonly scope: string; readonly path: string },
    ): Promise<Response> {
        // require the page's origin, and drop the page's bearer, which ends here
        InstallationOriginServer.#requireSameOrigin(request, url);
        const headers = new Headers(request.headers);
        headers.delete("authorization");
        BearerProtocol.remove(headers);
        const called = copyRequest(request, { headers });

        // call the page's own space in-process, forwarding any other scope to its primary
        return scoped.scope === this.#space.id
            ? await this.#local(called, url, page, scoped.path)
            : await this.#primary(called, url, page);
    }

    /** Call the space's store or one of its packages in-process, as the page's person. */
    async #local(request: Request, url: URL, page: Page, path: string): Promise<Response> {
        // act as the visitor toward the package, with the links they opened the page by
        const headers = InstallationOriginServer.#linked(request.headers, page);
        headers.delete("cookie");
        const called = copyRequest(request, { headers }, `${url.origin}${path}${url.search}`);
        const installed = InstallationMount.of(called);
        const mounted = PackageMount.of(installed?.request ?? called);

        // connect to the space's store, vouching for the visitor anew at each call
        if (path === ObjectStorePath.connect) {
            return this.#space.call(installationPackage.id, called, async () =>
                this.#authentication(page, installationPackage.id, request),
            );
        }
        // refuse an installation of another space below this space's path
        else if (installed !== undefined && installed.spaceId !== this.#space.id) {
            throw MachineError.of(
                "SCOPE_PATH_NOT_FOUND",
                `scope path not found: installation '${installed.installation}' is not in '${this.#space.id}'`,
            );
        }
        // call an installation's package below its mount, the page's own by its package alone
        else if (
            mounted !== undefined &&
            (installed !== undefined || mounted.packageId === page.installation.packageId)
        ) {
            const packageId = PackageId.parse(mounted.packageId);
            const routed = installed?.installation ?? page.installation.id;
            const mount = InstallationMount.url(request.url, this.#space.id, routed);
            const below = new URL(mounted.request.url);
            const served = copyRequest(
                called,
                {},
                `${mount}${PackageMount.path(packageId)}${below.pathname}${below.search}`,
            );

            return await this.#gateway.serve(served, async () =>
                this.#authentication(page, packageId, request),
            );
        }
        // call a package the space's store serves
        else if (mounted !== undefined) {
            const packageId = PackageId.parse(mounted.packageId);

            return this.#space.call(packageId, mounted.request, async () =>
                this.#authentication(page, packageId, request),
            );
        }
        // refuse a path naming no package
        else {
            throw MachineError.of(
                "SCOPE_PATH_NOT_FOUND",
                `scope path not found: '${path}' names no package of '${this.#space.id}'`,
            );
        }
    }

    /** Forward a page's call below a scope's path to that scope's primary, as its person. */
    async #primary(request: Request, url: URL, page: Page): Promise<Response> {
        // call a space's stack at the machine serving it, else the account package at the universe
        const scope = ScopePrimary.scopeOf(url);
        const spaceId = schema.identifier("space").safeParse(scope);
        const { machine } = this.#space;
        const { universe } = this.#space;
        const { directory } = this.#space.machine;
        const located = spaceId.success
            ? (await directory.locate(spaceId.data, machine.clock.now())).url
            : undefined;
        const reached =
            located === undefined
                ? {
                      package: PackageVersion.of(accountPackage),
                      url: PackageMount.url(universe.origin, accountPackage.id),
                      home: { kind: "universe" as const },
                  }
                : {
                      package: PackageVersion.of(installationPackage),
                      url: new URL(
                          `${SpaceMount.path(scope)}${PackageMount.path(installationPackage.id)}`,
                          located,
                      ).href,
                      home: { kind: "space" as const, origin: new URL(located).origin },
                  };

        // send as the visitor with their links, exchanging a person's token per package called
        const { visitor } = page;
        const primary = new ScopePrimary({ scope, ...reached }, async (sent, audience) => {
            // attach the visitor's links to calls into the serving space alone
            const isServing = spaceId.success && spaceId.data === this.#space.id;
            const headers = isServing
                ? InstallationOriginServer.#linked(sent.headers, page)
                : new Headers(sent.headers);

            // take a person's token for the request and for each call of a socket, as the universe vouches for each
            const token =
                visitor.kind === "person"
                    ? () =>
                          this.#gateway.exchange(this.#actor(page), visitor, {
                              audience,
                              ...(spaceId.success ? { scope: spaceId.data } : {}),
                          })
                    : undefined;
            if (token !== undefined) {
                headers.set("authorization", `Bearer ${await token()}`);
            }
            const forwarded = new Request(sent, { headers });

            // forward a socket, signing each of its calls anew, else send the request
            if (WebSocketUpgrade.of(forwarded) === undefined) {
                return machine.send(forwarded);
            }
            const bridge = present(machine.bridge, "the machine's socket bridge");

            return token === undefined
                ? bridge.forward(forwarded)
                : bridge.forward(forwarded, (frame) => CallFrame.authorize(frame, token));
        });

        return primary.forward(request, url);
    }

    /** Register the browser as the person's client or a key of it, or bind the page to it. */
    async #client(request: Request, url: URL, page: Page): Promise<Response> {
        // require a POST from the page's own origin
        if (request.method !== "POST") {
            return new Response(null, { status: 405, headers: { allow: "POST" } });
        }
        InstallationOriginServer.#requireSameOrigin(request, url);

        // act as the page's person, refusing a visitor
        const { visitor } = page;
        if (visitor.kind !== "person") {
            throw MachineError.of(
                "PERSON_DENIED",
                "client registration is forbidden: only a person can register a client",
            );
        }
        const accounts = this.#session(page, visitor).client(accountPackage);
        const userId = schema.identifier("user").parse(visitor.subject.id);

        // bind the origin's session to a client by a proof of its key, which has no body
        if (url.pathname === OriginPath.bind) {
            return await this.#bind(request, url, accounts, userId);
        }

        // register a client or its key
        const body = await RequestBody.json(request, "a client registration", REGISTRATION_BYTES);
        if (url.pathname === OriginPath.key) {
            const {
                client: parent,
                publicKey,
                proof,
            } = InstallationOriginServer.#registration(accountObject.KeyRegistration, body);
            await accounts.key.create({
                scope: userId,
                parent: { ...accountObject.client.typeReference, id: parent },
                publicKey,
                proof,
            });

            return Response.json({});
        }
        // refuse another path below the client's
        else if (url.pathname !== OriginPath.session) {
            throw MachineError.of(
                "CLIENT_PATH_NOT_FOUND",
                `client path '${url.pathname}' not found`,
            );
        }

        // register the browser as a client of the person
        const { id, name, platform } = InstallationOriginServer.#registration(
            accountObject.ClientRegistration,
            body,
        );
        const created = await accounts.client.create({
            id,
            scope: userId,
            name,
            kind: "browser",
            ...(platform === undefined ? {} : { platform }),
        });

        return Response.json({ client: created.id }, { status: 201 });
    }

    /** Bind the origin's session to its person's client by a proof of its key (RFC 9449). */
    async #bind(
        request: Request,
        url: URL,
        accounts: ObjectClient<ObjectsOf<typeof accountPackage>>,
        userId: Identifier<"user">,
    ): Promise<Response> {
        // read the proof the client's key signed for this request
        const proof = request.headers.get(PROOF_HEADER);
        if (proof === null) {
            throw MachineError.of(
                "PROOF_UNAUTHENTICATED",
                `authentication required: binding a client needs a '${PROOF_HEADER}' proof of its key`,
            );
        }
        const client = schema.identifier("client").parse(Proof.read(proof).subject);

        // prove the key for this request, answering a removed or unknown client as gone (RFC 9110 15.5.11)
        try {
            await accounts.client.prove({
                scope: userId,
                id: client,
                proof,
                request: { method: request.method, url: url.href },
            });
        } catch (error) {
            if (InstallationOriginServer.#isGone(error)) {
                return new Response(null, { status: GONE });
            }
            throw error;
        }

        // sign the origin's session again within the bound client, keeping its grant and expiry
        const cookie = new OriginCookie(SESSION_COOKIE, url);
        const session = present(
            await this.#read(
                OriginSession,
                present(cookie.read(request), "the origin's session cookie"),
            ),
            "the origin's session",
        );
        const bound = await this.#sign(OriginSession, { ...session, credential: client });
        const remaining = session.exp - Math.floor(this.#space.machine.clock.now() / 1000);

        return Response.json(
            { client },
            {
                headers: [["cache-control", "no-store"], ...cookie.write(bound, remaining)],
            },
        );
    }

    /** Report whether a proof failed for a client the person removed or never had. */
    static #isGone(error: unknown): boolean {
        const failure = Failure.of(error);
        const isHidden = failure.domain === HTTP_DOMAIN && failure.reason === "NOT_FOUND";

        return AccountError.is(error, "CREDENTIAL_BLOCKED") || isHidden;
    }

    /** Sign a cookie's claims with the space's derived session key, as a compact JWS (RFC 7515). */
    async #sign<Claims extends schema.Schema<JwtClaims>>(
        shape: Claims,
        claims: schema.Infer<Claims>,
    ): Promise<string> {
        const { crypto } = this.#space.machine.environment;

        return Jwt.sign(shape.parse(claims), { alg: "HS256" }, await this.#sessionKey(), crypto);
    }

    /** Read a cookie's claims, absent for a cookie the space did not sign. */
    async #read<Claims extends schema.Schema>(
        shape: Claims,
        cookie: string,
    ): Promise<schema.Infer<Claims> | undefined> {
        // verify the cookie, taking any refused token as none
        const { clock, crypto } = this.#space.machine.environment;
        const options = { algorithms: ["HS256"] as const, now: clock.now() };
        try {
            const verified = await Jwt.verify(cookie, await this.#sessionKey(), options, crypto);

            return shape.parse(verified.claims);
        } catch (error) {
            if (IdentityError.is(error) && error.code === "UNAUTHORIZED") {
                return undefined;
            }
            throw error;
        }
    }

    /** Key an anonymous visitor by the address their first proxy wrote, none without one. */
    async #visitorKey(request: Request): Promise<string | undefined> {
        // take the client the request's first hop names
        const address = Forwarded.first(request).for;
        if (address === undefined) {
            return undefined;
        }

        // key the visitor by the HMAC of the address's network under the space's visitor key, never the address
        const { crypto } = this.#space.machine.environment;
        const { database, id } = this.#space;
        const deriver = present(
            await this.#space.keystore.deriver(database, id),
            `the keys of ${id}`,
        );
        const key = await crypto.importKey(
            "raw",
            await deriver.derive(VISITOR_LABEL),
            { name: "HMAC", hash: "SHA-256" },
            false,
            ["sign"],
        );
        const network = new TextEncoder().encode(HostAddress.network(address));
        const signed = await crypto.sign("HMAC", key, network);

        return new Uint8Array(signed).slice(0, VISITOR_KEY_BYTES).toHex();
    }

    /** Derive the key the space signs its pages' sessions with. */
    async #sessionKey(): Promise<Uint8Array<ArrayBuffer>> {
        // derive through the space's keys
        const { database, id } = this.#space;
        const { keystore } = this.#space;
        const deriver = present(await keystore.deriver(database, id), `the keys of ${id}`);

        return deriver.derive(SESSION_LABEL);
    }

    /** Take a page's telemetry export as its installation's, under the build it serves. */
    async #pageTelemetry(request: Request, url: URL, page: Page): Promise<Response> {
        // require a POST from the page's own origin, of a person or an anonymous visitor alike
        if (request.method !== "POST") {
            return new Response(null, { status: 405, headers: { allow: "POST" } });
        }
        InstallationOriginServer.#requireSameOrigin(request, url);

        // record it as the installation, under the build the page serves
        const signal = OtlpSignal.at(url.pathname);
        if (signal === undefined) {
            throw MachineError.of("SIGNAL_NOT_FOUND", "OTLP signal at this path not found");
        }
        const body = await RequestBody.json(
            request,
            `an OTLP/JSON ${signal} export`,
            OTLP_EXPORT_BYTES,
        );
        await this.#gateway.record(
            { installation: page.installation.id, build: page.image },
            signal,
            body,
        );

        return Response.json({});
    }

    /** Serve a module URL's file. */
    async #module(
        request: Request,
        url: string,
        resolution: ModuleResolution,
        policy: string,
    ): Promise<Response> {
        // refuse a module the image lacks
        const located = resolution.locate(url);
        if (located === undefined) {
            throw MachineError.of("VIEW_NOT_FOUND", `module '${url}' of the views not found`);
        }
        const build = await this.#reader(located.build);
        const file = await build.file(located.path);
        const headers = { "cache-control": IMMUTABLE, "permissions-policy": policy };

        // serve a module rewritten, any other file as is
        const rewritten =
            file.mediaType === MODULE_TYPE
                ? { rewrite: (code: string) => resolution.rewrite(code, url) }
                : undefined;

        return this.#file(request, file, () => build.load(file.path), headers, rewritten);
    }

    /** Serve a page's development path from its checkout's development server, uncached. */
    async #developmentFile(
        request: Request,
        url: URL,
        installed: Installation,
        policy: string,
    ): Promise<Response> {
        // forward a socket as it opens, else serve the answer uncached
        const answered = await this.forwardDevelopment(request, url, installed);
        if (WebSocketUpgrade.of(request) !== undefined) {
            return answered;
        }
        const served = new Headers(answered.headers);
        served.set("cache-control", "no-store");
        served.set("permissions-policy", policy);

        return new Response(answered.body, { status: answered.status, headers: served });
    }

    /** Forward a request or socket to the development server of an installation's checkout. */
    async forwardDevelopment(
        request: Request,
        url: URL,
        installed: Installation,
    ): Promise<Response> {
        // refuse an installation running no checkout
        const { source } = installed;
        if (source.kind !== "checkout") {
            throw MachineError.of(
                "VIEW_NOT_FOUND",
                `development file '${url.pathname}' of '${installed.name}' not found: it runs no checkout`,
            );
        }

        // address the same path at the developing computer's mount, in its partition
        const { machine } = this.#space;
        const partition = source.machine;
        const computer = await machine.directory.answering(partition, machine.clock.now());
        const mount = `${PackageMount.path(machinePackage.id)}${DEVELOPMENT_PATH}/${installed.id}`;
        const target = new URL(`${mount}${url.pathname}${url.search}`, computer);

        // bridge a socket as this machine
        const upgrade = WebSocketUpgrade.of(request);
        if (upgrade !== undefined) {
            target.searchParams.set(PARTITION_PARAMETER, partition);
            const opened = WebSocketUpgrade.to(target.href, upgrade.protocols);
            const authorized = await machine.authorize(machinePackage.id, { partition })(
                opened.request,
            );

            return await present(machine.bridge, "the machine's socket bridge").forward(authorized);
        }

        // forward the request as this machine, without the browser's credentials
        const fetch = machine.fetch(machinePackage.id, { partition });
        const headers = new Headers({ [PARTITION_HEADER]: partition });
        const type = request.headers.get("content-type");
        if (type !== null) {
            headers.set("content-type", type);
        }

        return await fetch(copyRequest(request, { headers }, target.href));
    }

    /** Serve a file of the installation's build, else the document of the view its path names. */
    async #view(request: Request, url: URL, page: Page): Promise<Response> {
        // answer reads only, as static hosts answer their files and documents
        if (request.method !== "GET" && request.method !== "HEAD") {
            return new Response(null, { status: 405, headers: { allow: FILE_METHODS } });
        }
        const pathname = InstallationOriginServer.#decoded(url);
        const { reader, installation: found } = page;
        const policy = await this.#policy(page);

        // forward a development path to the checkout's development server, for a person alone
        if (pathname.startsWith(`${OriginPath.development}/`)) {
            if (page.visitor.kind !== "person") {
                throw MachineError.of(
                    "INSTALLATION_DENIED",
                    `development of '${found.name}' is forbidden: signed-in people only`,
                );
            }

            return await this.#developmentFile(request, url, found, policy);
        }

        // serve the release's package module, revalidated on each load
        if (pathname === `${OriginPath.chunk}/${PackageModule.path}`) {
            const file = await reader.file(PackageModule.path);

            return this.#file(request, file, () => reader.load(file.path), {
                "cache-control": "no-cache",
                "permissions-policy": policy,
            });
        }
        // serve a bundle's file
        else if (pathname.startsWith(`${OriginPath.chunk}/`)) {
            const path = pathname.slice(`${OriginPath.chunk}/`.length);
            const { file, load } = await this.#describe(await this.#chunkImage(page, path), path);

            return this.#file(request, file, load, {
                "cache-control": IMMUTABLE,
                "permissions-policy": policy,
            });
        }

        // serve a file of a dependency build the installation's import map reaches, unchanging under its digest
        const { base } = page.mount;
        const isReleased = page.installation.source.kind !== "checkout";
        const prefix = `${base}${OriginPath.build}/`;
        const map = await this.#maps.read(`${page.image} ${base}`, () =>
            this.#space.imports(page.image, "browser", prefix),
        );
        const resolution = await this.#resolutions.read(`${page.image} ${base}`, async () =>
            ModuleResolution.of(
                map,
                await reader.digest(),
                { builds: prefix, modules: `${base}${OriginPath.module}/` },
                (build) => this.#reader(build),
                async (build) => build,
                this.#space.machine.environment.crypto,
            ),
        );

        // serve a module of the image below its build and resolution
        if (pathname.startsWith(`${OriginPath.module}/`)) {
            return await this.#module(request, `${base}${pathname}`, resolution, policy);
        }
        const builds = await this.#loaded.read(
            `${page.image} ${base}`,
            async () => new Set([await reader.digest(), ...ImportMap.builds(map, prefix)]),
        );

        // serve a released page's asset from its bundles
        if (isReleased && pathname.startsWith(`${OriginPath.asset}/`)) {
            return await this.#asset(request, page, pathname, policy);
        }

        // serve a checkout's asset of a build its import map reaches, unchanging under its name
        const assets = await this.#assets.read(`${page.image} ${base}`, () =>
            AssetIndex.of(builds, (digest) => this.#reader(digest)),
        );
        const published = assets.find(pathname);
        if (published !== undefined) {
            const { reader: emitter, file: emitted } = published;

            return this.#file(request, emitted, () => emitter.load(emitted.path), {
                "cache-control": IMMUTABLE,
                "permissions-policy": policy,
            });
        }

        // read the view a route serves, which picks the static site and the page
        const routed = page.mount.kind === "view" ? page.mount.view : undefined;

        // redirect as the static site's host configuration has it, before serving any file
        const files = StaticHost.publicFiles(reader.manifest, await reader.files());
        const key = routed === undefined ? page.image : `${page.image} ${routed}`;
        const site = await this.#sites.read(key, () =>
            StaticHost.open(reader.manifest, files, routed, (file) => reader.load(file.path)),
        );
        const redirected = site?.redirect(pathname);
        if (redirected !== undefined) {
            // send a path below the mount's base, collapsing leading slashes
            const { location } = redirected;
            const isPath = location.startsWith("/") || location.startsWith("\\");

            return new Response(null, {
                status: redirected.status,
                headers: {
                    location: isPath
                        ? `${base}${InstallationOriginServer.#location(location)}`
                        : location,
                },
            });
        }

        // serve a public file of the build, a browser output's or its catalogs, under the installation's browser features
        const headers = { "cache-control": "no-cache", "permissions-policy": policy };
        const file = files.get(pathname.slice(1));
        if (file !== undefined) {
            // serve a chunk or asset unchanging, as its name has its content's hash
            const hashed = Object.values(reader.manifest.outputs).flatMap((output) => [
                `${ViewDescription.chunks(output)}/`,
                `${ViewDescription.assets(output)}/`,
            ]);
            const isHashed = hashed.some((directory) => file.path.startsWith(directory));
            const cached = isHashed
                ? { "cache-control": IMMUTABLE, "permissions-policy": policy }
                : headers;

            return this.#file(request, file, () => reader.load(file.path), cached);
        }

        // read the static site's headers for the path
        const siteHeaders = {
            "cache-control": headers["cache-control"],
            ...site?.headersOf(pathname),
            "permissions-policy": policy,
        };

        // serve a release dependency's catalog from its runtime build the views import
        const catalog = Catalog.at(pathname.slice(1));
        if (catalog?.dependency !== undefined) {
            const dependency = await this.#build(builds, catalog.dependency);
            const path = Catalog.path(
                { package: catalog.dependency, locale: catalog.locale },
                catalog.dependency,
            );
            const served = (await dependency.files()).find((each) => each.path === path);
            if (served !== undefined) {
                return this.#file(request, served, () => dependency.load(served.path), {
                    "cache-control": "no-cache",
                });
            }
        }

        // refuse a catalog the builds lack, as a package without one has none
        if (catalog !== undefined) {
            throw MachineError.of(
                "VIEW_NOT_FOUND",
                `catalog of the views at '${pathname}' not found`,
            );
        }

        // answer a development build's scenario page at its reserved path, as a view serving people
        const opened = { request, url, page, policy, builds };
        if (pathname === OriginPath.scenario) {
            const scenario = reader.manifest.outputs["browser"]?.scenario;
            if (scenario === undefined) {
                throw MachineError.of(
                    "VIEW_NOT_FOUND",
                    `scenario page of '${found.name}' not found: it runs no development build`,
                );
            }

            return this.#document(opened, {
                name: SCENARIO_VIEW,
                audience: "person",
                screens: [],
                path: "/",
                module: null,
                ...scenario,
            });
        }

        // find the routed view, else the view the path names, else the main view at a path it shows
        const [, segment = ""] = pathname.split("/");
        const views = ViewDescription.list(reader.manifest);
        const isNamed = routed !== undefined || Object.hasOwn(views, segment);
        const main = ViewDescription.main(views);
        const shown = main === undefined ? undefined : views[main];
        const isMain = shown !== undefined && ViewDescription.shows(shown, pathname);
        const name = routed ?? (isNamed ? segment : isMain ? main : undefined);
        const view = name === undefined ? undefined : views[name];
        const missing = site?.missing;
        const isMounted = view?.render.mode === "client";

        // answer a checkout's site path live, one its site has or no mounted view serves, as its build's pages go stale
        const resolved = site?.resolve(pathname);
        const live =
            found.source.kind === "checkout"
                ? ViewDescription.site(reader.manifest.outputs, routed)
                : undefined;
        if (live !== undefined && (resolved !== undefined || !isMounted)) {
            return await this.#site(request, url, page, live.name, siteHeaders);
        }

        // serve the static site's page or asset, or send to its canonical path
        if (resolved?.kind === "file") {
            const { file: asset } = resolved;
            const load = () => reader.load(asset.path);

            return asset.path.endsWith(".html")
                ? this.#file(request, asset, load, siteHeaders, {
                      rewrite: (html) =>
                          isReleased ? this.#bundled(html, page) : resolution.document(html, base),
                      version: page.image,
                  })
                : this.#file(request, asset, load, siteHeaders);
        } else if (resolved?.kind === "redirect") {
            const location = InstallationOriginServer.#location(
                `${base}${resolved.path}${url.search}`,
            );

            return new Response(null, { status: 307, headers: { location } });
        }

        // serve the package's public file at its path, as a static site serves its own above
        const publicFile =
            site === undefined
                ? Object.values(reader.manifest.outputs)
                      .filter((output) => output.runtime === "browser")
                      .map((output) => files.get(`${ViewDescription.public(output)}${pathname}`))
                      .find((each) => each !== undefined)
                : undefined;
        if (publicFile !== undefined) {
            return this.#file(request, publicFile, () => reader.load(publicFile.path), headers);
        }

        // answer a site's not-found page for a path no mounted view serves
        if (!isMounted && missing !== undefined) {
            const load = () => reader.load(missing.path);

            return this.#file(request, missing, load, siteHeaders, {
                rewrite: (html) =>
                    isReleased ? this.#bundled(html, page) : resolution.document(html, base),
                version: page.image,
                status: 404,
            });
        }
        // refuse a path no mounted view serves
        else if (name === undefined || view === undefined || !isMounted) {
            throw MachineError.of(
                "VIEW_NOT_FOUND",
                `view at '${pathname}' of '${found.name}' not found: it mounts '${Object.keys(views).join(", ")}'`,
            );
        }

        // show the path below the view's name, the whole path for a main view without it
        const below = isNamed ? pathname.slice(`/${segment}`.length) : pathname;

        return this.#document(opened, {
            name,
            ...view,
            module: view.render.mode === "client" ? view.render.module : null,
            path: below === "" ? "/" : below,
        });
    }

    /** Answer a view's or a scenario page's document, signing a visitor in first. */
    async #document(
        opened: {
            readonly request: Request;
            readonly url: URL;
            readonly page: Page;
            readonly policy: string;
            readonly builds: ReadonlySet<Digest>;
        },
        shown: {
            readonly name: string;
            readonly audience: ViewDescription["audience"];
            readonly entrypoint: string;
            readonly module: string | null;
            readonly stylesheets: readonly string[];
            readonly screens: readonly ViewScreen[];
            readonly path: string;
        },
    ): Promise<Response> {
        // read the page and what it shows
        const { request, url, page, policy, builds } = opened;
        const { reader, installation: found } = page;
        const { base } = page.mount;
        const { name } = shown;
        const view = shown;

        // send a person's own page load of an app to its address in the space's Home, which frames it
        const navigation = ViewState.navigation(request);
        const isApp = found.name !== accountObject.HOME_INSTALLATION && name !== SCENARIO_VIEW;
        if (
            view.audience === "person" &&
            navigation === "document" &&
            isApp &&
            page.mount.kind === "origin"
        ) {
            return this.#redirect(url, page, view);
        }

        // refuse a signed-out frame
        const isSignedOut = view.audience === "person" && page.visitor.kind === "anonymous";
        if (isSignedOut && navigation === "frame") {
            throw MachineError.of(
                "FRAME_UNAUTHENTICATED",
                "authentication required: a framed view opens through its host's launch",
            );
        }
        // sign a visitor in
        else if (isSignedOut && navigation === "document") {
            return await this.#signIn(url.origin, `${url.pathname}${url.search}`, page, {
                requested: [],
            });
        }
        const objects = await this.#objects(view.screens, view.path);

        // mount it in its context, for the person in their home or for an anonymous visitor
        const { visitor } = page;
        const snapshot = this.#space.database.snapshot();
        const space = await accountObject.Space.read(snapshot, this.#space.id);
        const owner = await accountObject.Account.of(snapshot, space.scope);
        const context: ViewContext = {
            installation: found.id,
            space: this.#space.id,
            account: space.scope,
            address: SpaceAddress.of({ space: space.name, handle: owner.handle }),
            view: name,
            objects,
            build: page.image,
            base,
            universe: this.#space.universe.origin,
            catalogs: await this.#catalogs.read(`${page.image} ${base}`, () =>
                this.#catalogPaths(reader, builds),
            ),
            ...(visitor.kind === "person"
                ? {
                      user: visitor.subject,
                      home: accountObject.Account.home(
                          accountObject.Account.personal(
                              schema.identifier("user").parse(visitor.subject.id),
                          ),
                      ),
                  }
                : { user: ANONYMOUS }),
        };
        // link the live module or the bundle
        const chunks = `${base}${OriginPath.chunk}/`;
        const bundled =
            found.source.kind === "checkout"
                ? undefined
                : await this.#head(page.image, shown.entrypoint);
        const head =
            bundled === undefined
                ? InstallationOriginServer.#live(base, name)
                : {
                      script: `${chunks}${bundled.script}`,
                      stylesheets: bundled.stylesheets.map((path) => `${chunks}${path}`),
                      preloads: bundled.preloads.map((path) => `${chunks}${path}`),
                  };

        // answer a mounting page as JSON
        if (request.headers.get("accept") === "application/json") {
            if (bundled === undefined || shown.module === null) {
                throw MachineError.of(
                    "VIEW_NOT_FOUND",
                    `page of view '${name}' of '${found.name}' not found: only a built view has one`,
                );
            }

            // read the mount module's chunk, which the mounting page loads from its own origin
            //  to share its runtime, and the stylesheets at the view's origin
            const mounted = await this.#head(page.image, shown.module);

            return Response.json(
                {
                    context,
                    module: mounted.script,
                    stylesheets: head.stylesheets.map((path) => new URL(path, url).href),
                },
                { headers: { "cache-control": "no-store" } },
            );
        }

        // render the scenario page on the device
        let rendered: Response;
        if (name === SCENARIO_VIEW) {
            rendered = ViewContext.document(context, head);
        }
        // render the view on the server as its visitor
        else {
            rendered = await this.#gateway.render(found.id, {
                mode: "client",
                view: name,
                url: url.href,
                head,
                context,
                visitor:
                    visitor.kind === "person"
                        ? {
                              subject: visitor.subject,
                              grants: visitor.grants,
                              credential: visitor.credential,
                          }
                        : { subject: ANONYMOUS, grants: [] },
            });
        }
        const document = new Response(rendered.body, rendered);
        document.headers.set("cache-control", "no-store");
        document.headers.set("permissions-policy", policy);
        document.headers.set("supports-loading-mode", "credentialed-prerender");

        // let the page's own origin frame it, and another installation of its space that it names as its host
        const host = URL.parse(url.searchParams.get(HOST_PARAMETER) ?? "");
        const ancestors =
            host !== null && InstallationOrigin.isSameSpace(url, host)
                ? `'self' ${host.origin}`
                : "'self'";
        document.headers.set("content-security-policy", `frame-ancestors ${ancestors}`);

        return request.method === "HEAD" ? new Response(null, document) : document;
    }

    /** Send a page load of an app's view to its address at the origin of the space's Home. */
    async #redirect(
        url: URL,
        page: Page,
        view: { readonly name: string; readonly path: string },
    ): Promise<Response> {
        // find the origin of the space's Home on this machine
        const space = SpaceAddress.origin(await this.#address());
        const home = this.#space.universe.installation(
            { ...space, name: accountObject.HOME_INSTALLATION },
            this.#space.machine.origin,
        );

        // write the view's path there, a main view's without its name and without the launch's host
        const views = ViewDescription.list(page.reader.manifest);
        const path = ViewAddress.path({
            installation: page.installation.name,
            path: view.path,
            ...(ViewDescription.main(views) === view.name ? {} : { view: view.name }),
        });
        const query = new URLSearchParams(url.search);
        query.delete(HOST_PARAMETER);
        const search = query.size === 0 ? "" : `?${query.toString()}`;

        return new Response(null, {
            status: 303,
            headers: { location: `${home}${path}${search}`, "cache-control": "no-store" },
        });
    }

    /** Answer a checkout's static view at a path live: its page, or where the path moved. */
    async #site(
        request: Request,
        url: URL,
        page: Page,
        name: string,
        headers: Readonly<Record<string, string>>,
    ): Promise<Response> {
        // render the path with the view's live module, as its build prerenders it
        const { base } = page.mount;
        const rendered = await this.#gateway.render(page.installation.id, {
            mode: "static",
            view: name,
            url: url.href,
            head: InstallationOriginServer.#live(base, name),
        });

        // send a moved path below the mount's base, under the site's headers
        const answered = new Response(rendered.body, rendered);
        const location = answered.headers.get("location");
        if (location !== null) {
            answered.headers.set(
                "location",
                InstallationOriginServer.#location(`${base}${location}`),
            );
        }
        for (const [header, value] of Object.entries(headers)) {
            answered.headers.set(header, value);
        }

        return request.method === "HEAD" ? new Response(null, answered) : answered;
    }

    /** Link a checkout's view to its live module, which loads its own stylesheets. */
    static #live(base: string, name: string): PageHead {
        return {
            script: `${base}${OriginPath.development}/@id/${ViewEntry.entrypoint(name)}`,
            stylesheets: [],
            preloads: [],
        };
    }

    /** Serve an asset a released page's bundles publish by name, unchanging under its name. */
    async #asset(
        request: Request,
        page: Page,
        pathname: string,
        policy: string,
    ): Promise<Response> {
        // read the asset by its name from the bundles
        const name = pathname.slice(`${OriginPath.asset}/`.length);
        const { file, load } = await this.#describe(page.image, BuildBundle.published(name));
        const headers = { "cache-control": IMMUTABLE, "permissions-policy": policy };

        return this.#file(request, file, load, headers);
    }

    /** Link a released page's module scripts to their bundle chunks and preloads. */
    async #bundled(html: string, page: Page): Promise<string> {
        // walk the page's module scripts
        const { base } = page.mount;
        const chunks = `${base}${OriginPath.chunk}/`;
        const parts: string[] = [];
        let last = 0;
        for (const match of html.matchAll(MODULE_SCRIPT)) {
            // read the script's path below the mount
            const [whole, attributes = ""] = match;
            const source = SOURCE_ATTRIBUTE.exec(attributes)?.[1];
            const isRootPath = source?.startsWith(`${base}/`) === true && !source.startsWith("//");

            // link a root path's chunk after its preloads, leaving another script as it is
            // TODO #Incomplete: link an inline module script's imports to their chunks
            let script = whole;
            if (source !== undefined && isRootPath) {
                const head = await this.#head(page.image, source.slice(base.length + 1));
                const preloads = head.preloads.map(
                    (path) => `<link rel="modulepreload" href="${chunks}${path}">`,
                );
                script = [...preloads, whole.replace(source, `${chunks}${head.script}`)].join("");
            }
            parts.push(html.slice(last, match.index), script);
            last = match.index + whole.length;
        }
        parts.push(html.slice(last));

        return parts.join("");
    }

    /** Find the image holding a page's chunk: its own, else a trusted installation's it mounts. */
    async #chunkImage(page: Page, path: string): Promise<Digest> {
        // take the page's own image, which holds nearly all its chunks
        const { machine, database } = this.#space;
        const isHeld = (image: Digest) =>
            this.#held.read(`${image} ${path}`, async () =>
                (await machine.bundle(image, "browser")).stack().some((bundle) => bundle.has(path)),
            );
        if (page.installation.trust !== "trusted" || (await isHeld(page.image))) {
            return page.image;
        }

        // else take a trusted installation's image, as a trusted page mounts its views
        const installed = await Installation.read(database.snapshot(), this.#space.id);
        for (const each of installed) {
            if (each.trust === "trusted" && each.current !== null) {
                const { image } = await this.#image(each);
                if (await isHeld(image)) {
                    return image;
                }
            }
        }

        return page.image;
    }

    /** Describe a bundle file a page loads, once. */
    #describe(image: Digest, path: string): Promise<BundleFile> {
        return this.#files.read(`${image} ${path}`, async () => {
            // find the file in the app's bundle or one below it
            const bundles = (await this.#space.machine.bundle(image, "browser")).stack();
            const bundle = bundles.find((each) => each.has(path));
            if (bundle === undefined) {
                throw MachineError.of("VIEW_NOT_FOUND", `file '${path}' of the pages not found`);
            }

            // describe the file
            const load = async () => present(bundle.file(path), `file '${path}'`);
            const { crypto } = this.#space.machine.environment;
            const file = await PackageFile.describe(path, MediaType.of(path), await load(), crypto);

            return { file, load };
        });
    }

    /** Read a page's head from its bundle, once. */
    #head(image: Digest, path: string): Promise<BundleHead> {
        return this.#heads.read(`${image} ${path}`, async () => {
            // read the page's export over the bundles below it
            const { machine } = this.#space;
            const bundle = await machine.bundle(image, "browser");
            const root = await this.#space.builds.get((await machine.builds.image(image)).root);
            const key = BuildBundle.path(BuildManifest.package(root).name, path);
            const head = bundle.head(key);

            return {
                script: `${head.script}.js`,
                preloads: head.preloads.map((digest) => `${digest}.js`),
                stylesheets: head.stylesheets,
            };
        });
    }

    /** List the catalogs a page loads: its build's, and each reached build's own. */
    async #catalogPaths(reader: BuildReader, builds: ReadonlySet<Digest>): Promise<string[]> {
        const owner = BuildManifest.package(reader.manifest).id;
        const listed = await Promise.all(
            [...builds].map(async (digest) => {
                // read a Destack build's catalog files, an npm unit's build having none
                const reached = await this.#reader(digest);
                if (!BuildManifest.isPackage(reached.manifest)) {
                    return [];
                }
                const packageId = reached.manifest.package.id;
                const files = (await reached.files()).filter((file) => Catalog.isPath(file.path));

                // serve the view's build's at their paths, and another build's own below its package
                return files.flatMap((file) => {
                    const at = Catalog.at(file.path);
                    if (packageId === owner) {
                        return [file.path];
                    } else if (at !== undefined && at.dependency === undefined) {
                        return [Catalog.path({ package: packageId, locale: at.locale }, owner)];
                    } else {
                        return [];
                    }
                });
            }),
        );

        return [...new Set(listed.flat())].toSorted();
    }

    /** Find a package's runtime build among the builds a page's views import, refusing others. */
    async #build(builds: ReadonlySet<Digest>, packageId: PackageId): Promise<BuildReader> {
        for (const digest of builds) {
            const reader = await this.#reader(digest);
            if (
                BuildManifest.isPackage(reader.manifest) &&
                reader.manifest.package.id === packageId
            ) {
                return reader;
            }
        }

        throw MachineError.of("VIEW_NOT_FOUND", `build of '${packageId}' in the views not found`);
    }

    /** Write the Permissions Policy of an installation's pages from its views and capabilities. */
    async #policy(page: Page): Promise<string> {
        const views = Object.values(ViewDescription.list(page.reader.manifest));
        const description = await PackageDescription.of(page.reader);

        return Sandbox.policy(
            Sandbox.merge(
                ...views.map((view) => view.sandbox),
                Installation.sandbox(page.installation, description),
            ),
        );
    }

    /** Open a session of a page's person, acting through the installation under their grant. */
    #session(page: Page, person: PagePerson): Session {
        // exchange the person's token for each package called, bound to the space called
        const actor = this.#actor(page);
        const credential: Credential = {
            authorize: async (request, audience, { partition }) => {
                const scope =
                    partition === undefined
                        ? {}
                        : { scope: schema.identifier("space").parse(partition) };
                const token = await this.#gateway.exchange(actor, person, { audience, ...scope });

                return bearer(request, token);
            },
        };

        // send through this machine
        const { machine, universe } = this.#space;

        return new Session(credential, {
            universe: universe.origin,
            send: (request) => machine.send(request),
            bookmark: new Bookmark(),
            environment: machine.environment,
        });
    }

    /** The installation a page acts as for its person. */
    #actor(page: Page): Subject {
        return principal.installation.reference(this.#space.id, page.installation.id);
    }

    /** Authenticate a page's call to a package in the space, an anonymous visitor by address. */
    async #authentication(
        page: Page,
        audience: PackageId,
        request: Request,
    ): Promise<Authentication | undefined> {
        // act as a person through the installation, as the universe vouches
        const { visitor } = page;
        if (visitor.kind === "person") {
            return await this.#gateway.act(this.#actor(page), visitor, {
                audience,
                scope: this.#space.id,
            });
        }

        // tell an anonymous visitor apart by their address, so limits count each one
        const key = await this.#visitorKey(request);
        const now = this.#space.machine.environment.clock.now();

        return key === undefined
            ? undefined
            : Authentication.visitor(key, audience, now, SESSION_SECONDS * 1000);
    }

    /** Read the origin's session as a bearer from its header, else a socket's subprotocol. */
    static #bearer(headers: Headers): string | undefined {
        return Bearer.token(headers.get("authorization")) ?? BearerProtocol.read(headers);
    }

    /** Copy a page's call's headers with the secrets of the links its visitor opened it by. */
    static #linked(given: Headers, page: Page): Headers {
        const headers = new Headers(given);
        if (page.linkSecrets.length > 0) {
            headers.set(LINK_SECRET_HEADER, page.linkSecrets.join(","));
        }

        return headers;
    }

    /** Store a link's secret in the origin's cookie, dropping it from the address. */
    async #link(
        request: Request,
        url: URL,
        secret: string,
        mount: ViewMount | undefined,
    ): Promise<Response> {
        // require the installation's own origin, as a route's hostname serves other installations too
        if (mount !== undefined) {
            throw MachineError.of(
                "INSTALLATION_ORIGIN_DENIED",
                "link is forbidden: a route serves anonymous visitors, so open links at the installation's origin",
            );
        }

        // refuse a malformed secret, then store it with the newest others once
        await LinkSecret.digest(secret, this.#space.machine.environment.crypto);
        const others = InstallationOriginServer.#linkSecrets(request, url).filter(
            (each) => each !== secret,
        );
        const secrets = [...others, secret].slice(-MAX_LINKS);

        // send the visitor on without it, out of the address and its referrers
        url.searchParams.delete(LINK_PARAMETER);

        return new Response(null, {
            status: 303,
            headers: [
                ["location", InstallationOriginServer.#location(`${url.pathname}${url.search}`)],
                ["cache-control", "no-store"],
                ...new OriginCookie(LINK_COOKIE, url).write(secrets.join(".")),
            ],
        });
    }

    /** Read the secrets of the links a visitor opened the origin's views by. */
    static #linkSecrets(request: Request, url: URL): string[] {
        const cookie = new OriginCookie(LINK_COOKIE, url).read(request);

        return cookie === undefined ? [] : cookie.split(".");
    }

    /** Write a redirect's location on the same origin, collapsing leading slashes. */
    static #location(path: string): string {
        return `/${path.replace(/^[/\\]+/u, "")}`;
    }

    /** Copy a request below a route's base as at the origin's root, as it is without a route. */
    static #below(given: Request, mount: ViewMount | undefined): Request {
        // take the request as it is at the installation's own origin
        if (mount === undefined || mount.base === "") {
            return given;
        }

        // require the base as the path's first segments, as the machine matched them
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

    /** Read an address's path decoded, refusing an encoded slash and a malformed escape. */
    static #decoded(url: URL): string {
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
                {
                    cause: error,
                },
            );
        }
    }

    /** Answer a file under its ETag. */
    async #file(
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
        // answer an unchanged file as such, its tag following from what it is rewritten for and its coding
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

        // answer its headers alone for HEAD
        if (request.method === "HEAD") {
            return new Response(null, { status, headers: described });
        }

        // read the body, a rewritten file's as its text
        const body =
            rewritten === undefined
                ? await load()
                : new TextEncoder().encode(
                      await rewritten.rewrite(new TextDecoder().decode(await load())),
                  );

        // answer it gzip-compressed, sent as compressed by workerd too, else its bytes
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
        // answer its bytes
        else {
            return new Response(body, {
                status,
                headers: { ...described, "content-length": String(body.byteLength) },
            });
        }
    }

    /** Read a page's registration body, refusing one its schema rejects as a bad request. */
    static #registration<Shape extends schema.Schema>(
        shape: Shape,
        body: unknown,
    ): schema.Infer<Shape> {
        const parsed = shape.safeParse(body);
        if (!parsed.success) {
            throw MachineError.of(
                "REGISTRATION_INVALID",
                "registration is invalid: does not match its schema",
                {
                    cause: parsed.error,
                },
            );
        }

        return parsed.data;
    }

    /** Refuse a page's cookie call from any origin but its own, by Origin or Fetch Metadata. */
    static #requireSameOrigin(request: Request, url: URL): void {
        // pass a bearer, which a browser never sends on its own
        if (InstallationOriginServer.#bearer(request.headers) !== undefined) {
            return;
        }

        // compare the sending origin
        const origin = request.headers.get("origin");
        const isSame =
            origin === null
                ? request.headers.get("sec-fetch-site") === "same-origin"
                : origin === url.origin;
        if (!isSame) {
            throw MachineError.of(
                "ORIGIN_DENIED",
                "page origin is forbidden: can only be called from the page itself",
            );
        }
    }

    /** Read the objects a path below a view opens on the first screen that reads it. */
    async #objects(
        screens: readonly ViewScreen[],
        path: string,
    ): Promise<Record<string, ObjectReference>> {
        // find each object in the space, refusing a path no screen reads
        const found = await ViewScreen.objects(screens, path, (type, text) =>
            this.#space.find(type, text),
        );
        if (found === null) {
            throw MachineError.of("SCREEN_NOT_FOUND", `screen of '${path}' not found`);
        }

        return found;
    }
}

/** A page's request at its origin: the installation's build, its visitor and their links. */
interface Page {
    /** The installation the origin serves. */
    readonly installation: Installation;
    /** The digest of the image of the build serving the page. */
    readonly image: Digest;
    /** The build. */
    readonly reader: BuildReader;
    /** Who the page serves: the person whose client launched it, or an anonymous visitor. */
    readonly visitor: PageVisitor;
    /** The secrets of the links the visitor opened the page by. */
    readonly linkSecrets: readonly string[];
    /** Where the page's pages sit, and the view and object a route fixes. */
    readonly mount: ViewMount;
}

/** Where a request reaches an installation: at its own origin, or below a route's mount. */
export type ServedAt =
    | { readonly kind: "origin"; readonly origin: InstallationOrigin }
    | { readonly kind: "mount"; readonly mount: ViewMount };

/** Where an origin's pages sit: all its views, or the one view a route serves, below a base. */
export type ViewMount =
    | {
          /** The mount serves every view of the origin. */
          readonly kind: "origin";
          /** The path the pages serve below, empty at the installation's own origin. */
          readonly base: string;
      }
    | {
          /** The mount serves one view. */
          readonly kind: "view";
          /** The path the view serves below. */
          readonly base: string;
          /** The view. */
          readonly view: string;
      };

/** A person a page serves, within the session or client that launched it. */
type PagePerson = ExchangeSubject & {
    /** The kind of visitor. */
    readonly kind: "person";
    /** The person's session or client that launched the page. */
    readonly credential: PersonCredential;
};

/** Who a page serves: a person, or an anonymous visitor reading what anyone may. */
type PageVisitor = PagePerson | { readonly kind: "anonymous" };

/** The anonymous visitor, whom a route and an origin without a session serve. */
const ANONYMOUS_VISITOR: PageVisitor = { kind: "anonymous" };

/** The base a launch's path is read against, a reserved name per RFC 2606 that nothing answers. */
const LAUNCH_BASE = "https://launch.invalid";

/** The mount of an installation's own origin, its pages at the root. */
const ROOT: ViewMount = { kind: "origin", base: "" };

/** A sign-in an origin started at the issuer, as its cookie remembers it until it returns. */
const SignInAttempt = schema.object({
    /** The value the issuer returns, binding the return to this browser (RFC 6749 10.12). */
    state: schema.string().min(1),
    /** The PKCE verifier the authorization's challenge commits to. */
    verifier: schema.string().min(43).max(128),
    /** The path and query the person asked for. */
    path: schema.string().startsWith("/"),
    /** The permissions the page's calls request beyond what its view asks. */
    requested: schema.array(PermissionReference),
    /** When the attempt lapses, in seconds since the epoch (RFC 7519 exp). */
    exp: schema.number().int(),
});

/** A person's session at an installation's origin: their grant and their credential. */
const OriginSession = schema.object({
    /** The person (RFC 7519 sub). */
    sub: schema.identifier("user"),
    /** The person's session or client that launched the page, which its tokens live within. */
    credential: PersonCredential,
    /** The person's grant to the installation. */
    grant: schema.identifier("grant"),
    /** The installation whose origin sets the session. */
    installation: schema.identifier("installation"),
    /** The installation's applied revision at launch, whose package asked for the grant. */
    revision: schema.identifier("installation-revision").nullable(),
    /** When the session expires, in seconds since the epoch (RFC 7519 exp). */
    exp: schema.number().int(),
});
/** A person's session at an installation's origin. */
type OriginSession = schema.Infer<typeof OriginSession>;
