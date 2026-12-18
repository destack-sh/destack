import { AccessError } from "@destack/access";
import { schema } from "@destack/schema";
import { Subject } from "@destack/sync";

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
            requireClaimOwner(call, claimant.owner);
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
            requireClaimOwner(call, claimant.owner);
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
            requireClaimOwner(call, object.owner);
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
            requireClaimOwner(call, call.input.owner);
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

/** Require the caller to act for the claimed owner scope or the claim store itself. */
function requireClaimOwner(call: Pick<MethodCall, "caller" | "execution">, owner: string): void {
    const { subject } = call.caller;
    const isOwner =
        subject !== undefined &&
        (Subject.same(subject, call.execution.store.principal) ||
            subject.id === owner ||
            subject.scope === owner);
    if (!isOwner) {
        throw AccessError.of(
            "AUTHORITY_DENIED",
            `authority is forbidden: caller cannot claim names for owner '${owner}'`,
        );
    }
}
