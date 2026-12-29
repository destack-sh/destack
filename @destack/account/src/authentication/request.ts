import {
    AccessContext,
    Caller,
    Grant,
    GrantPermission,
    principal,
    type Permission,
    PermissionReference,
    PermissionScope,
    WILDCARD,
    PRESENT,
} from "@destack/access";
import { CatalogIconName } from "@destack/icon";
import { Message } from "@destack/locale";
import { PackageId } from "@destack/package";
import { canonicalize, schema } from "@destack/schema";
import { setting } from "@destack/setting/object";
import { Hue } from "@destack/style";
import {
    ApprovalReview,
    grant,
    invitation,
    type ObjectType,
    relationship,
    AccessPresentation,
    Deletion,
} from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import type { Snapshot, Transaction } from "@destack/db/database";
import type { Environment } from "@destack/environment";
import {
    type ObjectReference,
    type ObjectTypeReference,
    RequestId,
    Scope,
    Subject,
} from "@destack/sync";
import { HandleAvailability } from "../address/handle.ts";
import { AccountError } from "../error/error.ts";
import { Account, HOME_INSTALLATION } from "../object/account.ts";
import { OAUTH_SCOPES } from "../object/application.ts";
import { space } from "../object/space.ts";
import { user } from "../object/user.ts";

/** The OAuth providers people sign in with. */
export const ProviderId = schema.enum(["github", "google", "microsoft"]);
/** An OAuth provider people sign in with. */
export type ProviderId = schema.Infer<typeof ProviderId>;

/** The providers the issuer signs people in through, in the order a sign-in offers them. */
export const SignInProviders = schema.object({
    /** Each provider the issuer has an application at. */
    providers: schema.array(ProviderId),
});

/** A person's answer to a consent: approve it, approve its grant for this sign-in, or deny it. */
export const ConsentDecision = schema.enum(["approve", "approve-once", "deny"]);
/** A person's answer to a consent. */
export type ConsentDecision = schema.Infer<typeof ConsentDecision>;

/** A permission a client asks a person for, with its description. */
export const PermissionPrompt = schema.object({
    /** The grant permission asked for. */
    entry: GrantPermission.schema,
    /** Where it applies: the space, the person's home, their account, or everywhere. */
    within: PermissionScope,
    /** What it lets the client do. */
    access: AccessPresentation,
});
/** A permission a client asks a person for. */
export type PermissionPrompt = schema.Infer<typeof PermissionPrompt>;

/** The permissions every page gets without consent. */
export const NORMAL_PERMISSIONS: Readonly<Record<PermissionScope, Permission[]>> = {
    space: [],
    account: [],
    home: [setting.permission("read")],
    universe: [user.permission("read")],
};

/** The authorization detail type of a grant a delegate asks (RFC 9396 2). */
export const GRANT_DETAIL = "destack_grant";

/** The schema of what a delegate asks a person to grant. */
const consentRequest = schema.object({
    /** The authorization detail type. */
    type: schema.literal(GRANT_DETAIL),
    /** The installation or space the grant goes to. */
    delegate: Subject,
    /** The installation's address in its space, absent for a base one, which its package names. */
    installation: schema.string().min(1).exactOptional(),
    /** The installed package's name, such as @example/notes. */
    package: schema.string().min(1),
    /** The installed package's identifier. */
    packageId: PackageId,
    /** The installed package's title, as launchers show it, absent for a package without one. */
    title: Message.exactOptional(),
    /** The icon of the installed package, absent for one of its own. */
    icon: CatalogIconName.exactOptional(),
    /** The color of the installed package, absent for a space that asks for itself. */
    color: Hue.exactOptional(),
    /** The address of the installation's space. */
    space: schema.string().min(1),
    /** The permissions it asks for, none for a view that lends nothing. */
    permissions: schema.array(PermissionPrompt),
});
/** What a delegate asks a person to grant, as an authorization detail (RFC 9396). */
export const ConsentRequest = Object.assign(consentRequest, {
    /** Read what a request asks beyond a grant. */
    remaining(request: ConsentRequest, granted: readonly GrantPermission[]): ConsentRequest {
        const permissions = request.permissions.filter(
            (prompt) => !GrantPermission.includes(granted, [prompt.entry]),
        );

        return { ...request, permissions };
    },

    /** Read what a request needs a person's consent for, by the account of the delegate's space. */
    async due(
        request: ConsentRequest,
        person: string,
        context: {
            /** The view with the space. */
            readonly snapshot: Pick<Snapshot, "read">;
            /** Find a type by its reference, absent for an unknown one. */
            readonly find: (reference: ObjectTypeReference) => ObjectType | undefined;
        },
    ): Promise<ConsentRequest> {
        // find the space of the delegate, refusing a delegate without one
        const spaceId = schema.identifier("space").safeParse(Grant.spaceId(request.delegate));
        const found = spaceId.success
            ? await context.snapshot.read(space.table).findFirst({ where: { id: spaceId.data } })
            : undefined;
        if (found === undefined) {
            throw AccountError.of(
                "DELEGATE_DENIED",
                "delegate is forbidden: only a space and its installations ask a person",
            );
        }

        // refuse what only an installation in the person's own account may have
        const isOwn = found.scope === Account.personal(person);
        ConsentRequest.require(request, person, found.scope);

        return ConsentRequest.consent(request, { person, isOwn, find: context.find });
    },

    /** Refuse a request outside the person's own account for what only their own apps may have. */
    require(request: ConsentRequest, person: string, account: string): void {
        const { delegate, permissions } = request;
        const personal = permissions.find(({ entry }) =>
            ConsentRequest.isPersonal(
                { delegate, account },
                entry,
                scopeOf(entry, delegate, person),
            ),
        );
        if (account !== Account.personal(person) && personal !== undefined) {
            throw AccountError.of(
                "PERSONAL_PERMISSION_DENIED",
                `permission '${GrantPermission.name(personal.entry.permission)}' is forbidden: only for an installation in the person's own account`,
            );
        }
    },

    /**
     * Report whether only an installation in the person's own account may have a permission.
     *
     * Another space states its package itself, and an identifier that no one guesses.
     */
    isPersonal(
        { delegate, account }: Pick<ConsentRequest, "delegate"> & { readonly account: string },
        entry: GrantPermission,
        within: PermissionScope,
    ): boolean {
        // leave the installation's own space with the space itself, and in its account all but everything
        const { permission, where } = entry;
        if (within === "space" || isOnSpace(entry, delegate, account)) {
            return false;
        } else if (permission === WILDCARD || permission === PRESENT) {
            return true;
        }

        // leave the account by its scope or itself, the rows of the installation, and what every page gets
        const isAccount = (entry.scope ?? entry.objectId) === account;
        const isOwnRows =
            within !== "account" &&
            where !== undefined &&
            canonicalize(where) === canonicalize({ installation: delegate.id });

        return !(isAccount || isOwnRows || isNormal(permission, within));
    },

    /** List what Home asks on its space itself: everything, and who has access. */
    onSpace(itself: Pick<ObjectReference, "scope" | "id">): GrantPermission[] {
        const { scope, id } = itself;
        const where = { "object-id": id };

        return [
            { permission: WILDCARD, scope, objectId: id },
            { permission: relationship.permission("read"), scope, where },
            { permission: invitation.permission("read"), scope, where },
        ];
    },

    /**
     * Leave the personal permissions out of a chain of grants, outside the person's own account.
     *
     * A person's own client grants what a server asks, which may be the machine of any space.
     */
    async limit<Each extends Pick<Grant, "delegator" | "delegate" | "permissions">>(
        chain: readonly Each[],
        snapshot: Pick<Snapshot, "read">,
    ): Promise<Each[]> {
        // take a chain that no person starts whole
        const person = chain[0]?.delegator;
        if (person === undefined || !principal.user.is(person)) {
            return [...chain];
        }

        return await Promise.all(
            chain.map(async (each) => {
                // take a delegate without a space whole, and one in the person's own account
                const spaceId = schema.identifier("space").safeParse(Grant.spaceId(each.delegate));
                const found = spaceId.success
                    ? await snapshot.read(space.table).findFirst({ where: { id: spaceId.data } })
                    : undefined;
                if (!spaceId.success || found?.scope === Account.personal(person.id)) {
                    return each;
                }

                // leave them out of any other link, and everything of a deleted space
                const { delegate } = each;
                const permissions = each.permissions.filter(
                    (entry) =>
                        found !== undefined &&
                        !ConsentRequest.isPersonal(
                            { delegate, account: found.scope },
                            entry,
                            scopeOf(entry, delegate, person.id),
                        ),
                );

                return { ...each, permissions };
            }),
        );
    },

    /** Read what a request needs a person's consent for, as each permission's type describes it. */
    consent(
        request: ConsentRequest,
        context: {
            /** The person. */
            readonly person: string;
            /** Whether the delegate's space is in the person's own account. */
            readonly isOwn: boolean;
            /** Find a type by its reference, absent for an unknown one. */
            readonly find: (reference: ObjectTypeReference) => ObjectType | undefined;
        },
    ): ConsentRequest {
        // consent implicitly to Home in the person's own account
        const { person, isOwn, find } = context;
        if (isOwn && request.installation === HOME_INSTALLATION) {
            return { ...request, permissions: [] };
        }

        // place and describe each permission that needs consent
        const permissions = request.permissions
            .filter(({ entry }) => !ConsentRequest.isImplicit(request, entry, context))
            .map(({ entry }) => ({
                entry,
                within: scopeOf(entry, request.delegate, person),
                access: AccessPresentation.of(entry, find),
            }));

        return { ...request, permissions };
    },

    /** Merge a request's permissions into its person's grant, until a session ends if given. */
    async merge(
        request: ConsentRequest,
        person: string,
        context: {
            readonly objects: Pick<ObjectStore, "mutate">;
            readonly environment: Pick<Environment, "clock" | "crypto" | "random">;
            readonly transaction?: Transaction;
            readonly session?: { readonly id: string; readonly expiresAt: number };
        },
    ): Promise<void> {
        const { objects, environment, transaction, session } = context;
        const caller = Caller.of(principal.user.reference(Scope.universe.id, person));
        await objects.mutate(
            AccessContext.of(caller, environment.clock.now()),
            {
                id: RequestId.create(environment),
                calls: [
                    grant.call("merge", {
                        ...grant.in(person),
                        delegate: request.delegate,
                        ...(principal.installation.is(request.delegate)
                            ? { packageId: request.packageId }
                            : {}),
                        permissions: request.permissions.map((prompt) => prompt.entry),
                        ...(session === undefined
                            ? {}
                            : { sessionId: session.id, expiresAt: session.expiresAt }),
                    }),
                ],
            },
            transaction === undefined ? {} : { transaction },
        );
    },

    /** Report whether a permission has a person's implicit consent. */
    isImplicit(
        request: Pick<ConsentRequest, "delegate" | "packageId" | "installation">,
        entry: GrantPermission,
        context: { readonly person: string; readonly isOwn: boolean },
    ): boolean {
        // consent to what the space approved at install, in that space
        const within = scopeOf(entry, request.delegate, context.person);
        if (within === "space") {
            return true;
        }
        // consent to Home on the space itself, no other installation
        else if (isOnSpace(entry, request.delegate, entry.scope)) {
            return request.installation === HOME_INSTALLATION;
        }
        // consent to the app's own rows in the person's own account
        else if (entry.where !== undefined) {
            const where = canonicalize(entry.where);

            return (
                context.isOwn &&
                (where === canonicalize({ installation: request.delegate.id }) ||
                    where === canonicalize({ "package-id": request.packageId }))
            );
        }
        // consent to the normal permissions
        else {
            const { permission } = entry;

            return (
                permission !== WILDCARD && permission !== PRESENT && isNormal(permission, within)
            );
        }
    },
});
/** The grant a delegate asks a person for, as an authorization request. */
export type ConsentRequest = schema.Infer<typeof consentRequest>;

/** Report whether every page gets a permission without consent. */
function isNormal(permission: PermissionReference, within: PermissionScope): boolean {
    const key = PermissionReference.key(permission);

    return NORMAL_PERMISSIONS[within].some((normal) => PermissionReference.key(normal) === key);
}

/** Report whether a permission is one that Home asks on the delegate's space in an account. */
function isOnSpace(
    entry: GrantPermission,
    delegate: Subject,
    account: string | undefined,
): boolean {
    const spaceId = Grant.spaceId(delegate);

    return (
        spaceId !== null &&
        account !== undefined &&
        ConsentRequest.onSpace({ scope: account, id: spaceId }).some(
            (each) => canonicalize(each) === canonicalize(entry),
        )
    );
}

/** Read the scope a permission applies in, from its delegate and its person. */
function scopeOf(entry: GrantPermission, delegate: Subject, person: string): PermissionScope {
    // apply an unbound permission everywhere
    const { scope } = entry;
    if (scope === undefined) {
        return "universe";
    }
    // apply one in the delegate's space
    else if (scope === Grant.spaceId(delegate)) {
        return "space";
    }
    // apply one in the person's home, else in an account
    else {
        const home = Account.home(Account.personal(person));

        return scope === person || scope === home ? "home" : "account";
    }
}

/** The application asking, by its client identifier and the name people read. */
const RequestClient = schema.object({
    /** The client identifier. */
    id: schema.string(),
    /** The name people read. */
    name: schema.string(),
});

/** A stored authorization request as a consent view reviews it. */
export const AuthorizationRequestReview = schema.object({
    /** The application asking. */
    client: RequestClient,
    /** The scopes it asks for. */
    scopes: schema.array(schema.enum(OAUTH_SCOPES)),
    /** Whether the person signs in again before deciding. */
    isLoginDue: schema.boolean(),
    /** What the person must consent to, null without a grant. */
    grant: ConsentRequest.nullable(),
    /** The package whose call the sign-in confirms, null for a sign-in alone. */
    packageId: PackageId.nullable(),
    /** The title of the space asking, null for another client or a signed-out person. */
    space: schema.string().nullable(),
});
/** A stored authorization request as a consent page reviews it. */
export type AuthorizationRequestReview = schema.Infer<typeof AuthorizationRequestReview>;

/** A consent view's decision of a stored authorization request. */
export const AuthorizationRequestDecision = schema.object({
    /** The stored request's reference (RFC 9126). */
    requestUri: schema.string().min(1),
    /** Approve or deny. */
    decision: ConsentDecision,
});

/** Where the browser goes after a decision of an authorization request. */
export const AuthorizationRequestOutcome = schema.object({
    /** The client's redirect with its code or error. */
    location: schema.string(),
});
/** Where the browser goes after a decision of an authorization request. */
export type AuthorizationRequestOutcome = schema.Infer<typeof AuthorizationRequestOutcome>;

/** A device's sign-in as a verification view reviews it. */
export const DeviceRequestReview = schema.object({
    /** The application on the device. */
    client: RequestClient,
    /** The scopes it asks for. */
    scopes: schema.array(schema.string()),
    /** Whether the person decided it yet, and how. */
    status: schema.enum(["pending", "approved", "denied"]),
});
/** A device's sign-in as a verification page reviews it. */
export type DeviceRequestReview = schema.Infer<typeof DeviceRequestReview>;

/** A verification view's decision of a device's sign-in. */
export const DeviceRequestDecision = schema.object({
    /** The code the device shows (RFC 8628). */
    userCode: schema.string().min(1),
    /** Approve or deny. */
    decision: schema.enum(["approve", "deny"]),
});
/** A verification view's decision of a device's sign-in. */
export type DeviceRequestDecision = schema.Infer<typeof DeviceRequestDecision>;

/** A device's sign-in once decided. */
export const DeviceRequestOutcome = schema.object({
    /** How the person decided it. */
    status: schema.enum(["approved", "denied"]),
});
/** A device's sign-in once decided. */
export type DeviceRequestOutcome = schema.Infer<typeof DeviceRequestOutcome>;

/** An approval in a space, and where the browser goes back to. */
export const ApprovalRequest = schema.object({
    /** The space it is in. */
    space: schema.identifier("space"),
    /** The approval. */
    id: schema.identifier("approval"),
    /** The Home address the person came from, their own Home without one. */
    return: schema.url().exactOptional(),
});
/** An approval in a space, and where the browser goes back to. */
export type ApprovalRequest = schema.Infer<typeof ApprovalRequest>;

/** An approval as an approval view reviews it. */
export const ApprovalRequestReview = schema.object({
    /** What it asks, as its space words it. */
    review: ApprovalReview,
    /** What the plan deletes for good, empty for another approval. */
    deletions: schema.array(Deletion),
    /** Where the browser goes back to. */
    location: schema.string(),
});
/** An approval as an approval view reviews it. */
export type ApprovalRequestReview = schema.Infer<typeof ApprovalRequestReview>;

/** An approval view's decision. */
export const ApprovalRequestDecision = ApprovalRequest.extend({
    /** Approve or reject. */
    decision: schema.enum(["approve", "reject"]),
});
/** An approval view's decision. */
export type ApprovalRequestDecision = schema.Infer<typeof ApprovalRequestDecision>;

/** Where the browser goes after a decision of an approval. */
export const ApprovalRequestOutcome = schema.object({
    /** The Home address it goes back to. */
    location: schema.string(),
});
/** Where the browser goes after a decision of an approval. */
export type ApprovalRequestOutcome = schema.Infer<typeof ApprovalRequestOutcome>;

/** A sign-up's check of a typed handle. */
export const HandleCheck = schema.object({
    /** The handle as typed. */
    handle: schema.string(),
    /** Whether it is free, taken, or no handle. */
    availability: HandleAvailability,
});
/** A sign-up's check of a typed handle. */
export type HandleCheck = schema.Infer<typeof HandleCheck>;

/** Whether an address gets the emails of a space. */
export const StopReview = schema.object({
    /** The title of the space. */
    title: schema.string(),
    /** Whether the address stopped them. */
    isStopped: schema.boolean(),
});
/** Whether an address gets the emails of a space. */
export type StopReview = schema.Infer<typeof StopReview>;

/** Where a signed-in person's Home answers: starting while no machine serves their home yet. */
export const HomeLocation = schema.discriminatedUnion("status", [
    schema.object({
        /** No machine answers for the person's home yet. */
        status: schema.literal("starting"),
    }),
    schema.object({
        /** A machine answers for the person's home. */
        status: schema.literal("serving"),
        /** Home's URL in the person's home space. */
        url: schema.string(),
    }),
]);
/** Where a signed-in person's Home answers. */
export type HomeLocation = schema.Infer<typeof HomeLocation>;

/** The user of the issuer's session answer, null when signed out. */
export const SessionUser = schema
    .looseObject({
        /** The person. */
        user: schema.looseObject({
            /** The person's identifier, the scope of their own objects. */
            id: schema.identifier("user"),
            /** The person's email address, which codes go to. */
            email: schema.string(),
        }),
    })
    .nullable();

/** The fields read of a WebAuthn answer, to which browsers add (PublicKeyCredential). */
const answer = {
    /** The credential's identifier, as base64url. */
    id: schema.string(),
    /** The credential's identifier again, as browsers write it. */
    rawId: schema.string(),
    /** The type of the credential. */
    type: schema.literal("public-key"),
    /** Whether the device is part of the computer, or moves between computers. */
    authenticatorAttachment: schema.enum(["platform", "cross-platform"]).exactOptional(),
    /** The results of extensions, of which a sign-in asks none. */
    clientExtensionResults: schema.looseObject({}),
};

/** A browser's answer to a passkey's creation (WebAuthn RegistrationResponseJSON). */
export const PasskeyRegistration = schema.looseObject({
    ...answer,
    /** The device's response. */
    response: schema.looseObject({
        /** What the browser saw: the challenge and the origin. */
        clientDataJSON: schema.string(),
        /** The new credential, attested by its device. */
        attestationObject: schema.string(),
        /** The transports a browser reaches the passkey over. */
        transports: schema.array(schema.string()).exactOptional(),
    }),
});
/** A browser's answer to a passkey's creation. */
export type PasskeyRegistration = schema.Infer<typeof PasskeyRegistration>;

/** A browser's answer by a passkey (WebAuthn AuthenticationResponseJSON). */
export const PasskeyAssertion = schema.looseObject({
    ...answer,
    /** The device's response. */
    response: schema.looseObject({
        /** What the browser saw: the challenge and the origin. */
        clientDataJSON: schema.string(),
        /** What the device saw: the relying party, the person's presence and the counter. */
        authenticatorData: schema.string(),
        /** The signature over both. */
        signature: schema.string(),
        /** The identifier of the passkey's person, as base64url. */
        userHandle: schema.base64url().exactOptional(),
    }),
});
/** A browser's answer by a passkey. */
export type PasskeyAssertion = schema.Infer<typeof PasskeyAssertion>;

/** An answer that a person is who they say, by one of their factors or a recovery code. */
export const FactorAnswer = schema.discriminatedUnion("kind", [
    schema.object({
        /** An answer by a passkey. */
        kind: schema.literal("passkey"),
        /** What the browser answers. */
        assertion: PasskeyAssertion,
    }),
    schema.object({
        /** An answer by an authenticator app or a recovery code. */
        kind: schema.enum(["authenticator", "recovery"]),
        /** The code. */
        code: schema.string().min(1),
    }),
]);
/** An answer that a person is who they say. */
export type FactorAnswer = schema.Infer<typeof FactorAnswer>;

/** An answer that a signed-in person without a factor is who they say, by a mailed code. */
export const EmailAnswer = schema.object({
    /** An answer by a mailed code. */
    kind: schema.literal("email"),
    /** The code. */
    code: schema.string().min(1),
});
/** An answer by a mailed code. */
export type EmailAnswer = schema.Infer<typeof EmailAnswer>;

/** The first answer of a new factor. */
export const FactorRegistration = schema.discriminatedUnion("kind", [
    schema.object({
        /** A new passkey. */
        kind: schema.literal("passkey"),
        /** What the browser answers. */
        registration: PasskeyRegistration,
    }),
    schema.object({
        /** A new authenticator app. */
        kind: schema.literal("authenticator"),
        /** The app's first code. */
        code: schema.string().min(1),
    }),
]);
/** The first answer of a new factor. */
export type FactorRegistration = schema.Infer<typeof FactorRegistration>;

/** What a browser asks a passkey with, whose challenge the answer signs (WebAuthn 5.5). */
export const PasskeyChallenge = schema.looseObject({
    /** The challenge, as base64url. */
    challenge: schema.string(),
});

/** What a browser creates a passkey with (WebAuthn 5.4). */
export const PasskeyCreation = PasskeyChallenge.extend({
    /** The relying party the passkey belongs to. */
    rp: schema.object({ id: schema.string(), name: schema.string() }),
    /** The person the passkey signs in. */
    user: schema.object({
        id: schema.string(),
        name: schema.string(),
        displayName: schema.string(),
    }),
    /** The algorithms the passkey may sign with, the preferred first. */
    pubKeyCredParams: schema.array(
        schema.object({ type: schema.literal("public-key"), alg: schema.number().int() }),
    ),
});
/** What a browser creates a passkey with. */
export type PasskeyCreation = schema.Infer<typeof PasskeyCreation>;

/** What a person's device needs to begin a new factor. */
export const FactorStart = schema.discriminatedUnion("kind", [
    schema.object({
        /** A new passkey. */
        kind: schema.literal("passkey"),
        /** What its creation is asked with. */
        creation: PasskeyCreation,
    }),
    schema.object({
        /** A new authenticator app. */
        kind: schema.literal("authenticator"),
        /** The address the app enrolls from, shown as a QR code. */
        uri: schema.string(),
    }),
]);
/** What a person's device needs to begin a new factor. */
export type FactorStart = schema.Infer<typeof FactorStart>;

/** What a new factor or a renewal answers. */
export const FactorOutcome = schema.object({
    /** The recovery codes issued, absent for a person who already has some. */
    recoveryCodes: schema.array(schema.string()).exactOptional(),
});
