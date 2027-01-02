import { accessRelationship, principal } from "@destack/access";
import { nth, present, TimeZone, zip } from "@destack/schema";
import { Scope } from "@destack/sync";
import {
    Claim,
    claimTable,
    type MethodCallOf,
    type NextOf,
    type ObjectServer,
    type ResultOf,
} from "@destack/object";
import { Account, account } from "../object/account.ts";
import type { UniverseOrigin } from "../address/address.ts";
import { AccountHandle, type HandleAvailability } from "../address/handle.ts";
import { COLLABORATOR, space } from "../object/space.ts";
import { user } from "../object/user.ts";
import { Client, client } from "../object/client.ts";
import { session } from "../object/session.ts";
import { SpaceSession } from "../object/space-session.ts";
import { Recipient } from "../object/recipient.ts";
import { contactControllers } from "./contact.ts";
import { accept, invitations } from "./invitation.ts";
import { AccountError } from "../error/error.ts";

/** The candidate handles one suggestion reads at once. */
const SUGGESTION_BATCH = 100;

/** Serve users, whose emails link to the universe. */
export function userServer(universe: UniverseOrigin): ObjectServer<typeof user> {
    return {
        controllers: contactControllers,
        methods: {
            update,
            suggestHandle,
            checkHandle,
            invitations,
            accept,
            recipient: async (call) => {
                // read the person's guarded profile, clients and live sessions, which only account reveals
                const { id } = call.target;
                const person = await call.reveal(user).findFirst({ where: { id } });
                const clients = await call.reveal(client).findMany({ where: { scope: id } });
                const sessions = await call.reveal(session).findMany({
                    where: { scope: id, revokedAt: { isNull: true }, expiresAt: { gt: call.now } },
                });

                return Recipient.of(
                    present(person, `the profile of ${id}`),
                    clients,
                    sessions,
                    universe,
                );
            },
            membership,
            // sign the person out on their computers and at spaces before they are suspended or deleted
            suspend: async (call, next) => {
                await Client.revoke(call, { scope: call.target.id });
                await SpaceSession.revoke(call, { scope: call.target.id });

                return next();
            },
            delete: async (call, next) => {
                await Client.revoke(call, { scope: call.target.id });
                await SpaceSession.revoke(call, { scope: call.target.id });

                return next();
            },
        },
    };
}

/** Change a user. */
async function update(
    context: MethodCallOf<typeof user, "update">,
    next: NextOf<typeof user, "update">,
): Promise<ResultOf<typeof user, "update">> {
    // refuse an unknown time zone
    const timeZone = context.input.timeZone;
    if (typeof timeZone === "string" && !TimeZone.isKnown(timeZone)) {
        throw AccountError.of("TIME_ZONE_INVALID", `time zone '${timeZone}' is invalid: unknown`);
    }

    return next();
}

/** Read how a person is in a space, null where they are not. */
async function membership(
    context: MethodCallOf<typeof user, "membership">,
): Promise<ResultOf<typeof user, "membership">> {
    // leave out a suspended or deleted person, and a deleted space
    const { target, input, now } = context;
    const found = await context
        .read(space)
        .findFirst({ where: { id: input.space, deletedAt: { isNull: true } } });
    if (target.suspendedAt !== null || target.deletedAt !== null || found === undefined) {
        return null;
    }

    // find a member, none while they are suspended
    const subject = principal.user.reference(Scope.universe.id, target.id);
    const { authorizer, snapshot } = context.authorization;
    const access = await authorizer.resolveAssured(snapshot, found.id, subject, now);
    if (access.isSuspended) {
        return null;
    } else if (access.isMember()) {
        return "member";
    }

    // find a current collaborator that the space reports
    const shared = await context.read(accessRelationship).findFirst({
        where: {
            object: space.reference(found.scope, found.id),
            relation: COLLABORATOR,
            subject,
            OR: [{ expiresAt: { isNull: true } }, { expiresAt: { gt: now } }],
        },
    });

    return shared === undefined ? null : COLLABORATOR;
}

/** Suggest a free handle to a user, past the ones accounts claim. */
async function suggestHandle(
    context: MethodCallOf<typeof user, "suggestHandle">,
): Promise<{ handle: string }> {
    // make the slug a valid handle
    const { target } = context;
    if (target.email === null) {
        throw AccountError.of(
            "EMAIL_DENIED",
            `email of user '${target.id}' is forbidden: the user has it concealed`,
        );
    }
    const slug = AccountHandle.slug(target.login ?? nth(target.email.split("@"), 0));

    // read which of the slug and its numbers are claimed or look alike, by a trashed account too
    for (let first = 1; ; first += SUGGESTION_BATCH) {
        const candidates = AccountHandle.candidates(slug, first, SUGGESTION_BATCH);
        const keys = candidates.map(
            (candidate) => Claim.key(account, "lookalike", [candidate]).key,
        );
        const claimed = await Claim.claimed(context.read(claimTable), {
            index: Claim.index(account, "lookalike"),
            keys,
        });
        const free = zip(candidates, keys).find(([, key]) => !claimed.has(key))?.[0];
        if (free !== undefined) {
            return { handle: free };
        }
    }
}

/** Report to a user whether a handle is free, claimed by an account, or not a handle at all. */
async function checkHandle(
    context: MethodCallOf<typeof user, "checkHandle">,
): Promise<{ handle: string; availability: HandleAvailability }> {
    const { handle } = context.input;

    return { handle, availability: await Account.availability(context.read(claimTable), handle) };
}
