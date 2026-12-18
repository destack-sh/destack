import { AccessError } from "@destack/access";
import { schema } from "@destack/schema";
import { Scope, Subject } from "@destack/sync";

import { MethodBuilder } from "../method/builder.ts";
import type { MethodCall } from "../method/call.ts";
import type { ObjectOf } from "../object/object.ts";
import { Claim, Claimant, ClaimOwner, ClaimRefusal, claimTable } from "./claim.ts";
import { t } from "@destack/locale";

/** The request whose write reserved an object's names. */
const ReservedBy = schema.object({
    /** The request's identifier. */
    request: schema.string().min(1),
});

/** The method declarations of a claim type. */
const claimMethod = new MethodBuilder<typeof claimTable>();

/** The methods of a claim type, which stores call to settle their indexed objects' names. */
export const claimMethods = {
    /** Reserve an object's names until its write commits. */
    reserve: claimMethod
        .mutation({
            title: t.context("action")`Reserve`,
            permission: "claim",
            target: "scope",
            input: Claimant.extend(ReservedBy.shape),
            output: ClaimRefusal,
        })
        .replace(async (call) => {
            // require the caller to be the claim owner or the store itself
            const { request, ...claimant } = call.input;
            await requireClaimOwner(call, claimant.owner);
            const { store, transaction } = call.execution;
            const refused = await transaction.database.transaction((reserving) =>
                Claim.reserve(reserving, claimant, request, call.now, store.environment),
            );

            return { refused };
        }),

    /** Settle an object's names once its write committed, releasing those it dropped. */
    confirm: claimMethod
        .mutation({
            title: t.context("action")`Confirm`,
            permission: "claim",
            target: "scope",
            input: Claimant.extend(ReservedBy.shape),
            output: schema.object({}),
        })
        .replace(async (call) => {
            // require the caller to be the claim owner or the store itself
            const { request, ...claimant } = call.input;
            await requireClaimOwner(call, claimant.owner);
            const { database } = call.execution.transaction;
            await database.transaction((confirming) =>
                Claim.confirm(confirming, claimant, request),
            );

            return {};
        }),

    /** Release an object's names a failed write reserved. */
    release: claimMethod
        .mutation({
            title: t.context("action")`Release`,
            permission: "claim",
            target: "scope",
            input: Claimant.pick({ objectId: true, owner: true }).extend(ReservedBy.shape),
            output: schema.object({}),
        })
        .replace(async (call) => {
            // require the caller to be the claim owner or the store itself
            const { request, ...object } = call.input;
            await requireClaimOwner(call, object.owner);
            const { database } = call.execution.transaction;
            await database.transaction((releasing) => Claim.release(releasing, object, request));

            return {};
        }),

    /** Replace an object's names after a write that reserved none. */
    replace: claimMethod
        .mutation({
            title: t.context("action")`Replace`,
            permission: "claim",
            target: "scope",
            input: Claimant,
            output: ClaimRefusal,
        })
        .replace(async (call) => {
            // require the caller to be the claim owner or the store itself
            await requireClaimOwner(call, call.input.owner);
            const { store, transaction } = call.execution;
            const refused = await transaction.database.transaction((replacing) =>
                Claim.replace(replacing, call.input, store.environment),
            );

            return { refused };
        }),

    /** Find the object an active name resolves to. */
    owner: claimMethod
        .query({
            title: t.context("action")`Read owner`,
            permission: "resolve",
            target: "scope",
            input: Claim.pick({ index: true, key: true }),
            output: ClaimOwner.nullable(),
        })
        .replace(async (call) => (await Claim.owner(call.read(claimTable), call.input)) ?? null),
};

/** A claim type: a universe object type over the claim table with the claim methods. */
export type ClaimType = ObjectOf<{
    readonly scope: "universe";
    readonly table: typeof claimTable;
    readonly methods: typeof claimMethods;
}>;

/** Require the caller to act for the claimed owner scope, a scope within it, or the claim store. */
async function requireClaimOwner(
    call: Pick<MethodCall, "caller" | "execution">,
    owner: string,
): Promise<void> {
    // allow the claim store itself and principals directly matching the claimed owner
    const { subject } = call.caller;
    if (subject === undefined) {
        throw AccessError.of(
            "AUTHORITY_DENIED",
            `authority is forbidden: caller cannot claim names for owner '${owner}'`,
        );
    }
    if (
        Subject.same(subject, call.execution.store.principal) ||
        subject.id === owner ||
        subject.scope === owner
    ) {
        return;
    }

    // allow principals whose scope chain passes through the claimed owner scope
    const view = call.execution.transaction.view();
    const [byId, byScope] = await Promise.all([
        Scope.chain(view, subject.id),
        Scope.chain(view, subject.scope),
    ]);
    const isWithinOwner =
        byId.some((link) => link.object.id === owner) ||
        byScope.some((link) => link.object.id === owner);
    if (!isWithinOwner) {
        throw AccessError.of(
            "AUTHORITY_DENIED",
            `authority is forbidden: caller cannot claim names for owner '${owner}'`,
        );
    }
}
