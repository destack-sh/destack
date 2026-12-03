import type { Environment } from "@destack/environment";
import {
    CallError,
    type Fetch,
    InstallationMount,
    PackageMount,
    type Package,
    SpaceMount,
} from "@destack/object";
import {
    type Bookmark,
    type ClientOptions,
    type ConnectionOptions,
    ObjectCollection,
    ObjectConnection,
} from "@destack/object/client";
import { type GrantClaim, GrantPermission, StepUp } from "@destack/access";
import { Failure } from "@destack/error";
import type { PackageId } from "@destack/package";
import { type Identifier, present } from "@destack/schema";
import { SpaceAddress } from "../address/address.ts";
import { AccountError } from "../error/index.ts";
import type { Subject } from "@destack/sync";
import {
    ConsentRequest,
    type Decision,
    type GrantRequest,
    RequestedPermission,
} from "../authentication/index.ts";
import type { PlacementEndpoint } from "../object/placement.ts";
import type { Directory } from "./directory.ts";
import { OAuthError } from "../authentication/token.ts";
import type { Credential } from "./credential.ts";
import type { TokenBinding } from "./issuer.ts";
import type { PartitionId } from "@destack/access/token";
import type { UserIdentity } from "./user.ts";
import objectPackage from "@destack/object/package";
import accountPackage from "../package.ts";

/** How a session's calls answer what a callee asks of the principal: a grant, or a step-up. */
export interface SessionConsent {
    /** Decide a grant request a call needs, absent to answer the call's consent error. */
    readonly decide?: (request: GrantRequest) => Promise<Decision>;
    /** Sign the person in again as a step-up asks, and read their new session. */
    readonly elevate?: (stepUp: StepUp) => Promise<Session<UserIdentity>>;
}

/** Where a call goes: the universe, an origin's partition, a placed space, or its installation. */
export type SessionPlace =
    | "universe"
    | { readonly origin: string; readonly partition: PartitionId }
    | PlacementEndpoint
    | { readonly endpoint: PlacementEndpoint; readonly installation: string }
    | { readonly directory: Pick<Directory, "package">; readonly space: Identifier<"space"> };

/** A principal's calls to packages through its credential, its tokens added. */
export class Session<Principal extends Credential = Credential> {
    /** The credential adding the principal's tokens. */
    readonly credential: Principal;
    /** The universe's origin, which serves the universe's packages. */
    readonly universe: string;
    /** The positions the calls saw, which later calls wait for. */
    readonly bookmark: Bookmark;
    /** The environment the calls run in. */
    readonly environment: Environment;
    /** The fetch sending the calls. */
    readonly #send: Fetch;

    /** Call packages as a credential's principal, sending through a fetch. */
    constructor(
        credential: Principal,
        options: {
            readonly universe: string;
            readonly send: Fetch;
            readonly bookmark: Bookmark;
            readonly environment: Environment;
        },
    ) {
        // keep the credential, the universe, the bookmark, the environment and the fetch
        this.credential = credential;
        this.universe = options.universe;
        this.bookmark = options.bookmark;
        this.environment = options.environment;
        this.#send = options.send;
    }

    /** Create a fetch calling a package with the principal's tokens, bound as asked. */
    fetch(audience: PackageId, binding: TokenBinding = {}, stepUp?: StepUp): Fetch {
        return (request) => this.#authorized(request, audience, binding, stepUp);
    }

    /** Connect to a package at a place: the universe, a space or an installation. */
    endpoint(audience: PackageId, place: SessionPlace = "universe"): ClientOptions {
        // place each call anew, as a space a directory locates moves between machines
        const url = async () => (await this.at(audience, place)).url;
        const fetch = this.fetch(audience, Session.#binding(place));

        return { url, fetch, bookmark: this.bookmark };
    }

    /** Read and call a package's objects at a place over HTTP. */
    client<Handle extends Package>(handle: Handle, place: SessionPlace = "universe") {
        return ObjectCollection.http(handle, this.endpoint(handle.id, place), this.environment);
    }

    /** Connect to the store of a package below an endpoint, as the principal bound as asked. */
    connect(
        handle: Package,
        endpoint: string,
        options: Pick<ConnectionOptions, "scope" | "homes" | "signing" | "machine"> & {
            readonly binding?: TokenBinding;
        } = {},
    ): ObjectConnection {
        const { binding = {}, ...connection } = options;

        return ObjectConnection.open({
            ...connection,
            url: ObjectConnection.url(PackageMount.url(endpoint, handle.id)),
            authorize: (request) => this.credential.authorize(request, handle.id, binding),
            bookmark: this.bookmark,
            environment: this.environment,
        });
    }

    /** Read where a package answers at a place, and how its token is bound there. */
    async at(
        packageId: PackageId,
        place: SessionPlace,
    ): Promise<{ readonly url: string; readonly binding: TokenBinding }> {
        const binding = Session.#binding(place);

        // place a universe package at the universe
        if (place === "universe") {
            return { url: PackageMount.url(this.universe, packageId), binding };
        }
        // place a package below an origin
        else if ("origin" in place) {
            return { url: PackageMount.url(place.origin, packageId), binding };
        }
        // place a space's package below the machine a directory locates it on now
        else if ("directory" in place) {
            const now = this.environment.clock.now();

            return { url: await place.directory.package(place.space, packageId, now), binding };
        }
        // place an installation's package below its mount in the space
        else if ("installation" in place) {
            const { url, placement } = place.endpoint;
            const mount = InstallationMount.url(url, placement.space, place.installation);

            return { url: `${mount}${PackageMount.path(packageId)}`, binding };
        }
        // place a space's package below the machine serving it
        else {
            const space = SpaceMount.url(place.url, place.placement.space);

            return { url: `${space}${PackageMount.path(packageId)}`, binding };
        }
    }

    /** Connect to a package's store for a scope as the principal, placed anew at each opening. */
    connection(
        this: Session<UserIdentity>,
        handle: Pick<Package, "id">,
        scope: string,
        locate: (scope: string) => Promise<SessionPlace>,
        consent: SessionConsent = {},
    ): ObjectConnection {
        // place the store at each opening, its token bound where it was first placed
        let placed: ReturnType<Session["at"]> | undefined;
        const placing = () => {
            placed = locate(scope).then((place) => this.at(handle.id, place));

            return placed;
        };

        // sign each call as the principal, stepped up once a refusal asked it
        let { credential } = this;
        let stepUp: StepUp | undefined;
        const authorize = async (request: Request) => {
            const { binding } = await (placed ?? placing());

            return credential.authorize(request, handle.id, binding, stepUp);
        };
        const resolve = async (refused: unknown) => {
            // resolve a refusal the person answers, signing the calls after it as they resolved it
            const failure = CallError.of(refused);
            const resolved =
                failure === undefined ? undefined : await this.answer(Failure.of(failure), consent);
            if (resolved === undefined) {
                return false;
            }
            credential = resolved.session.credential;
            stepUp = resolved.stepUp ?? stepUp;

            return true;
        };

        return ObjectConnection.open({
            scope,
            locate: async () => ObjectConnection.url((await placing()).url),
            authorize,
            consent: resolve,
            homes: (home) => this.connection(handle, home, locate, consent),
            bookmark: this.bookmark,
            environment: this.environment,
        });
    }

    /** Send a request to a scope's package as the principal, answering what the callee asks. */
    async send(
        this: Session<UserIdentity>,
        request: Request,
        packageId: PackageId,
        place: SessionPlace,
        consent: SessionConsent = {},
        stepUp?: StepUp,
    ): Promise<Response> {
        // send below the package where it is placed, with the token bound there
        const routed: Fetch = async (sent) => {
            // write the request's path below the package's mount
            const { url, binding } = await this.at(packageId, place);
            const asked = new URL(sent.url);
            const target = `${url}${asked.pathname === "/" ? "" : asked.pathname}${asked.search}`;

            return this.fetch(packageId, binding, stepUp)(new Request(target, sent));
        };
        // send a call nobody answers for as it is
        if (consent.decide === undefined && consent.elevate === undefined) {
            return routed(request);
        }

        // send it again once the person approved, through the stepped-up session after a step-up
        const body = await request.arrayBuffer();
        const copy = () =>
            new Request(request.url, {
                method: request.method,
                headers: request.headers,
                ...(body.byteLength === 0 ? {} : { body }),
            });
        const response = await routed(copy());
        const refusal = response.ok ? undefined : await Failure.read(response.clone());
        const resolved = refusal === undefined ? undefined : await this.answer(refusal, consent);
        if (resolved === undefined) {
            return response;
        } else if (resolved.stepUp !== undefined) {
            return resolved.session.send(copy(), packageId, place, {}, resolved.stepUp);
        }

        return await routed(copy());
    }

    /** Resolve a refusal the person answers: step up, or decide and grant what it asks. */
    async answer(
        this: Session<UserIdentity>,
        refusal: Failure,
        consent: SessionConsent,
    ): Promise<{ readonly session: Session<UserIdentity>; readonly stepUp?: StepUp } | undefined> {
        // sign the person in again as a step-up asks
        const { decide, elevate } = consent;
        if (refusal.reason === "ASSURANCE_UNAUTHENTICATED" && elevate !== undefined) {
            const stepUp = StepUp.schema.parse(refusal.data);

            return { session: await elevate(stepUp), stepUp };
        }

        // leave a refusal asking no consent, and one the person declines
        const [asked] =
            refusal.reason === "CONSENT_REQUIRED"
                ? ConsentRequest.parse(refusal.data).authorization_details
                : [];
        if (asked === undefined || decide === undefined || (await decide(asked)) === "deny") {
            return undefined;
        }

        // grant the delegate what it asks
        const permissions = asked.permissions.map((each) => RequestedPermission.permission(each));
        await this.grant(asked.delegate, permissions);

        return { session: this };
    }

    /** Read the person's unexpiring grant to a delegate, absent without one. */
    async granted(this: Session<UserIdentity>, delegate: Subject): Promise<GrantClaim | undefined> {
        // read the person's one grant to the delegate, an expiring one asking again
        const scope = this.credential.subject.id;
        const items = await this.client(objectPackage).grant.findMany({
            scope,
            where: { delegate },
        });
        const [found] = items;

        return found === undefined || found.expiresAt !== null
            ? undefined
            : { id: found.id, scope, permissions: found.permissions };
    }

    /** Grant a delegate some permissions, growing the person's grant to it to include them. */
    async grant(
        this: Session<UserIdentity>,
        delegate: Subject,
        permissions: readonly GrantPermission[],
    ): Promise<GrantClaim> {
        // reuse the person's grant when it includes them
        const found = await this.granted(delegate);
        if (found !== undefined && GrantPermission.includes(found.permissions, permissions)) {
            return found;
        }

        // grant them together with what the person granted already
        const scope = this.credential.subject.id;
        const merged = GrantPermission.merge(found?.permissions ?? [], permissions);
        const created = await this.client(objectPackage).grant.create({
            scope,
            delegate,
            permissions: merged,
        });

        return { id: created.id, scope, permissions: merged };
    }

    /** Read the person's personal account, which they signed up with. */
    async personal(this: Session<UserIdentity>): Promise<{
        readonly id: Identifier<"account">;
        readonly name: string;
        readonly handle: string;
    }> {
        // list the person's accounts of kind personal
        const items = await this.client(accountPackage).account.findMany({
            scope: this.credential.userId,
            where: { kind: "personal" },
        });
        const [personal] = items;
        if (personal === undefined) {
            throw AccountError.of(
                "PERSONAL_ACCOUNT_NOT_FOUND",
                "personal account of the person not found",
            );
        }

        return personal;
    }

    /** List the addresses of the spaces of the person's accounts, and those shared with them. */
    async spaces(this: Session<UserIdentity>): Promise<SpaceAddress[]> {
        // list the person's accounts, then each account's spaces
        const accounts = this.client(accountPackage);
        const owned = await accounts.account.findMany({ scope: this.credential.userId });
        const spaces = await Promise.all(
            owned.map(async (account) => {
                const listed = await accounts.space.findMany({ scope: account.id });

                return listed.map((entry) =>
                    SpaceAddress.parse(
                        SpaceAddress.of({ space: entry.name, handle: account.handle }),
                    ),
                );
            }),
        );

        // add the spaces of other accounts the person has a role in
        const { items } = await accounts.user.shared({ id: this.credential.userId });
        const shared = items.map((address) => SpaceAddress.parse(address));

        return [...new Set([...spaces.flat(), ...shared])].toSorted();
    }

    /** Read the handle a person's personal account claims, which anyone finding it reads. */
    async handle(userId: Identifier<"user">): Promise<string> {
        // list the person's personal account, whose handle its guard shows to anyone
        const items = await this.client(accountPackage).account.findMany({
            scope: userId,
            where: { kind: "personal" },
        });
        const [personal] = items;
        if (personal === undefined) {
            throw AccountError.of(
                "PERSONAL_ACCOUNT_NOT_FOUND",
                `personal account of person '${userId}' not found`,
            );
        }

        return personal.handle;
    }

    /** Read the address of a placed space: its name and its account's handle. */
    async address(place: PlacementEndpoint): Promise<SpaceAddress> {
        const { address } = await this.client(accountPackage).space.address({
            accountId: place.placement.scope,
            id: place.placement.space,
        });

        return SpaceAddress.parse(address);
    }

    /** Read how a token is bound at a place: to the partition it calls, else unbound. */
    static #binding(place: SessionPlace): TokenBinding {
        // bind universe calls to nothing
        if (place === "universe") {
            return {};
        }
        // bind calls below an origin to its partition
        else if ("origin" in place) {
            return { partition: place.partition };
        }
        // bind calls into a located space to the space
        else if ("directory" in place) {
            return { partition: place.space };
        }
        // bind calls into an installation to its space
        else if ("installation" in place) {
            return { partition: place.endpoint.placement.space };
        }
        // bind calls into a placed space to the space
        else {
            return { partition: place.placement.space };
        }
    }

    /** Send a call with the principal's token, answering a consent it lacks as the callee would. */
    async #authorized(
        request: Request,
        audience: PackageId,
        binding: TokenBinding,
        stepUp?: StepUp,
    ) {
        // add the token, answering a consent its exchange asks with the call error a callee sends
        const authorized = await this.credential.authorize(request, audience, binding, stepUp).then(
            (added) => ({ added }),
            (error: unknown) => {
                if (!OAuthError.is(error, "CONSENT_REQUIRED")) {
                    throw error;
                }

                return { consent: present(CallError.of(error), "the call error of a consent") };
            },
        );

        return "consent" in authorized
            ? Response.json(authorized.consent.toJSON(), { status: authorized.consent.status })
            : this.#send(authorized.added);
    }
}
