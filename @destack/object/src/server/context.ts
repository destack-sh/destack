import { Uuid } from "@destack/schema";
import { type ObjectReference, type Subject, SyncError } from "@destack/sync";
import { ObjectError } from "../error/error.ts";
import type { PackageId } from "@destack/package";
import {
    AccessContext,
    type Authentication,
    Caller,
    Credential,
    Authorization,
} from "@destack/access";
import type { Authorizer } from "@destack/access/authorizer";
import { type DatabaseConnection, type Snapshot, Transaction } from "@destack/db/database";
import type { ResourceContext } from "@destack/resource/context";
import type { ProcedureContext } from "./procedure.ts";
import { BOOKMARK_HEADER, Bookmark } from "../procedure/bookmark.ts";

import type { Clock, Deadline, Environment } from "@destack/environment";

/** The header with the link secrets a request presents. */
export const LINK_SECRET_HEADER = "Destack-Link-Secret";

/** The header confining a request to reads alone. */
export const ACCESS_HEADER = "Destack-Access";

/** The verified context of a call. */
export class RequestContext {
    /** The request. */
    readonly request: Request;
    /** The receiving package. */
    readonly audience: PackageId;
    /** The call's scope. */
    readonly scope: string | undefined;
    /** The installation's resource clients. */
    readonly resources: ResourceContext;
    /** The credential failure, absent after a successful or anonymous authentication. */
    readonly authenticationError: Error | undefined;
    /** The server-generated request identifier. */
    readonly requestId: string;
    /** Abort on a close, the deadline, the caller's lapse or a drain. */
    readonly signal: AbortSignal;
    /** Abort when the request closes or the server drains, its caller's lapse aside. */
    readonly drain: AbortSignal;
    /** The digests of the presented link secrets. */
    readonly linkSecrets: readonly string[];
    /** The watermarks the caller requires, its credential's among them. */
    readonly bookmark: Bookmark;
    /** The clock, randomness and WebCrypto calls run on. */
    readonly environment: Pick<Environment, "clock" | "crypto" | "random">;
    /** The watermarks this request's writes arrived at. */
    readonly observed = new Bookmark();
    /** The caller's authorization under the package's policies. */
    readonly authorization: Authorization | undefined;
    /** The object the call's permission is decided on. */
    target?: ObjectReference;
    /** The verified caller with its credential, absent for an anonymous request. */
    readonly authentication: Authentication | undefined;
    /** Whether the caller's credential or request header confines the call to reads alone. */
    readonly isReadOnly: boolean;

    /** Create the context of a request. */
    constructor(request: Request, options: RequestContextOptions) {
        // read the host state
        const { audience, scope, authentication, resources, access, authenticationError } = options;
        const linkSecrets = options.linkSecrets ?? [];

        // require no caller after a failed authentication
        if (authentication !== undefined && authenticationError !== undefined) {
            throw new TypeError("a failed authentication has no caller");
        }

        // set the request and caller
        this.request = request;
        this.audience = audience;
        this.scope = scope;
        this.authentication = authentication;
        this.isReadOnly =
            authentication?.credential.access === "read" ||
            request.headers.get(ACCESS_HEADER) === "read";
        this.resources = resources;
        this.authenticationError = authenticationError;
        this.linkSecrets = linkSecrets;
        this.environment = options.environment;
        this.requestId = Uuid.v4(options.environment.random);
        this.bookmark = Bookmark.parse(request.headers.get(BOOKMARK_HEADER));

        // require the positions the credential's grants were written at
        for (const watermark of authentication?.credential.watermarks ?? []) {
            this.bookmark.observe(watermark);
        }

        // authorize the current caller in the request's scope under the package's policies
        this.authorization =
            access &&
            new Authorization(
                access.authorizer,
                Transaction.reading(access.database),
                () => {
                    const authorized = this.access();
                    Caller.requireChain(authorized);

                    return authorized;
                },
                access.environment,
                {
                    within: (view) => access.within(this.access().subject, view),
                },
            );

        // bind methods for cloned middleware contexts
        this.requireAuthorization = this.requireAuthorization.bind(this);
        this.caller = this.caller.bind(this);
        this.credential = this.credential.bind(this);
        this.access = this.access.bind(this);

        // end the signal on a close, a revocation, the deadline, a lapse or a drain
        const revocation = authentication?.revocation;
        this.drain = AbortSignal.any([
            this.request.signal,
            ...(revocation === undefined ? [] : [revocation]),
            ...(options.drain === undefined ? [] : [options.drain]),
        ]);
        this.signal = AbortSignal.any([
            this.drain,
            ...(options.lapse === undefined ? [] : [options.lapse]),
            ...(options.deadline === undefined ? [] : [options.deadline.signal]),
        ]);
    }

    /** The clock calls run at, the environment's. */
    get clock(): Clock {
        return this.environment.clock;
    }

    /** Arm a credential's lapse on a clock: a signal aborted as it lapses, unless stopped first. */
    static lapse(credential: Credential, clock: Clock, stopping: AbortSignal): AbortSignal {
        const lapsed = new AbortController();
        clock.sleep(credential.expiresAt - clock.now(), stopping).then(
            () =>
                lapsed.abort(
                    SyncError.of(
                        "CREDENTIAL_UNAUTHENTICATED",
                        "authentication required: the caller's credential lapsed",
                    ),
                ),
            () => {},
        );

        return lapsed.signal;
    }

    /** Read the caller's authorization, present for every package declared with access. */
    requireAuthorization(): Authorization {
        if (this.authorization === undefined) {
            throw new TypeError(`package '${this.audience}' has no authorization`);
        }

        return this.authorization;
    }

    /** Read the request's caller, anonymous without one, and throw a credential failure. */
    caller(): Caller {
        // report a credential failure
        if (this.authenticationError !== undefined) {
            throw this.authenticationError;
        }

        return this.authentication?.caller ?? Caller.anonymous();
    }

    /** Read the credential the request presented, and throw for an anonymous or failed one. */
    credential(): Credential {
        // report a credential failure, and refuse a request without a credential
        const credential = this.authentication?.credential;
        if (this.authenticationError !== undefined) {
            throw this.authenticationError;
        } else if (credential === undefined) {
            throw ObjectError.of(
                "CREDENTIAL_UNAUTHENTICATED",
                "authentication required: caller credential is missing",
            );
        }

        return credential;
    }

    /** Read the request's access context in a scope, its credential current there. */
    access(scope: string | undefined = this.scope): AccessContext {
        // decide an anonymous caller now
        const caller = this.caller();
        const credential = this.authentication?.credential;
        const { linkSecrets } = this;
        if (credential === undefined) {
            return AccessContext.of(caller, this.clock.now(), { linkSecrets });
        }

        // decide a credential's caller before it lapses, current in the request's scope or the scope
        const now = Credential.clamp(credential, this.clock.now());
        Credential.requireCurrent(credential, this.audience, now, this.scope ?? scope);

        return AccessContext.of(caller, now, { credential, linkSecrets });
    }
}

/** The host-verified state of a request. */
export interface RequestContextOptions {
    /** The receiving package. */
    readonly audience: PackageId;
    /** The call's scope. */
    readonly scope?: string;
    /** The verified caller with its credential, absent for an anonymous request. */
    readonly authentication?: Authentication;
    /** The resource clients bound by the host. */
    readonly resources: ResourceContext;
    /** The package's policies. */
    readonly access?: ServerAccess;
    /** The credential failure. */
    readonly authenticationError?: Error;
    /** The digests of the presented link secrets. */
    readonly linkSecrets?: readonly string[];
    /** The clock, randomness and WebCrypto calls run on. */
    readonly environment: Pick<Environment, "clock" | "crypto" | "random">;
    /** Abort once the server drains, ending streams at their next consistent point. */
    readonly drain?: AbortSignal;
    /** Abort once the caller's credential lapses, one signal per credential. */
    readonly lapse?: AbortSignal;
    /** The request's deadline. */
    readonly deadline?: Deadline;
}

/** The policies and database that decide a package's calls. */
export interface ServerAccess {
    /** The policies. */
    readonly authorizer: Authorizer;
    /** The database with relationships and roles. */
    readonly database: DatabaseConnection;
    /** The clock, randomness and WebCrypto the access rows and secrets come from. */
    readonly environment: Pick<Environment, "clock" | "crypto" | "random">;
    /** Resolve the object or scope a call acts on. */
    readonly target?: (call: ProcedureContext<RequestContext>) => Promise<ObjectReference>;
    /** Read the scopes a subject sits inside, as a resolution reads them. */
    readonly within: (subject: Subject, snapshot: Snapshot) => Promise<readonly Subject[]>;
}
