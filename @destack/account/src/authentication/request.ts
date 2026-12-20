import {
    AccessContext,
    Caller,
    GrantPermission,
    principal,
    type Permission,
    PermissionReference,
    PermissionScope,
    WILDCARD,
    PRESENT,
} from "@destack/access";
import { Message } from "@destack/locale";
import { PackageId } from "@destack/package";
import { canonicalize, schema } from "@destack/schema";
import { setting } from "@destack/setting/object";
import { grant } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import type { Transaction } from "@destack/db/database";
import type { Environment } from "@destack/environment";
import { RequestId, Scope, Subject } from "@destack/sync";
import { HandleAvailability } from "../address/handle.ts";
import { HOME_INSTALLATION } from "../object/account.ts";
import { OAUTH_SCOPES } from "../object/application.ts";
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
export const NORMAL_PERMISSIONS: Readonly<Record<PermissionScope, readonly Permission[]>> = {
    space: [],
    account: [],
    home: [setting.permission("read")],
    universe: [user.permission("read")],
};

/** The authorization detail type of a grant a delegate asks (RFC 9396 2). */
export const GRANT_DETAIL = "destack_grant";

/** The schema of a grant a delegate asks a person for. */
const grantDetailSchema = schema.object({
    /** The authorization detail type. */
    type: schema.literal(GRANT_DETAIL),
    /** The installation or space the grant goes to. */
    delegate: Subject,
    /** What the grant lets its delegate do: act for the person, or run agents for them. */
    delegation: schema.enum(["self", "agent"]),
    /** The installation's address in its space, absent for a base one, which its package names. */
    installation: schema.string().min(1).exactOptional(),
    /** The installed package's name, such as @example/notes. */
    package: schema.string().min(1),
    /** The installed package's identifier. */
    packageId: PackageId,
    /** The installed package's title, as launchers show it, absent for a package without one. */
    title: Message.exactOptional(),
    /** The address of the installation's space. */
    space: schema.string().min(1),
    /** The permissions it asks for, none for a view that lends nothing. */
    permissions: schema.array(PermissionPrompt),
});
/** The grant a delegate asks a person for, as an authorization detail (RFC 9396). */
export const GrantDetail = Object.assign(grantDetailSchema, {
    /** Read what a detail asks beyond a grant. */
    remaining(detail: GrantDetail, granted: readonly GrantPermission[]): GrantDetail {
        const permissions = detail.permissions.filter(
            (prompt) => !GrantPermission.includes(granted, [prompt.entry]),
        );

        return { ...detail, permissions };
    },

    /** Read what a detail needs consent for. */
    consent(detail: GrantDetail): GrantDetail {
        // ask for all of an agent grant, a new authority with no implicit part
        if (detail.delegation === "agent") {
            return detail;
        }
        // consent implicitly to Home
        else if (detail.installation === HOME_INSTALLATION) {
            return { ...detail, permissions: [] };
        }
        // consent implicitly to what the space approved and to the app's own rows
        else {
            const permissions = detail.permissions.filter(
                (prompt) => !GrantDetail.isImplicit(detail, prompt),
            );

            return { ...detail, permissions };
        }
    },

    /** Merge a detail's permissions into its person's grant, until a session ends if given. */
    async merge(
        detail: GrantDetail,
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
                        delegate: detail.delegate,
                        delegation: detail.delegation,
                        ...(principal.installation.is(detail.delegate)
                            ? { appPackageId: detail.packageId }
                            : {}),
                        permissions: detail.permissions.map((prompt) => prompt.entry),
                        ...(session === undefined
                            ? {}
                            : { sessionId: session.id, expiresAt: session.expiresAt }),
                    }),
                ],
            },
            transaction === undefined ? {} : { transaction },
        );
    },

    /** Report whether a prompt has implicit consent. */
    isImplicit(detail: GrantDetail, prompt: PermissionPrompt): boolean {
        const { entry } = prompt;

        // consent to what the space approved at install
        if (prompt.within === "space") {
            return true;
        }
        // consent to the app's own rows
        else if (entry.where !== undefined) {
            const where = canonicalize(entry.where);

            return (
                where === canonicalize({ installation: detail.delegate.id }) ||
                where === canonicalize({ "package-id": detail.packageId })
            );
        }
        // consent to the normal permissions
        else {
            const { permission } = entry;

            return (
                permission !== WILDCARD &&
                permission !== PRESENT &&
                NORMAL_PERMISSIONS[prompt.within].some(
                    (normal) =>
                        PermissionReference.key(normal) === PermissionReference.key(permission),
                )
            );
        }
    },
});
/** The grant a delegate asks a person for, as an authorization detail. */
export type GrantDetail = schema.Infer<typeof grantDetailSchema>;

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
    grant: GrantDetail.nullable(),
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

/** A sign-up's check of a typed handle. */
export const HandleCheck = schema.object({
    /** The handle as typed. */
    handle: schema.string(),
    /** Whether it is free, taken, or no handle. */
    availability: HandleAvailability,
});
/** A sign-up's check of a typed handle. */
export type HandleCheck = schema.Infer<typeof HandleCheck>;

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

/** The person a browser's session signs in, null for a signed-out browser. */
export const SignedInPerson = schema
    .looseObject({
        /** The person. */
        user: schema.looseObject({
            /** The person's identifier, the scope of their own objects. */
            id: schema.identifier("user"),
        }),
    })
    .nullable();
