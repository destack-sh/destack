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
    ObjectDescription,
    type ObjectType,
    relationship,
    StepText,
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
    /** What the permission lets the client do, as its declaring package describes it. */
    description: Message,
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
                description: describe(entry.permission, find),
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

/** Describe a permission as its type does, one of an unknown type by its name. */
function describe(
    permission: GrantPermission["permission"],
    find: (reference: ObjectTypeReference) => ObjectType | undefined,
): Message {
    // write its name for an unknown type
    const name = GrantPermission.name(permission);

    return (
        ObjectDescription.explain(permission, (reference) => {
            const type = find(reference);

            return type === undefined ? undefined : ObjectDescription.of(type);
        }) ?? {
            package: setting.package.id,
            id: `permission.${name}`,
            source: name,
            values: {},
        }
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
    /** What the plan it asks for lets the application do, none for another approval. */
    requests: schema.array(StepText),
    /** What the plan deletes for good. */
    deletions: schema.array(StepText),
    /** The plan's other steps, as the database words them. */
    steps: schema.array(schema.string()),
    /** The version it asks to run, absent for another approval or a build. */
    version: schema.string().exactOptional(),
    /** The version that serves now, absent before one does. */
    current: schema.string().exactOptional(),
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
        }),
    })
    .nullable();
