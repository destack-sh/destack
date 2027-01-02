import { Failure } from "@destack/error";
import { Catalog, Locale, type LocaleTag, SOURCE_LOCALE } from "@destack/locale";
import * as accountObject from "@destack/account/object";
import { OriginPath, PackageId, Sandbox, SessionToken } from "@destack/package";
import { FileResponse, type PackageFile, VERSION_PARAMETER } from "@destack/package/file";
import { Digest, schema, type Identifier, present, Uuid } from "@destack/schema";
import { InstallationOrigin, SpaceAddress, SpaceOrigin } from "@destack/account/address";
import { bearer, type Credential, Issuer, Session, UserIdentity } from "@destack/account/client";
import { ConsentDenial, type ConsentRequest, OAuthError } from "@destack/account/authentication";
import { type ExchangeSubject, PersonCredential, Pkce, TokenCache } from "@destack/access/token";
import {
    InstallationMount,
    InstallationName,
    PackageDescription,
    PackageMount,
    SpaceMount,
    RequestBody,
    ObjectStorePath,
    ScopePath,
} from "@destack/object";
import {
    InstallationRevision,
    InstallationView,
    Installation,
    installation,
} from "@destack/installation/object";
import type { Gateway } from "./gateway.ts";
import { InstallationTarget } from "../installation/target.ts";
import type { Space } from "../space/space.ts";
import { OriginAccess } from "./access.ts";
import { PermissionRequest } from "../installation/request.ts";
import { TelemetryScope } from "@destack/telemetry";
import { OTLP_EXPORT_BYTES, OtlpSignal } from "@destack/telemetry/otlp";
import {
    accessGrant,
    ANONYMOUS,
    Authentication,
    Contact,
    Grant,
    GrantPermission,
    PermissionReference,
    principal,
    StepUp,
    LinkSecret,
} from "@destack/access";
import { IdentityError, Proof, PROOF_HEADER } from "@destack/identity";
import { BearerProtocol, copyRequest, Deadline, WebSocketUpgrade } from "@destack/environment";
import installationPackage from "@destack/installation/package";
import { Scope, Subject } from "@destack/sync";
import accountPackage from "@destack/account/package";
import {
    BuildManifest,
    type BuildReader,
    ImportMap,
    MODULE_TYPE,
    ModuleResolution,
    ViewDescription,
    ViewRoute,
    ViewPath,
} from "@destack/package/manifest";
import { BuildBundle } from "@destack/build/bundle";
import { Bookmark, type ObjectClient, type ObjectsOf } from "@destack/object/client";
import {
    CatalogSet,
    type OfflinePage,
    type OfflinePageSet,
    BUILD_PARAMETER,
    CONFIRMATION_PARAMETER,
    EmbeddedMount,
    HOST_PARAMETER,
    LINK_PARAMETER,
    RELOAD_EVENT,
    type ReloadVersions,
    TOKEN_PARAMETER,
    ViewAddress,
    PageHead,
    SCENARIO_VIEW,
    ViewContext,
    ViewState,
} from "@destack/view/declare";
import { FailurePage } from "@destack/view/static/failure";
import { PARTITION_HEADER, PARTITION_PARAMETER } from "@destack/object/workload";
import { ScopePrimary } from "./primary.ts";
import { MachineError } from "../error/index.ts";
import { Memo } from "./memo.ts";
import machinePackage from "../package.ts";
import { OriginCookie } from "./cookie.ts";
import { StaticHost, AssetIndex } from "@destack/view/static/host";

/** The cookie with the origin's session (backend for frontend). */
export const SESSION_COOKIE = "destack-session";

/** How long a browser caches a preflight: two hours, the most Chromium keeps. */
const PREFLIGHT_SECONDS = 2 * 60 * 60;

/** The headers of a page's event stream. */
const EVENT_HEADERS = { "content-type": "text/event-stream", "cache-control": "no-store" };

/** The comment a reload stream sends to keep its idle connection open. */
const KEEPALIVE_FRAME = ":\n\n";

/** How often a reload stream sends its comment: half the machine's idle timeout of 31 s. */
const KEEPALIVE_MILLISECONDS = 15_000;

/** The caching of a file with its content in its name. */
const IMMUTABLE = FileResponse.cacheControl("immutable", "public");

/** The caching of a file whose name is the same across releases. */
const REVALIDATE = FileResponse.cacheControl("revalidate");

/** The browser data a revoked session clears before the page opens (W3C Clear-Site-Data). */
const CLEAR_STORAGE = '"storage"';

/** The browser data cleared beside the page, as Chromium reads every stored file of every site. */
const CLEAR_CACHE = '"cache"';

/** Clear the cache, and remove the service workers with their pushes, which WebKit leaves. */
const CLEAR_SCRIPT = `fetch("${OriginPath.end}", { method: "POST", keepalive: true }).catch(reportError);
const clear = async () => {
    const registrations = (await navigator.serviceWorker?.getRegistrations()) ?? [];
    await Promise.all(registrations.map((each) => each.unregister()));
};
clear()
    .catch(reportError)
    .finally(() => location.replace(document.querySelector("a").href));`;

/** The seconds after which a browser goes on from a script that is stuck. */
const CLEAR_SECONDS = 5;

/** The cookie prefix remembering each sign-in an origin started at the issuer, by its state. */
const SIGN_IN_COOKIE = "destack-sign-in";

/** How long a sign-in waits for the person: ten minutes, the issuer's request lifetime. */
const SIGN_IN_SECONDS = 10 * 60;

/** The scopes an origin signs a person in with: who they are and their profile. */
const ORIGIN_SCOPES = ["openid", "profile"];

import { LINK_COOKIE, OriginSigner } from "./signer.ts";
import { OriginFile } from "./file.ts";
import { OriginView } from "./view.ts";
export { LINK_COOKIE };

/** The largest client registration a page sends, in bytes. */
const REGISTRATION_BYTES = 16 * 1024;

/** The status a bind of a client the person removed answers, RFC 9110 15.5.11. */
const GONE = 410;

/** The most bytes of a token exchange's form: 16 KiB. */
const TOKEN_FORM_BYTES = 16 * 1024;

/** The grant type of a token exchange (RFC 8693 2.1). */
const TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange";

/** How long an origin's session lasts from its launch: two weeks. */
const SESSION_SECONDS = 14 * 24 * 60 * 60;

/** The lifetime of Home's authorization code in seconds: one redirect on a slow network. */
const CODE_SECONDS = 60;

/** The most link secrets a visitor's cookie has: 32 secrets of 65 bytes fit its 4 KiB. */
const MAX_LINKS = 32;

/** The methods a page's files and documents answer. */
const FILE_METHODS = "GET, HEAD";

/** Default path below the machine package serving development checkouts. */
const DEFAULT_DEVELOPMENT_PATH = "/development";

/** Serves an installation origin: assets, view rendering, sessions and dev forwarding. */
export class Origin {
    /** The space whose installations' origins it serves. */
    readonly #space: Space;
    /** The gateway routing a page's calls into the space, exchanging its person's tokens. */
    readonly #gateway: Pick<
        Gateway,
        "serve" | "record" | "exchange" | "act" | "render" | "refuse" | "primary" | "isFollowing"
    >;
    /** Who may open the space's installations, by the rows the space has. */
    readonly #access: OriginAccess;
    /** Origin cookie signing, visitor keying, bearer extraction and same-origin checks. */
    readonly #sessions: OriginSigner;
    /** Origin bundle asset description, heads, ETag/gzip responses and path helpers. */
    readonly #views: OriginView;
    /** The static site of each build served so far, none for a build without, by build and view. */
    readonly #sites = new Memo<StaticHost | undefined>();
    /** The build of each revision served so far, by revision. */
    readonly #builds = new Memo<Pick<Page, "image" | "reader">>();
    /** The module URLs of each image's builds, by image and base. */
    readonly #resolutions = new Memo<ModuleResolution>();
    /** The assets of the builds each image's map points into, by mount base, indexed once. */
    readonly #assets = new Memo<AssetIndex>();
    /** The catalog paths of each app's build below its package, by build and shell. */
    readonly #catalogs = new Memo<Pick<PackageFile, "path" | "digest">[]>();
    /** The reader of each build a served page reaches, opened once, by build. */
    readonly #readers = new Memo<BuildReader>();

    /** Serve the origins of a space's installations through its gateway. */
    constructor(
        space: Space,
        gateway: Pick<
            Gateway,
            | "serve"
            | "record"
            | "exchange"
            | "act"
            | "render"
            | "refuse"
            | "primary"
            | "isFollowing"
        >,
    ) {
        // bind the space, gateway, session handler and view asset server
        this.#space = space;
        this.#gateway = gateway;
        this.#access = new OriginAccess(space);
        this.#sessions = new OriginSigner(space);
        this.#views = new OriginView(space);
    }

    /** Answer another origin's preflight with the method and headers it asks, served or not. */
    static preflight(request: Request): Response | undefined {
        const method = request.headers.get("access-control-request-method");

        return request.method !== "OPTIONS" || method === null
            ? undefined
            : new Response(null, {
                  status: 204,
                  headers: {
                      "access-control-allow-origin": "*",
                      "access-control-allow-methods": method,
                      "access-control-allow-headers":
                          request.headers.get("access-control-request-headers") ?? "",
                      "access-control-max-age": String(PREFLIGHT_SECONDS),
                  },
              });
    }

    /** Serve an installation's origin to any other origin with bearer sessions. */
    async serve(given: Request, found: Installation, mount: ViewMount): Promise<Response> {
        return Origin.share(await this.#serve(given, found, mount));
    }

    /** Share an answer of an installation's origin with every other origin, except a socket's. */
    static share(answered: Response): Response {
        if (answered.status === 101) {
            return answered;
        }
        const shared = new Response(answered.body, answered);
        shared.headers.set("access-control-allow-origin", "*");

        return shared;
    }

    /** Serve an installation's origin, or its views below a route, to a person or a visitor. */
    async #serve(given: Request, found: Installation, mount: ViewMount): Promise<Response> {
        try {
            // serve the request below a route's base as at the origin's root
            const request = OriginView.below(given, mount);
            const url = new URL(request.url);

            // complete a sign-in its authorization server returns to the callback
            if (request.method === "GET" && url.pathname === OriginPath.callback) {
                return await this.#complete(request, url, found, mount);
            }

            // take a device's token outside development paths
            const isDevelopment = url.pathname.startsWith(`${OriginPath.development}/`);
            const token = isDevelopment ? null : url.searchParams.get(TOKEN_PARAMETER);
            if (token !== null) {
                return await this.#exchange(request, url, found, token, mount);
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
            // authorize an app of the space for the page's person
            else if (url.pathname === OriginPath.authorize) {
                return await this.#authorize(url, page);
            }
            // exchange the page's person's session for an app's
            else if (url.pathname === OriginPath.token) {
                return await this.#token(request, url, page);
            }
            // clear the browser of a person who signed out
            else if (url.pathname === OriginPath.end) {
                return await this.#end(request, url, page);
            }
            // register or bind the page's client
            else if (
                url.pathname === OriginPath.session ||
                url.pathname.startsWith(`${OriginPath.session}/`)
            ) {
                return await this.#client(request, url, page);
            }
            // describe the pages for offline use
            else if (url.pathname === OriginPath.page) {
                return await this.#pages(request, url, page);
            }
            // stream a reload once the origin serves another build than the page's
            else if (url.pathname === OriginPath.reload) {
                return await this.#reload(request, url, page);
            }

            // serve a file of the build, else the document of the path's view
            const answered = await this.#view(request, url, page);

            // let a service worker answer every page of the mount (Service Workers 7.2)
            if (request.headers.get("service-worker") === "script") {
                answered.headers.set("service-worker-allowed", `${page.mount.base}/`);
            }

            return answered;
        } catch (error) {
            // refuse, clearing a session cookie the space did not sign
            const refused = this.#gateway.refuse(given, error);
            if (Failure.of(error).reason === "SESSION_UNAUTHENTICATED") {
                const url = new URL(given.url);
                for (const [name, value] of new OriginCookie(SESSION_COOKIE, url).clear()) {
                    refused.headers.append(name, value);
                }
            }

            return refused;
        }
    }
    /** Report whether a page runs an image: its own, one it mounts, or one those ran. */
    async #runs(page: Page, image: Digest): Promise<boolean> {
        const isSame = (each: { readonly image: Digest }) => each.image === image;

        return (
            isSame(page) ||
            (await this.#mounts(page)).some(isSame) ||
            (await this.#revisions(page)).some(isSame)
        );
    }

    /** Read the space's installations a page runs in itself, with their images and readers. */
    async #mounts(page: Page): Promise<
        {
            readonly packageId: PackageId;
            readonly image: Digest;
            readonly reader: BuildReader;
        }[]
    > {
        // decide each other installation the space serves
        const installations = await Installation.read(
            this.#space.database.snapshot(),
            this.#space.id,
        );
        const others = installations.filter(
            (each) => each.id !== page.installation.id && each.current !== null,
        );
        const mounts = await Promise.all(
            others.map(async (each) =>
                each.trust === "untrusted"
                    ? []
                    : [{ packageId: each.packageId, ...(await this.#image(each)) }],
            ),
        );

        return mounts.flat();
    }

    /** List the images a page's app and the apps it mounts ran, for pages open since then. */
    async #revisions(page: Page): ReturnType<Space["revisions"]> {
        // leave out an app no longer trusted, whose code runs in frames of its own
        const { database, id } = this.#space;
        const installations = await Installation.read(database.snapshot(), id);
        const mounted = new Set(
            installations
                .filter((each) => each.id === page.installation.id || each.trust !== "untrusted")
                .map((each) => each.id),
        );
        const revisions = await this.#space.revisions();

        return revisions.filter((each) => mounted.has(each.installationId));
    }

    /** Open the build of a package the space has installed, undefined without one that serves. */
    async #installed(packageId: PackageId): Promise<BuildReader | undefined> {
        // find its installation, whatever its trust
        const installations = await Installation.read(
            this.#space.database.snapshot(),
            this.#space.id,
        );
        const found = installations.find(
            (each) => each.packageId === packageId && each.current !== null,
        );

        return found === undefined ? undefined : (await this.#image(found)).reader;
    }

    /** Open the space's stack package as a session's person. */
    #stack(session: Session) {
        const { id, machine } = this.#space;

        return session.client(installationPackage, {
            partition: id,
            url: SpaceMount.url(machine.origin, id),
        });
    }

    /** Find a launchable installation of the space by name. */
    async #installation(name: string): Promise<Installation> {
        // refuse an unknown name
        const found = await Installation.find(
            this.#space.database,
            this.#space.id,
            name,
            "launchable",
        );
        if (found === undefined) {
            throw MachineError.of(
                "INSTALLATION_NOT_FOUND",
                `installation '${name}' of '${this.#space.id}' not found`,
            );
        }

        return found;
    }

    /** Grant a person's session for a view, as the claims of its origin's session. */
    async #grant(
        view: ViewAddress,
        session: Session,
        person: VisitorPerson,
        linkSecrets: readonly string[],
        further: readonly PermissionReference[] = [],
    ): Promise<PersonGrant> {
        // describe the session of the person at the installation
        const spaceId = this.#space.id;
        const found = await this.#installation(view.installation);
        const claims = {
            sub: schema.identifier("user").parse(person.subject.id),
            credential: person.credential,
            installation: found.id,
            revision: found.current === null ? null : found.current.id,
        };

        // take a grant the space follows that gives everything the view asks, recording the opening after
        const open = () =>
            InstallationView.open(this.#stack(session), spaceId, found, view, further);
        const standing = await this.#standing(claims, found, linkSecrets, further);
        if (standing !== undefined) {
            this.#record(this.#space.run(open));

            return { ...claims, grant: standing.id };
        }

        // open the view to ask for what it lacks
        const requested = await open();
        const { delegate } = requested;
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

        return { ...claims, grant: await this.#grantIn(token, audience) };
    }

    /** Read the grant of a person in the universe's token for an installation. */
    async #grantIn(token: string, audience: PackageId): Promise<PersonGrant["grant"]> {
        // verify the token for this space
        const { machine } = this.#space;
        const verified = await machine.verifier.verify(token, {
            audience,
            partition: this.#space.id,
            now: machine.clock.now(),
        });
        const [grant] = verified.caller.grants;

        return present(grant, "the person's grant to the installation");
    }

    /** Read the grant a person gave an installation at the universe. */
    async #given(
        person: Pick<VisitorPerson, "subject" | "credential">,
        found: Installation,
    ): Promise<PersonGrant["grant"]> {
        // exchange anew as the installation, as an earlier token may be of an ended grant
        const audience = PackageId.parse(found.packageId);
        const delegate = principal.installation.reference(this.#space.id, found.id);
        const { subject, credential } = person;
        const token = await this.#space
            .identityOf(delegate)
            .refresh(audience, { subject, partition: this.#space.id, credential })
            .catch((error: unknown) => {
                // refuse for good only where the universe denies the app, as an outbox drops the change
                throw OAuthError.is(error, "CLIENT_INVALID")
                    ? Origin.#ungranted(found, error)
                    : error;
            });

        return await this.#grantIn(token, audience);
    }

    /** Refuse a view its person has not granted. */
    static #ungranted({ name }: Pick<Installation, "name">, cause?: unknown): Error {
        return MachineError.of(
            "VIEW_GRANT_DENIED",
            `view of '${name}' is forbidden: its person has not granted it`,
            { data: { installation: name }, ...(cause === undefined ? {} : { cause }) },
        );
    }

    /** Read a person's live grant to an installation, as the space follows it. */
    async #liveGrant(person: string, id: string): Promise<Grant | undefined> {
        const { database, machine } = this.#space;
        const parties = {
            delegator: principal.user.reference(Scope.universe.id, person),
            delegate: principal.installation.reference(this.#space.id, id),
        };

        return await Grant.find(database.snapshot(), parties, machine.clock.now());
    }

    /** Report whether a person may open an installation. */
    async #isOpen(
        { sub: person, credential }: Pick<PersonGrant, "sub" | "credential">,
        found: Installation,
        linkSecrets: readonly string[],
    ): Promise<boolean> {
        // read their address from their session at the space
        const { database, id } = this.#space;
        const session = await accountObject.SpaceSession.find(database.snapshot(), {
            user: person,
            space: id,
            credential,
        });
        const email = session?.email ?? null;
        const contacts = email === null ? [] : [Contact.email(email)];

        return await this.#access.isOpen(person, found, { contacts, linkSecrets });
    }

    /** Read a person's grant that gives what an installation they may open asks. */
    async #standing(
        claims: Omit<PersonGrant, "grant">,
        found: Installation,
        linkSecrets: readonly string[],
        further: readonly PermissionReference[],
    ): Promise<Grant | undefined> {
        // leave an installation without a package, and a person who may not open it any more
        if (found.current === null || !(await this.#isOpen(claims, found, linkSecrets))) {
            return undefined;
        }
        const grant = await this.#liveGrant(claims.sub, found.id);
        if (grant === undefined) {
            return undefined;
        }

        // compare the grant with what the package the installation runs asks
        const { reader } = await this.#image(found);
        const request = new PermissionRequest(
            found,
            await PackageDescription.of(reader),
            claims.sub,
            await accountObject.Space.read(this.#space.database.snapshot(), this.#space.id),
        );
        const asked = [
            ...request.install(),
            ...further.flatMap((each) => request.permission(each)),
        ].map(({ permission }) => permission);

        return GrantPermission.includes(grant.permissions, asked) ? grant : undefined;
    }

    /** Record an opening once the space serves, reporting a failure other than its refusal. */
    #record(opening: Promise<unknown>): void {
        // report a failure other than its refusal
        const { machine } = this.#space;
        void opening.catch((error: unknown) => {
            if (!Failure.isRefusal(error)) {
                machine.scope.captureException(error);
            }
        });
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

        // request a permission or a fresh sign-in, else the grant of an installation's view
        const query = Object.fromEntries(url.searchParams);
        const asked = Origin.#readAsk(query);
        const launched = InstallationName.safeParse(query["installation"]);
        const confirmation = schema.uuid().safeParse(query[CONFIRMATION_PARAMETER]).data;
        const [, name] = new URL(back.data, url).pathname.split("/");
        const caller = launched.success ? launched.data : name;
        if (asked.stepUp !== undefined || (asked.requested.length > 0 && !launched.success)) {
            const request = { ...asked, installation: caller, confirmation };

            return this.#signIn(url.origin, back.data, page, request);
        }
        // request the grant that an installation's view or call needs
        else if (launched.success && page.visitor.kind === "person") {
            const view = { space: await this.#address(), installation: launched.data, path: "/" };
            const stack = this.#stack(this.#session(page, page.visitor));
            const found = await this.#installation(view.installation);
            const { requested } = asked;
            const grant = await InstallationView.open(
                stack,
                this.#space.id,
                found,
                view,
                requested,
            );

            return this.#signIn(url.origin, back.data, page, {
                grant,
                requested: [],
                confirmation,
            });
        }
        // sign a visitor in, who requests the grant after
        else if (launched.success) {
            return this.#signIn(url.origin, back.data, page, { requested: [], confirmation });
        }
        // refuse any other request
        else {
            throw MachineError.of(
                "REQUEST_INVALID",
                "request is invalid: must ask for a permission, an assurance or an installation",
            );
        }
    }

    /** Authorize an app of the space at its Home (RFC 6749 4.1). */
    async #authorize(url: URL, page: Page): Promise<Response> {
        // refuse a malformed authorization or one outside the space's origin
        const asked = AuthorizationRequest.safeParse(Object.fromEntries(url.searchParams));
        if (page.mount.kind !== "space" || !asked.success) {
            throw MachineError.of(
                "REQUEST_INVALID",
                "authorization is invalid: must ask the space's origin for a code under an S256 challenge",
            );
        }
        const { client_id: client, redirect_uri: redirect, resource, state, prompt } = asked.data;

        // refuse a foreign client or callback (RFC 6749 3.1.2)
        const app = new URL(client);
        const callback = new URL(redirect);
        const opened = new URL(resource);
        const name = Origin.#installationName(app, url);
        const isCallback =
            callback.origin === app.origin && callback.pathname === OriginPath.callback;
        if (name === undefined || opened.origin !== app.origin || !isCallback) {
            throw MachineError.of(
                "REQUEST_INVALID",
                `authorization is invalid: '${client}' must be an app of this space at its callback`,
            );
        }
        const answer = (parameters: Readonly<Record<string, string>>) => {
            // return to the callback with the answer and the state (RFC 6749 4.1.2)
            for (const [key, value] of Object.entries({ ...parameters, state })) {
                callback.searchParams.set(key, value);
            }

            return new Response(null, {
                status: 303,
                headers: { location: callback.href, "cache-control": "no-store" },
            });
        };

        // sign the person in at Home first
        const { visitor } = page;
        const here = `${url.pathname}${url.search}`;
        if (visitor.kind === "outdated" && prompt === "none") {
            return answer({ error: "interaction_required" });
        } else if (
            (visitor.kind === "anonymous" || visitor.kind === "revoked") &&
            prompt === "none"
        ) {
            return answer({ error: "login_required" });
        } else if (visitor.kind !== "person") {
            return this.#signIn(url.origin, here, page, { requested: [] });
        }

        // ask the issuer for a fresh sign-in, returning here without it
        const view = {
            space: await this.#address(),
            installation: name,
            path: `${opened.pathname}${opened.search}`,
        };
        const session = this.#session(page, visitor);
        const { requested, stepUp } = Origin.#readAsk(Object.fromEntries(url.searchParams));
        if (stepUp !== undefined) {
            const again = new URL(url);
            for (const key of Object.keys(Origin.#writeAsk([], stepUp))) {
                again.searchParams.delete(key);
            }

            return this.#signIn(url.origin, `${again.pathname}${again.search}`, page, {
                requested: [],
                stepUp,
                installation: name,
            });
        }

        // answer a code for the app's session
        try {
            const claims = await this.#grant(view, session, visitor, page.linkSecrets, requested);
            const exp = Math.floor(this.#space.machine.clock.now() / 1000) + CODE_SECONDS;
            const challenge = asked.data.code_challenge;
            const code = await this.#sessions.sign(AuthorizationCode, {
                session: claims,
                challenge,
                redirect,
                exp,
            });

            return answer({ code });
        } catch (error) {
            // return a refusal's reason to the app's callback (RFC 6749 4.1.2.1)
            const grant = ConsentDenial.request(error);
            const failure = Failure.of(error);
            if (grant === undefined && failure.code === "FORBIDDEN") {
                return answer({ error: "access_denied", error_description: failure.reason });
            }
            // pass an abort on, as the machine or the caller stopped
            else if (Failure.isAbort(error)) {
                throw error;
            }
            // record any other failure, and return it without its reason
            else if (grant === undefined) {
                const { telemetry } = this.#space.machine.environment;
                TelemetryScope.of(import.meta.destack.package, telemetry).captureException(error);

                return answer({ error: "server_error" });
            }
            // return a missing grant to a silent sign-in, else ask for it
            else if (prompt === "none") {
                return answer({ error: "consent_required" });
            }

            return this.#signIn(url.origin, here, page, { grant, requested: [] });
        }
    }

    /** Read the installation's name at a URL of this origin's space, absent for any other URL. */
    static #installationName(target: URL, url: URL): string | undefined {
        const [label = ""] = target.hostname.split(".");
        const name = InstallationOrigin.parse(label)?.name;

        return InstallationOrigin.isSameSpace(target, url) ? name : undefined;
    }

    /** Exchange Home's session for an app's (RFC 8693). */
    async #token(request: Request, url: URL, page: Page): Promise<Response> {
        // require a POST from Home's page
        if (request.method !== "POST") {
            return new Response(null, { status: 405, headers: { allow: "POST" } });
        }
        OriginSigner.requireSameOrigin(request, url);
        const { visitor } = page;
        if (page.mount.kind !== "space" || visitor.kind !== "person") {
            throw MachineError.of(
                "PERSON_DENIED",
                "token exchange is forbidden: only Home's person exchanges their session",
            );
        }

        // read the app the exchange is for (RFC 8707)
        const form = await RequestBody.text(request, "a token exchange", TOKEN_FORM_BYTES);
        const asked = new URLSearchParams(form);
        const audience = asked.get("audience");
        if (asked.get("grant_type") === TOKEN_EXCHANGE && audience !== null) {
            return await this.#exchangeSession(audience, visitor, page.linkSecrets);
        }
        const resource = URL.parse(asked.get("resource") ?? "");
        const name = resource === null ? undefined : Origin.#installationName(resource, url);
        if (asked.get("grant_type") !== TOKEN_EXCHANGE || resource === null || name === undefined) {
            throw MachineError.of(
                "REQUEST_INVALID",
                "token exchange is invalid: must ask for an app of this space as its resource",
            );
        }

        // exchange Home's session for the app's
        const view = {
            space: await this.#address(),
            installation: name,
            path: `${resource.pathname}${resource.search}`,
        };
        const claims = await this.#grant(
            view,
            this.#session(page, visitor),
            visitor,
            page.linkSecrets,
        ).catch((error: unknown) => {
            if (ConsentDenial.request(error) === undefined) {
                throw error;
            }

            throw Origin.#ungranted({ name }, error);
        });
        const session = await this.#sign(claims);

        // resolve the mounted view's head inline when the caller passes the link of Home's build
        const link = asked.get(BUILD_PARAMETER);
        const inline =
            link === null
                ? undefined
                : await this.#inlineMountHead(name, resource, link, visitor, page.image);

        return Origin.#tokenOf(
            session,
            inline === undefined
                ? {}
                : inline === "blocked"
                  ? { mount_blocked: true }
                  : { head: inline },
        );
    }

    /** Answer an exchanged session (RFC 8693 2.2), with the head of the view it mounts. */
    static #tokenOf(
        session: string,
        mount: { readonly mount_blocked?: true; readonly head?: PageHead } = {},
    ): Response {
        return Response.json(
            {
                ...SessionToken.of(session, SESSION_SECONDS),
                ...mount,
            },
            { headers: { "cache-control": "no-store" } },
        );
    }

    /** Exchange Home's session for that of an installation its person granted before. */
    async #exchangeSession(
        audience: string,
        person: VisitorPerson,
        linkSecrets: readonly string[],
    ): Promise<Response> {
        // find the grant the person gave it
        const found = await this.#installation(audience);
        const claims = {
            sub: schema.identifier("user").parse(person.subject.id),
            credential: person.credential,
            installation: found.id,
            revision: found.current === null ? null : found.current.id,
        };
        if (found.current === null || !(await this.#isOpen(claims, found, linkSecrets))) {
            throw Origin.#ungranted(found);
        }

        // sign its session for the grant the space has, or one on its way there
        const live = await this.#liveGrant(claims.sub, found.id);
        const grant = live?.id ?? (await this.#given(person, found));
        const session = await this.#sign({ ...claims, grant });

        return Origin.#tokenOf(session);
    }

    /** Resolve a trusted sibling app's mount head inline for token exchange, or report blocked. */
    async #inlineMountHead(
        installationName: string,
        resource: URL,
        link: string,
        visitor: Extract<Page["visitor"], { readonly kind: "person" }>,
        homeImage: Digest,
    ): Promise<PageHead | "blocked" | undefined> {
        // find the target installation and verify trust and build match
        const target = await Installation.find(
            this.#space.database,
            this.#space.id,
            installationName,
            "served",
        );
        if (target === undefined || target.source.kind === "checkout") {
            return undefined;
        }
        const current = await this.#space.link(homeImage);
        if (link !== current || target.trust === "untrusted") {
            return "blocked";
        }

        return await this.#resolveMountHead(target, resource, await this.#visit(visitor));
    }

    /** Preload a trusted child view's mount head for Home's initial route. */
    async #embedMount(
        url: URL,
        page: Page,
        visitor: VisitorPerson,
        visit: Visit,
    ): Promise<EmbeddedMount | undefined> {
        // determine the target installation and path from Home's URL
        const segments = url.pathname.split("/").filter((part) => part.length > 0);
        const isRoot = segments.length === 0;
        const targetName = isRoot ? accountObject.HOME_INSTALLATION : segments[0];
        if (targetName === undefined || targetName.startsWith(".")) {
            return undefined;
        }
        const targetPath = isRoot ? "/" : `/${segments.slice(1).join("/")}`;

        // resolve only trusted, built installations served in this space
        const target = await Installation.find(
            this.#space.database,
            this.#space.id,
            targetName,
            "served",
        );
        if (
            target === undefined ||
            target.trust === "untrusted" ||
            target.source.kind === "checkout"
        ) {
            return undefined;
        }

        // exchange Home's session for the target installation's grant, skipping if ungranted
        const siblingOrigin = InstallationOrigin.sibling(url, targetName);
        const targetUrl = new URL(targetPath, siblingOrigin);
        const view = {
            space: SpaceAddress.of({ space: visit.space.name, handle: visit.owner.handle }),
            installation: targetName,
            path: `${targetUrl.pathname}${targetUrl.search}`,
        };
        let claims;
        try {
            claims = await this.#grant(
                view,
                this.#session(page, visitor),
                visitor,
                page.linkSecrets,
            );
        } catch (error: unknown) {
            // leave a refusal, such as a consent to ask for, to the frame's own sign-in
            if (Failure.isRefusal(error)) {
                return undefined;
            }

            throw error;
        }
        const [session, head] = await Promise.all([
            this.#sign(claims),
            this.#resolveMountHead(target, targetUrl, visit),
        ]);
        if (head === undefined) {
            return undefined;
        }

        return { location: targetUrl.href, session, head };
    }

    /** Build a mounted view's PageHead for inlining into Home's document or token response. */
    async #resolveMountHead(
        target: Installation,
        targetUrl: URL,
        visit: Visit,
    ): Promise<PageHead | undefined> {
        // match the target's client view
        const { reader: build } = await this.#image(target);
        const views = ViewDescription.list(build.manifest);
        const name = ViewDescription.find(views, targetUrl.pathname);
        const shown = name === undefined ? undefined : views[name];

        return name === undefined || shown === undefined
            ? undefined
            : await this.#mountHead(target, name, shown, targetUrl, visit);
    }

    /** Build the head of a view that Home mounts from an origin, absent for a static view. */
    async #mountHead(
        found: Installation,
        name: string,
        view: ViewDescription,
        origin: URL,
        visit: Visit,
    ): Promise<PageHead | undefined> {
        // read what the view's module starts
        if (view.render.mode !== "client") {
            return undefined;
        }
        const { image } = await this.#image(found);
        const [files, entry, mounted] = await Promise.all([
            this.#views.catalogs(image, view.entrypoint),
            this.#views.head(image, view.entrypoint, "", "static"),
            this.#views.head(image, view.render.module, "", "start"),
        ]);

        // describe the view at the origin of the app
        const root = ViewDescription.root(name, view);
        const context = await this.#context(
            found,
            image,
            { view: name, base: "", root },
            files,
            visit,
        );

        return {
            script: mounted.script,
            stylesheets: entry.stylesheets.map((path) => new URL(path, origin).href),
            preloads: mounted.preloads,
            ...(mounted.imports === undefined ? {} : { imports: mounted.imports }),
            context,
        };
    }

    /** Describe where and for whom a view of an installation runs. */
    async #context(
        found: Installation,
        image: Digest,
        shown: Pick<ViewContext, "view" | "base" | "root">,
        catalogs: readonly Pick<PackageFile, "path" | "digest">[],
        { visitor, language, space, owner }: Visit,
    ): Promise<ViewContext> {
        const { universe, machine } = this.#space;

        return {
            installation: { id: found.id, name: found.name },
            space: this.#space.id,
            account: space.scope,
            address: SpaceAddress.of({ space: space.name, handle: owner.handle }),
            ...shown,
            build: image,
            link: await this.#space.link(image),
            universe: universe.origin,
            pages: universe.pages,
            catalogs: await CatalogSet.group(catalogs, machine.environment.crypto),
            logLevel: machine.environment.telemetry.level,
            locale: language.locale,
            timeZone: language.timeZone,
            ...(visitor.kind === "person"
                ? {
                      user: visitor.subject,
                      ...Origin.#sessionOf(visitor),
                      home: accountObject.Account.home(
                          accountObject.Account.personal(
                              schema.identifier("user").parse(visitor.subject.id),
                          ),
                      ),
                  }
                : { user: ANONYMOUS }),
        };
    }

    /** Read a visit, in the language of the person or the given language. */
    async #visit(visitor: Visitor, locale: LocaleTag = SOURCE_LOCALE): Promise<Visit> {
        // read the space and the account
        const snapshot = this.#space.database.snapshot();
        const space = await accountObject.Space.read(snapshot, this.#space.id);

        return {
            visitor,
            space,
            owner: await accountObject.Account.of(snapshot, space.scope),
            language:
                visitor.kind === "person"
                    ? await this.#profile(schema.identifier("user").parse(visitor.subject.id))
                    : { locale, timeZone: "UTC" },
        };
    }

    /** Read a person's session at the space for their page, none while a device's client acts. */
    static #sessionOf({ credential }: VisitorPerson): Pick<ViewContext, "session"> {
        return accountObject.spaceSession.identifies(credential)
            ? { session: accountObject.spaceSession.identifier(credential) }
            : {};
    }

    /** Read the permission or the fresh sign-in a request's query asks for. */
    static #readAsk(query: Readonly<Record<string, string>>): {
        readonly requested: readonly PermissionReference[];
        readonly stepUp?: StepUp;
    } {
        const permission = PermissionReference.safeParse({
            packageId: query["package"],
            type: query["type"],
            name: query["name"],
        });
        const stepUp = StepUp.schema.safeParse({
            assurance: Number(query["assurance"]),
            ...(query["max-age"] === undefined ? {} : { maxAge: Number(query["max-age"]) }),
        });

        return {
            requested: permission.success ? [permission.data] : [],
            ...(stepUp.success ? { stepUp: stepUp.data } : {}),
        };
    }

    /** Write the query asking for a permission or a fresh sign-in, as a request reads it. */
    static #writeAsk(
        requested: readonly PermissionReference[],
        stepUp: StepUp | undefined,
    ): Record<string, string> {
        const [permission] = requested;
        const age = stepUp?.maxAge === undefined ? {} : { "max-age": String(stepUp.maxAge) };

        return {
            ...(permission === undefined
                ? {}
                : { package: permission.packageId, type: permission.type, name: permission.name }),
            ...(stepUp === undefined ? {} : { assurance: String(stepUp.assurance), ...age }),
        };
    }
    /** Send a page load to sign its person in at its authorization server. */
    async #signIn(
        origin: string,
        path: string,
        page: Page,
        requesting: {
            /** The grant an app's view needs, signed into Home's request. */
            readonly grant?: ConsentRequest;
            /** The permissions the page's calls request beyond its view's. */
            readonly requested: readonly PermissionReference[];
            /** The fresh sign-in a call requests. */
            readonly stepUp?: StepUp;
            /** The name of the installation whose call requests it, which the issuer shows. */
            readonly installation?: string | undefined;
            /** The app's ask to sign in without a page (OpenID Connect `prompt`). */
            readonly prompt?: "none";
            /** The confirmation the page waits for, returned with the person. */
            readonly confirmation?: string | undefined;
        },
    ): Promise<Response> {
        // refuse a route
        if (isRoute(page.mount)) {
            throw MachineError.of(
                "INSTALLATION_ORIGIN_DENIED",
                "view is forbidden: a route serves anonymous visitors, so open the view at its installation's origin",
            );
        }

        // return to the callback with the frame's host
        const { grant, requested, stepUp, installation: caller, prompt, confirmation } = requesting;
        const { environment } = this.#space.machine;
        const state = Uuid.v4(environment.random);
        const callback = new URL(OriginPath.callback, origin);
        const host = new URL(path, origin).searchParams.get(HOST_PARAMETER);
        if (host !== null) {
            callback.searchParams.set(HOST_PARAMETER, host);
        }
        let authorization: { readonly url: string; readonly verifier: string };

        // authorize Home at the issuer as its own client, signed by its space
        if (page.mount.kind === "space") {
            const issuer = this.#issuer();
            const own = principal.installation.reference(this.#space.id, page.installation.id);
            const identity = this.#space.identityOf(grant?.delegate ?? own);
            const asking = stepUp === undefined ? undefined : await this.#asking(caller);
            const details = {
                ...(grant === undefined ? {} : { authorization_details: [grant] }),
                ...(asking === undefined ? {} : { package_id: asking }),
            };
            authorization = await issuer.authorizeSigned(
                origin,
                callback.href,
                state,
                ORIGIN_SCOPES,
                environment.clock.now(),
                (parameters) => identity.request(issuer.url, { ...parameters, ...details }),
                stepUp,
            );
        }
        // authorize an app at its space's origin with PKCE
        else {
            const verifier = Pkce.verifier(environment.random);
            const space = SpaceOrigin.sibling(new URL(origin));
            const authorize = new URL(OriginPath.authorize, space);
            authorize.search = new URLSearchParams({
                response_type: "code",
                client_id: origin,
                redirect_uri: callback.href,
                resource: new URL(path, origin).href,
                state,
                code_challenge: await Pkce.challenge(verifier, environment.crypto),
                code_challenge_method: "S256",
                ...(prompt === undefined ? {} : { prompt }),
                ...Origin.#writeAsk(requested, stepUp),
            }).toString();
            authorization = { url: authorize.href, verifier };
        }

        // remember the attempt in the origin's cookie, then send the browser to authorize
        const attempt = await this.#sessions.sign(SignInAttempt, {
            state,
            verifier: authorization.verifier,
            path,
            requested: [...requested],
            ...(confirmation === undefined ? {} : { confirmation }),
            exp: Math.floor(environment.clock.now() / 1000) + SIGN_IN_SECONDS,
        });
        const cookie = new OriginCookie(`${SIGN_IN_COOKIE}-${state}`, new URL(origin));

        // store the attempt in the answer's cookies
        const headers: [string, string][] = [
            ["cache-control", "no-store"],
            ...cookie.write(attempt, SIGN_IN_SECONDS),
        ];

        // clear a revoked session's browser data
        if (page.visitor.kind === "revoked") {
            return await this.#clear(new URL(origin), authorization.url, headers);
        }

        return new Response(null, {
            status: 302,
            headers: [["location", authorization.url], ...headers],
        });
    }

    /** Read the package that requests a fresh sign-in, none for Home or another path. */
    async #asking(name: string | undefined): Promise<PackageId | undefined> {
        // leave a name no installation has
        const asking = InstallationName.safeParse(name);
        if (!asking.success || asking.data === accountObject.HOME_INSTALLATION) {
            return undefined;
        }

        // read the package the installation runs
        const { database, id } = this.#space;
        const found = await Installation.find(database, id, asking.data, "launchable");

        return found === undefined ? undefined : PackageId.parse(found.packageId);
    }

    /** Answer a page that clears what the browser stored at an origin, then opens an address. */
    async #clear(
        origin: URL,
        next: string,
        headers: readonly (readonly [string, string])[],
    ): Promise<Response> {
        // allow the page's own script alone
        const { crypto } = this.#space.machine.environment;
        const digest = await crypto.digest("SHA-256", new TextEncoder().encode(CLEAR_SCRIPT));
        const source = `'sha256-${new Uint8Array(digest).toBase64()}'`;

        // go on at once in a browser without scripts
        const address = PageHead.escape(next);
        const document = `<!doctype html>
<noscript><meta http-equiv="refresh" content="0; url=${address}"></noscript>
<a href="${address}"></a>
<script>${CLEAR_SCRIPT}</script>
`;

        return new Response(document, {
            headers: [
                ["content-type", "text/html; charset=utf-8"],
                [
                    "content-security-policy",
                    `default-src 'none'; connect-src 'self'; script-src ${source}`,
                ],
                ["refresh", `${CLEAR_SECONDS}; url=${next}`],
                ...headers.map(([name, value]): [string, string] => [name, value]),
                ...new OriginCookie(SESSION_COOKIE, origin).clear(),
                ["clear-site-data", CLEAR_STORAGE],
            ],
        });
    }

    /** Clear the browser of a person who signed out, sending it back to the universe's sign-out. */
    async #end(request: Request, url: URL, page: Page): Promise<Response> {
        // clear the cache as the page that clears the rest requests
        const isOwn = request.headers.get("sec-fetch-site") === "same-origin";
        if (request.method === "POST" && isOwn) {
            const cleared = { "cache-control": "no-store", "clear-site-data": CLEAR_CACHE };

            return new Response(null, { status: 204, headers: cleared });
        }

        // answer a request of the universe's page that asks whether the space is there
        if (ViewState.navigation(request) !== "document") {
            return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
        }

        // return to Home's sign-out page
        const { universe } = this.#space;
        const next = universe.page("signOut").href;
        const headers: [string, string][] = [["cache-control", "no-store"]];

        // leave the data of a person who is still signed in, whom another site may have sent here
        if (page.visitor.kind === "person") {
            const { subject, grants, credential } = page.visitor;
            const exchanged = this.#space
                .identityOf(this.#actor(page))
                .refresh(PackageId.parse(page.installation.packageId), {
                    subject,
                    grants,
                    credential,
                });
            if (await Origin.#isSignedIn(exchanged)) {
                const location: [string, string] = ["location", next];

                return new Response(null, { status: 302, headers: [location, ...headers] });
            }
        }

        return await this.#clear(new URL(url.origin), next, headers);
    }

    /** Complete a sign-in at the origin's callback. */
    async #complete(
        request: Request,
        url: URL,
        found: Installation,
        mount: ViewMount,
    ): Promise<Response> {
        // read the sign-in attempt from the cookie of the state it returns with
        const state = url.searchParams.get("state") ?? undefined;
        const cookie =
            state === undefined ? undefined : new OriginCookie(`${SIGN_IN_COOKIE}-${state}`, url);
        const remembered = cookie?.read(request);
        const attempt =
            remembered === undefined
                ? undefined
                : await this.#sessions.read(SignInAttempt, remembered);
        const refused = url.searchParams.get("error");
        const code = url.searchParams.get("code");
        if (cookie === undefined || attempt === undefined || attempt.state !== state) {
            throw MachineError.of(
                "SIGN_IN_UNAUTHENTICATED",
                "authentication required: the sign-in returned without the attempt this origin started",
            );
        }
        // refuse a silent sign-in without the grant
        else if (refused === "consent_required") {
            throw Origin.#ungranted(found);
        }
        // refuse a session of an earlier Home revision
        else if (refused === "interaction_required") {
            throw MachineError.of(
                "SESSION_CONFLICT",
                "cannot sign in the frame at Home: its session names an earlier revision of Home",
            );
        }
        // refuse a frame whose person is signed out of Home
        else if (refused === "login_required") {
            throw MachineError.of(
                "FRAME_UNAUTHENTICATED",
                "authentication required: the frame's person is signed out of its space's Home",
            );
        }
        // refuse a sign-in Home refused
        else if (refused === "access_denied") {
            const reason = present(url.searchParams.get("error_description"), "Home's refusal");
            throw MachineError.of(
                "SIGN_IN_DENIED",
                `sign-in is forbidden: Home refused '${reason}'`,
            );
        }
        // fail a sign-in Home could not answer
        else if (refused === "server_error") {
            throw MachineError.of("SIGN_IN_UNREACHABLE", "could not sign in at Home: it failed");
        }
        // refuse any other refusal, and a return without its code
        else if (refused !== null || code === null) {
            const reason = url.searchParams.get("error_description") ?? refused ?? "no code";
            throw MachineError.of(
                "SIGN_IN_UNAUTHENTICATED",
                `authentication required: the sign-in returned '${reason}'`,
            );
        }

        // redeem the issuer's code at Home
        const page = await this.#page(request, url, found, mount);
        let claims: PersonGrant;
        let authenticatedAt: number | undefined;
        if (page.mount.kind === "space") {
            const redeemed = await this.#redeem(url, code, attempt.verifier);
            const { session, person } = redeemed;
            authenticatedAt = redeemed.authenticatedAt;
            const view = { space: await this.#address(), installation: found.name, path: "/" };
            try {
                claims = await this.#grant(
                    view,
                    session,
                    person,
                    page.linkSecrets,
                    attempt.requested,
                );
            } catch (error) {
                const grant = ConsentDenial.request(error);
                if (grant === undefined) {
                    throw error;
                }

                return await this.#signIn(url.origin, attempt.path, page, {
                    grant,
                    requested: attempt.requested,
                    confirmation: attempt.confirmation,
                });
            }
        }
        // verify Home's code at an app (RFC 7636 4.6)
        else {
            const { crypto } = this.#space.machine.environment;
            const redeemed = await this.#sessions.read(AuthorizationCode, code);
            const challenge = await Pkce.challenge(attempt.verifier, crypto);
            const isProven =
                redeemed !== undefined &&
                redeemed.session.installation === found.id &&
                redeemed.challenge === challenge &&
                new URL(redeemed.redirect).origin === url.origin;
            if (redeemed === undefined || !isProven) {
                throw MachineError.of(
                    "SIGN_IN_UNAUTHENTICATED",
                    "authentication required: Home's code is invalid, expired or another app's",
                );
            }
            claims = redeemed.session;
        }

        // set the session cookie and send the person on
        const session = await this.#sign(claims, authenticatedAt);

        return new Response(null, {
            status: 303,
            headers: [
                ["location", OriginView.location(Origin.#returnPath(attempt, url))],
                ["cache-control", "no-store"],
                ...new OriginCookie(SESSION_COOKIE, url).write(session, SESSION_SECONDS),
                ...cookie.clear(),
            ],
        });
    }

    /** Write the path a sign-in returns to, with the confirmation its page waits for. */
    static #returnPath({ path, confirmation }: SignInAttempt, origin: URL): string {
        // return to the path itself without one
        if (confirmation === undefined) {
            return path;
        }
        const back = new URL(path, origin);
        back.searchParams.set(CONFIRMATION_PARAMETER, confirmation);

        return `${back.pathname}${back.search}`;
    }

    /** Redeem the issuer's code for Home's person, with a session calling as them. */
    async #redeem(
        url: URL,
        code: string,
        verifier: string,
    ): Promise<{
        readonly session: Session;
        readonly person: VisitorPerson;
        readonly authenticatedAt?: number;
    }> {
        // redeem the code for the person's account token
        const issuer = this.#issuer();
        const redirect = new URL(OriginPath.callback, url.origin).href;
        const signedIn = await issuer.redeem(url.origin, code, verifier, redirect);
        const { machine } = this.#space;
        const { environment } = machine;
        const user = new UserIdentity(
            signedIn.userId,
            issuer,
            { cache: new TokenCache(), issue: () => Promise.resolve(signedIn.tokens.accessToken) },
            environment,
        );
        const session = new Session(user, {
            universe: new URL(issuer.url).origin,
            send: (sent) => this.#send(sent),
            bookmark: new Bookmark(),
            environment,
        });

        // read the person's sign-in session
        const verified = await machine.verifier.verify(signedIn.tokens.accessToken, {
            audience: accountPackage.id,
            partition: this.#space.id,
            now: environment.clock.now(),
        });
        const person: VisitorPerson = {
            kind: "person",
            subject: principal.user.reference(Scope.universe.id, signedIn.userId),
            grants: [],
            credential: PersonCredential.parse(verified.credential.id),
        };
        const { assurance } = verified.credential;

        return {
            session,
            person,
            ...(assurance === undefined ? {} : { authenticatedAt: assurance.authenticatedAt }),
        };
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

    /** Read the space's address. */
    async #address(): Promise<SpaceAddress> {
        // read the space and the account it belongs to
        const snapshot = this.#space.database.snapshot();
        const space = await accountObject.Space.read(snapshot, this.#space.id);
        const owner = await accountObject.Account.of(snapshot, space.scope);

        return SpaceAddress.of({ space: space.name, handle: owner.handle });
    }

    /** Exchange a device's universe token for the origin's session cookie. */
    async #exchange(
        request: Request,
        url: URL,
        found: Installation,
        token: string,
        mount: ViewMount,
    ): Promise<Response> {
        // refuse a route
        if (isRoute(mount)) {
            throw MachineError.of(
                "INSTALLATION_ORIGIN_DENIED",
                "view is forbidden: a route serves anonymous visitors, so open the view at its installation's origin",
            );
        }

        // sign the origin's session for the token's person
        const session = await this.#sign(await this.#granted(request, token, found));

        // set it in the origin's cookie and send the person on without the token
        url.searchParams.delete(TOKEN_PARAMETER);

        return new Response(null, {
            status: 303,
            headers: [
                ["location", OriginView.location(`${url.pathname}${url.search}`)],
                ["cache-control", "no-store"],
                ...new OriginCookie(SESSION_COOKIE, url).write(session, SESSION_SECONDS),
            ],
        });
    }

    /** Sign the origin's session for a person's grant. */
    async #sign(claims: PersonGrant, authenticatedAt?: number): Promise<string> {
        // wait for the person's profile, their grant and their session at the space
        await this.#profile(claims.sub);
        const credential = await this.#arrived(claims, authenticatedAt);

        // sign the session
        const now = Math.floor(this.#space.machine.clock.now() / 1000);

        return await this.#sessions.sign(OriginSession, {
            ...claims,
            credential,
            exp: now + SESSION_SECONDS,
        });
    }

    /** Wait for a person's grant and their session at the space of a sign-in since a time. */
    async #arrived(
        { sub, credential, grant }: PersonGrant,
        authenticatedAt: number | undefined,
    ): Promise<accountObject.SpaceSession["id"]> {
        // wait as long as the request may
        const { database, id, machine } = this.#space;
        const deadline = Deadline.request(
            machine.environment.telemetry.context.active(),
            machine.environment.clock,
        );

        // read both at each commit
        const opened = { user: sub, space: id, credential };
        const read = async () => {
            // read the grant and the session, waiting for one of the latest sign-in
            const snapshot = database.snapshot();
            const given = await Grant.read(snapshot, grant);
            const row = await accountObject.SpaceSession.find(snapshot, opened);
            const since = row?.assurance?.authenticatedAt;
            const isRecent =
                authenticatedAt === undefined || (since !== undefined && since >= authenticatedAt);

            return given !== undefined && isRecent ? row : undefined;
        };
        await database.log.waitUntil(async () => (await read()) !== undefined, deadline.signal, {
            tables: [accessGrant, accountObject.spaceSession.table],
        });

        return present(await read(), "the person's session at the space").id;
    }

    /** Read a person's profile once the space follows it, within the request's deadline. */
    async #profile(id: Identifier<"user">): Promise<accountObject.User> {
        // read the profile, waiting while it is still on its way
        const { database, machine } = this.#space;
        const read = async () =>
            await database.snapshot().read(accountObject.user.table).findFirst({ where: { id } });
        const deadline = Deadline.request(
            machine.environment.telemetry.context.active(),
            machine.environment.clock,
        );
        await database.log.waitUntil(async () => (await read()) !== undefined, deadline.signal, {
            tables: [accountObject.user.table],
        });

        return present(await read(), "the person's profile");
    }

    /** Read the session of a universe token. */
    async #granted(request: Request, token: string, found: Installation): Promise<PersonGrant> {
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
            grant,
            installation: found.id,
            revision: found.current === null ? null : found.current.id,
        };
    }

    /** Open a build a served page reaches once, keeping its reader while the space serves. */
    #reader(digest: Digest): Promise<BuildReader> {
        return this.#readers.read(digest, () => this.#space.builds.contents(digest));
    }

    /** Read a page's request: its installation at its revision, and its visitor. */
    async #page(request: Request, url: URL, found: Installation, mount: ViewMount): Promise<Page> {
        // serve a route's visitors and static chunk reads anonymously, else the cookie's person
        const isChunk =
            (request.method === "GET" || request.method === "HEAD") &&
            [`${OriginPath.chunk}/`, `${OriginPath.bundle}.`].some((path) =>
                url.pathname.startsWith(path),
            );
        const isAnonymous = isRoute(mount) || isChunk;
        const { token, sender } = Origin.#sessionsOf(request, url, mount);
        const visitor = isAnonymous
            ? ANONYMOUS_VISITOR
            : await this.#visitor(request, token, found);
        const linkSecrets = isAnonymous ? [] : OriginSigner.linkSecrets(request, url);

        // serve the image of the installation's current revision
        const { image, reader } = await this.#image(found);

        return { installation: found, image, reader, visitor, sender, linkSecrets, mount };
    }

    /** Read the image an installation serves and its root, once per revision. */
    async #image(
        found: Installation,
    ): Promise<{ readonly image: Digest; readonly reader: BuildReader }> {
        // refuse an installation the space serves no revision of, with why
        const { current } = found;
        if (current === null) {
            throw Installation.unavailable(found);
        }

        // read the revision's image and root once per revision
        return await this.#builds.read(current.id, async () => {
            // find the image the space runs for the revision
            const snapshot = this.#space.database.snapshot();
            const built = await InstallationRevision.build(snapshot, current.id);
            const image = new InstallationTarget(found, this.#space).image(built.image);
            if (image === undefined) {
                throw MachineError.of(
                    "REVISION_UNAVAILABLE",
                    `'${found.name}' is unavailable: not provided by this machine`,
                );
            }

            // pull it and open its root
            const packageId = PackageId.parse(found.packageId);
            const root = await this.#space.root(packageId, image);

            return { image, reader: root };
        });
    }

    /** Compare a page's build with the served one, or stream the next change without one. */
    async #reload(request: Request, url: URL, page: Page): Promise<Response> {
        const link = url.searchParams.get(BUILD_PARAMETER);

        return link === null
            ? await this.#changes(request)
            : await this.#compare(Digest.parse(link), page);
    }

    /** Answer a page's build with the served versions, empty while the page runs them. */
    async #compare(loaded: Digest, page: Page): Promise<Response> {
        // read the served build and platform
        const target = { spaceId: this.#space.id, installation: page.installation.id };
        const current = await Installation.requireServed(this.#space.database, target);
        const { image, reader } = await this.#image(current);
        if ((await this.#space.link(image)) === loaded) {
            return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
        }

        // answer another one as the event of a stream
        const versions: ReloadVersions = {
            version: BuildManifest.package(reader.manifest).version,
            destack: this.#space.machine.destack,
        };

        return new Response(reloadFrame(JSON.stringify(versions)), { headers: EVENT_HEADERS });
    }

    /** Stream one event at the next change of the space's installations, then end. */
    async #changes(request: Request): Promise<Response> {
        // follow the installations from now
        const { database } = this.#space;
        const { sequence } = await database.log.position();
        const changes = database.log.follow(
            { tables: [installation.table], after: sequence },
            request.signal,
        );
        const encoder = new TextEncoder();
        const { clock } = this.#space.machine;
        let keeping: number | undefined;
        const body = new ReadableStream<Uint8Array>({
            start: async (controller) => {
                // keep the idle stream open until it ends
                const keep = () => controller.enqueue(encoder.encode(KEEPALIVE_FRAME));
                keeping = clock.setInterval(keep, KEEPALIVE_MILLISECONDS);
                try {
                    // send the event of the first change, none once the page left
                    for await (const { changes: rows } of changes) {
                        if (rows.length > 0) {
                            controller.enqueue(encoder.encode(reloadFrame("")));
                            break;
                        }
                    }
                    controller.close();
                } catch (error) {
                    // end quietly once the page leaves, failing the stream otherwise
                    if (request.signal.aborted) {
                        controller.close();
                    } else {
                        controller.error(error);
                    }
                } finally {
                    clock.clearInterval(keeping);
                }
            },
            cancel: () => clock.clearInterval(keeping),
        });

        return new Response(body, { headers: EVENT_HEADERS });
    }

    /** Read the session of a request's page, and of the mounted installation that sends it. */
    static #sessionsOf(
        request: Request,
        url: URL,
        mount: ViewMount,
    ): { readonly token: string | undefined; readonly sender: string | undefined } {
        // read Home by its cookie where its page sends a request of a mounted installation
        const session = OriginSigner.bearer(request.headers);
        const cookie = new OriginCookie(SESSION_COOKIE, url).read(request);
        const isMounted =
            mount.kind === "space" &&
            cookie !== undefined &&
            WebSocketUpgrade.of(request) === undefined &&
            OriginSigner.isSameOrigin(request, url);

        return isMounted
            ? { token: cookie, sender: session }
            : { token: session ?? cookie, sender: undefined };
    }

    /** Read the person of a page's session, anonymous on a page load without a valid one. */
    async #visitor(
        request: Request,
        token: string | undefined,
        found: Installation,
    ): Promise<Visitor> {
        // serve an anonymous visitor without a session
        if (token === undefined) {
            return ANONYMOUS_VISITOR;
        }

        // verify the session cookie
        const verified = await this.#sessions.verify(OriginSession, token).then(
            (claims) => ({ claims, refusal: undefined }),
            (error: unknown) => {
                if (IdentityError.is(error) && error.code === "UNAUTHORIZED") {
                    return { claims: undefined, refusal: error };
                }
                throw error;
            },
        );
        const session = verified.claims;
        const isForeign = session === undefined || session.installation !== found.id;
        const revision = found.current?.id ?? null;
        const isOutdated =
            session !== undefined && found.trust !== "trusted" && session.revision !== revision;

        // load a page or a frame with an expired or foreign session as a visitor, who signs in again
        if (isForeign && ViewState.navigation(request) !== undefined) {
            return ANONYMOUS_VISITOR;
        }
        // load a page or a frame launched under an earlier revision as a visitor, who signs in again
        else if (isOutdated && ViewState.navigation(request) !== undefined) {
            return OUTDATED_VISITOR;
        }
        // refuse any other request with it
        else if (session === undefined || session.installation !== found.id) {
            throw MachineError.of(
                "SESSION_UNAUTHENTICATED",
                session === undefined
                    ? "authentication required: the origin's session is invalid or expired"
                    : "authentication required: the origin's session is another installation's",
                verified.refusal === undefined ? undefined : { cause: verified.refusal },
            );
        }

        // read the session's person
        const person: VisitorPerson = {
            kind: "person",
            subject: principal.user.reference(Scope.universe.id, session.sub),
            grants: [session.grant],
            credential: session.credential,
        };

        // serve a revoked session as a visitor
        const actor = principal.installation.reference(this.#space.id, found.id);
        const target = { audience: PackageId.parse(found.packageId), scope: this.#space.id };
        const isNavigation = ViewState.navigation(request) !== undefined;
        if (
            isNavigation &&
            !(await this.#hasSession(session, () => this.#gateway.act(actor, person, target)))
        ) {
            return REVOKED_VISITOR;
        }

        return person;
    }

    /** Report whether a person has a session at the space, asking the universe without its row. */
    async #hasSession(
        { sub, credential, grant, installation: page }: OriginSession,
        act: () => Promise<unknown>,
    ): Promise<boolean> {
        // take the rows the space has, however old, as each call of the page checks them again
        const { database, id, machine } = this.#space;
        const snapshot = database.snapshot();
        const now = machine.clock.now();
        const parties = {
            delegator: principal.user.reference(Scope.universe.id, sub),
            delegate: principal.installation.reference(id, page),
        };
        const given = await Grant.find(snapshot, parties, now);
        const row = await accountObject.SpaceSession.find(snapshot, {
            user: sub,
            space: id,
            credential,
        });
        const isExpired = row?.expiresAt != null && row.expiresAt <= now;
        if (given?.id === grant && row !== undefined && !isExpired) {
            return true;
        }

        // ask the universe about a missing or expired one
        return await Origin.#isSignedIn(act());
    }

    /** Report whether a person acts under their grant, as they do until they sign out. */
    static async #isSignedIn(acted: Promise<unknown>): Promise<boolean> {
        return await acted.then(
            () => true,
            (error: unknown) => {
                if (Failure.of(error).reason === "SESSION_UNAUTHENTICATED") {
                    return false;
                }
                throw error;
            },
        );
    }

    /** Verify a person's token toward an installation's package in the space. */
    async #verify(request: Request, token: string, found: Installation): Promise<Authentication> {
        // verify the token once the space started, as the request's bearer, without the session cookie a reopened browser sends beside it
        await this.#space.start();
        await this.#space.ready();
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
        // require the page's origin
        OriginSigner.requireSameOrigin(request, url);
        const headers = new Headers(request.headers);
        headers.delete("authorization");
        BearerProtocol.remove(headers);
        const called = copyRequest(request, { headers });

        // call the page's own space in-process, forwarding any other scope to its primary
        return scoped.scope === this.#space.id
            ? await this.#local(called, url, page, scoped.path)
            : await this.#primary(called, url, page);
    }

    /** Call the space's store or one of its packages in-process as the page's person. */
    async #local(request: Request, url: URL, page: Page, path: string): Promise<Response> {
        // act as the visitor toward the package, with the links they opened the page by
        const headers = OriginSigner.linked(request.headers, page.linkSecrets);
        headers.delete("cookie");
        const called = copyRequest(request, { headers }, `${url.origin}${path}${url.search}`);
        const installed = InstallationMount.of(called);
        const mounted = PackageMount.of(installed?.request ?? called);

        // connect or push to the space's store, vouching for the visitor anew at each call
        if (path === ObjectStorePath.connect || path === ObjectStorePath.push) {
            return this.#space.call(installationPackage.id, called, async (call) =>
                this.#authentication(page, installationPackage.id, request, call),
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

            return await this.#gateway.serve(served, async (call) =>
                this.#authentication(page, packageId, request, call),
            );
        }
        // call a package the space's store serves
        else if (mounted !== undefined) {
            const packageId = PackageId.parse(mounted.packageId);

            return this.#space.call(packageId, mounted.request, async (call) =>
                this.#authentication(page, packageId, request, call),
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

    /** Forward a page's call below a scope's path to that scope's primary as its person. */
    async #primary(request: Request, url: URL, page: Page): Promise<Response> {
        // forward to the primary of the path's scope as the visitor
        const scope = ScopePrimary.scopeOf(url);
        const primary = await this.#gateway.primary(
            scope,
            async (call) => await this.#sender(call, page),
            {},
        );

        return primary.forward(request, url);
    }

    /** Read who sends a page's call: its installation, or one mounted in Home. */
    async #sender(
        call: Request,
        page: Page,
    ): Promise<{ readonly actor: Subject; readonly subject: ExchangeSubject }> {
        // send as the page's own installation without another one's session
        const { visitor } = page;
        const token = OriginSigner.bearer(call.headers) ?? page.sender;
        if (token === undefined || visitor.kind !== "person" || page.mount.kind !== "space") {
            const subject =
                visitor.kind === "person" ? visitor : { subject: ANONYMOUS, grants: [] };

            return { actor: this.#actor(page), subject };
        }

        // require a session of Home's own person
        const session = await this.#sessions.verify(OriginSession, token);
        if (session.sub !== visitor.subject.id) {
            throw MachineError.of(
                "SENDER_DENIED",
                "call is forbidden: its session is another person's",
            );
        }

        // act as the mounted installation under the grant it has now
        const { installation: id, credential } = session;
        const { subject } = visitor;
        const live = await this.#liveGrant(session.sub, id);
        let grant = live?.id;

        // refuse an ended grant, as the one of a session arrived before it was signed
        if (grant === undefined && this.#gateway.isFollowing()) {
            throw Origin.#ungranted(await this.#installation(id));
        }
        // ask the universe while the space is behind
        else if (grant === undefined) {
            grant = await this.#given({ subject, credential }, await this.#installation(id));
        }

        return {
            actor: principal.installation.reference(this.#space.id, id),
            subject: { subject, grants: [grant], credential },
        };
    }

    /** Register the browser as the person's client or a key of it, or bind the page to it. */
    async #client(request: Request, url: URL, page: Page): Promise<Response> {
        // require a POST from the page's own origin
        if (request.method !== "POST") {
            return new Response(null, { status: 405, headers: { allow: "POST" } });
        }
        OriginSigner.requireSameOrigin(request, url);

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

        // bind the origin's session to a client by its key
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
            } = OriginSigner.registration(accountObject.KeyRegistration, body);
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
        const { id, name, platform } = OriginSigner.registration(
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

        // read the person's session at the space
        const cookie = new OriginCookie(SESSION_COOKIE, url).read(request);
        const session = present(
            await this.#sessions.read(
                OriginSession,
                present(cookie, "the origin's session cookie"),
            ),
            "the origin's session",
        );

        // prove the key and link the session, answering a removed or unknown client as gone (RFC 9110 15.5.11)
        try {
            await accounts.client.prove({
                scope: userId,
                id: client,
                proof,
                request: { method: request.method, url: url.href },
                spaceSession: session.credential,
            });
        } catch (error) {
            if (OriginSigner.isGone(error)) {
                return new Response(null, { status: GONE });
            }
            throw error;
        }

        return Response.json({ client }, { headers: { "cache-control": "no-store" } });
    }

    /** Take a page's telemetry export as its installation's, under its served build if any. */
    async telemetry(
        given: Request,
        mount: ViewMount,
        installationId: Identifier<"installation">,
        served: Installation | undefined,
    ): Promise<Response> {
        try {
            // require a POST from the page's own origin, of a person or an anonymous visitor alike
            const request = OriginView.below(given, mount);
            const url = new URL(request.url);
            if (request.method !== "POST") {
                return new Response(null, { status: 405, headers: { allow: "POST" } });
            }
            OriginSigner.requireSameOrigin(request, url);

            // record it as the installation, attaching its served build when it has one
            const signal = OtlpSignal.at(url.pathname);
            if (signal === undefined) {
                throw MachineError.of("SIGNAL_NOT_FOUND", "OTLP signal at this path not found");
            }
            const body = await RequestBody.json(
                request,
                `an OTLP/JSON ${signal} export`,
                OTLP_EXPORT_BYTES,
            );
            const build =
                served === undefined || served.current === null
                    ? undefined
                    : (await this.#image(served)).image;
            await this.#gateway.record(
                { installation: installationId, ...(build === undefined ? {} : { build }) },
                signal,
                body,
            );

            return Response.json({});
        } catch (error) {
            return this.#gateway.refuse(given, error);
        }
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
        const served = new OriginFile(file, () => build.load(file.path));

        return await served.answer(request, headers, this.#space.machine.environment, rewritten);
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
        const mount = `${PackageMount.path(machinePackage.id)}${DEFAULT_DEVELOPMENT_PATH}/${installed.id}`;
        const target = new URL(`${mount}${url.pathname}${url.search}`, computer);

        // bridge a socket as this machine
        const upgrade = WebSocketUpgrade.of(request);
        if (upgrade !== undefined) {
            target.searchParams.set(PARTITION_PARAMETER, partition);
            const opened = WebSocketUpgrade.to(target.href, upgrade.protocols);
            const authorized = await machine.authorize(machinePackage.id, { partition })(
                opened.request,
            );

            return await machine.bridge.forward(authorized);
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
        // answer reads only
        if (request.method !== "GET" && request.method !== "HEAD") {
            return new Response(null, { status: 405, headers: { allow: FILE_METHODS } });
        }
        const pathname = OriginView.decoded(url);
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

        // serve the service worker, which a browser reads again at its one address
        const chunk = OriginView.chunk(request);
        const address = BuildBundle.locate(pathname);
        if (pathname === OriginPath.service) {
            const file = await this.#views.service();

            return await file.answer(
                request,
                { "cache-control": REVALIDATE },
                this.#space.machine.environment,
            );
        }
        // serve a file of the platform's bundle
        else if (chunk !== undefined) {
            const file = await this.#views.platform(chunk);

            return await this.#bundled(request, pathname, file, policy);
        }
        // serve a file of an app's bundle
        else if (address !== undefined) {
            const isRun = await this.#runs(page, address.image);
            const file = isRun ? await this.#views.bundled(address) : undefined;

            return await this.#bundled(request, pathname, file, policy);
        }

        // serve a file of a dependency build the installation's import map reaches, unchanging under its digest
        const { base } = page.mount;
        const isReleased = page.installation.source.kind !== "checkout";
        const { scope } = this.#space.machine;

        // serve a module of the image below its build and resolution
        if (pathname.startsWith(`${OriginPath.module}/`)) {
            const prefix = `${base}${OriginPath.build}/`;
            const map = await this.#space.imports(page.image, "browser", prefix);
            const scopes = { "destack.build.count": Object.keys(map.scopes).length };
            const resolution = await this.#resolutions.read(`${page.image} ${base}`, () =>
                scope.span("destack.build.resolution", scopes, async () =>
                    ModuleResolution.of(
                        map,
                        await reader.digest(),
                        () => false,
                        { builds: prefix, modules: `${base}${OriginPath.module}/` },
                        (build) => this.#reader(build),
                        async (build) => build,
                        this.#space.machine.environment.crypto,
                    ),
                ),
            );

            return await this.#module(request, `${base}${pathname}`, resolution, policy);
        }

        // serve a released page's asset from its bundles
        const isAsset = pathname.startsWith(`${OriginPath.asset}/`);
        if (isReleased && isAsset) {
            return await this.#asset(request, page, pathname, policy);
        }

        // serve a checkout's asset of a build its import map reaches, unchanging under its name
        const assets = isAsset
            ? await this.#assets.read(`${page.image} ${base}`, async () => {
                  // read the import map
                  const prefix = `${base}${OriginPath.build}/`;
                  const map = await this.#space.imports(page.image, "browser", prefix);

                  // index the assets of its builds
                  const builds = new Set([await reader.digest(), ...ImportMap.builds(map, prefix)]);
                  const count = { "destack.build.count": builds.size };

                  return await scope.span("destack.build.assets", count, () =>
                      AssetIndex.of(builds, (digest) => this.#reader(digest)),
                  );
              })
            : undefined;
        const published = assets?.find(pathname);
        if (published !== undefined) {
            const { reader: emitter, file: emitted } = published;

            const asset = new OriginFile(emitted, () => emitter.load(emitted.path));
            const headers = { "cache-control": IMMUTABLE, "permissions-policy": policy };

            return await asset.answer(request, headers, this.#space.machine.environment);
        }

        // read the view a route serves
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
                    location: isPath ? `${base}${OriginView.location(location)}` : location,
                },
            });
        }

        // serve the build's own catalog
        const headers = { "cache-control": REVALIDATE, "permissions-policy": policy };
        const own = Catalog.at(pathname.slice(1));
        const file =
            own !== undefined && own.dependency === undefined
                ? files.get(pathname.slice(1))
                : undefined;
        if (file !== undefined) {
            const catalog = new OriginFile(file, () => reader.load(file.path));

            return await catalog.answer(request, headers, this.#space.machine.environment);
        }

        // read the static site's headers for the path
        const siteHeaders = {
            "cache-control": headers["cache-control"],
            ...site?.headersOf(pathname),
            "permissions-policy": policy,
        };

        // serve the catalog of a package the views import, or of an app the space has beside them
        const revalidated = { "cache-control": headers["cache-control"] };
        const catalog = Catalog.at(pathname.slice(1));
        if (catalog !== undefined) {
            const served = await this.#catalog(page, pathname.slice(1));
            if (served === undefined) {
                throw MachineError.of(
                    "VIEW_NOT_FOUND",
                    `catalog of the views at '${pathname}' not found`,
                );
            }

            return await served.answer(request, revalidated, this.#space.machine.environment);
        }
        // serve the catalogs a page asks for together
        else if (pathname === OriginPath.catalog) {
            const { searchParams } = url;
            const together = await this.#catalogsAt(page, searchParams.getAll("path"));
            const isCurrent = searchParams.get(VERSION_PARAMETER) === together.file.digest;

            // keep the ones the address gives by their digest for good
            const cached = { "cache-control": isCurrent ? IMMUTABLE : REVALIDATE };

            return await together.answer(request, cached, this.#space.machine.environment);
        }

        // answer a development build's scenario page at its reserved path
        const opened = { request, url, page, policy };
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
                categories: [],
                audience: "person",
                routes: [],
                path: "/",
                module: null,
                ...scenario,
            });
        }

        // read the path's view
        const views = ViewDescription.list(reader.manifest);
        const read = ViewDescription.read(views, pathname);

        // find the main view, for a public one only at its routes
        const main = ViewDescription.main(views);
        const shown = main === undefined ? undefined : views[main];
        const isMain =
            shown !== undefined &&
            (shown.audience === "person" || ViewDescription.matches(shown, read.path));

        // take the shell at the space's origin
        const isShell = page.mount.kind === "space";
        const shell = isShell
            ? present(ViewDescription.home(views), `the home view of '${found.name}'`)
            : undefined;

        // take the first view that serves the path
        const name = shell ?? routed ?? read.view ?? (isMain ? main : undefined);
        const view = name === undefined ? undefined : views[name];
        const missing = site?.missing;
        const isMounted = view?.render.mode === "client";

        // answer a checkout's site path live
        const resolved = site?.resolve(pathname);
        const staticView = ViewDescription.site(reader.manifest.outputs, routed);
        const isLive = found.source.kind === "checkout" && staticView !== undefined;
        if (isLive && (resolved !== undefined || !isMounted)) {
            const described = present(views[staticView.name], `view '${staticView.name}'`);

            return await this.#site(request, url, page, staticView.name, described, siteHeaders);
        }

        // link a released site's prerendered page to its view's bundle
        const linked = async (html: string) => {
            // read the head of the site view's entry
            const { name: siteName } = present(staticView, "the site's view");
            const described = present(views[siteName], `view '${siteName}'`);
            const head = await this.#views.head(page.image, described.entrypoint, base, "static");

            return PageHead.inject(html, head);
        };

        // serve the static site's page or asset, or send to its canonical path
        if (resolved?.kind === "file") {
            const { file: asset } = resolved;
            const isPage = asset.path.endsWith(".html");
            const rewritten = isPage ? { rewrite: linked, version: page.image } : undefined;
            const served = new OriginFile(asset, () => reader.load(asset.path));

            return await served.answer(
                request,
                siteHeaders,
                this.#space.machine.environment,
                rewritten,
            );
        } else if (resolved?.kind === "redirect") {
            const location = OriginView.location(`${base}${resolved.path}${url.search}`);

            return new Response(null, { status: 307, headers: { location } });
        }

        // serve the package's public file at its path
        const publicFile =
            site === undefined
                ? Object.values(reader.manifest.outputs)
                      .filter((output) => output.runtime === "browser")
                      .map((output) => files.get(`${ViewDescription.public(output)}${pathname}`))
                      .find((each) => each !== undefined)
                : undefined;
        if (publicFile !== undefined) {
            const served = new OriginFile(publicFile, () => reader.load(publicFile.path));

            return await served.answer(request, headers, this.#space.machine.environment);
        }

        // answer a site's not-found page for a path no mounted view serves
        if (!isMounted && missing !== undefined) {
            const served = new OriginFile(missing, () => reader.load(missing.path));

            return await served.answer(request, siteHeaders, this.#space.machine.environment, {
                rewrite: linked,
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

        // read the shell's whole path
        let path: string;
        if (isShell) {
            path = pathname;
        }
        // read the path below a route's view
        else if (routed !== undefined) {
            const [, segment = ""] = pathname.split("/");
            path = pathname.slice(`/${segment}`.length) || "/";
        }
        // read the path below the view's root
        else {
            path = read.path;
        }

        // open a checkout's view to a person alone, as its files
        const isCheckout = found.source.kind === "checkout";

        return this.#document(opened, {
            name,
            ...view,
            audience: isCheckout ? "person" : view.audience,
            module: view.render.mode === "client" ? view.render.module : null,
            path,
        });
    }

    /** Answer a view's or a scenario page's document, signing a visitor in first. */
    async #document(
        opened: {
            readonly request: Request;
            readonly url: URL;
            readonly page: Page;
            readonly policy: string;
        },
        shown: {
            readonly name: string;
            readonly categories: ViewDescription["categories"];
            readonly audience: ViewDescription["audience"];
            readonly entrypoint: string;
            readonly module: string | null;
            readonly stylesheets: readonly string[];
            readonly routes: readonly ViewRoute[];
            readonly path: string;
        },
    ): Promise<Response> {
        // read the page and what it shows
        const { request, url, page, policy } = opened;
        const { installation: found } = page;
        const { base } = page.mount;
        const { name } = shown;
        const view = shown;

        // send a person's page load of an app to its address in the shell
        const navigation = ViewState.navigation(request);
        const isScenario = name === SCENARIO_VIEW;
        if (
            view.audience === "person" &&
            navigation === "document" &&
            !isScenario &&
            (page.mount.kind === "origin" || page.mount.kind === "route")
        ) {
            return this.#redirect(url, page, view);
        }

        // sign a framed app's visitor in at its space's origin
        const isSignedOut = view.audience === "person" && page.visitor.kind !== "person";
        const asked = `${url.pathname}${url.search}`;
        if (isSignedOut && navigation === "frame" && !isScenario) {
            return await this.#signIn(url.origin, asked, page, { requested: [], prompt: "none" });
        } else if (isSignedOut && navigation === "frame") {
            throw MachineError.of(
                "FRAME_UNAUTHENTICATED",
                "authentication required: a framed scenario page opens signed in",
            );
        }
        // sign a visitor in
        else if (isSignedOut && navigation === "document") {
            return await this.#signIn(url.origin, asked, page, { requested: [] });
        }

        // refuse a path without a route in a public view
        if (view.audience !== "person" && !ViewDescription.matches(view, view.path)) {
            throw MachineError.of("ROUTE_NOT_FOUND", `route of '${view.path}' not found`);
        }

        // read the language a visitor without a profile prefers among the view's own
        const { visitor } = page;
        const own = await this.#views.catalogs(page.image, shown.entrypoint);
        const locales = [
            SOURCE_LOCALE,
            ...own.map(({ path }) => present(Catalog.at(path), `the catalog at '${path}'`).locale),
        ];
        const preferences = Locale.accepted(request.headers.get("accept-language") ?? "");
        const visit = await this.#visit(
            visitor,
            Locale.negotiate(preferences, locales) ?? SOURCE_LOCALE,
        );

        // mount the view for the person or an anonymous visitor
        const isLive = found.source.kind === "checkout";
        const { context, ...head } = await this.#documentHead(page, name, shown, visit);

        // answer a mounting Home the view's head
        if (request.headers.get("accept") === "application/json") {
            if (isLive || shown.module === null) {
                throw MachineError.of(
                    "MOUNT_BLOCKED",
                    `cannot mount view '${name}' of '${found.name}': only a built view has a module`,
                );
            }
            const home = await Installation.requireServed(this.#space.database, {
                spaceId: this.#space.id,
                installation: accountObject.HOME_INSTALLATION,
            });
            const link = url.searchParams.get(BUILD_PARAMETER);
            const { image: homeImage } = await this.#image(home);
            const current = await this.#space.link(homeImage);
            if (link !== current || found.trust === "untrusted") {
                throw MachineError.of(
                    "MOUNT_BLOCKED",
                    `cannot mount view '${name}' of '${found.name}': the space does not trust it, or Home's link '${link ?? "none"}' to the platform is not current`,
                );
            }

            // answer the head of the mount module
            const mounted = await this.#views.head(page.image, shown.module, base, "start");
            const answer: PageHead = {
                script: mounted.script,
                stylesheets: head.stylesheets.map((path) => new URL(path, url).href),
                preloads: mounted.preloads,
                ...(mounted.imports === undefined ? {} : { imports: mounted.imports }),
                context,
            };

            return Response.json(answer, { headers: { "cache-control": "no-store" } });
        }

        // prerender links to the sibling origins of the installation
        const [, ...below] = url.hostname.split(".");
        const port = url.port === "" ? "" : `:${url.port}`;
        const domain =
            page.mount.kind === "origin" || page.mount.kind === "route"
                ? new URL(`${url.protocol}//${below.join(".")}${port}`)
                : null;

        // embed the active trusted route's mount head in Home's HTML to avoid client round-trips
        const embedded =
            page.mount.kind === "space" && visitor.kind === "person" && !isLive
                ? await this.#embedMount(url, page, visitor, visit)
                : undefined;

        // send the document the view renders into
        const rendered = PageHead.document(
            context,
            head,
            FailurePage.templates(context.locale),
            domain,
            embedded,
        );
        const document = new Response(rendered.body, rendered);
        for (const [header, value] of Object.entries(this.#documentHeaders(url, policy))) {
            document.headers.set(header, value);
        }

        return request.method === "HEAD" ? new Response(null, document) : document;
    }

    /** Build the head of a page's own document, linking the live module or the bundle. */
    async #documentHead(
        page: Page,
        name: string,
        view: Pick<ViewDescription, "categories" | "entrypoint"> & {
            readonly module: string | null;
        },
        visit: Visit,
    ): Promise<PageHead & { readonly context: ViewContext }> {
        // read the catalogs of every shown app
        const { installation: found, image } = page;
        const { base } = page.mount;
        const isShell = page.mount.kind === "space";
        const own = await this.#views.catalogs(image, view.entrypoint);
        const apps = isShell ? await this.#appCatalogs(found) : [];
        const catalogs = new Map([...apps, ...own].map((file) => [file.path, file]));

        // describe the page with the preloads
        const root = isShell ? base : `${base}${ViewDescription.root(name, view)}`;
        const shown = { view: name, base, root };
        const context = await this.#context(found, image, shown, [...catalogs.values()], visit);
        const imports = view.module === null ? "static" : "start";
        const head =
            found.source.kind === "checkout"
                ? await this.#views.live(image, view, base, name)
                : await this.#views.head(image, view.entrypoint, base, imports);

        return { ...head, context };
    }

    /** Write the headers of a document under the policy of the app. */
    #documentHeaders(url: URL, policy: string): Record<string, string> {
        // let the page's own origin frame it, and another installation of its space that it names as its host
        const ancestors = OriginView.ancestors(url, this.#space.universe.pages);

        return {
            "cache-control": "no-store",
            "permissions-policy": policy,
            "supports-loading-mode": "credentialed-prerender",
            "content-security-policy": `frame-ancestors ${ancestors}`,
        };
    }

    /** Describe the pages a person can open offline. */
    async #pages(request: Request, url: URL, page: Page): Promise<Response> {
        // refuse a visitor
        const { visitor, installation: found } = page;
        if (visitor.kind !== "person") {
            throw MachineError.of(
                "PERSON_DENIED",
                "offline page is forbidden: only a signed-in person stores it",
            );
        }

        // read Home with the apps inside, else the untrusted app alone
        const { database, id } = this.#space;
        const isShell = page.mount.kind === "space";
        const installations = isShell ? await Installation.read(database.snapshot(), id) : [found];
        const served = installations.filter(
            (each) =>
                each.current !== null &&
                each.source.kind !== "checkout" &&
                (each.trust === "untrusted") !== isShell,
        );

        // leave out the apps the person may not open
        const person = {
            sub: schema.identifier("user").parse(visitor.subject.id),
            credential: visitor.credential,
        };
        const opens = await Promise.all(
            served.map(
                async (each) =>
                    each.id === found.id || (await this.#isOpen(person, each, page.linkSecrets)),
            ),
        );
        const stored = served.filter((_, index) => opens[index] === true);

        // describe the app of the page first
        const visit = await this.#visit(visitor);
        const ordered = stored.toSorted(
            (left, right) => Number(right.id === found.id) - Number(left.id === found.id),
        );
        const settled = await Promise.allSettled(
            ordered.map((each) => this.#offlinePage(url, page, each, visit)),
        );
        const pages = settled.flatMap((each) => (each.status === "fulfilled" ? [each.value] : []));

        // report each failed app
        const { telemetry } = this.#space.machine.environment;
        const instruments = TelemetryScope.of(import.meta.destack.package, telemetry);
        for (const each of settled) {
            if (each.status === "rejected") {
                instruments.captureException(each.reason);
            }
        }
        const set: OfflinePageSet = {
            user: visitor.subject,
            headers: this.#documentHeaders(url, await this.#policy(page)),
            // leave out a package without a view
            pages: pages.filter(({ views }) => Object.keys(views).length > 0),
            unavailable: ordered
                .filter((_, index) => settled[index]?.status === "rejected")
                .map(({ name }) => name),
        };

        // answer 304 when the device already stores this exact page set
        const body = JSON.stringify(set);
        const digest = await Digest.of(body, this.#space.machine.environment.crypto);
        const etag = `"${digest}"`;
        if (request.headers.get("if-none-match") === etag) {
            return new Response(null, {
                status: 304,
                headers: { etag, "cache-control": "no-store" },
            });
        }

        return new Response(body, {
            headers: { "content-type": "application/json", etag, "cache-control": "no-store" },
        });
    }

    /** Describe the client views of an app for offline use. */
    async #offlinePage(
        url: URL,
        page: Page,
        found: Installation,
        visit: Visit,
    ): Promise<OfflinePage> {
        // read the views of the app
        const { image, reader } = await this.#image(found);
        const views = ViewDescription.list(reader.manifest);
        const { base } = page.mount;
        const isShell = page.mount.kind === "space";
        const shell = isShell && found.id === page.installation.id && ViewDescription.home(views);
        const origin = isShell ? new URL(InstallationOrigin.sibling(url, found.name)) : url;

        // describe each view
        const locales = Locale.fallback(visit.language.locale, SOURCE_LOCALE);
        const described = await Promise.all(
            Object.entries(views).map(async ([name, view]) => {
                // leave out a static view
                if (view.render.mode !== "client") {
                    return undefined;
                }
                const { module } = view.render;
                const isDocument = !isShell || name === shell;
                const head = isDocument
                    ? await this.#documentHead(page, name, { ...view, module }, visit)
                    : await this.#mountHead(found, name, view, origin, visit);
                const { context, stylesheets } = present(head, `the head of view '${name}'`);
                const { catalogs } = present(context, `the context of view '${name}'`);

                // list the files of the view
                const path = isDocument ? view.entrypoint : module;
                const addresses = await this.#views.addresses(image, path, base);
                const root = `${isDocument ? url.origin : origin.origin}${isDocument ? base : ""}`;
                const files = [
                    ...addresses.filter((each) => !each.endsWith(".css")),
                    ...stylesheets,
                    ...catalogs
                        .filter(({ locale }) => locales.includes(locale))
                        .map((each) => CatalogSet.url(root, each)),
                ];

                return {
                    name,
                    files: files.map((each) => new URL(each, url).href),
                    view: {
                        mode: isDocument ? ("document" as const) : ("mount" as const),
                        categories: view.categories,
                        routes: view.routes,
                        head: present(head, `the head of view '${name}'`),
                    },
                };
            }),
        );
        const client = described.filter((each) => each !== undefined);

        return {
            installation: found.name,
            views: Object.fromEntries(client.map(({ name, view }) => [name, view])),
            files: [...new Set(client.flatMap(({ files }) => files))],
        };
    }

    /** Send a page load of an app's view to its address at the origin of the space's Home. */
    async #redirect(
        url: URL,
        page: Page,
        view: {
            readonly name: string;
            readonly categories: ViewDescription["categories"];
            readonly path: string;
        },
    ): Promise<Response> {
        // find the space's origin on this machine
        const space = SpaceAddress.origin(await this.#address());
        const origin = this.#space.universe.space(space, this.#space.machine.origin);

        // write the view's path
        const root = ViewDescription.root(view.name, view);
        const path = ViewAddress.path({
            installation: page.installation.name,
            path: ViewPath.join(root, view.path),
        });
        const query = new URLSearchParams(url.search);
        query.delete(HOST_PARAMETER);
        const search = query.size === 0 ? "" : `?${query.toString()}`;

        return new Response(null, {
            status: 303,
            headers: { location: `${origin}${path}${search}`, "cache-control": "no-store" },
        });
    }

    /** Answer a checkout's static view at a path live: its page, or where the path moved. */
    async #site(
        request: Request,
        url: URL,
        page: Page,
        name: string,
        view: ViewDescription,
        headers: Readonly<Record<string, string>>,
    ): Promise<Response> {
        // render the path with the view's live module
        const { base } = page.mount;
        const rendered = await this.#gateway.render(page.installation.id, {
            view: name,
            url: url.href,
            head: await this.#views.live(page.image, view, base, name),
        });

        // send a moved path below the mount's base, under the site's headers
        const answered = new Response(rendered.body, rendered);
        const location = answered.headers.get("location");
        if (location !== null) {
            answered.headers.set("location", OriginView.location(`${base}${location}`));
        }
        for (const [header, value] of Object.entries(headers)) {
            answered.headers.set(header, value);
        }

        return request.method === "HEAD" ? new Response(null, answered) : answered;
    }

    /** Serve a bundle's file, unchanging at its address, refusing one the space lacks. */
    async #bundled(
        request: Request,
        pathname: string,
        bundled: OriginFile | undefined,
        policy: string,
    ): Promise<Response> {
        // refuse a file no bundle has
        if (bundled === undefined) {
            throw MachineError.of("VIEW_NOT_FOUND", `file '${pathname}' of the pages not found`);
        }

        const headers = { "cache-control": IMMUTABLE, "permissions-policy": policy };

        return await bundled.answer(request, headers, this.#space.machine.environment);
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
        const asset = await this.#views.describe(
            page.image,
            BuildBundle.published(name),
            () => this.#mounts(page),
            () => this.#revisions(page),
        );
        const headers = { "cache-control": IMMUTABLE, "permissions-policy": policy };

        return await asset.answer(request, headers, this.#space.machine.environment);
    }

    /** Find a catalog of a page: its own, a package's its views import, or an app's beside it. */
    async #catalog(page: Page, path: string): Promise<OriginFile | undefined> {
        // take the page's own
        const at = Catalog.at(path);
        if (at === undefined) {
            return undefined;
        } else if (at.dependency === undefined) {
            const { reader } = page;
            const own = (await reader.files()).find((each) => each.path === path);

            return own && new OriginFile(own, () => reader.load(own.path));
        }

        // take a package's from the page's bundle
        const { dependency, locale } = at;
        const bundled = await this.#views.find(
            page.image,
            BuildBundle.catalog({ package: dependency, locale }),
        );
        if (bundled !== undefined) {
            return bundled;
        }

        // take an app's own
        const app = await this.#installed(dependency);
        const listed = Catalog.path({ package: dependency, locale }, dependency);
        const served = (await app?.files())?.find((each) => each.path === listed);

        return app && served && new OriginFile(served, () => app.load(served.path));
    }

    /** Write the catalogs a page asks for as one JSON array. */
    async #catalogsAt(page: Page, paths: readonly string[]): Promise<OriginFile> {
        // read each catalog
        const listed = await Promise.all(
            paths.map(async (path) => ({ path, found: await this.#catalog(page, path) })),
        );
        const found = listed.flatMap(({ path, found: each }) =>
            each === undefined ? [] : [{ path, served: each }],
        );
        const decoder = new TextDecoder();
        const texts = await Promise.all(
            found.map(async ({ served }) => decoder.decode(await served.load())),
        );

        // describe them as one file by the digest its address gives
        const bytes = new TextEncoder().encode(`[${texts.join(",")}]`);
        const digest = await CatalogSet.digest(
            found.map(({ path, served }) => ({ path, digest: served.file.digest })),
            this.#space.machine.environment.crypto,
        );
        const file = {
            path: "catalogs.json",
            mediaType: "application/json",
            size: bytes.byteLength,
            digest,
        };

        return new OriginFile(file, async () => bytes);
    }

    /** List the catalogs of the space's apps, whose messages its shell shows. */
    async #appCatalogs(
        shell: Pick<Installation, "packageId">,
    ): Promise<Pick<PackageFile, "path" | "digest">[]> {
        // take each app the space serves
        const { database, id } = this.#space;
        const installations = await Installation.read(database.snapshot(), id);
        const served = installations.filter((each) => each.current !== null);

        // list the catalogs of each build once
        const listed = await Promise.all(
            served.map(async (each) => {
                const { image, reader } = await this.#image(each);

                return await this.#catalogs.read(`${image} ${shell.packageId}`, async () =>
                    (await reader.files()).flatMap((file) => {
                        // leave out other files, and the catalogs of its dependencies
                        const at = Catalog.at(file.path);
                        if (at === undefined || at.dependency !== undefined) {
                            return [];
                        }

                        // write its path below the app's package
                        const catalog = { package: each.packageId, locale: at.locale };

                        return [
                            { path: Catalog.path(catalog, shell.packageId), digest: file.digest },
                        ];
                    }),
                );
            }),
        );

        return listed.flat();
    }

    /** Write the Permissions Policy of an installation's pages from its capabilities. */
    async #policy(page: Page): Promise<string> {
        const description = await PackageDescription.of(page.reader);

        return Sandbox.policy(PackageDescription.sandbox(description));
    }

    /** Open a session of a page's person through the installation. */
    #session(page: Page, person: VisitorPerson): Session {
        // exchange the person's token for each package and space called
        const actor = this.#actor(page);
        const credential: Credential = {
            authorize: async (request, audience, { partition }) => {
                // present the links the person opened the page by to the page's own space
                if (partition === this.#space.id) {
                    return copyRequest(request, {
                        headers: OriginSigner.linked(request.headers, page.linkSecrets),
                    });
                }

                // exchange the token for the package and another space
                const scope =
                    partition === undefined
                        ? {}
                        : { scope: schema.identifier("space").parse(partition) };

                return bearer(
                    request,
                    await this.#gateway.exchange(actor, person, { audience, ...scope }),
                );
            },
        };

        // send through this space
        const { machine, universe } = this.#space;

        return new Session(credential, {
            universe: universe.origin,
            send: (sent) =>
                this.#send(sent, (audience) =>
                    this.#gateway.act(actor, person, { audience, scope: this.#space.id }),
                ),
            bookmark: new Bookmark(),
            environment: machine.environment,
        });
    }

    /** Send a session's call, one to a package of the space in this process. */
    #send(
        sent: Request,
        vouch?: (audience: PackageId) => Promise<Authentication>,
    ): Promise<Response> {
        // take a call below the space's mount
        const { id, machine } = this.#space;
        const mount = SpaceMount.url(machine.origin, id);
        const below = sent.url.startsWith(`${mount}/`) ? sent.url.slice(mount.length) : undefined;
        const mounted =
            below === undefined
                ? undefined
                : PackageMount.of(copyRequest(sent, {}, new URL(below, machine.origin).href));

        // hand it to the package, and send any other
        if (mounted === undefined) {
            return machine.send(sent);
        }
        const audience = PackageId.parse(mounted.packageId);

        return vouch === undefined
            ? this.#space.call(audience, mounted.request)
            : this.#space.call(audience, mounted.request, () => vouch(audience));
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
        call: Request,
    ): Promise<Authentication | undefined> {
        // act as a person through the installation that sends the call
        const { visitor } = page;
        if (visitor.kind === "person") {
            const { actor, subject } = await this.#sender(call, page);

            return await this.#gateway.act(actor, subject, { audience, scope: this.#space.id });
        }

        // tell anonymous visitors apart by their address
        const key = await this.#sessions.visitorKey(request);
        const now = this.#space.machine.environment.clock.now();

        return key === undefined
            ? undefined
            : Authentication.visitor(key, audience, now, SESSION_SECONDS * 1000);
    }

    /** Store a link's secret in the origin's cookie, dropping it from the address. */
    async #link(request: Request, url: URL, secret: string, mount: ViewMount): Promise<Response> {
        // refuse a route
        if (isRoute(mount)) {
            throw MachineError.of(
                "INSTALLATION_ORIGIN_DENIED",
                "link is forbidden: a route serves anonymous visitors, so open links at the installation's origin",
            );
        }

        // refuse a malformed secret, then store it with the newest others once
        await LinkSecret.digest(secret, this.#space.machine.environment.crypto);
        const others = OriginSigner.linkSecrets(request, url).filter((each) => each !== secret);
        const secrets = [...others, secret].slice(-MAX_LINKS);

        // send the visitor on without it, out of the address and its referrers
        url.searchParams.delete(LINK_PARAMETER);

        return new Response(null, {
            status: 303,
            headers: [
                ["location", OriginView.location(`${url.pathname}${url.search}`)],
                ["cache-control", "no-store"],
                ...new OriginCookie(LINK_COOKIE, url).write(secrets.join(".")),
            ],
        });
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
    readonly visitor: Visitor;
    /** The session of the installation mounted in Home that sends the request, if one does. */
    readonly sender: string | undefined;
    /** The secrets of the links the visitor opened the page by. */
    readonly linkSecrets: readonly string[];
    /** Where the page's pages sit, and the view and object a route fixes. */
    readonly mount: ViewMount;
}

/** Where an origin's pages sit: at an origin, or below a route. */
export type ViewMount =
    | {
          /** The mount serves every view at the installation's origin. */
          readonly kind: "origin";
          /** The path the pages serve below, empty at an origin. */
          readonly base: string;
      }
    | {
          /** The mount serves the space's shell at every path of its origin. */
          readonly kind: "space";
          /** The path the shell serves below, empty at an origin. */
          readonly base: string;
      }
    | {
          /** The mount serves every view below a route. */
          readonly kind: "route";
          /** The path the pages serve below. */
          readonly base: string;
      }
    | {
          /** The mount serves one view below a route. */
          readonly kind: "view";
          /** The path the view serves below. */
          readonly base: string;
          /** The view. */
          readonly view: string;
      };

/** A person a page serves, within the session or client that launched it. */
type VisitorPerson = ExchangeSubject & {
    /** The kind of visitor. */
    readonly kind: "person";
    /** The person's session or client that launched the page. */
    readonly credential: PersonCredential;
};

/** Who a page serves: a person, or an anonymous, outdated or revoked visitor. */
type Visitor =
    | VisitorPerson
    | { readonly kind: "outdated" }
    | { readonly kind: "revoked" }
    | { readonly kind: "anonymous" };

/** A visit: the visitor, the language and the space. */
interface Visit {
    /** The visitor. */
    readonly visitor: Visitor;
    /** The language and time zone the view renders in. */
    readonly language: Pick<ViewContext, "locale" | "timeZone">;
    /** The space. */
    readonly space: Pick<accountObject.Space, "name" | "scope">;
    /** The space's account. */
    readonly owner: Pick<accountObject.Account, "handle">;
}

/** The anonymous visitor, whom a route and an origin without a session serve. */
const ANONYMOUS_VISITOR: Visitor = { kind: "anonymous" };

/** The visitor holding a session of an earlier revision. */
const OUTDATED_VISITOR: Visitor = { kind: "outdated" };

/** The visitor holding a session the universe revoked. */
const REVOKED_VISITOR: Visitor = { kind: "revoked" };

/** The mount of an installation's own origin, its pages at the root. */
export const ORIGIN_MOUNT: ViewMount = { kind: "origin", base: "" };

/** The mount of a space's own origin, the shell at the root. */
export const SPACE_MOUNT: ViewMount = { kind: "space", base: "" };

/** A sign-in an origin started at the issuer, remembered by its cookie until it returns. */
const SignInAttempt = schema.object({
    /** The value the issuer returns, binding the return to this browser (RFC 6749 10.12). */
    state: schema.string().min(1),
    /** The PKCE verifier the authorization's challenge commits to. */
    verifier: schema.string().min(43).max(128),
    /** The path and query the person asked for. */
    path: schema.string().startsWith("/"),
    /** The permissions the page's calls request beyond what its view asks. */
    requested: schema.array(PermissionReference),
    /** The confirmation the page waits for, absent where it waits for none. */
    confirmation: schema.uuid().exactOptional(),
    /** When the attempt lapses, in seconds since the epoch (RFC 7519 exp). */
    exp: schema.number().int(),
});
/** A sign-in an origin started and waits for. */
type SignInAttempt = schema.Infer<typeof SignInAttempt>;

/** A person's session at an installation's origin: their grant and their session at the space. */
const OriginSession = schema.object({
    /** The person (RFC 7519 sub). */
    sub: schema.identifier("user"),
    /** The person's session at the space. */
    credential: schema.identifier("space-session"),
    /** The person's grant to the installation. */
    grant: schema.identifier("grant"),
    /** The installation whose origin sets the session. */
    installation: schema.identifier("installation"),
    /** The installation's applied revision at launch, the package of which asked for the grant. */
    revision: schema.identifier("installation-revision").nullable(),
    /** When the session expires, in seconds since the epoch (RFC 7519 exp). */
    exp: schema.number().int(),
});
/** A person's session at an installation's origin. */
type OriginSession = schema.Infer<typeof OriginSession>;

/** A person's grant to an installation, within the credential they gave it with. */
const PersonGrant = OriginSession.omit({ exp: true }).extend({
    /** What the person signed in by, or their session at the space. */
    credential: PersonCredential,
});
/** A person's grant to an installation, within the credential they gave it with. */
type PersonGrant = schema.Infer<typeof PersonGrant>;

/** Home's authorization code: the app's session, bound to its PKCE challenge. */
const AuthorizationCode = schema.object({
    /** The app's session the code redeems for. */
    session: PersonGrant,
    /** The PKCE challenge the app's redemption proves (RFC 7636 4.6). */
    challenge: schema.string().min(43).max(128),
    /** The callback the code returns to (RFC 6749 4.1.3). */
    redirect: schema.url(),
    /** When the code expires, in seconds since the epoch (RFC 7519 exp). */
    exp: schema.number().int(),
});

/** An app's authorization request at its space's Home (RFC 6749 4.1.1, RFC 7636 4.3). */
const AuthorizationRequest = schema.looseObject({
    /** The code flow. */
    response_type: schema.literal("code"),
    /** The app's origin. */
    client_id: schema.url(),
    /** The app's callback. */
    redirect_uri: schema.url(),
    /** The URL of the view the app opens (RFC 8707 2). */
    resource: schema.url(),
    /** The value Home returns, binding the return to the app's attempt. */
    state: schema.string().min(1),
    /** The S256 hash of the app's verifier. */
    code_challenge: schema.string().min(43).max(128),
    /** The hash of the challenge. */
    code_challenge_method: schema.literal("S256"),
    /** The app's ask to answer without showing its person a page (OpenID Connect Core 3.1.2.1). */
    prompt: schema.literal("none").exactOptional(),
});

/** Tell whether a mount sits below a route, whose visitors are anonymous. */
function isRoute(mount: ViewMount): boolean {
    return mount.kind === "route" || mount.kind === "view";
}

/** Write the reload event with its data. */
function reloadFrame(data: string): string {
    return `event: ${RELOAD_EVENT}\ndata: ${data}\n\n`;
}
