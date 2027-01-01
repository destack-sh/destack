import { Condition } from "@destack/db";
import { PackageId } from "@destack/package";
import { canonicalize, Instant, schema } from "@destack/schema";
import { AccessName } from "@destack/sync";
import { AuthenticationAssurance } from "../context/elevation.ts";
import { WILDCARD } from "../declare/grant.ts";
import { PRESENT, PERMISSION_MODES } from "../declare/permission.ts";
import type { GrantPermission } from "./permission.ts";

/** What narrows the actions of a detail. */
const narrowing = schema.object({
    /** The one scope the actions apply in, absent for every scope of the delegator. */
    locations: schema.tuple([schema.string().min(1)]).exactOptional(),
    /** The one object the actions apply to, absent for every object of the scope. */
    identifier: schema.string().min(1).exactOptional(),
    /** The one method the actions are used through, absent for every method. */
    method: schema.string().min(1).exactOptional(),
    /** Whether it holds at once, the default, or once its delegator approves a request. */
    mode: schema.enum(PERMISSION_MODES).exactOptional(),
    /** The package the objects are of, absent for every package. */
    packageId: PackageId.exactOptional(),
    /** When the actions lapse. */
    until: Instant.exactOptional(),
    /** How the delegator authenticated when granting them. */
    assurance: AuthenticationAssurance.exactOptional(),
    /** The condition the objects meet, absent for all objects. */
    where: Condition.schema.exactOptional(),
});

/** The schema of an authorization detail: a package's permissions, or every permission. */
const authorizationDetail = schema.union([
    narrowing
        .extend({
            /** The package declaring the permissions. */
            type: PackageId,
            /** The permissions given, each as its type and name. */
            actions: schema.array(schema.tuple([AccessName, AccessName])).min(1),
        })
        .strict(),
    narrowing
        .extend({
            /** The package of the objects. */
            type: PackageId,
            /** Every permission on them. */
            actions: schema.tuple([schema.literal(WILDCARD)]),
        })
        .strict(),
    narrowing
        .extend({
            /** Every package. */
            type: schema.literal(WILDCARD),
            /** Every permission. */
            actions: schema.tuple([schema.literal(WILDCARD)]),
        })
        .strict(),
    narrowing
        .extend({
            /** Every package. */
            type: schema.literal(WILDCARD),
            /** The actions on every type. */
            actions: schema
                .array(schema.tuple([schema.literal(WILDCARD), schema.literal(PRESENT)]))
                .min(1),
        })
        .strict(),
]);
/** A token's grant permissions of one package that share what narrows them (RFC 9396 2). */
export type AuthorizationDetail = schema.Infer<typeof authorizationDetail>;

/** A token's grant permissions of one package that share what narrows them (RFC 9396 2). */
export const AuthorizationDetail = Object.assign(authorizationDetail, {
    /** Group grant permissions into details, one per package and narrowing. */
    group(permissions: readonly GrantPermission[]): AuthorizationDetail[] {
        // key each detail by its package or the wildcard, and what narrows it
        const details = new Map<string, AuthorizationDetail>();
        for (const entry of permissions) {
            // write what narrows the permission
            const { permission, scope, objectId, ...rest } = entry;
            const narrowed = {
                ...rest,
                ...(scope === undefined ? {} : { locations: [scope] satisfies [string] }),
                ...(objectId === undefined ? {} : { identifier: objectId }),
            };

            // give every permission under the wildcard
            if (permission === WILDCARD) {
                const key = canonicalize({ ...narrowed, type: WILDCARD });
                details.set(key, { ...narrowed, type: WILDCARD, actions: [WILDCARD] });
            }
            // add PRESENT to the every-type detail with the same narrowing
            else if (permission === PRESENT) {
                const key = canonicalize({ ...narrowed, type: WILDCARD, every: true });
                const known = details.get(key);
                const actions: [typeof WILDCARD, typeof PRESENT][] =
                    known === undefined || !isEvery(known) ? [] : known.actions;
                details.set(key, {
                    ...narrowed,
                    type: WILDCARD,
                    actions: [...actions, [WILDCARD, PRESENT]],
                });
            }
            // give everything of a package in a detail of its own
            else if (!("type" in permission)) {
                const type = permission.packageId;
                const key = canonicalize({ ...narrowed, type, every: true });
                details.set(key, { ...narrowed, type, actions: [WILDCARD] });
            }
            // add the permission to its package's detail of the same narrowing
            else {
                const { packageId, type, name } = permission;
                const key = canonicalize({ ...narrowed, type: packageId });
                const known = details.get(key);
                const actions: [string, string][] =
                    known === undefined || isWildcard(known) || isPackage(known)
                        ? []
                        : known.actions;
                details.set(key, {
                    ...narrowed,
                    type: packageId,
                    actions: [...actions, [type, name]],
                });
            }
        }

        return [...details.values()];
    },

    /** Read the grant permissions a detail gives, one per action. */
    permissions(detail: AuthorizationDetail): GrantPermission[] {
        // read what narrows the actions
        const { locations, identifier, ...rest } = detail;
        const narrowed = {
            ...(rest.method === undefined ? {} : { method: rest.method }),
            ...(rest.mode === undefined ? {} : { mode: rest.mode }),
            ...(rest.until === undefined ? {} : { until: rest.until }),
            ...(rest.assurance === undefined ? {} : { assurance: rest.assurance }),
            ...(rest.where === undefined ? {} : { where: rest.where }),
            ...(rest.packageId === undefined ? {} : { packageId: rest.packageId }),
            ...(locations === undefined ? {} : { scope: locations[0] }),
            ...(identifier === undefined ? {} : { objectId: identifier }),
        };

        // give everything of a package
        if (isPackage(detail)) {
            return [{ ...narrowed, permission: { packageId: detail.type } }];
        }
        // give every permission under the wildcard
        else if (isWildcard(detail)) {
            return [{ ...narrowed, permission: WILDCARD }];
        }
        // give each action on every type
        else if (isEvery(detail)) {
            return detail.actions.map(([, name]): GrantPermission => ({
                ...narrowed,
                permission: name,
            }));
        }
        // give each of the package's permissions
        else {
            return detail.actions.map(([type, name]): GrantPermission => ({
                ...narrowed,
                permission: { packageId: detail.type, type, name },
            }));
        }
    },
});

/** Report whether a detail gives every permission. */
function isWildcard(
    detail: AuthorizationDetail,
): detail is Extract<
    AuthorizationDetail,
    { readonly type: typeof WILDCARD; readonly actions: [typeof WILDCARD] }
> {
    return detail.type === WILDCARD && detail.actions[0] === WILDCARD;
}

/** Report whether a detail gives every permission of a package. */
function isPackage(
    detail: AuthorizationDetail,
): detail is Extract<
    AuthorizationDetail,
    { readonly type: PackageId; readonly actions: [typeof WILDCARD] }
> {
    return detail.type !== WILDCARD && detail.actions[0] === WILDCARD;
}

/** Report whether a detail gives actions on every type. */
function isEvery(
    detail: AuthorizationDetail,
): detail is Extract<
    AuthorizationDetail,
    { readonly actions: [typeof WILDCARD, typeof PRESENT][] }
> {
    return detail.type === WILDCARD && detail.actions[0] !== WILDCARD;
}
