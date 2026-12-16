import { Condition } from "@destack/db";
import { PackageId } from "@destack/package";
import { canonicalize, Instant, schema } from "@destack/schema";
import { AccessName } from "@destack/sync";
import { AuthenticationAssurance } from "../context/elevation.ts";
import { WILDCARD } from "../declare/grant.ts";
import { EveryPermission, PERMISSION_MODES } from "../declare/permission.ts";
import type { GrantPermission } from "./permission.ts";

/** What narrows the actions of a detail. */
const narrowing = schema.object({
    /** The one scope the actions apply in, absent for every scope of the delegator. */
    locations: schema.tuple([schema.string().min(1)]).exactOptional(),
    /** The one object the actions apply to, absent for every object of the scope. */
    identifier: schema.string().min(1).exactOptional(),
    /** The one method the actions are used through, absent for every method. */
    method: schema.string().min(1).exactOptional(),
    /** How each use runs: at once by default, or once its delegator approves the call. */
    mode: schema.enum(PERMISSION_MODES).exactOptional(),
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
            /** The permissions given on every type that declares them, by name. */
            actions: schema
                .array(schema.tuple([schema.literal(WILDCARD), EveryPermission.shape.every]))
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
            // add a permission on every type to the every-type detail of the same narrowing
            else if ("every" in permission) {
                const key = canonicalize({ ...narrowed, type: WILDCARD, every: true });
                const known = details.get(key);
                const actions: [typeof WILDCARD, EveryPermission["every"]][] =
                    known === undefined || !isEvery(known) ? [] : known.actions;
                details.set(key, {
                    ...narrowed,
                    type: WILDCARD,
                    actions: [...actions, [WILDCARD, permission.every]],
                });
            }
            // add the permission to its package's detail of the same narrowing
            else {
                const { packageId, type, name } = permission;
                const key = canonicalize({ ...narrowed, type: packageId });
                const known = details.get(key);
                const actions: [string, string][] =
                    known === undefined || isWildcard(known) ? [] : known.actions;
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
            ...(locations === undefined ? {} : { scope: locations[0] }),
            ...(identifier === undefined ? {} : { objectId: identifier }),
        };

        // give every permission under the wildcard
        if (isWildcard(detail)) {
            return [{ ...narrowed, permission: WILDCARD }];
        }
        // give each permission on every type
        else if (isEvery(detail)) {
            return detail.actions.map(([, every]): GrantPermission => ({
                ...narrowed,
                permission: { every },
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
): detail is Extract<AuthorizationDetail, { readonly actions: [typeof WILDCARD] }> {
    return detail.actions[0] === WILDCARD;
}

/** Report whether a detail gives permissions on every type, by name. */
function isEvery(
    detail: AuthorizationDetail,
): detail is Extract<
    AuthorizationDetail,
    { readonly actions: [typeof WILDCARD, EveryPermission["every"]][] }
> {
    return detail.type === WILDCARD && detail.actions[0] !== WILDCARD;
}
