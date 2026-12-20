import { Table, type SelectRecord } from "@destack/db";
import { WILDCARD } from "../declare/grant.ts";
import { AccessContext, Caller } from "../context/context.ts";
import { isPrincipal, principal } from "../declare/principal.ts";
import type { Authorization } from "../authorizer/authorization.ts";
import type { Snapshot } from "@destack/db/database";
import { Identifier, Instant, nth, schema } from "@destack/schema";
import { ObjectReference, Scope, Subject } from "@destack/sync";
import { AccessError } from "../error/index.ts";
import { PRESENT } from "../declare/permission.ts";
import { GrantPermission } from "./permission.ts";
import { AccessSchema } from "../authorizer/schema.ts";
import { accessGrant, DELEGATIONS } from "./table.ts";

/** The schema of what a delegator grants: delegate, permissions and lapse. */
const grantInputSchema = schema.object({
    /** The principal acting for the delegator. */
    delegate: Subject,
    /** The permissions the delegate may use for the delegator. */
    permissions: schema.array(GrantPermission.schema),
    /** The exclusive time the grant lapses, in Unix milliseconds, absent for none. */
    expiresAt: Instant.exactOptional(),
    /** The delegator's session the grant ends with, absent for none. */
    sessionId: schema.identifier("session").exactOptional(),
    /** For whom the delegate acts: the delegator by default, or a space's invoking actors. */
    delegation: schema.enum(DELEGATIONS).exactOptional(),
    /** The package an installation delegate runs, as the delegator consents to it. */
    appPackageId: schema.identifier("package").exactOptional(),
});

/** A delegator's grant of permissions to a delegate acting for it. */
export type Grant = SelectRecord<typeof accessGrant>;

/** For whom a grant lets its delegate act. */
export type Delegation = (typeof DELEGATIONS)[number];

/** How a new grant meets its delegator's earlier one, as in FAPI Grant Management. */
export type GrantAction = "replace" | "merge";

/** A grant: its token claim, and its liveness for a caller. */
export const Grant = {
    /** The schema of what a delegator grants: delegate, permissions and lapse. */
    input: grantInputSchema,

    /** Read the id of the space a delegate acts in: its own or its installation's, else none. */
    spaceId(delegate: Subject): string | null {
        return principal.space.is(delegate)
            ? delegate.id
            : principal.installation.is(delegate)
              ? delegate.scope
              : null;
    },

    /** Act for a subject through actors under their grants, within what all give at a time. */
    caller(
        chain: { readonly subject: Subject; readonly actors: readonly Subject[] },
        grants: readonly Grant[],
        now: number,
    ): Caller {
        // intersect what each link's grant gives
        let given: GrantPermission[] | undefined;
        for (const grant of grants) {
            given = GrantPermission.intersect(given, GrantPermission.live(grant.permissions, now));
        }

        return {
            ...Caller.of(chain.subject),
            actors: [...chain.actors],
            grants: grants.map((grant) => grant.id),
            permissions: given ?? [],
        };
    },

    /** Read a grant by identifier as a snapshot shows it, absent once revoked. */
    async read(
        reader: Pick<Snapshot, "read">,
        id: Identifier<"grant">,
    ): Promise<Grant | undefined> {
        return reader.read(accessGrant).findFirst({ where: { id } });
    },

    /** Read what a delegated caller may use at its time, all for a caller under no grant. */
    permissions(context: AccessContext): GrantPermission[] | undefined {
        return context.grants.length === 0
            ? undefined
            : GrantPermission.live(context.permissions, context.now);
    },

    /**
     * Read what a delegated caller may use, each installation within its space's grant.
     *
     * A person's consent to an app gives at most what the app's space lets it do for its users now.
     * A replica of a space lacks its grants, so it uses the consent and the space decides.
     */
    async usable(
        reader: Pick<Snapshot, "read">,
        context: AccessContext,
        chain: readonly string[],
        homes: readonly string[],
    ): Promise<GrantPermission[] | undefined> {
        // leave a caller under no grant, or acting for anyone but a person
        const permissions = Grant.permissions(context);
        if (permissions === undefined || !principal.user.is(context.subject)) {
            return permissions;
        }

        // keep each home space's entries within its live grant to its installation
        const installations = context.actors.filter(
            (actor) => principal.installation.is(actor) && homes.includes(actor.scope),
        );
        if (installations.length === 0) {
            return permissions;
        }

        // spell an unscoped entry out in each scope of the chain, so each space bounds its own
        let usable = permissions.flatMap((entry) =>
            entry.scope === undefined ? chain.map((scope) => ({ ...entry, scope })) : [entry],
        );
        for (const installation of installations) {
            const space = principal.space.reference(Scope.universe.id, installation.scope);
            const parties = { delegator: space, delegate: installation };
            const bound = await Grant.find(reader, parties, context.now, "actors");
            const inside = usable.filter((entry) => entry.scope === installation.scope);
            const outside = usable.filter((entry) => entry.scope !== installation.scope);
            const within = GrantPermission.within(inside, bound?.permissions ?? []);
            usable = [...outside, ...within];
        }

        return usable;
    },

    /** Find a delegator's unexpired grant of a delegation to a delegate, absent without one. */
    async find(
        reader: Pick<Snapshot, "read">,
        parties: { readonly delegator: Subject; readonly delegate: Subject },
        now: number,
        delegation: Delegation = "self",
    ): Promise<Grant | undefined> {
        // read the grant of the two parties
        const grant = await reader.read(accessGrant).findFirst({
            where: {
                delegator: Subject.object(parties.delegator),
                delegate: Subject.object(parties.delegate),
                delegation,
            },
        });

        return grant === undefined || (grant.expiresAt !== null && grant.expiresAt <= now)
            ? undefined
            : { ...grant, permissions: GrantPermission.live(grant.permissions, now) };
    },

    /** Act for a delegator as its delegate within the delegator's live grant. */
    act(
        reader: Pick<Snapshot, "read">,
        parties: { readonly delegator: Subject; readonly delegate: Subject },
        now: number,
    ): Promise<Caller> {
        return Grant.chain(reader, { subject: parties.delegator, actors: [parties.delegate] }, now);
    },

    /**
     * Read the delegation a chain's link needs: "agent" for an agent's last two, else "self".
     *
     * It assumes an agent chain is valid, which `Caller.requireChain` refuses otherwise.
     */
    delegation(actors: readonly Subject[], index: number): Delegation {
        const isAgent = actors.length > 1 && principal.agent.is(nth(actors, actors.length - 1));

        return isAgent && index >= actors.length - 2 ? "agent" : "self";
    },

    /** Act for a subject through a chain of actors, each within the prior one's live grant. */
    async chain(
        reader: Pick<Snapshot, "read">,
        chain: { readonly subject: Subject; readonly actors: readonly Subject[] },
        now: number,
    ): Promise<Caller> {
        // read each link's live grant, refusing a link without one
        const grants: Grant[] = [];
        for (const [index, delegate] of chain.actors.entries()) {
            const delegator = index === 0 ? chain.subject : nth(chain.actors, index - 1);
            const delegation = Grant.delegation(chain.actors, index);
            const live = await Grant.find(reader, { delegator, delegate }, now, delegation);
            if (live === undefined) {
                throw AccessError.of(
                    "GRANT_DENIED",
                    `${delegator.type} '${delegator.id}' is forbidden: missing grant for ${delegate.type} '${delegate.id}'`,
                );
            }
            grants.push(live);
        }

        return Grant.caller(chain, grants, now);
    },

    /** Require a grant between a delegator and a delegate unrevoked and unexpired at a time. */
    require(
        grant: Grant | undefined,
        id: Identifier<"grant">,
        parties: { readonly delegator: Subject; readonly delegate: Subject },
        now: number,
        delegation: Delegation = "self",
    ): Grant {
        // refuse a revoked or lapsed grant
        if (grant === undefined) {
            throw AccessError.of(
                "GRANT_UNAUTHENTICATED",
                `authentication required: grant '${id}' is revoked`,
            );
        } else if (grant.expiresAt !== null && grant.expiresAt <= now) {
            throw AccessError.of(
                "GRANT_UNAUTHENTICATED",
                `authentication required: grant '${id}' expired`,
            );
        }

        // refuse a grant of another delegator, to another delegate, or of another delegation
        if (
            !Subject.same(grant.delegator, parties.delegator) ||
            !Subject.same(grant.delegate, parties.delegate) ||
            grant.delegation !== delegation
        ) {
            throw AccessError.of(
                "GRANT_DELEGATE_UNAUTHENTICATED",
                `authentication required: grant '${id}' belongs to another delegate`,
            );
        }

        return grant;
    },

    /** Grant a delegate some of the caller's authority in its scope, replacing an earlier grant. */
    create(
        scope: ObjectReference,
        id: Identifier<"grant">,
        input: schema.Infer<typeof grantInputSchema>,
        authorization: Authorization,
    ): Promise<Grant> {
        return authorization.trace("grant.create", () =>
            write(scope, id, input, authorization, "replace"),
        );
    },

    /** Grant a delegate more of the caller's authority in its scope, merged into its live grant. */
    merge(
        scope: ObjectReference,
        id: Identifier<"grant">,
        input: schema.Infer<typeof grantInputSchema>,
        authorization: Authorization,
    ): Promise<Grant> {
        return authorization.trace("grant.merge", () =>
            write(scope, id, input, authorization, "merge"),
        );
    },

    /**
     * Bind an agent to the installation that runs it, as its creator acting as itself.
     *
     * It trusts its caller to pass the installation of the agent's row, which creation checks.
     */
    bind(
        scope: ObjectReference,
        id: Identifier<"grant">,
        parties: { readonly installation: Subject; readonly agent: Subject },
        authorization: Authorization,
    ): Promise<Grant> {
        return authorization.trace("grant.bind", async () => {
            // write only the grants of a homed scope
            await authorization.authorizer.chain.requireHome(
                authorization.transaction,
                scope,
                scope.id,
            );

            // require a person creating it in person, and both parties in the scope
            const context = authorization.context();
            const { installation, agent } = parties;
            if (!principal.user.is(context.subject) || Caller.isDelegated(context)) {
                throw AccessError.of(
                    "DELEGATOR_DENIED",
                    "agent binding is forbidden: only a person creating it in person binds it",
                );
            } else if (
                !principal.installation.is(installation) ||
                !principal.agent.is(agent) ||
                installation.scope !== scope.id ||
                agent.scope !== scope.id
            ) {
                throw AccessError.of(
                    "DELEGATE_DENIED",
                    "agent binding is forbidden: needs an installation and an agent of the scope",
                );
            }

            // let the installation act as the agent anywhere in the scope, bounded by its owner's grant
            const grant = Table.complete(accessGrant, {
                id,
                createdAt: context.now,
                scope: scope.id,
                delegator: Subject.object(installation),
                delegate: Subject.object(agent),
                delegateSpaceId: Grant.spaceId(agent),
                permissions: [{ permission: WILDCARD, scope: scope.id }],
                expiresAt: null,
                sessionId: null,
                delegation: "agent",
            });
            await authorization.transaction.write({
                table: accessGrant,
                before: null,
                after: grant,
            });

            return grant;
        });
    },

    /** Revoke a grant, as its delegator. */
    revoke(
        scope: ObjectReference,
        id: Identifier<"grant">,
        authorization: Authorization,
    ): Promise<Grant> {
        return authorization.trace("grant.revoke", async () => {
            // write only the grants of a homed scope
            await authorization.authorizer.chain.requireHome(
                authorization.transaction,
                scope,
                scope.id,
            );

            // require the grant in the scope and its delegator acting as itself
            const context = authorization.context();
            const delegator = Caller.principal(context);
            const grant = await Grant.read(authorization.snapshot, id);
            if (grant === undefined || grant.scope !== scope.id) {
                throw AccessError.of("GRANT_NOT_FOUND", `grant '${id}' not found`);
            } else if (
                delegator === undefined ||
                Caller.isDelegated(context) ||
                !Subject.same(delegator, grant.delegator)
            ) {
                throw AccessError.of(
                    "DELEGATOR_DENIED",
                    "grant revocation is forbidden: only the delegator can revoke a grant",
                );
            }

            // delete it
            await authorization.transaction.write({
                table: accessGrant,
                before: grant,
                after: null,
            });

            return grant;
        });
    },
};

/** Write a delegator's grant to a delegate, replacing an earlier one or merging into a live one. */
async function write(
    scope: ObjectReference,
    id: Identifier<"grant">,
    input: schema.Infer<typeof grantInputSchema>,
    authorization: Authorization,
    action: GrantAction,
): Promise<Grant> {
    // write only the grants of a homed scope
    await authorization.authorizer.chain.requireHome(authorization.transaction, scope, scope.id);

    // grant only a principal's authority, in its scope
    const context = authorization.context();
    const delegator = Caller.principal(context);
    if (delegator === undefined || Caller.isDelegated(context) || delegator.id !== scope.id) {
        throw AccessError.of(
            "AUTHORITY_DENIED",
            "authority is forbidden: a principal can grant only its own authority",
        );
    }

    // grant to one other principal, until a later time
    const { delegate, delegation = "self" } = input;
    if (
        !isPrincipal(delegate) ||
        delegate.id === "*" ||
        delegate.scope === "*" ||
        Subject.same(delegate, delegator)
    ) {
        throw AccessError.of(
            "DELEGATE_DENIED",
            "grant is forbidden: needs one other principal as delegate",
        );
    } else if (input.expiresAt !== undefined && input.expiresAt <= context.now) {
        throw AccessError.of(
            "GRANT_EXPIRY_INVALID",
            "grant expiry is invalid: must be after its creation",
        );
    }
    // refuse a wildcard without a scope, which would give every scope of the delegator
    else if (
        input.permissions.some(
            (entry) => entry.permission === WILDCARD && entry.scope === undefined,
        )
    ) {
        throw AccessError.of("PERMISSION_INVALID", "wildcard is invalid: must have a scope");
    }
    // refuse a condition on a wildcard
    else if (
        input.permissions.some(
            (entry) => entry.permission === WILDCARD && entry.where !== undefined,
        )
    ) {
        throw AccessError.of("PERMISSION_INVALID", "wildcard is invalid: cannot have a condition");
    }
    // let only a space let its delegate act for the actors whose changes invoke it there
    else if (delegation === "actors" && !principal.space.is(delegator)) {
        throw AccessError.of(
            "AUTHORITY_DENIED",
            "authority is forbidden: only a space lets a delegate act for its actors",
        );
    }
    // let only a person let an installation run agents for them
    else if (
        delegation === "agent" &&
        !(principal.user.is(delegator) && principal.installation.is(delegate))
    ) {
        throw AccessError.of(
            "AUTHORITY_DENIED",
            "authority is forbidden: only a person lets an installation run agents for them",
        );
    }
    // name an app package only for an installation, which runs it
    else if (input.appPackageId !== undefined && !principal.installation.is(delegate)) {
        throw AccessError.of(
            "DELEGATE_DENIED",
            "grant is forbidden: only an installation delegate runs an app package",
        );
    }
    // give an agent its authority only through its creation
    else if (principal.agent.is(delegate)) {
        throw AccessError.of(
            "AUTHORITY_DENIED",
            "authority is forbidden: an agent gets grants only from its creation",
        );
    }

    // validate each condition and cap any carried assurance by the delegator's own
    const callerContext = authorization.context();
    const callerAssurance = AccessContext.assurance(callerContext);
    for (const { permission, where, assurance } of input.permissions) {
        if (
            assurance !== undefined &&
            (callerAssurance === undefined ||
                assurance.level > callerAssurance.level ||
                assurance.authenticatedAt > callerAssurance.authenticatedAt ||
                assurance.authenticatedAt > callerContext.now)
        ) {
            throw AccessError.of(
                "AUTHORITY_DENIED",
                "authority is forbidden: a grant cannot carry higher or fresher assurance than its delegator",
            );
        }
        if (permission !== WILDCARD && where !== undefined) {
            // refuse a condition on PRESENT
            if (permission === PRESENT) {
                throw AccessError.of(
                    "PERMISSION_INVALID",
                    `permission '${PRESENT}' is invalid: it takes no condition`,
                );
            }
            // validate a condition against its type's policy
            else {
                AccessSchema.validateGrant(
                    where,
                    authorization.authorizer.schema.policy(permission),
                );
            }
        }
    }

    // read the delegator's earlier grant of the delegation to the delegate, live or lapsed
    const [earlier] = await authorization.snapshot.read(accessGrant).findMany({
        where: {
            delegator: Subject.object(delegator),
            delegate: Subject.object(delegate),
            delegation,
        },
    });

    // leave a live earlier grant that already gives a merge its permissions for as long
    const expiresAt = input.expiresAt ?? null;
    const sessionId = input.sessionId ?? null;
    const isLive =
        earlier !== undefined && (earlier.expiresAt === null || earlier.expiresAt > context.now);
    const isMerging = action === "merge" && isLive;
    const isGiven =
        isMerging &&
        earlier.expiresAt === expiresAt &&
        earlier.sessionId === sessionId &&
        (input.appPackageId === undefined || earlier.appPackageId === input.appPackageId) &&
        GrantPermission.includes(earlier.permissions, input.permissions);
    if (isGiven) {
        return earlier;
    }

    // merge into the live earlier grant, keeping its id
    if (isMerging) {
        const permissions = GrantPermission.merge(
            GrantPermission.live(earlier.permissions, context.now),
            input.permissions,
        );
        const appPackageId = input.appPackageId ?? earlier.appPackageId;
        const grant = { ...earlier, permissions, expiresAt, sessionId, appPackageId };
        await authorization.transaction.write({
            table: accessGrant,
            before: earlier,
            after: grant,
        });

        return grant;
    }

    // remove any earlier grant
    if (earlier !== undefined) {
        await authorization.transaction.write({ table: accessGrant, before: earlier, after: null });
    }

    // write the new grant
    const grant = Table.complete(accessGrant, {
        id,
        createdAt: context.now,
        scope: scope.id,
        delegator: Subject.object(delegator),
        delegate: Subject.object(delegate),
        delegateSpaceId: Grant.spaceId(delegate),
        appPackageId: input.appPackageId ?? null,
        permissions: [...input.permissions],
        expiresAt,
        sessionId,
        delegation,
    });
    await authorization.transaction.write({ table: accessGrant, before: null, after: grant });

    return grant;
}
