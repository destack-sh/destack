import {
    Deadline,
    type Environment,
    HttpTransport,
    REQUEST_TIMEOUT_MILLISECONDS,
} from "@destack/environment";
import {
    EVERY_SCOPE,
    Address,
    CallError,
    Claim,
    type Fetch,
    Location,
    ObjectType,
    PackageMount,
    type Package,
} from "@destack/object";
import {
    type Bookmark,
    type ClientOptions,
    type ObjectConnectionOptions,
    ObjectCollection,
    ObjectConnection,
} from "@destack/object/client";
import { AssuranceDenial, Grant, GrantPermission, type StepUp } from "@destack/access";
import { Failure } from "@destack/error";
import type { PackageId } from "@destack/package";
import { type Identifier, present, schema } from "@destack/schema";
import { SpaceAddress, SpaceName } from "../address/address.ts";
import { AccountError } from "../error/index.ts";
import type { Subject } from "@destack/sync";
import { type ConsentDecision, ConsentDenial, ConsentRequest } from "../authentication/index.ts";
import { PlacementEndpoint } from "../object/placement.ts";
import { Account, account } from "../object/account.ts";
import { space } from "../object/space.ts";
import { user } from "../object/user.ts";
import type { Directory } from "./directory.ts";
import { OAuthError } from "../authentication/token.ts";
import type { Credential } from "./credential.ts";
import type { TokenBinding } from "./issuer.ts";
import type { PartitionId } from "@destack/access/token";
import type { UserIdentity } from "./user.ts";
import objectPackage from "@destack/object/package";
import accountPackage from "../package.ts";

/** The types of the universe, which describe their permissions. */
const TYPES: readonly ObjectType[] = [
    ...Object.values(accountPackage.objects),
    ...Object.values(objectPackage.objects),
];

/** How a session's calls answer what a callee asks of the principal: a grant, or a step-up. */
export interface SessionConsent {
    /** Decide a grant a call needs, absent to answer the call's consent error. */
    readonly decide?: (detail: ConsentRequest) => Promise<ConsentDecision>;
    /** Sign the person in again as a refused call asks, and read their new session. */
    readonly elevate?: (denial: AssuranceDenial) => Promise<Session<UserIdentity>>;
}

/** Where a package answers: the universe, or a partition whose packages mount under a root. */
export type SessionHost =
    | "universe"
    | {
          /** The space, account or machine the host serves, which the token binds to. */
          readonly partition: PartitionId;
          /** The root its packages mount under, or the directory finding a space's or a home's. */
          readonly url: string | Pick<Directory, "package">;
      };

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

    /** Connect to a package on a host, locating it anew at each call. */
    endpoint(audience: PackageId, host: SessionHost = "universe"): ClientOptions {
        const url = async () => (await this.at(audience, host)).url;
        const fetch = this.fetch(audience, Session.#binding(host));

        return { url, fetch, bookmark: this.bookmark };
    }

    /** Read and call a package's objects on a host over HTTP. */
    client<Handle extends Package>(handle: Handle, host: SessionHost = "universe") {
        return ObjectCollection.http(handle, this.endpoint(handle.id, host), this.environment);
    }

    /** Connect to the store of a package below an endpoint, as the principal bound as asked. */
    connect(
        handle: Package,
        endpoint: string,
        options: Pick<ObjectConnectionOptions, "scope" | "homes" | "signing" | "machine"> & {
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

    /** Read where a package answers on a host, and how its token is bound there. */
    async at(
        packageId: PackageId,
        host: SessionHost,
    ): Promise<{ readonly url: string; readonly binding: TokenBinding }> {
        const binding = Session.#binding(host);

        // mount a universe package at the universe
        if (host === "universe") {
            return { url: PackageMount.url(this.universe, packageId), binding };
        }
        // mount a package under a known root
        else if (typeof host.url === "string") {
            return { url: `${host.url}${PackageMount.path(packageId)}`, binding };
        }
        // mount a space's package, or an account's at its home, under the root its directory locates now
        else {
            const { partition } = host;
            const spaceId = account.identifies(partition)
                ? Account.home(partition)
                : schema.identifier("space").parse(partition);
            const now = this.environment.clock.now();

            return { url: await host.url.package(spaceId, packageId, now), binding };
        }
    }

    /** Connect to a package's store for a scope as the principal, placed anew at each opening. */
    connection(
        this: Session<UserIdentity>,
        handle: Pick<Package, "id">,
        scope: string,
        locate: (scope: string) => Promise<SessionHost>,
        consent: SessionConsent = {},
    ): ObjectConnection {
        // place the store at each opening, its token bound where it was first placed
        let placed: ReturnType<Session["at"]> | undefined;
        const placing = () => {
            placed = locate(scope).then((host) => this.at(handle.id, host));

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
                failure === undefined
                    ? undefined
                    : await this.answer(
                          Failure.of(failure),
                          consent,
                          (await (placed ?? placing())).binding.partition ?? "universe",
                      );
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
        host: SessionHost,
        consent: SessionConsent = {},
        stepUp?: StepUp,
    ): Promise<Response> {
        // send below the package where it is placed, with the token bound there
        const routed: Fetch = async (sent) => {
            // write the request's path below the package's mount
            const { url, binding } = await this.at(packageId, host);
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
        const asker = Session.#binding(host).partition ?? "universe";
        if (refusal === undefined) {
            return response;
        }

        // wait for the person without a deadline
        const { clock, telemetry } = this.environment;
        const context = Deadline.clear(telemetry.context.active());
        const resolved = await telemetry.context.with(context, () =>
            this.answer(refusal, consent, asker),
        );
        if (resolved === undefined) {
            return response;
        }

        // send it again with the whole time of a request, as the space can close meanwhile
        const { session, stepUp: answered } = resolved;
        const deadline = Deadline.after(REQUEST_TIMEOUT_MILLISECONDS, clock);
        const again = () =>
            answered === undefined
                ? routed(copy())
                : session.send(copy(), packageId, host, {}, answered);

        return await telemetry.context.with(Deadline.set(context, deadline), () =>
            HttpTransport.wait(again, clock, deadline.at, request.signal),
        );
    }

    /** Resolve a refusal the person answers: step up, or grant what the asker may ask. */
    async answer(
        this: Session<UserIdentity>,
        refusal: Failure,
        consent: SessionConsent,
        asker: "universe" | PartitionId,
    ): Promise<{ readonly session: Session<UserIdentity>; readonly stepUp?: StepUp } | undefined> {
        // sign the person in again as a step-up asks
        const { decide, elevate } = consent;
        if (refusal.reason === "ASSURANCE_UNAUTHENTICATED" && elevate !== undefined) {
            const denial = AssuranceDenial.parse(refusal.data);
            const { assurance, maxAge } = denial;
            const stepUp: StepUp = { assurance, ...(maxAge === undefined ? {} : { maxAge }) };

            return { session: await elevate(denial), stepUp };
        }

        // skip a refusal without a grant
        const [asked] =
            refusal.reason === "CONSENT_REQUIRED"
                ? ConsentDenial.parse(refusal.data).authorization_details
                : [];
        if (asked === undefined) {
            return undefined;
        }

        // refuse a server that asks for another space, or for what only the person's own apps may have
        if (asker !== "universe") {
            await this.#requireAsker(asked, asker);
        }

        // ask the person for what needs consent
        const due = ConsentRequest.consent(asked, {
            person: this.credential.subject.id,
            isOwn: false,
            find: (reference) => ObjectType.find(TYPES, { type: reference }),
        });
        const isDeclined =
            due.permissions.length > 0 && (decide === undefined || (await decide(due)) === "deny");
        if (isDeclined) {
            return undefined;
        }

        // grant the delegate what it asks
        const permissions = asked.permissions.map((prompt) => prompt.entry);
        await this.grant(asked.delegate, permissions);

        return { session: this };
    }

    /** Refuse a request that a partition's server may not make. */
    async #requireAsker(
        this: Session<UserIdentity>,
        request: ConsentRequest,
        asker: PartitionId,
    ): Promise<void> {
        // refuse a request for another space
        const spaceId = account.identifies(asker) ? Account.home(asker) : asker;
        const requested = schema
            .identifier("space")
            .safeParse(Grant.spaceId(request.delegate)).data;
        if (requested === undefined || requested !== spaceId) {
            throw AccountError.of(
                "DELEGATE_DENIED",
                `delegate is forbidden: '${asker}' asks for another space`,
            );
        }

        // refuse what only an installation in the person's own account may have
        const spaces = await this.client(accountPackage).space.findMany({
            scope: EVERY_SCOPE,
            where: { id: requested },
        });
        const { scope } = present(spaces[0], `the space '${requested}'`);
        ConsentRequest.require(request, this.credential.subject.id, scope);
    }

    /** Read the person's unexpiring grant to a delegate, absent without one. */
    async granted(
        this: Session<UserIdentity>,
        delegate: Subject,
    ): Promise<Pick<Grant, "id" | "scope" | "permissions"> | undefined> {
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

    /** Grant a delegate some permissions, merged into the person's grant to it. */
    async grant(
        this: Session<UserIdentity>,
        delegate: Subject,
        permissions: readonly GrantPermission[],
    ): Promise<Pick<Grant, "id" | "scope" | "permissions">> {
        // merge them into the person's grant to the delegate
        const scope = this.credential.subject.id;
        const merged = await this.client(objectPackage).grant.merge({
            scope,
            delegate,
            permissions: [...permissions],
        });

        return { id: merged.id, scope, permissions: merged.permissions };
    }

    /** Read a person's personal account, which they signed up with and anyone finding it reads. */
    async personal(userId: Identifier<"user">): Promise<{
        readonly id: Identifier<"account">;
        readonly name: string;
        readonly handle: string;
    }> {
        // list the person's accounts of kind personal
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

        return personal;
    }

    /** List the addresses of the spaces the person can open. */
    async spaces(this: Session<UserIdentity>): Promise<SpaceAddress[]> {
        // read the spaces the person can open
        const accounts = this.client(accountPackage);
        const spaces = await accounts.space.findMany({ scope: EVERY_SCOPE, permission: "read" });

        // read their accounts' handles
        const owners = await accounts.account.findMany({
            scope: EVERY_SCOPE,
            where: { id: { in: [...new Set(spaces.map((each) => each.scope))] } },
        });
        const handles = new Map(owners.map((each) => [each.id, each.handle]));

        // write their addresses in order
        const addresses = spaces.map((each) => {
            const handle = present(
                handles.get(each.scope),
                `the handle of account '${each.scope}'`,
            );

            return SpaceAddress.of({ space: each.name, handle });
        });

        return addresses.toSorted((left, right) => left.localeCompare(right));
    }

    /** Resolve an address to what it locates, a relative one within a space. */
    async resolve(
        this: Session<UserIdentity>,
        address: Address,
        within: Identifier<"space"> | undefined,
        locate: (space: Identifier<"space">) => Promise<PlacementEndpoint>,
    ): Promise<Location> {
        // read the account by its handle, else the account of the space the address is read in
        const { account: named, path, state } = Address.parts(address);
        const accounts = this.client(accountPackage);
        let accountId: Identifier<"account">;
        let spaceId: Identifier<"space">;
        let below: readonly string[];
        let isSpaceTried = false;
        if (named !== undefined) {
            const owner = await accounts.claim.owner(Claim.key(account, "handle", [named]));
            if (owner === null) {
                throw AccountError.of("ADDRESS_NOT_FOUND", `account '@${named}' not found`);
            }
            accountId = account.identifier(owner.objectId);

            // locate the account itself, which no segment follows
            const [first, ...rest] = path;
            if (first === undefined) {
                return Location.of(account.reference(owner.owner, accountId), state);
            }

            // read a name as the account's space, else the path as its home's
            const [found] = SpaceName.safeParse(first).success
                ? await accounts.space.findMany({ scope: accountId, where: { name: first } })
                : [];
            spaceId = found === undefined ? Account.home(accountId) : space.identifier(found.id);
            below = found === undefined ? path : rest;
            isSpaceTried = found === undefined;
        } else {
            spaceId = present(within, `the space '${address}' is read in`);
            accountId = account.identifier((await locate(spaceId)).placement.scope);
            below = path;
        }

        // locate the space itself, which no segment follows
        const [segment, ...deeper] = below;
        if (segment === undefined) {
            return Location.of(space.reference(accountId, spaceId), state);
        }

        // resolve the path below it in the space, naming a missing one by the address as written
        try {
            return await this.#store(spaceId, locate, (store) =>
                store.resolve({ scope: spaceId, path: [segment, ...deeper], state }),
            );
        } catch (error) {
            // restate a missing path by the address as written, keeping other refusals
            if (Failure.of(error).reason !== "ADDRESS_NOT_FOUND") {
                throw error;
            }
            // refuse a path below an object
            else if (deeper.length > 0) {
                throw AccountError.of(
                    "ADDRESS_NOT_FOUND",
                    `address '${address}' not found: nothing lies below '${segment}'`,
                );
            }
            // refuse a name the account's spaces lack too
            else if (isSpaceTried) {
                throw AccountError.of(
                    "ADDRESS_NOT_FOUND",
                    `address '${address}' not found: no space, installation or object of that name`,
                );
            }
            // refuse a name the space lacks
            else {
                throw AccountError.of(
                    "ADDRESS_NOT_FOUND",
                    `address '${address}' not found: no installation or object of that name`,
                );
            }
        }
    }

    /** Write a location's address, relative to the space it is read within. */
    async address(
        this: Session<UserIdentity>,
        location: Location,
        within: Identifier<"space"> | undefined,
        locate: (space: Identifier<"space">) => Promise<PlacementEndpoint>,
    ): Promise<Address> {
        // address a person by the handle of their personal account
        const { object, state } = location;
        if (object.packageId === user.typeReference.packageId && object.type === user.name) {
            const { handle } = await this.personal(user.identifier(object.id));

            return Address.of({ account: handle, path: [], state });
        }
        // address an account by its handle
        else if (
            object.packageId === account.typeReference.packageId &&
            object.type === account.name
        ) {
            const items = await this.client(accountPackage).account.findMany({
                scope: object.scope,
                where: { id: account.identifier(object.id) },
            });
            const handle = present(items[0], `the account '${object.id}'`).handle;

            return Address.of({ account: handle, path: [], state });
        }

        // address a space by its handle and name, the home by its handle alone
        const isSpace =
            object.packageId === space.typeReference.packageId && object.type === space.name;
        const spaceId = space.identifier(isSpace ? object.id : object.scope);
        const spaceAddress = await this.spaceAddress(spaceId, locate);
        if (isSpace) {
            return Address.of({ ...Address.parts(Address.parse(spaceAddress)), state });
        }

        // write the path below the space in the space, relative within it
        const path = await this.#store(spaceId, locate, (store) =>
            store.address({ scope: spaceId, location }),
        );
        if (within === spaceId) {
            return Address.of({ account: undefined, path, state });
        }
        const origin = SpaceAddress.origin(spaceAddress);

        return Address.of({ account: origin.handle, path: [origin.space, ...path], state });
    }

    /** Read a space's address from its name and its account's handle. */
    async spaceAddress(
        this: Session<UserIdentity>,
        spaceId: Identifier<"space">,
        locate: (space: Identifier<"space">) => Promise<PlacementEndpoint>,
    ): Promise<SpaceAddress> {
        // read the space in its account
        const place = await locate(spaceId);
        const accounts = this.client(accountPackage);
        const found = await accounts.space.findFirst({
            scope: place.placement.scope,
            where: { id: spaceId },
        });
        const row = present(found, `the space '${spaceId}'`);

        // read its account's handle
        const owner = await accounts.account.findFirst({
            scope: EVERY_SCOPE,
            where: { id: row.scope },
        });

        return SpaceAddress.of({
            space: row.name,
            handle: present(owner, `the account '${row.scope}'`).handle,
        });
    }

    /** Call a space's store once, over a connection closed once it answered. */
    async #store<Value>(
        this: Session<UserIdentity>,
        spaceId: Identifier<"space">,
        locate: (space: Identifier<"space">) => Promise<PlacementEndpoint>,
        send: (store: ObjectConnection["store"]) => Promise<Value>,
    ): Promise<Value> {
        const connection = this.connection(objectPackage, spaceId, async () =>
            PlacementEndpoint.host(await locate(spaceId)),
        );
        try {
            return await send(connection.store);
        } finally {
            connection.close("the call finished");
        }
    }

    /** Read how a token is bound on a host: to the host's partition, unbound at the universe. */
    static #binding(host: SessionHost): TokenBinding {
        return host === "universe" ? {} : { partition: host.partition };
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
