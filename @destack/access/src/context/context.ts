import { type Identifier, Instant, JsonValue, schema } from "@destack/schema";
import { PackageId, PackageVersion } from "@destack/package";
import { Scope, Subject, SyncError, Watermark } from "@destack/sync";
import type { Scalar } from "@destack/db";
import { AccessError } from "../error/index.ts";
import { ANONYMOUS, principal } from "../declare/principal.ts";
import { Attribute } from "../declare/expression.ts";
import { PermissionReference } from "../declare/permission.ts";
import { GrantPermission } from "../grant/permission.ts";
import { AuthenticationAssurance } from "./elevation.ts";

/** The assurance of a principal proven by its server's key: phishing-resistant, as level 3 is. */
export const KEY_ASSURANCE = 3;

/** The largest clock difference between a credential's verifier and the server checking it. */
export const CLOCK_TOLERANCE_MILLISECONDS = 5000;

/** The header that forwards a verified caller from a host to its runner. */
export const CALLER_HEADER = "Destack-Caller";

/** The schema of a contact. */
const contactSchema = schema.object({
    /** The medium the address belongs to. */
    medium: schema.literal("email"),
    /** The address on the medium, in lowercase. */
    address: schema
        .email()
        .max(320)
        .regex(/^[^A-Z]+$/u),
});
/** A way to contact someone outside Destack that they prove control of. */
export type Contact = schema.Infer<typeof contactSchema>;

/** A way to contact someone outside Destack, with proven control, after Matrix's 3PIDs. */
export const Contact = Object.assign(contactSchema, {
    /** Read an email address as the contact its owner proves. */
    email(address: string): Contact {
        return contactSchema.parse({ medium: "email", address: address.trim().toLowerCase() });
    },

    /** Key a contact as its principal's identifier, such as `email:carol@example.com`. */
    key(contact: Contact): string {
        return `${contact.medium}:${contact.address}`;
    },

    /** Read a contact from its key, such as `email:carol@example.com`. */
    read(key: string): Contact {
        const [medium, ...address] = key.split(":");

        return contactSchema.parse({ medium, address: address.join(":") });
    },

    /** Reference a contact as a principal for relationships and invitations. */
    subject(contact: Contact): Subject {
        return principal.contact.reference(Scope.universe.id, Contact.key(contact));
    },
});

/** A verified caller: who the call is for, who acts for them, and what they belong to. */
export interface Caller {
    /** Who the call is for: a principal, the anonymous one for a caller proving no identity. */
    readonly subject: Subject;
    /** The principals acting for the subject in order, the last sending the call (RFC 8693 act). */
    readonly actors: readonly Subject[];
    /** The subject sets the authenticator vouches the subject is in, such as account members. */
    readonly groups: readonly Subject[];
    /** The contacts, such as an email address, the subject proved control of. */
    readonly contacts: readonly Contact[];
    /** The grants each actor acts under, from the one before it, none for an impersonation. */
    readonly grants: readonly Identifier<"grant">[];
    /** The permissions that limit the caller: those its grants give, or some of the subject's. */
    readonly permissions: readonly GrantPermission[];
}

/** Who caused a change: the subject it is for, and the principals acting for it (RFC 8693 act). */
export const Attribution = Object.assign(
    schema.object({
        /** Who the change is for. */
        subject: Subject,
        /** The principals acting for the subject in order, the last writing the change. */
        actors: schema.array(Subject),
    }),
    {
        /** Attribute a change to a caller. */
        of(caller: Pick<Caller, "subject" | "actors">): Attribution {
            return { subject: caller.subject, actors: [...caller.actors] };
        },
    },
);
/** Who caused a change. */
export type Attribution = schema.Infer<typeof Attribution>;

/** A client its URL identifies: an installation's origin or a CIMD URL, bound by no key. */
const UrlClient = schema.string().regex(/^https?:\/\/[^/?#\s]+(?:\/[^#\s]*)?$/u);

/** The OAuth client a credential was issued to: a device's client, or one its URL identifies. */
export const ClientId = schema.union([schema.identifier("client"), UrlClient]);
/** The OAuth client a credential was issued to. */
export type ClientId = schema.Infer<typeof ClientId>;

/** The schema of the credential a request presented. */
const credentialSchema = schema.object({
    /** The credential kind, such as session. */
    kind: schema.string().min(1),
    /** The credential identifier. */
    id: schema.string().min(1),
    /** The client the credential was issued to, a device's bound by its key, absent for none. */
    client: ClientId.exactOptional(),
    /** The package the credential was verified for. */
    audience: PackageId,
    /** The credential's scope with the scopes inside it, absent for an unscoped one. */
    scope: schema.string().min(1).exactOptional(),
    /** What the credential lets its caller do: read alone, absent for whatever its caller may. */
    access: schema.literal("read").exactOptional(),
    /** The verification time in UTC epoch milliseconds. */
    verifiedAt: Instant,
    /** The time the credential lapses: its expiry, capped by its audience's lifetime. */
    expiresAt: Instant,
    /** The access token's identifier (RFC 7519 jti), absent for one presented directly. */
    tokenId: schema.string().min(1).exactOptional(),
    /** How strongly and how recently its subject authenticated (OIDC acr, auth_time). */
    assurance: AuthenticationAssurance.exactOptional(),
    /** What the workload identities among the subject and actors run as. */
    runs: schema
        .array(
            schema.object({
                /** The workload identity. */
                subject: Subject,
                /** Its deployment, or the installation revision its space's store runs. */
                id: schema.union([
                    schema.identifier("deployment"),
                    schema.identifier("installation-revision"),
                ]),
            }),
        )
        .exactOptional(),
    /** The published release that the installation calling runs, absent for one not stated. */
    release: PackageVersion.exactOptional(),
    /** Trusted attributes access policies read, such as IAM's condition keys. */
    attributes: schema.record(schema.string(), Attribute).exactOptional(),
    /** The log positions its grants were written at, which decisions under it wait for. */
    watermarks: schema.array(Watermark).min(1).exactOptional(),
});
/** The credential a request presented. */
export type Credential = schema.Infer<typeof credentialSchema>;
/** What one workload identity runs as. */
type Runs = NonNullable<Credential["runs"]>[number];

/** The credential a request presented, verified for one audience until it lapses (RFC 9068). */
export const Credential = Object.assign(credentialSchema, {
    /** Key a credential as `<kind>:<id>`, for credential conditions. */
    key(credential: Pick<Credential, "kind" | "id">): string {
        return `${credential.kind}:${credential.id}`;
    },

    /** Read an approval as its approver's credential for the call it approves. */
    approval(
        id: string,
        assurance: AuthenticationAssurance | undefined,
        audience: PackageId,
        now: number,
    ): Credential {
        return {
            kind: "approval",
            id,
            audience,
            verifiedAt: now,
            expiresAt: now + CLOCK_TOLERANCE_MILLISECONDS,
            ...(assurance === undefined ? {} : { assurance }),
        };
    },

    /** Read what a credential vouches a workload identity runs as, if any. */
    runs(credential: Credential, subject: Subject): Runs["id"] | undefined {
        const runs = credential.runs ?? [];

        return runs.find((entry) => Subject.same(entry.subject, subject))?.id;
    },

    /** Require a credential verified and unlapsed at a time. */
    requireLive(credential: Credential, now: number): void {
        if (
            credential.verifiedAt > now + CLOCK_TOLERANCE_MILLISECONDS ||
            now >= credential.expiresAt
        ) {
            throw SyncError.of(
                "CREDENTIAL_UNAUTHENTICATED",
                "authentication required: caller authentication is not current",
            );
        }
    },

    /** Require a credential current at a time for an audience and scope. */
    requireCurrent(credential: Credential, audience: PackageId, now: number, scope?: string) {
        // refuse a credential for another audience or scope
        if (
            credential.audience !== audience ||
            (credential.scope !== undefined && credential.scope !== scope)
        ) {
            throw AccessError.of(
                "AUDIENCE_UNAUTHENTICATED",
                "authentication required: caller authentication has a different audience or scope",
            );
        }

        // refuse a lapsed credential
        Credential.requireLive(credential, now);
    },

    /** Clamp a time to a credential's lifetime: the time, or just before it lapses. */
    clamp(credential: Credential, now: number): number {
        return Math.min(now, credential.expiresAt - 1);
    },
});

/** The schema of a verified caller. */
const callerSchema = schema.object({
    /** Who the call is for. */
    subject: Subject,
    /** The principals acting for the subject in order, the last sending the call. */
    actors: schema.array(Subject),
    /** The subject sets the authenticator vouches the subject is in. */
    groups: schema.array(Subject),
    /** The contacts the subject proved control of. */
    contacts: schema.array(contactSchema),
    /** The grants each actor acts under, from the one before it. */
    grants: schema.array(schema.identifier("grant")),
    /** The permissions that limit the caller. */
    permissions: schema.array(GrantPermission.schema),
});

/** A verified caller with the credential it presented, as a verifier returns them. */
export interface Authentication {
    /** The verified caller. */
    readonly caller: Caller;
    /** The credential it presented. */
    readonly credential: Credential;
    /** Abort once the credential is revoked, absent for one that only expires. */
    readonly revocation?: AbortSignal;
}

/** The credential kind of an anonymous visitor a front door tells apart by its address. */
export const VISITOR_CREDENTIAL = "visitor";

/** The schema of a verified caller with the credential it presented, and anonymous visitors'. */
export const Authentication = Object.assign(
    schema.object({
        /** The verified caller. */
        caller: callerSchema,
        /** The credential it presented. */
        credential: credentialSchema,
    }),
    {
        /** Authenticate an anonymous visitor a front door keys, for an audience over a lifetime. */
        visitor(
            visitor: string,
            audience: PackageId,
            verifiedAt: number,
            lifetime: number,
        ): Authentication {
            return {
                caller: Caller.anonymous(visitor),
                credential: {
                    kind: VISITOR_CREDENTIAL,
                    id: visitor,
                    audience,
                    verifiedAt,
                    expiresAt: verifiedAt + lifetime,
                },
            };
        },
    },
);

/** A verified caller: its schema, and the principals and contacts it derives. */
export const Caller = {
    /** The schema of a verified caller. */
    schema: callerSchema,

    /** The caller of a principal running its code, proven by its server's key. */
    of(subject: Subject): Caller {
        return { subject, actors: [], groups: [], contacts: [], grants: [], permissions: [] };
    },

    /** The caller of a principal that trusted code acts for, the code its actor unless itself. */
    onBehalfOf(subject: Subject, actor: Subject): Caller {
        return Subject.same(subject, actor)
            ? Caller.of(subject)
            : { ...Caller.of(subject), actors: [actor] };
    },

    /** The caller who proves no identity, one visitor apart from the others when keyed. */
    anonymous(visitor?: string): Caller {
        return Caller.of(
            visitor === undefined
                ? ANONYMOUS
                : principal.anonymous.reference(Scope.universe.id, visitor),
        );
    },

    /** Report whether a caller proves no identity. */
    isAnonymous(caller: Pick<Caller, "subject">): boolean {
        return principal.anonymous.is(caller.subject);
    },

    /** Report whether a caller has an identity: a principal, or a visitor its address keys. */
    isIdentified(caller: Pick<Caller, "subject">): boolean {
        return !Subject.same(caller.subject, ANONYMOUS);
    },

    /** Report whether a caller is software: an installation or a space. */
    isSoftware({ subject }: Pick<Caller, "subject">): boolean {
        return principal.installation.is(subject) || principal.space.is(subject);
    },

    /** Key a caller by subject and sending principal, for retries and writers. */
    key(caller: Pick<Caller, "subject" | "actors">): string {
        return JSON.stringify([Subject.key(caller.subject), Subject.key(Caller.sender(caller))]);
    },

    /** Read a caller as its subject alone, without its actors and their grants. */
    alone<Context extends Caller>(caller: Context): Context {
        return { ...caller, actors: [], grants: [], permissions: [] };
    },

    /** Read the principal sending the call: the last actor, else the subject. */
    sender(caller: Pick<Caller, "subject" | "actors">): Subject {
        return caller.actors.at(-1) ?? caller.subject;
    },

    /** Read the principal whose authority decides: the sender under grants, else the subject. */
    principal(caller: Pick<Caller, "subject" | "actors" | "grants">): Subject {
        return caller.grants.length === 0 ? caller.subject : Caller.sender(caller);
    },

    /** Report whether a caller's actors act for its subject under grants. */
    isDelegated(caller: Pick<Caller, "actors" | "grants">): boolean {
        return caller.grants.length > 0 && caller.actors.length > 0;
    },

    /**
     * Report whether permissions limit a caller, under grants or by themselves.
     *
     * Without grants an empty list limits nothing, so pass a caller's permissions on whole.
     */
    isLimited(caller: Pick<Caller, "grants" | "permissions">): boolean {
        return caller.grants.length > 0 || caller.permissions.length > 0;
    },

    /** Require a grant per actor of a limited caller, and a known subject. */
    requireChain(caller: Caller): void {
        if (Caller.isLimited(caller) && caller.grants.length !== caller.actors.length) {
            throw AccessError.of(
                "DELEGATION_UNAUTHENTICATED",
                "authentication required: a delegation chain needs a grant per actor",
            );
        } else if (caller.actors.length > 0 && Caller.isAnonymous(caller)) {
            throw AccessError.of(
                "DELEGATION_UNAUTHENTICATED",
                "authentication required: delegation chain is inconsistent",
            );
        }
    },

    /** Read the contacts the subject proved, none for actors under a grant. */
    contacts(caller: Caller): readonly Contact[] {
        return Caller.isDelegated(caller) ? [] : caller.contacts;
    },

    /** Read the caller and credential a host forwarded with a request, absent without them. */
    forwarded(request: Request): Authentication | undefined {
        // read nothing without the header
        const forwarded = request.headers.get(CALLER_HEADER);
        if (forwarded === null) {
            return undefined;
        }

        // refuse a header that is not a JSON caller with its credential
        const parsed = Authentication.safeParse(JsonValue.parse(forwarded));
        if (!parsed.success) {
            throw AccessError.of("CALLER_INVALID", "forwarded caller is invalid: malformed");
        }

        return parsed.data;
    },

    /** Forward a caller and its credential to a runner in a request's headers. */
    forward({ caller, credential }: Authentication, headers: Headers): void {
        headers.set(CALLER_HEADER, JSON.stringify({ caller, credential }));
    },
};

/** What the authorizer decides on: a verified caller with what its request presented, at a time. */
export interface AccessContext extends Caller {
    /** The credential the request presented, absent for a principal running its code. */
    readonly credential?: Credential;
    /** The digests of the link secrets the request presented. */
    readonly linkSecrets: readonly string[];
    /** The request context the policies' conditions read. */
    readonly attributes: Readonly<Record<string, Attribute>>;
    /** The request's identifier, for conditions bound to one request. */
    readonly request?: string;
    /** The scopes the caller is in, as its request states. */
    readonly placement?: readonly Subject[];
    /** Trusted time of the decision in UTC epoch milliseconds. */
    readonly now: number;
}

/** Build access contexts and read their request attributes. */
export const AccessContext = {
    /** Decide for a caller at a time, with what its request presented. */
    of(
        caller: Caller,
        now: number,
        presented: {
            /** The credential the request presented, absent for a principal's code. */
            readonly credential?: Credential | undefined;
            /** The digests of the link secrets the request presented. */
            readonly linkSecrets?: readonly string[];
            /** The request's identifier. */
            readonly request?: string | undefined;
        } = {},
    ): AccessContext {
        const { credential, linkSecrets = [], request } = presented;

        return {
            ...caller,
            ...(credential === undefined ? {} : { credential }),
            linkSecrets,
            attributes: credential?.attributes ?? {},
            now,
            ...(request === undefined ? {} : { request }),
        };
    },

    /** Decide for an authenticated request at a time, preserving its verified credential. */
    authenticated(
        authentication: Authentication,
        now: number,
        presented: {
            /** The digests of the link secrets the request presented. */
            readonly linkSecrets?: readonly string[];
            /** The request's identifier, for conditions bound to one request. */
            readonly request?: string | undefined;
        } = {},
    ): AccessContext {
        return AccessContext.of(authentication.caller, now, {
            ...presented,
            credential: authentication.credential,
        });
    },

    /** Read how strongly the caller authenticated, a key's strength for a principal's code. */
    assurance(
        context: Pick<AccessContext, "subject" | "actors" | "grants" | "credential" | "now">,
    ): AuthenticationAssurance | undefined {
        // read the credential's, else a key's for a principal's own code, none for code acting for another
        if (context.credential !== undefined) {
            return context.credential.assurance;
        } else if (Caller.isAnonymous(context) || Caller.isDelegated(context)) {
            return undefined;
        } else {
            return { level: KEY_ASSURANCE, authenticatedAt: context.now };
        }
    },

    /** Read a context as if the person confirmed a permission now. */
    confirm(context: AccessContext, permission: PermissionReference, level: number): AccessContext {
        // raise the caller's own credential
        const assurance = { level, authenticatedAt: context.now };
        if (context.credential !== undefined) {
            return { ...context, credential: { ...context.credential, assurance } };
        }
        // take the approval of the person that code acts for
        else if (Caller.isDelegated(context)) {
            const credential = Credential.approval(
                PermissionReference.key(permission),
                assurance,
                permission.packageId,
                context.now,
            );

            return { ...context, credential };
        }

        return context;
    },

    /** Report whether a context's caller is remote, unlike a principal running its code. */
    isRemote(context: Pick<AccessContext, "subject" | "credential">): boolean {
        return context.credential !== undefined || Caller.isAnonymous(context);
    },

    /** Read a request attribute for a policy condition and refuse a missing or non-finite one. */
    attribute(context: AccessContext, name: string): Scalar {
        const value = Object.hasOwn(context.attributes, name)
            ? context.attributes[name]
            : undefined;
        if (value === undefined || (typeof value === "number" && !Number.isFinite(value))) {
            throw AccessError.of(
                "ATTRIBUTE_INVALID",
                `context attribute '${name}' is invalid: missing or does not match its schema`,
            );
        }

        return value;
    },
};
