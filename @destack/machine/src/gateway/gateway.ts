import { AccessContext } from "@destack/access";
import { MCP_PACKAGE_ID, McpServer, SpaceMcpBackend } from "@destack/mcp";
import { MCP_PATH, MCP_READONLY_PATH, StreamableHttp } from "@destack/mcp/http";
import type { ServerRuntime } from "@destack/package/runtime";
import { installation, type Endpoint, Instance, Installation } from "@destack/installation/object";
import type { RenderRequest } from "@destack/view/declare";
import { ACCESS_HEADER, type Voucher } from "@destack/object/server";
import { ViewState } from "@destack/view/declare";
import * as accountObject from "@destack/account/object";
import { ConsentRequest } from "@destack/account/authentication";
import { ROUTE_HEADER, SOCKET_HEADER, SOCKET_INSTANCE_HEADER } from "@destack/object/workload";
import { OTLP_EXPORT_BYTES, OtlpExport, OtlpSignal } from "@destack/telemetry/otlp";
import {
    DeclarationName,
    OriginPath,
    SpacePath,
    PackageId,
    PackageName,
    PackageVersion,
    WorkloadPath,
} from "@destack/package";
import {
    canonicalize,
    type Digest,
    type Identifier,
    present,
    schema,
    Version,
} from "@destack/schema";
import {
    CallError,
    CallFrame,
    Egress,
    Answer,
    type HandlerRequest,
    InstallationBindingSpec,
    InstallationKind,
    InstallationMount,
    DURABLE_PUBLICATION,
    type Package,
    PackageMount,
    ScopePath,
    Shape,
    RequestBody,
    SpaceMount,
    VERSION_HEADER,
} from "@destack/object";
import { PeerCall } from "./peer.ts";
import { OriginView } from "./view.ts";
import { ScopePrimary } from "./primary.ts";
import accountPackage from "@destack/account/package";
import {
    Bearer,
    Exchange,
    type ExchangeSubject,
    TOKEN_LIFETIME_MILLISECONDS,
    TokenCache,
} from "@destack/access/token";
import { LAG_MILLISECONDS } from "@destack/access/authorizer";
import { and, Bucket, eq } from "@destack/db";
import { Stack } from "@destack/package/stack";
import { Authentication, Caller, CALLER_HEADER, Contact, Grant, principal } from "@destack/access";
import {
    BearerProtocol,
    copyRequest,
    Deadline,
    Forwarded,
    HttpMethod,
    WebSocketUpgrade,
} from "@destack/environment";
import type { SpacePartition } from "../space/partition.ts";
import { BucketKind } from "@destack/bucket";
import { S3_PACKAGE } from "@destack/bucket/s3";
import { ConnectionKind, ConnectionSpec } from "@destack/connection/declare";
import connectionPackage from "@destack/connection/client";
import type { ConnectionLease } from "@destack/connection/object";
import { ConnectionRequest } from "@destack/connection/client";
import installationPackage from "@destack/installation/package";
import { InstallationError } from "@destack/installation/error";
import {
    EgressCaller,
    type InstanceSpec,
    type Runtime,
    type WorkloadResource,
} from "../runtime/runtime.ts";
import { ReplicaSet, Scope, Subject } from "@destack/sync";
import { ORIGIN_MOUNT, Origin, SPACE_MOUNT, type ViewMount } from "./origin.ts";
import { MachineError } from "../error/index.ts";
import { Failure } from "@destack/error";
import { InstallationOrigin, S3Origin, SpaceAddress, SpaceOrigin } from "@destack/account/address";
import { RouteRequest } from "./route.ts";
import { PartitionRequest } from "../space/route.ts";

/** The milliseconds a caller waits for a deploying installation: an instance starts in seconds. */
const DEPLOYMENT_RETRY_MILLISECONDS = 1000;

/** The limit of the calls of spaces past a throttling entitlement, keyed by space. */
const EXCEEDED_LIMIT = "gateway:exceeded";

/** The calls a space past its throttling entitlement takes: one each second. */
const EXCEEDED_RATE = { count: 1, every: 1000 } as const;

/** The calls such a space takes at once after a quiet spell, a page load's worth. */
const EXCEEDED_BURST = 20;

/** The largest call body the egress buffers to resend to a moved scope's new machine. */
const MAX_RESENT_BODY_BYTES = 1024 * 1024;

/** Where an address a workload calls leads. */
export type Destination =
    | {
          /** An installation's package served by this machine's instances. */
          readonly kind: "installation";
          /** The space of the installation, which the call targets. */
          readonly scope: Identifier<"space">;
          /** The installation. */
          readonly installationId: Identifier<"installation">;
          /** The installation's package, receiving the call. */
          readonly audience: PackageId;
          /** The path below the installation, the mount of the package called first. */
          readonly path: string;
      }
    | {
          /** A package this machine mounts itself, such as vault. */
          readonly kind: "package";
          /** The package receiving the call. */
          readonly audience: PackageId;
          /** Serve the call, each of its calls as the caller a voucher vouches for. */
          readonly fetch: (request: Request, voucher: Voucher) => Promise<Response>;
      }
    | {
          /** An external API a connection applies its credential to. */
          readonly kind: "external";
          /** The API's base URL. */
          readonly url: string;
          /** Apply the connection's current credential to the call. */
          readonly apply: (request: Request) => Promise<ConnectionRequest>;
      }
    | {
          /** A package the universe serves, called with a signed token bound to no space. */
          readonly kind: "universe";
          /** The package's URL. */
          readonly url: string;
          /** The package receiving the call. */
          readonly audience: PackageId;
      }
    | {
          /** A package another origin serves, called with a signed token. */
          readonly kind: "remote";
          /** The space the call targets. */
          readonly scope: Identifier<"space">;
          /** The package's URL. */
          readonly url: string;
          /** The package receiving the call. */
          readonly audience: PackageId;
      };

/** Where an exchanged token is bound: a package, in a space or outside any. */
export interface ExchangeTarget {
    /** The receiving package. */
    readonly audience: PackageId;
    /** The space the token is bound to, absent for a package of the universe. */
    readonly scope?: Identifier<"space">;
    /** What the token lets its caller do: read alone, absent for whatever its caller may. */
    readonly access?: "read";
}

/** How a machine acts for the subjects of its installations' calls under their grants. */
export interface TokenExchange {
    /** Exchange an installation's token for its subject's under their grant (RFC 8693). */
    readonly exchange: (
        installation: Subject,
        asked: ExchangeSubject,
        target: ExchangeTarget,
    ) => Promise<string>;
    /** Verify a token the universe exchanged, as its caller. */
    readonly verify: (token: string, target: ExchangeTarget) => Promise<Authentication>;
}

/** A space's gateway: every call into and out of its installations, their origins and telemetry. */
export class Gateway {
    /** The origins of the space's installations, serving their views' pages. */
    readonly #originServer: Origin;
    /** The space the gateway serves. */
    readonly #space: SpacePartition;
    /** The runtimes running the space's instances, by server runtime. */
    readonly #runtimes: ReadonlyMap<string, Runtime>;
    /** How the space acts for its installations' subjects under their grants. */
    readonly #tokens: TokenExchange;
    /** The stack resolver of each installation's served build, read at its first exception. */
    readonly #stacks = new Map<
        Identifier<"installation">,
        { readonly manifest: Digest; readonly stack: Promise<Stack | undefined> }
    >();

    /** Serve a space's installations through its machine's runtimes. */
    constructor(space: SpacePartition) {
        // set the space and the runtimes by name
        this.#space = space;
        this.#runtimes = new Map(space.machine.runtimes.map((runtime) => [runtime.name, runtime]));
        this.#tokens = Gateway.#exchange(space);

        // serve the installations' origins through the gateway
        this.#originServer = new Origin(space, this);
    }

    /** List the packages the space's store serves now. */
    async #packages(): Promise<readonly Package[]> {
        const { store } = await this.#space.ready();

        return store.packages.map((served) => served.package);
    }

    /** Exchange tokens for the installations' subjects at the universe, reusing live ones. */
    static #exchange(space: SpacePartition): TokenExchange {
        // reuse the tokens exchanged for installations' subjects while most of their life remains
        const exchanged = new TokenCache();
        const { clock } = space.machine;

        return {
            exchange: async (acting, asked, target) => {
                // exchange again once the person signed in again
                const { credential, subject } = asked;
                const session =
                    credential !== undefined && accountObject.spaceSession.identifies(credential)
                        ? await accountObject.SpaceSession.find(space.database.snapshot(), {
                              user: accountObject.user.identifier(subject.id),
                              space: space.id,
                              credential,
                          })
                        : undefined;
                const assurance = session?.assurance ?? null;
                const key = canonicalize({ acting, asked, target, assurance });

                return await exchanged.token(key, clock.now(), () =>
                    space.identityOf(acting).exchange(target.audience, {
                        subject: asked.subject,
                        ...(target.scope === undefined ? {} : { partition: target.scope }),
                        ...(asked.grants.length === 0 ? {} : { grants: asked.grants }),
                        ...(asked.credential === undefined ? {} : { credential: asked.credential }),
                        ...(target.access === undefined ? {} : { access: target.access }),
                    }),
                );
            },
            verify: (token, target) =>
                space.machine.verifier.verify(token, {
                    audience: target.audience,
                    ...(target.scope === undefined ? {} : { partition: target.scope }),
                    now: clock.now(),
                }),
        };
    }

    /** Serve a request to the space: its routes, origins, package mounts and installations. */
    async serve(request: Request, voucher?: Voucher): Promise<Response> {
        try {
            // serve MCP Streamable HTTP and RFC 9728 protected resource metadata
            const pathname = new URL(request.url).pathname;
            if (StreamableHttp.handles(pathname)) {
                await this.#space.start();
                await this.#space.ready();

                return await this.#mcp(request, voucher);
            }

            // serve an installation's or the space's origin, whose pages wait for no start
            const host = this.#host(request);
            const paged = host === undefined ? undefined : await this.#origin(host, request);
            if (paged instanceof Response) {
                return paged;
            }

            // else serve a route below its mount once the space started
            await this.#space.start();
            await this.#space.ready();
            const routed = host === undefined ? await this.#route(request, voucher) : paged;
            if (routed instanceof Response) {
                return routed;
            }

            // serve a package of the space below its mount, else address the installation serving it
            const mounted = routed === undefined ? PackageMount.of(request) : undefined;
            const packageId =
                mounted === undefined ? undefined : PackageId.parse(mounted.packageId);
            const isOwn =
                mounted !== undefined &&
                (await this.#packages()).some((handle) => handle.id === packageId);
            if (mounted !== undefined && isOwn) {
                return await this.#space.call(
                    present(packageId, "the mounted package"),
                    mounted.request,
                    voucher,
                );
            } else if (packageId !== undefined) {
                const served = await this.#space.installation(packageId, request.signal);
                const installed = { spaceId: this.#space.id, installation: served.id, request };

                return await this.#installation(installed, voucher);
            }

            // hand anything else to the installations, else to the stack's own routes
            const forwarded = routed ?? request;

            return (
                (await this.#installations(forwarded, voucher)) ??
                (await this.#space.call(installationPackage.id, forwarded, voucher))
            );
        } catch (error) {
            // answer a request its caller aborted as closed by the client, and refuse any other, with why the space cannot start
            const failure = request.signal.aborted
                ? CallError.http("CLIENT_CLOSED_REQUEST", {
                      message: "the caller closed the request",
                      cause: error,
                  })
                : (this.#space.refusal ?? error);

            return this.refuse(request, failure);
        }
    }

    /** Serve MCP Streamable HTTP and RFC 9728 metadata for this space. */
    async #mcp(request: Request, voucher: Voucher | undefined): Promise<Response> {
        // authenticate via voucher or bearer token and serve live space objects
        const http = new StreamableHttp({
            authorizationServers: [this.#space.universe.issuer],
            authenticate: async (incoming, { isReadOnly }) => {
                // skip unauthenticated requests so StreamableHttp returns the RFC 9728 challenge
                const hasBearer = incoming.headers.get("authorization") !== null;
                if (voucher === undefined && !hasBearer) {
                    return undefined;
                }
                const mcpPath = isReadOnly ? MCP_READONLY_PATH : MCP_PATH;
                const resources = [
                    PackageId.resource(installationPackage.id),
                    PackageId.resource(MCP_PACKAGE_ID),
                    `${new URL(incoming.url).origin}${mcpPath}`,
                ];
                const authentication =
                    voucher === undefined
                        ? await this.#space.machine.authenticate(
                              incoming,
                              installationPackage.id,
                              this.#space.id,
                              resources,
                          )
                        : await voucher(incoming);
                if (authentication === undefined) {
                    return undefined;
                }
                const store = await this.#space.store();
                const origin = await this.#space.machine.directory.origin(this.#space.id);
                const spaceAddress =
                    origin === undefined ? this.#space.id : SpaceAddress.of(origin);
                const caller = AccessContext.authenticated(
                    authentication,
                    this.#space.machine.clock.now(),
                );
                const backend = new SpaceMcpBackend({
                    store,
                    spaceId: this.#space.id,
                    spaceAddress,
                    caller,
                    address: (subject) => this.#space.machine.directory.address(subject),
                    person: (handle) => this.#space.machine.directory.person(handle),
                });

                return new McpServer(backend, { isReadOnly });
            },
        });

        return await http.fetch(request);
    }

    /** Refuse a request with a failure's call error, a page load through its origin's page. */
    refuse(request: Request, error: unknown): Response {
        // record the failure on the active span, then refuse the request with it
        const failure = Failure.of(error);
        this.#space.machine.scope.span.current()?.setAttributes(Failure.attributes(failure));
        const { telemetry } = this.#space.machine.environment;
        const refusal = OriginView.refuse(request, error, telemetry);

        // log a page load's refusal, whose page leaves the failure's message out
        if (ViewState.navigation(request) !== undefined) {
            this.#space.machine.scope.log.info("destack.gateway.refused", {
                "http.response.status_code": refusal.status,
                "url.path": new URL(request.url).pathname,
                ...Failure.attributes(failure),
            });
        }

        return refusal;
    }

    /** Serve a routed request by its rule: a response, its views, its mount or another site. */
    async #route(request: Request, voucher: Voucher | undefined): Promise<Response | undefined> {
        // return the route's own response
        const routed = await RouteRequest.mount(
            this.#space.database,
            this.#space.id,
            request,
            (installationId) => this.#space.mounts(installationId),
        );
        if (routed === undefined) {
            return undefined;
        } else if (routed.kind === "response") {
            return routed.response;
        }
        // serve the installation's origin below the route's path, without the machine's headers
        else if (routed.kind === "origin") {
            return routed.respond(
                await this.#serveOrigin(
                    RouteRequest.strip(routed.request),
                    routed.installation,
                    routed.mount,
                ),
            );
        }
        // hand the mount its request
        else if (routed.kind === "mount") {
            const { installation: mounted, request: below } = routed;
            const installed = { spaceId: this.#space.id, installation: mounted, request: below };

            return routed.respond(await this.#installation(installed, voucher));
        }
        // send the request on to the other site
        else {
            return routed.respond(await this.#space.machine.send(routed.request));
        }
    }

    /** Address an installation origin's packages below its mount, else serve the origin. */
    async #origin(
        host: { readonly origin: InstallationOrigin; readonly mount: ViewMount },
        request: Request,
    ): Promise<Request | Response> {
        // refuse the digest of a name and branch, which names no installation here
        const { origin } = host;
        if (origin.digest !== undefined) {
            throw MachineError.of(
                "INSTALLATION_NOT_FOUND",
                `installation with digest '${origin.digest}' in '${SpaceAddress.of(origin)}' not found`,
            );
        }

        // answer a preflight whether the installation serves or not, so a page reads why it does not
        const preflight = Origin.preflight(request);
        if (preflight !== undefined) {
            return preflight;
        }

        // address its packages below their paths, else serve the origin
        const url = new URL(request.url);
        if (PackageMount.parse(url.pathname) !== undefined) {
            const found = await this.#space.waitServing(
                () =>
                    Installation.requireServed(this.#space.database, {
                        spaceId: this.#space.id,
                        installation: origin.name,
                    }),
                request.signal,
            );
            const mount = InstallationMount.url(request.url, this.#space.id, found.id);

            return copyRequest(request, {}, `${mount}${url.pathname}${url.search}`);
        }
        // serve any other path at the origin: its platform paths, build files and views
        else {
            return await this.#serveOrigin(request, origin.name, host.mount);
        }
    }

    /** Serve an installation's origin, accepting telemetry without a release. */
    async #serveOrigin(request: Request, reference: string, mount: ViewMount): Promise<Response> {
        // accept page telemetry without requiring a served release
        const below = OriginView.below(request, mount);
        if (OtlpSignal.at(new URL(below.url).pathname) !== undefined) {
            const served = await Installation.find(
                this.#space.database,
                this.#space.id,
                reference,
                "served",
            );
            const installationId = served?.id ?? (await this.#installationId(reference));

            return await this.#originServer.telemetry(request, mount, installationId, served);
        }

        // require the served installation for every other origin request, sharing why it does not serve
        const finding = this.#space.waitServing(
            () =>
                Installation.requireServed(this.#space.database, {
                    spaceId: this.#space.id,
                    installation: reference,
                }),
            request.signal,
        );
        const found = await finding.catch((error: unknown) => {
            if (request.signal.aborted) {
                throw error;
            }

            return Origin.share(this.refuse(request, error));
        });

        return found instanceof Response
            ? found
            : await this.#originServer.serve(request, found, mount);
    }

    /** Read an installation's identifier by identifier or name in this space, served or not. */
    async #installationId(reference: string): Promise<Identifier<"installation">> {
        // match the installation by identifier or name in this space
        const parsed = schema.identifier("installation").safeParse(reference);
        const keyed = parsed.success
            ? eq(installation.table.id, parsed.data)
            : eq(installation.table.name, reference);
        const [row] = await this.#space.database
            .select({ id: installation.table.id })
            .from(installation.table)
            .where(and(installation.inScope(this.#space.id), keyed));
        if (row === undefined) {
            throw InstallationError.of(
                "INSTALLATION_NOT_FOUND",
                `installation '${reference}' served by this machine in this space not found`,
            );
        }

        return schema.identifier("installation").parse(row.id);
    }

    /** Read the installation a request's host asks for, and the mount it serves at. */
    #host(
        request: Request,
    ): { readonly origin: InstallationOrigin; readonly mount: ViewMount } | undefined {
        // leave a request below an installation's mount to its route
        if (InstallationMount.of(request) !== undefined) {
            return undefined;
        }

        // read the host below the machine's domain, else below the spaces' domain
        const hostname = Forwarded.hostname(request);
        const domains = [this.#space.machine.domain, this.#space.universe.domains.space];
        for (const domain of domains) {
            // serve an installation at its origin
            const origin = InstallationOrigin.parse(hostname, domain);
            const space = SpaceOrigin.parse(hostname, domain);
            if (origin !== undefined) {
                return { origin, mount: ORIGIN_MOUNT };
            }
            // serve Home's shell at its space's origin
            else if (space !== undefined) {
                return { origin: SpaceOrigin.installation(space), mount: SPACE_MOUNT };
            }
        }

        return undefined;
    }

    /** Serve a request of the space's installations: calls, webhooks, sockets, telemetry, S3. */
    async #installations(
        request: Request,
        voucher: Voucher | undefined,
    ): Promise<Response | undefined> {
        // take the workloads' calls out, sockets and telemetry
        const url = new URL(request.url);
        const installed = InstallationMount.of(request);
        const isS3 =
            S3Origin.of(request, this.#space.machine.domain) !== undefined ||
            S3Origin.of(request, this.#space.universe.domains.space) !== undefined;
        // send an instance's call out
        if (url.pathname.startsWith(`${Egress.path}/`)) {
            return await this.egress(request);
        }
        // forward an instance's module runner to its checkout's development server
        else if (url.pathname.startsWith(`${OriginPath.development}/`)) {
            return await this.#development(request, url);
        }
        // answer an instance about its space's sockets
        else if (
            url.pathname === WorkloadPath.socket ||
            url.pathname.startsWith(`${WorkloadPath.socket}/`)
        ) {
            return await this.#sockets(request);
        }
        // take telemetry: an instance's by its secret, a page's or a machine's by its verified caller
        else if (url.pathname.startsWith(`${OriginPath.telemetry}/`)) {
            const verified = (await voucher?.(request)) ?? (await this.#signed(request));

            return await this.#telemetry(request, verified?.caller.subject);
        }
        // send a person's own tool's call through one of their connections, its credential applied
        else if (url.pathname.startsWith(`${SpacePath.connection}/`)) {
            return await this.#connect(url, request, await voucher?.(request));
        }
        // serve the buckets over S3 at the host their client signed, which a front door forwards
        else if (isS3) {
            const { start } = await this.#space.ready();

            return await start.s3.fetch(Forwarded.restore(request));
        }
        // serve a call or a webhook to an installation
        else if (installed !== undefined) {
            return await this.#installation(installed, voucher);
        }
        // answer nothing for any other request
        else {
            return undefined;
        }
    }

    /** Send a person's request through a connection of the space, below its resource, as them. */
    async #connect(
        url: URL,
        request: Request,
        authentication: Authentication | undefined,
    ): Promise<Response> {
        // require a person, and the connection the path names
        if (authentication === undefined) {
            throw MachineError.of(
                "CONNECTION_UNAUTHENTICATED",
                "authentication required: a call through a connection needs its caller",
            );
        }
        const [named = "", ...rest] = url.pathname
            .slice(SpacePath.connection.length + 1)
            .split("/");
        const id = schema.identifier("connection").parse(named);

        // lease its credential and resource as the person, and apply them below the resource
        const lease = await this.#lease(
            { scope: this.#space.id, id },
            authentication.caller.subject,
        );
        const below = new URL(`/${rest.join("/")}${url.search}`, url);
        const connectionRequest = await this.#apply(
            lease,
            copyRequest(request, {}, Gateway.#target(lease.resource, below)),
        );

        return this.#space.machine.send(connectionRequest.request, connectionRequest);
    }

    /** Lease a connection's credential and resource in its space, as the consumer. */
    async #lease(
        connection: { readonly scope: Identifier<"space">; readonly id: Identifier<"connection"> },
        consumer: Subject,
    ): Promise<ConnectionLease> {
        // call the connections' primary in the connection's space as the consumer
        const session = this.#space.session(this.#space.identityOf(consumer));
        const primary = session.client(connectionPackage, {
            partition: connection.scope,
            url: this.#space.machine.directory,
        });

        return primary.connection.lease({ scope: connection.scope, id: connection.id });
    }

    /** Apply a connection lease's credential to a call, at the machine's time. */
    #apply(lease: ConnectionLease, request: Request): Promise<ConnectionRequest> {
        const { clock, environment } = this.#space.machine;

        return ConnectionRequest.of(
            lease.protocol,
            lease.credential,
            request,
            clock.now(),
            environment.crypto,
        );
    }

    /** Answer an instance's request about its space's live sockets. */
    async #sockets(request: Request): Promise<Response> {
        const { hibernation } = this.#space.machine;
        if (hibernation === undefined) {
            throw MachineError.of(
                "SOCKETS_UNSUPPORTED",
                "a socket on this machine is not supported",
            );
        }

        return hibernation.answer(this.#instance(request).instanceId, request);
    }

    /** Verify a request's signed token toward the space's stack, absent for an instance secret. */
    async #signed(request: Request): Promise<Authentication | undefined> {
        const token = Bearer.read(request.headers);

        return token === undefined || Bearer.issuer(token) === undefined
            ? undefined
            : this.#space.machine.authenticate(request, installationPackage.id, this.#space.id);
    }

    /** Deliver a mount's request, a routed request or a call to an installation. */
    async #installation(
        mounted: NonNullable<ReturnType<typeof InstallationMount.of>>,
        voucher: Voucher | undefined,
    ): Promise<Response> {
        // count the request's bytes as they stream in, once the installation serving it is known
        const { database } = this.#space;
        const { traffic } = this.#space.machine;
        const served = await this.#space.waitServing(
            () => Installation.requireServed(database, mounted),
            mounted.request.signal,
        );
        const scope = Installation.space(served);
        const installationId = served.id;
        const request = traffic.countIngress(scope, installationId, mounted.request);
        const installed = { ...mounted, request };

        // hand an installation the space's store serves to its package there
        const isStored = (await this.#packages()).some((handle) => handle.id === served.packageId);
        if (isStored) {
            const answered = await this.#store(served, installed, voucher);

            return traffic.countEgress(scope, installationId, answered);
        }
        // ask the caller to wait for an installation of a package the machine ships, which the store serves once deployed
        else if (this.#space.machine.distribution.release(served.packageId) !== undefined) {
            throw InstallationError.of(
                "INSTALLATION_UNAVAILABLE",
                `installation '${served.name ?? installationId}' in this space is unavailable: not served yet`,
                { retryAfter: DEPLOYMENT_RETRY_MILLISECONDS },
            );
        }

        // hand a request at a mount its package declares to the newest deployment, as it speaks no release
        const path = new URL(installed.request.url).pathname;
        const own = PackageId.parse(served.packageId);
        const calls: Voucher = async (call) => {
            const each = { ...installed, request: call };

            return (await this.#authenticate(each, served, own, voucher)).authentication;
        };
        if (this.#isAdapted(served.id, own, path)) {
            const called = await this.#authenticate(installed, served, own, voucher);
            const answered = await this.#adapted(served.id, path, installed.request, {
                authentication: called.authentication,
                voucher: calls,
            });

            return traffic.countEgress(scope, installationId, answered);
        }

        // verify the caller for the installation's package and route the call to the deployment serving its release
        const called = await this.#authenticate(installed, served, own, voucher);
        const answered = await this.ingress(
            called.installation.id,
            path,
            installed.request,
            called.authentication,
            calls,
        );

        return traffic.countEgress(
            Installation.space(called.installation),
            called.installation.id,
            answered,
        );
    }

    /** Hand a request below an installation's mount to its package in the store. */
    async #store(
        served: Installation,
        installed: NonNullable<ReturnType<typeof InstallationMount.of>>,
        voucher: Voucher | undefined,
    ): Promise<Response> {
        // hand a call below its package's path or a protocol's the package implements over as its verified caller
        const packageId = PackageId.parse(served.packageId);
        const path = new URL(installed.request.url).pathname;
        const mounted = PackageMount.of(installed.request);
        const handle = (await this.#packages()).find((each) => each.id === packageId);
        await this.#space.start();
        const isServed =
            mounted !== undefined &&
            (mounted.packageId === packageId ||
                (handle !== undefined &&
                    this.#space.instance.implements(handle, mounted.packageId, mounted.request)));
        if (mounted === undefined || !isServed) {
            throw MachineError.of(
                "ROUTE_NOT_FOUND",
                `route '${path}' in the installation's package not found`,
            );
        }
        // verify each call the package serves, a connection's each on its own
        const audience = PackageId.parse(mounted.packageId);

        return this.#space.call(packageId, mounted.request, async (call) => {
            const called = { ...installed, request: call };

            return (await this.#authenticate(called, served, audience, voucher)).authentication;
        });
    }

    /** Verify an installation's caller for a package it serves, taking one handed verified. */
    async #authenticate(
        installed: NonNullable<ReturnType<typeof InstallationMount.of>>,
        served: Installation,
        audience: PackageId,
        voucher: Voucher | undefined,
    ) {
        // verify another space's installation by its space's token
        const { request } = installed;
        const peer = PeerCall.of(request);
        if (peer !== undefined) {
            return peer.receive(this.#space, installed);
        }

        // take a caller vouched for the called package, else verify the request
        const handed = await voucher?.(request);
        const authentication =
            handed?.credential.audience === audience
                ? handed
                : await this.#space.machine.authenticate(request, audience, this.#space.id);

        return { installation: served, authentication };
    }

    /** Serve a call at its path below an installation, the mount of the package it calls first. */
    async ingress(
        installationId: Identifier<"installation">,
        path: string,
        request: Request,
        authentication: Authentication | undefined,
        voucher?: Voucher,
    ): Promise<Response> {
        // require the release the caller speaks
        const header = request.headers.get(VERSION_HEADER);
        const version = header === null ? undefined : Version.safeParse(header).data;
        if (version === undefined) {
            const message =
                header === null
                    ? `requires ${VERSION_HEADER}`
                    : `invalid ${VERSION_HEADER}: ${header}`;
            throw MachineError.of("VERSION_INVALID", message);
        }

        // pick the newest running deployment serving the version
        const serving = await this.#newest(
            installationId,
            (endpoint) =>
                Version.compare(version, endpoint.release) <= 0 &&
                (endpoint.since === undefined || Version.compare(endpoint.since, version) <= 0),
        );

        // count the request and limit it by the installation's space
        this.#space.machine.traffic.countRequest(serving.scope, installationId);
        await this.#limit(serving.scope);

        // forward the caller
        const runtime = this.#runtime(serving.runtime);
        const selected = PartitionRequest.header(request);

        // forward a large body or one of unknown length once, to the partition the call selects
        const resendable = await Gateway.#resendable(request);
        if (resendable === undefined) {
            return this.#forward(runtime, serving.instanceId, path, request, {
                authentication,
                voucher,
                partition: selected,
            });
        }

        // resend a small body once to the partition the store points to
        const { body } = resendable;
        const answered = await CallError.follow((misdirected) => {
            const partition =
                misdirected !== undefined && "partition" in misdirected
                    ? misdirected.partition
                    : selected;
            const call = copyRequest(request, { body });

            return this.#forward(runtime, serving.instanceId, path, call, {
                authentication,
                voucher,
                ...(partition === undefined ? {} : { partition }),
            });
        });

        return answered;
    }

    /** Forward a request to an instance, vouching for each call of a socket it accepts. */
    async #forward(
        runtime: Runtime,
        instanceId: Identifier<"instance">,
        path: string,
        request: Request,
        caller: {
            /** The request's verified caller, which an upgrade leaves to each of its calls. */
            readonly authentication: Authentication | undefined;
            /** The voucher of a socket's calls, absent for anonymous ones. */
            readonly voucher?: Voucher | undefined;
            /** The partition the request selects. */
            readonly partition?: string | undefined;
        },
    ): Promise<Response> {
        // forward a plain request with its caller, an upgrade without one
        const isUpgrade = WebSocketUpgrade.of(request) !== undefined;
        const forwarded = isUpgrade ? undefined : caller.authentication;
        const revocation = forwarded?.revocation;
        const sent =
            revocation === undefined
                ? request
                : new Request(request, { signal: AbortSignal.any([request.signal, revocation]) });
        const answer = await runtime.fetch(instanceId, path, sent, forwarded, caller.partition);

        // pass on an answer accepting no socket
        if (!answer.headers.has(SOCKET_HEADER)) {
            return answer;
        }

        // add the instance beside the acceptance, and vouch for each of the socket's calls
        const headers = new Headers(answer.headers);
        headers.set(SOCKET_INSTANCE_HEADER, instanceId);
        const accepted = new Response(answer.body, { status: answer.status, headers });
        if (caller.voucher !== undefined) {
            const host = present(this.#space.machine.hibernation, "the machine's sockets");
            host.vouch(accepted, request.url, caller.voucher);
        }

        return accepted;
    }

    /** Report whether a path below an installation is at a mount its package declares. */
    #isAdapted(
        installationId: Identifier<"installation">,
        packageId: PackageId,
        path: string,
    ): boolean {
        const mounted = PackageMount.parse(path);

        return (
            mounted !== undefined &&
            mounted.packageId === packageId &&
            this.#space
                .mounts(installationId)
                .some(
                    (mount) =>
                        mounted.path === mount.path || mounted.path.startsWith(`${mount.path}/`),
                )
        );
    }

    /** Forward a request at a mount to the newest running deployment, as its caller. */
    async #adapted(
        installationId: Identifier<"installation">,
        path: string,
        request: Request,
        caller: { readonly authentication: Authentication | undefined; readonly voucher: Voucher },
    ): Promise<Response> {
        const newest = await this.#newest(installationId, (endpoint) => endpoint.kind === "call");

        return this.#forward(
            this.#runtime(newest.runtime),
            newest.instanceId,
            path,
            request,
            caller,
        );
    }

    /** Run a handler in an installation's sandbox, at its newest handler instance. */
    async handle(
        installationId: Identifier<"installation">,
        request: HandlerRequest,
    ): Promise<Answer> {
        // pick the newest running instance of the handler workload
        const newest = await this.#newest(
            installationId,
            (endpoint) => endpoint.kind === "handler",
        );

        // send the request and read its answer, throwing a refusal
        const sent = new Request(`http://localhost${WorkloadPath.handler}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(request),
        });
        const answered = await this.#runtime(newest.runtime).deliver(
            newest.instanceId,
            WorkloadPath.handler,
            sent,
        );
        if (!answered.ok) {
            throw Failure.error(await Failure.read(answered));
        }

        return Answer.parse(await answered.json());
    }

    /** Render a static view's page in an installation's view workload. */
    async render(
        installationId: Identifier<"installation">,
        render: RenderRequest,
    ): Promise<Response> {
        // send the render to the store's process for an installation it serves there
        const sent = new Request(`http://localhost${WorkloadPath.view}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(render),
        });
        const local = await this.#space.views(installationId);
        if (local !== undefined) {
            return await local.fetch(sent);
        }

        // else pick the newest running instance of the view workload
        const newest = await this.#newest(installationId, (endpoint) => endpoint.kind === "view");

        // send the render and pass its page back
        return await this.#runtime(newest.runtime).deliver(
            newest.instanceId,
            WorkloadPath.view,
            sent,
        );
    }

    /** Find an installation's newest running deployment that serves a call, refusing none. */
    async #newest(
        installationId: Identifier<"installation">,
        serves: (endpoint: Omit<Endpoint, "instanceId">) => boolean,
    ): Promise<Endpoint> {
        // take the newest release among the running deployments that serve the call
        const endpoints = await this.#endpoints(installationId);
        const [newest] = endpoints
            .filter(serves)
            .toSorted((left, right) => Version.compare(right.release, left.release));
        if (newest !== undefined) {
            return newest;
        }

        // wait for an active deployment serving the call to run, as a cold start holds its requests
        const { database } = this.#space;
        const isPending = async () =>
            (await Instance.pending(database, installationId)).some(serves);
        if (await isPending()) {
            const { environment } = this.#space.machine;
            const deadline = Deadline.request(
                environment.telemetry.context.active(),
                environment.clock,
            );
            const waiting = database.log.waitUntil(
                async () =>
                    (await this.#endpoints(installationId)).some(serves) || !(await isPending()),
                deadline.signal,
            );

            // read the newest once it runs, else ask the caller to wait
            const isWaited = await waiting.then(
                () => true,
                (error: unknown) => {
                    if (!Deadline.isPassed(deadline.signal)) {
                        throw error;
                    }

                    return false;
                },
            );
            if (isWaited) {
                return await this.#newest(installationId, serves);
            }
        }

        // ask the caller to wait while the installation still deploys, else refuse
        const installed = await this.#space.database
            .snapshot()
            .read(installation.table)
            .findFirst({ where: { id: installationId } });
        if (installed !== undefined && installation.progress(installed) === "waiting") {
            throw MachineError.of(
                "DEPLOYMENT_UNAVAILABLE",
                `deployment of installation '${installationId}' is unavailable: starting`,
                { retryAfter: DEPLOYMENT_RETRY_MILLISECONDS },
            );
        }

        // refuse with the start failure of an instance that would serve it, else as served by none
        const failed = await Instance.failure(this.#space.database, installationId);
        if (failed !== undefined) {
            throw MachineError.of(
                "DEPLOYMENT_UNAVAILABLE",
                `deployment of installation '${installationId}' is unavailable: its instance is not ready: '${failed}'`,
            );
        }
        throw MachineError.of(
            "DEPLOYMENT_UNAVAILABLE",
            `deployment of installation '${installationId}' is unavailable: none running serves the call`,
        );
    }

    /** List the running instances serving an installation. */
    #endpoints(installationId: Identifier<"installation">): Promise<readonly Endpoint[]> {
        return Instance.endpoints(this.#space.database, installationId);
    }

    /** Limit a call into a space, refusing one past its throttling entitlement. */
    async #limit(scope: Identifier<"space">): Promise<void> {
        // read whether the space's throttling entitlement is exceeded, passing a space within it
        const throttled = accountObject.Space.throttled(
            await accountObject.Space.read(this.#space.database.snapshot(), scope),
        );
        if (throttled === undefined) {
            return;
        }

        // refuse a call past the space's tokens, saying how long until the next one
        const taken = await Bucket.take(this.#space.database, {
            name: EXCEEDED_LIMIT,
            key: scope,
            rate: EXCEEDED_RATE,
            burst: EXCEEDED_BURST,
            now: this.#space.machine.clock.now(),
        });
        if (taken.kind === "limited") {
            throw MachineError.of(
                "RATE_EXHAUSTED",
                `space '${scope}' exceeds its '${throttled}' entitlement and is rate-limited`,
                { retryAfter: taken.retryAfter },
            );
        }
    }

    /** Serve a workload's call to an address below the machine's egress as its installation. */
    async egress(request: Request): Promise<Response> {
        return await this.send(EgressCaller.of(this.#instance(request)), request);
    }

    /** Forward an instance's development request to its checkout, without its secret. */
    async #development(request: Request, url: URL): Promise<Response> {
        // read the installation the instance's secret proves, served or still starting
        const spec = this.#instance(request);
        const installed = present(
            await Installation.find(
                this.#space.database,
                this.#space.id,
                spec.installationId,
                "launchable",
            ),
            `the installation of instance '${spec.instanceId}'`,
        );

        // forward it as this machine
        const headers = new Headers(request.headers);
        headers.delete("authorization");

        return await this.#originServer.forwardDevelopment(
            new Request(request, { headers }),
            url,
            installed,
        );
    }

    /** Send an installation's call to an address below the egress, from an instance or a store. */
    async send(caller: EgressCaller, request: Request): Promise<Response> {
        // require an address
        const routed = Egress.of(request);
        if (routed === undefined) {
            throw MachineError.of(
                "EGRESS_ADDRESS_NOT_FOUND",
                "egress address of the request not found",
            );
        }

        // describe the call by its method and upgrade, noting the status answered
        const described = {
            "http.request.method": HttpMethod.of(request.method),
            "destack.egress.upgrade": WebSocketUpgrade.of(request) !== undefined,
        };
        let status = {};

        return this.#space.machine.scope.span(
            "destack.egress.send",
            { ...described, "destack.egress.address": routed.address },
            async (span) => {
                // send it, noting the status answered
                const response = await this.#sendRouted(caller, routed);
                status = { "http.response.status_code": response.status };
                span.setAttributes(status);

                return response;
            },
            { kind: "client", duration: { attributes: () => ({ ...described, ...status }) } },
        );
    }

    /** Send a routed call below the egress, without the caller's credentials. */
    async #sendRouted(
        caller: EgressCaller,
        routed: NonNullable<ReturnType<typeof Egress.of>>,
    ): Promise<Response> {
        // drop the caller's secret and identity claims, and the route only a machine marks
        const headers = new Headers(routed.request.headers);
        headers.delete("authorization");
        BearerProtocol.remove(headers);
        headers.delete(CALLER_HEADER);
        headers.delete("cookie");
        headers.delete(ROUTE_HEADER);

        // stream a large body or one of unknown length once
        const resendable = await Gateway.#resendable(routed.request);
        if (resendable === undefined) {
            return this.#send(caller, routed.address, copyRequest(routed.request, { headers }));
        }

        // buffer a small body for a second attempt
        const call = () => copyRequest(routed.request, { headers, body: resendable.body });

        // resolve the address again once the machine called answers misdirected
        return CallError.follow(() => this.#send(caller, routed.address, call()));
    }

    /** Read a request's body to send it again. */
    static async #resendable(
        request: Request,
    ): Promise<{ readonly body: ArrayBuffer | null } | undefined> {
        const length = request.headers.get("content-length");
        // resend an empty body
        if (request.body === null) {
            return { body: null };
        }
        // resend no unknown or large body
        else if (length === null || Number(length) > MAX_RESENT_BODY_BYTES) {
            return undefined;
        }

        return { body: await request.arrayBuffer() };
    }

    /** Address a request's path and query below a destination's URL. */
    static #target(base: string, url: URL): string {
        return `${base.replace(/\/$/u, "")}${url.pathname}${url.search}`;
    }

    /** Resolve an address an installation calls, and send the call as it or its subject. */
    async #send(caller: EgressCaller, address: string, sent: Request): Promise<Response> {
        // take off the exchange the call asks for
        const asked = Exchange.read(sent);
        const unasked = new Headers(sent.headers);
        Exchange.remove(unasked);
        const call = copyRequest(sent, { headers: unasked });

        // forward a call below a scope's path at the stack to the scope's primary, as the asked subject
        const url = new URL(call.url);
        const acting = principal.installation.reference(caller.scope, caller.installationId);
        const confinement = Gateway.#isRendering(caller) ? { access: "read" as const } : {};
        const scoped =
            address === installationPackage.name ? ScopePath.parse(url.pathname) : undefined;
        if (scoped !== undefined) {
            const primary = await this.primary(
                scoped.scope,
                acting,
                (request) => Exchange.read(request),
                confinement,
            );

            return await primary.forward(sent, url);
        }

        // resolve the address for the path called below it
        const destination = await this.resolve(caller, address, url.pathname);

        // call an external API with the connection's credential applied
        // TODO #Incomplete: apply connections to TCP protocols, such as SQL and SMTP with XOAUTH2, after launch
        if (destination.kind === "external") {
            const target = Gateway.#target(destination.url, url);
            const headers = new Headers(call.headers);
            const connectionRequest = await destination.apply(
                copyRequest(call, { headers }, target),
            );

            return this.#space.machine.send(connectionRequest.request, connectionRequest);
        }
        const target = {
            audience: destination.audience,
            ...Gateway.#scope(caller, destination),
            ...confinement,
        };
        const own = () =>
            Gateway.#authentication(caller, destination, this.#space.machine.clock.now());

        // serve an installation or package on this machine, as the caller or its asked subject
        if (destination.kind === "installation" || destination.kind === "package") {
            const voucher = async () =>
                asked === undefined ? own() : await this.vouch(acting, asked, target);

            return destination.kind === "installation"
                ? this.ingress(destination.installationId, destination.path, call, await voucher())
                : destination.fetch(call, voucher);
        }
        // call out with the installation's token, its subject's exchanged one, or none for anyone
        else {
            const headers = new Headers(call.headers);
            if (asked === undefined) {
                headers.set("authorization", `Bearer ${await this.#sign(own(), caller.scope)}`);
            } else if (!Caller.isAnonymous(asked)) {
                headers.set(
                    "authorization",
                    `Bearer ${await this.exchange(acting, asked, target)}`,
                );
            }
            const remote = Gateway.#target(destination.url, url);

            return this.#space.machine.send(copyRequest(call, { headers }, remote));
        }
    }

    /** Add the token a call to a remote address carries, as each connection call does. */
    async authorize(caller: EgressCaller, request: Request): Promise<Request> {
        // require an address
        const routed = Egress.of(request);
        if (routed === undefined) {
            throw MachineError.of(
                "EGRESS_ADDRESS_NOT_FOUND",
                "egress address of the request not found",
            );
        }

        // leave a call this machine serves, which it vouches for itself, and an external one, which its connection authenticates
        const { pathname } = new URL(routed.request.url);
        const destination = await this.resolve(caller, routed.address, pathname);
        if (destination.kind !== "remote") {
            return request;
        }

        // sign the installation's token for the remote machine
        const now = this.#space.machine.clock.now();
        const token = await this.#sign(
            Gateway.#authentication(caller, destination, now),
            caller.scope,
        );
        const headers = new Headers(request.headers);
        headers.set("authorization", `Bearer ${token}`);

        return new Request(request, { headers });
    }

    /** Resolve an address an installation calls, from an instance or its store. */
    async resolve(caller: EgressCaller, address: string, path: string): Promise<Destination> {
        // take a package the space serves for every workload as a caller verified here
        const served = (await this.#packages()).find((handle) => handle.name === address);
        if (served !== undefined) {
            return {
                kind: "package",
                audience: served.id,
                fetch: (request, voucher) => this.#space.call(served.id, request, voucher),
            };
        }

        // take a space's own packages at the machine serving the space
        const spaceAddress = schema.identifier("space").safeParse(address);
        const mount = PackageMount.parse(path);
        if (spaceAddress.success && mount !== undefined) {
            const located = await this.#space.machine.directory.locate(
                spaceAddress.data,
                this.#space.machine.clock.now(),
            );
            const url = SpaceMount.url(located.url, spaceAddress.data);

            // sign for the space's installation package, which receives every call of another space's installation
            return {
                kind: "remote",
                scope: spaceAddress.data,
                url,
                audience: installationPackage.id,
            };
        }

        // take an installation at its address: its object APIs from anyone, its procedures once bound
        const peer = Egress.installation(address);
        if (peer !== undefined) {
            // refuse a path below no package mount
            if (mount === undefined) {
                throw MachineError.of(
                    "PACKAGE_MOUNT_NOT_FOUND",
                    `package mount '${path}' of installation '${peer.name}' not found`,
                );
            }

            // take the installation, refusing one the caller neither is nor binds
            const destination = await this.#resolvePeer(peer.name, peer.spaceId, path);
            const isSelf =
                destination.kind === "installation" &&
                destination.installationId === caller.installationId &&
                destination.scope === caller.scope;
            if (!isSelf && !EgressCaller.binds(caller, peer, mount.path)) {
                throw MachineError.of(
                    "INSTALLATION_DENIED",
                    `installation '${peer.name}' is forbidden: unbound`,
                );
            }

            return destination;
        }

        // apply a bound connection's credential to calls below its resource, bound at its identifier
        const connection = caller.resources.find(
            (resource) => resource.kind === ConnectionKind.name && resource.reference === address,
        );
        if (connection !== undefined) {
            return this.#resolveConnection(caller, connection);
        }

        // serve a bucket the instance binds over S3 as its space
        const bucketId = schema.identifier("bucket").safeParse(address);
        if (bucketId.success) {
            return this.#resolveBucket(caller, bucketId.data);
        }

        // require an installation binding with the address and call the package it depends on
        const bound = caller.resources.find(
            (resource) => resource.kind === InstallationKind.name && resource.reference === address,
        );
        if (bound === undefined) {
            throw MachineError.of("ADDRESS_DENIED", `'${address}' is forbidden: unbound`);
        }
        const audience = InstallationBindingSpec.parse(bound.spec).package;

        return this.#resolveBound(caller, address, audience, path);
    }

    /** Resolve a bucket the instance binds to the machine's S3 server. */
    #resolveBucket(caller: EgressCaller, bucketId: Identifier<"bucket">): Destination {
        // refuse a bucket the instance binds none of, and a machine serving none
        const isBound = caller.resources.some(
            (resource) => resource.kind === BucketKind.name && resource.id === bucketId,
        );
        if (!isBound) {
            throw MachineError.of("BUCKET_DENIED", `bucket '${bucketId}' is forbidden: unbound`);
        }

        return {
            kind: "package",
            audience: S3_PACKAGE.id,
            fetch: async (request) => {
                // address the key path-style below the bucket, as the space's own access key
                const { start } = await this.#space.ready();
                const url = new URL(request.url);
                url.pathname = `/${bucketId}${url.pathname}`;

                return await start.s3.serve(copyRequest(request, {}, url.href), caller.scope);
            },
        };
    }

    /** Resolve a bound connection to its API, applying its credential as the installation's. */
    #resolveConnection(caller: EgressCaller, resource: WorkloadResource): Destination {
        // read the connection's API, the installation consuming it and the connection
        const { resource: url } = ConnectionSpec.pick({ resource: true })
            .loose()
            .parse(resource.spec);
        const consumer = principal.installation.reference(caller.scope, caller.installationId);
        const id = schema.identifier("connection").parse(resource.id);

        return {
            kind: "external",
            url,
            // lease the bound connection's credential as the installation, and apply it to the call
            apply: async (request) => {
                const lease = await this.#lease({ scope: caller.scope, id }, consumer);

                return this.#apply(lease, request);
            },
        };
    }

    /** Resolve a bound installation's address for a path below its package's path. */
    async #resolveBound(
        caller: EgressCaller,
        address: string,
        audience: PackageId,
        path: string,
    ): Promise<Destination> {
        // call a package of the universe at the universe's mount
        if (PackageName.safeParse(address).success) {
            const url = PackageMount.url(this.#space.universe.origin, audience);

            return { kind: "universe", url, audience };
        }

        // refuse an unknown name or another package and call one of the caller's space
        const name = DeclarationName.safeParse(address);
        const found = name.success
            ? await Installation.find(this.#space.database, caller.scope, name.data, "launchable")
            : undefined;
        if (found === undefined || found.packageId !== audience) {
            throw MachineError.of(
                "INSTALLATION_NOT_FOUND",
                `installation '${address}' of '${audience}' in '${caller.scope}' not found`,
            );
        }

        return {
            kind: "installation",
            scope: caller.scope,
            installationId: found.id,
            audience,
            path: `${PackageMount.path(audience)}${path}`,
        };
    }

    /** Resolve an installation in a space for a path below it. */
    async #resolvePeer(
        name: string,
        spaceId: Identifier<"space">,
        path: string,
    ): Promise<Destination> {
        // call an installation this machine serves in the space, by its name there
        const served = await Installation.find(this.#space.database, spaceId, name, "served");
        if (served !== undefined) {
            const audience = PackageId.parse(served.packageId);

            return {
                kind: "installation",
                scope: spaceId,
                installationId: served.id,
                audience,
                path,
            };
        }

        // call an installation the machine serving its space answers for
        const located = await this.#space.machine.directory.locate(
            spaceId,
            this.#space.machine.clock.now(),
        );

        return {
            kind: "remote",
            scope: spaceId,
            url: InstallationMount.url(located.url, spaceId, name),
            audience: installationPackage.id,
        };
    }

    /** Find a scope's primary: its store and a send signing each call as its subject. */
    async primary(
        scope: string,
        acting: Subject,
        subject: (call: Request) => ExchangeSubject | undefined,
        confinement: Pick<ExchangeTarget, "access">,
    ): Promise<ScopePrimary> {
        // call a space's stack at the machine serving it, else the account package at the universe
        const spaceId = schema.identifier("space").safeParse(scope);
        const { machine, universe } = this.#space;
        const located = spaceId.success ? await machine.locate(spaceId.data) : undefined;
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
                          located.url,
                      ).href,
                      home: { kind: "space" as const, origin: new URL(located.url).origin },
                  };

        // send each call as its subject, exchanging a person's token per package called
        return new ScopePrimary({ scope, ...reached }, async (sent, audience) => {
            // serve a space of this process through the machine, vouching for each call's subject
            const target = {
                audience,
                ...(spaceId.success ? { scope: spaceId.data } : {}),
                ...confinement,
            };
            if (located !== undefined && machine.isLocal(located.placement)) {
                return machine.serve(sent, async (call) => {
                    return await this.vouch(acting, Gateway.#subject(scope, subject(call)), target);
                });
            }

            // forward a socket, signing each of its calls as its subject
            if (WebSocketUpgrade.of(sent) !== undefined) {
                const bridge = present(machine.bridge, "the machine's socket bridge");

                return bridge.forward(sent, (frame) =>
                    CallFrame.rewrite(frame, sent.url, async (headers, call) => {
                        const asked = Gateway.#subject(scope, subject(call));
                        await this.#authorize(headers, acting, asked, target);
                    }),
                );
            }

            // send a request as its subject
            const headers = new Headers(sent.headers);
            await this.#authorize(headers, acting, Gateway.#subject(scope, subject(sent)), target);

            return machine.send(new Request(sent, { headers }));
        });
    }

    /** Sign a call's headers as its subject. */
    async #authorize(
        headers: Headers,
        acting: Subject,
        asked: ExchangeSubject,
        target: ExchangeTarget,
    ): Promise<void> {
        // take off the exchange the call asks for
        Exchange.remove(headers);

        // sign as a person with their exchanged token
        if (!Caller.isAnonymous(asked)) {
            headers.set("authorization", `Bearer ${await this.exchange(acting, asked, target)}`);
        }
        // confine an anonymous visitor to reads when asked
        else if (target.access === "read") {
            headers.set(ACCESS_HEADER, "read");
        }
    }

    /** Read whom a call to a scope acts for. */
    static #subject(scope: string, asked: ExchangeSubject | undefined): ExchangeSubject {
        if (asked === undefined) {
            throw MachineError.of(
                "SUBJECT_DENIED",
                `scope '${scope}' is forbidden: an installation cannot call it as itself`,
            );
        }

        return asked;
    }

    /** Exchange an installation's token for a subject's under its grant to it, at the universe. */
    exchange(acting: Subject, asked: ExchangeSubject, target: ExchangeTarget): Promise<string> {
        return this.#tokens.exchange(acting, asked, target);
    }

    /** Act for a subject under its grant, as the universe verifies them outside the space. */
    async act(
        acting: Subject,
        asked: ExchangeSubject,
        target: ExchangeTarget,
    ): Promise<Authentication> {
        // authenticate a person in this space by the rows it follows
        const person = await this.#person(acting, asked, target);
        if (person !== undefined) {
            return person;
        }

        // take anyone else as the universe verifies them
        const token = await this.exchange(acting, asked, target);

        return this.#tokens.verify(token, target);
    }

    /** Authenticate a person acting through an installation in this space, absent for any other. */
    async #person(
        acting: Subject,
        asked: ExchangeSubject,
        target: ExchangeTarget,
    ): Promise<Authentication | undefined> {
        // ask the universe about another space, another subject and stale rows
        const { database, id, machine } = this.#space;
        const { subject, credential } = asked;
        const [grantId, ...further] = asked.grants;
        if (
            target.scope !== id ||
            !principal.user.is(subject) ||
            credential === undefined ||
            !accountObject.spaceSession.identifies(credential) ||
            grantId === undefined ||
            further.length > 0 ||
            !this.isFollowing()
        ) {
            return undefined;
        }

        // read their grant and their session at the space
        const now = machine.clock.now();
        const snapshot = database.snapshot();
        const grant = await Grant.read(snapshot, grantId);
        const session = await accountObject.SpaceSession.find(snapshot, {
            user: accountObject.user.identifier(subject.id),
            space: id,
            credential,
        });

        // ask the universe about rows that ended or have yet to arrive
        const expiresAt = Math.min(
            now + TOKEN_LIFETIME_MILLISECONDS,
            grant?.expiresAt ?? Number.POSITIVE_INFINITY,
            session?.expiresAt ?? Number.POSITIVE_INFINITY,
        );
        if (grant === undefined || session === undefined || expiresAt <= now) {
            return undefined;
        }

        // act as the person through the installation, within what the grant may give
        Grant.require(grant, grantId, { delegator: subject, delegate: acting }, now);
        const chain = await ConsentRequest.limit([grant], snapshot);

        return {
            caller: {
                ...Grant.caller({ subject, actors: [acting] }, chain, now),
                contacts: session.email === null ? [] : [Contact.email(session.email)],
            },
            credential: {
                kind: "installation",
                id: acting.id,
                audience: target.audience,
                scope: id,
                verifiedAt: now,
                expiresAt,
                ...(session.assurance === null ? {} : { assurance: session.assurance }),
                ...(target.access === undefined ? {} : { access: target.access }),
            },
        };
    }

    /** Report whether the space received the universe's rows within the lag of access rows. */
    isFollowing(): boolean {
        // read when the last page came
        const { database } = this.#space;
        const name = Shape.replicaName(DURABLE_PUBLICATION);

        return new ReplicaSet(database).isLive(name, Scope.universe.id, LAG_MILLISECONDS);
    }

    /** Vouch for a subject an installation acts for: anyone as a visitor, a person as exchanged. */
    async vouch(
        acting: Subject,
        asked: ExchangeSubject,
        target: ExchangeTarget,
    ): Promise<Authentication> {
        // vouch for anyone without an exchange, as an anonymous visitor proves nothing
        if (Caller.isAnonymous(asked)) {
            const now = this.#space.machine.clock.now();
            const visitor = Authentication.visitor(
                asked.subject.id,
                target.audience,
                now,
                TOKEN_LIFETIME_MILLISECONDS,
            );

            return target.access === undefined
                ? visitor
                : { ...visitor, credential: { ...visitor.credential, access: target.access } };
        }

        return await this.act(acting, asked, target);
    }

    /** Sign an installation's token for a call leaving the machine, as the space. */
    async #sign(authentication: Authentication, spaceId: Identifier<"space">): Promise<string> {
        const { database, machine } = this.#space;
        const issued = await this.#space.keystore
            .issuer(database, spaceId)
            .issue(authentication, machine.clock.now(), machine.environment);

        return issued.accessToken;
    }

    /** Report whether a caller is an instance rendering views, whose calls only ever read. */
    static #isRendering(caller: EgressCaller): boolean {
        return caller.runs.kind === "instance" && caller.runs.workload === "view";
    }

    /** Bind a call's authentication to the space it targets. */
    static #scope(
        caller: EgressCaller,
        destination: Exclude<Destination, { kind: "external" }>,
    ): { readonly scope?: Identifier<"space"> } {
        // bind the instance's own space for a mounted package
        if (destination.kind === "package") {
            return { scope: caller.scope };
        }
        // bind no space for the universe
        else if (destination.kind === "universe") {
            return {};
        }
        // bind the targeted space otherwise
        else {
            return { scope: destination.scope };
        }
    }

    /** Authenticate the installation calling a destination now, in its deployment if any. */
    static #authentication(
        caller: EgressCaller,
        destination: Exclude<Destination, { kind: "external" }>,
        now: number,
    ): Authentication {
        // act as the installation, bound to its instance's deployment or its store's revision
        const subject = principal.installation.reference(caller.scope, caller.installationId);
        const { runs } = caller;
        const [id, workload] =
            runs.kind === "instance"
                ? [runs.instanceId, runs.deploymentId]
                : [caller.installationId, runs.revisionId];

        return {
            caller: Caller.of(subject),
            credential: {
                kind: "installation",
                id,
                audience: destination.audience,
                ...Gateway.#scope(caller, destination),
                verifiedAt: now,
                expiresAt: now + TOKEN_LIFETIME_MILLISECONDS,
                runs: [{ subject, id: workload }],
            },
        };
    }

    /** Take an instance's telemetry by its secret, a page's or a machine's by its caller. */
    async #telemetry(request: Request, subject: Subject | undefined): Promise<Response> {
        // read the export by its signal's path
        const signal = OtlpSignal.at(new URL(request.url).pathname);
        if (signal === undefined) {
            throw MachineError.of("SIGNAL_NOT_FOUND", "OTLP signal at this path not found");
        }

        // forward a machine's own export, its token bound to this space by the universe
        if (subject !== undefined && principal.machine.is(subject)) {
            const body = await RequestBody.json(
                request,
                `an OTLP/JSON ${signal} export`,
                OTLP_EXPORT_BYTES,
            );
            await this.#space.observe(signal, body);
        }
        // relay an instance's export by its secret, counting the CPU time its metrics report
        else {
            const spec = this.#instance(request);
            const body = await RequestBody.json(
                request,
                `an OTLP/JSON ${signal} export`,
                OTLP_EXPORT_BYTES,
            );
            await this.telemetry(spec, signal, body);
            if (signal === "metrics") {
                this.#space.machine.traffic.countMetrics(spec.scope, spec.installationId, body);
            }
        }

        return Response.json({});
    }

    /** Append an instance's OTLP/JSON export to its space as the machine, stamped by emitter. */
    async telemetry(spec: InstanceSpec, signal: OtlpSignal, body: unknown): Promise<void> {
        // attribute its frames through the build it runs
        const emitter = { installation: spec.installationId, instance: spec.instanceId };
        await this.record({ ...emitter, build: await spec.build.digest() }, signal, body);
    }

    /** Record an installation's export: stamp its emitter, resolve its frames, forward it. */
    async record(
        emitter: {
            readonly installation: Identifier<"installation">;
            readonly instance?: Identifier<"instance">;
            readonly build?: Digest;
        },
        signal: OtlpSignal,
        body: unknown,
    ): Promise<void> {
        const stamped = new OtlpExport(signal, body).stamp(emitter);
        const resolved = await this.#resolve(stamped, emitter.installation, emitter.build);

        await this.#space.observe(signal, resolved.body);
    }

    /** Resolve an export's exception frames through its installation's build. */
    async #resolve(
        exported: OtlpExport,
        installationId: Identifier<"installation">,
        manifest: Digest | undefined,
    ): Promise<OtlpExport> {
        // leave an export of no build as it is
        if (manifest === undefined) {
            return exported;
        }

        return exported.resolve(async (frames) => {
            const stack = await this.#stack(installationId, manifest);

            return stack === undefined ? [...frames] : stack.resolve(frames);
        });
    }

    /** Read an installation's served build's stack resolver once, replacing an earlier one. */
    #stack(
        installationId: Identifier<"installation">,
        manifest: Digest,
    ): Promise<Stack | undefined> {
        // reuse the resolver of the build the installation still serves
        const known = this.#stacks.get(installationId);
        if (known?.manifest === manifest) {
            return known.stack;
        }

        // read the build with any attached source maps and module graph, forgetting a failed read
        const packages = this.#space.builds;
        const stack = (async (): Promise<Stack | undefined> => {
            // check for an attached graph or source maps before reading the build
            const [isIndexed, maps] = await Promise.all([
                packages.isIndexed(manifest),
                packages.maps(manifest),
            ]);
            if (!isIndexed && maps.size === 0) {
                return undefined;
            }
            const [reader, modules] = await Promise.all([
                packages.contents(manifest),
                isIndexed ? packages.graph(manifest) : Promise.resolve([]),
            ]);

            return new Stack(reader, maps, modules);
        })();
        const entry = { manifest, stack };
        this.#stacks.set(installationId, entry);
        stack.catch(() => {
            if (this.#stacks.get(installationId) === entry) {
                this.#stacks.delete(installationId);
            }
        });

        return stack;
    }

    /** Identify the instance whose secret a request presents. */
    #instance(request: Request): InstanceSpec {
        // find the instance its secret proves, from the authorization header or a socket's bearer subprotocol
        const authorization = request.headers.get("authorization");
        const secret =
            authorization === null
                ? BearerProtocol.read(request.headers)
                : Bearer.token(authorization);
        const runtimes = [...this.#runtimes.values()];
        const spec =
            secret === undefined
                ? undefined
                : runtimes.map((runtime) => runtime.identify(secret)).find(Boolean);
        if (spec === undefined) {
            throw MachineError.of(
                "INSTANCE_SECRET_UNAUTHENTICATED",
                "authentication required: the instance secret is invalid",
            );
        }

        return spec;
    }

    /** Find the runtime of a server runtime, refusing one the machine does not run. */
    #runtime(name: ServerRuntime): Runtime {
        const runtime = this.#runtimes.get(name);
        if (runtime === undefined) {
            throw MachineError.of(
                "RUNTIME_UNSUPPORTED",
                `runtime '${name}' on this machine is not supported`,
            );
        }

        return runtime;
    }
}
