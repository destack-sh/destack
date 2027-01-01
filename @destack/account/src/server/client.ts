import { GrantPermission, principal, WILDCARD, PRESENT } from "@destack/access";
import {
    grant,
    type MethodCall,
    type MethodCallOf,
    type NextOf,
    type ObjectReconciliation,
    type ObjectServer,
    type ResultOf,
    SCOPE_READ,
} from "@destack/object";
import { Identifier, schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { Placement } from "../object/placement.ts";
import { Account, account } from "../object/account.ts";
import { type RelatedFields, StoreRelationship } from "./relationship.ts";
import { organization } from "../object/organization.ts";
import { oauthConsent, OAuthConsent } from "../object/oauth-consent.ts";
import { Revocation } from "../credential/revocation.ts";
import { Proof, type ProofRequest } from "@destack/identity";
import { type Client, client } from "../object/client.ts";
import { key, Key } from "../object/key.ts";
import { session, type Session } from "../object/session.ts";
import { SpaceSession, spaceSession } from "../object/space-session.ts";
import { AccountError } from "../error/error.ts";

/** The longest token lifetime, 366 days in milliseconds so a leap year fits. */
const LIFETIME_MILLISECONDS = 366 * 24 * 60 * 60 * 1000;

/** Serve clients. */
export const clientServer: ObjectServer<typeof client> = {
    methods: { create, trust, declare: trust, issue, update, prove, link, subscribe, revoke },
    controllers: [
        {
            name: "revoke",
            when: { machine: { isNotNull: true }, revokedAt: { isNull: true } },
            reads: [{ table: oauthConsent.table, fields: ["clientId"], on: { id: "clientId" } }],
            reconcile: requireConsent,
        },
    ],
};

/** Register a client as active now, linking a calling session that runs on no client yet. */
async function create(
    context: MethodCallOf<typeof client, "create">,
    next: NextOf<typeof client, "create">,
): Promise<ResultOf<typeof client, "create">> {
    // create the client
    const created = await next(
        context.with({ input: { ...context.input, lastActiveAt: context.now } }),
    );

    // link the calling session, none for a client the issuer's pages register for a device
    const { credential } = context.caller;
    const sessionId =
        credential?.kind === "session" ? session.identifier(credential.id) : undefined;
    const calling =
        sessionId === undefined
            ? undefined
            : await context.read(session).findFirst({ where: { id: sessionId } });
    if (sessionId !== undefined && calling?.client === null) {
        await context.mutate(context.self, [
            session.call("link", {
                id: sessionId,
                client: client.reference(created.scope, created.id),
            }),
        ]);
    }

    return created;
}

/** Update a client's details, refusing to move it to another computer. */
async function update(
    context: MethodCallOf<typeof client, "update">,
    next: NextOf<typeof client, "update">,
): Promise<ResultOf<typeof client, "update">> {
    // refuse another machine
    const { target, input } = context;
    const isMoved = input.machine !== undefined && input.machine?.id !== target.machine?.id;
    if (target.machine !== null && isMoved) {
        throw AccountError.of(
            "CLIENT_DENIED",
            `client '${target.id}' is forbidden: belongs to another machine`,
        );
    }

    return next();
}

/** Add a federated client of an account, a publisher of the account while it stands. */
async function trust(
    context: MethodCall,
    next: (context: MethodCall) => Promise<Client>,
): Promise<Client> {
    // add it as a federated client
    const created = await next(context.with({ input: { ...context.input, kind: "federated" } }));

    // let it publish under its account's name
    await StoreRelationship.touch(context, await publishing(context, created));

    return created;
}

/** Read the relationship letting an account's client publish under the account's name. */
async function publishing(context: MethodCall, row: Client): Promise<RelatedFields> {
    const owner = await Account.of(context, row.scope);

    return {
        object: account.reference(owner.scope, owner.id),
        relation: "publisher",
        subject: principal.client.reference(Scope.universe.id, row.id),
    };
}

/** Issue a token client with the person's grant of its permissions to it, until its expiry. */
async function issue(
    context: MethodCallOf<typeof client, "issue">,
    next: NextOf<typeof client, "issue">,
): Promise<ResultOf<typeof client, "issue">> {
    // require an expiry and permissions the person may grant
    const { permissions, expiresAt } = context.input;
    await requireIssuable(context);

    // create the token client, then the person's grant to it in the same transaction
    const created = await next(
        context.with({ input: { ...context.input, kind: "token", lastActiveAt: context.now } }),
    );
    await context.mutate(context.caller, [
        grant.call("create", {
            ...grant.in(context.scope),
            delegate: principal.client.reference(Scope.universe.id, created.id),
            permissions,
            expiresAt,
        }),
    ]);

    return created;
}

/** Prove the caller holds one of the client's keys, recording its proven contact. */
async function prove(
    context: MethodCallOf<typeof client, "prove">,
): Promise<ResultOf<typeof client, "prove">> {
    // prove a key of the client
    await requireProof(context, context.input.request);

    // link the person's session at a space, unless a client opened it
    const { spaceSession: id } = context.input;
    if (id !== undefined) {
        const scope = schema.identifier("user").parse(context.target.scope);
        const rows = await context.read(spaceSession).findMany({
            where: { scope, id, client: { isNull: true }, revokedAt: { isNull: true } },
        });
        const reference = principal.client.reference(Scope.universe.id, context.target.id);
        await context.mutate(
            context.self,
            rows.map((row) =>
                spaceSession.call("link", { ...spaceSession.target(row), client: reference }),
            ),
        );

        // link the browser's own session, unless it runs on a client
        const ids = rows.flatMap((row) =>
            row.session === null ? [] : [session.identifier(row.session.id)],
        );
        const sessions = await context.read(session).findMany({
            where: {
                scope,
                id: { in: ids },
                client: { isNull: true },
                revokedAt: { isNull: true },
            },
        });
        const own = client.reference(context.target.scope, context.target.id);
        await context.mutate(
            context.self,
            sessions.map((row) => session.call("link", { ...session.target(row), client: own })),
        );
    }

    return context.update({ lastActiveAt: context.now });
}

/** Attach the calling session to a client by a proof of one of its keys. */
async function link(
    context: MethodCallOf<typeof client, "link">,
): Promise<ResultOf<typeof client, "link">> {
    // prove a key of the client, then link the calling session
    await requireProof(context);
    await context.mutate(context.self, [
        session.call("link", {
            id: callingSession(context),
            client: client.reference(context.target.scope, context.target.id),
        }),
    ]);

    return context.update({ lastActiveAt: context.now });
}

/** Require a proof of a standing key of the unrevoked client for a request if any, spending it. */
async function requireProof(
    context: MethodCallOf<typeof client, "prove" | "link">,
    request?: ProofRequest,
): Promise<void> {
    // find the client's authenticating key the proof was signed with
    const { target } = context;
    Revocation.requireUnrevoked(target, "client");
    const proof = Proof.read(schema.string().parse(context.input.proof));
    const found = await context.read(key).findFirst({
        where: {
            parent: { packageId: client.typeReference.packageId, type: client.name, id: target.id },
            thumbprint: proof.thumbprint,
            ...Key.active(context.now),
        },
    });
    if (found === undefined) {
        throw AccountError.of(
            "KEY_PROOF_DENIED",
            "key proof is forbidden: does not match an active key of the client",
        );
    }

    // verify the proof once
    await proof.verify(
        found.publicKey,
        target.id,
        context.now,
        context.environment.crypto,
        request,
    );
    await Key.spend(context, proof);
}

/** Store a browser client's Web Push subscription. */
async function subscribe(
    context: MethodCallOf<typeof client, "subscribe">,
): Promise<ResultOf<typeof client, "subscribe">> {
    // refuse a withdrawn or non-browser client
    const { target } = context;
    Revocation.requireUnrevoked(target, "client");
    if (target.kind !== "browser") {
        throw AccountError.of(
            "PUSH_BROWSER_REQUIRED",
            "browser client is required: only browsers can subscribe to push",
        );
    }

    return context.update({ push: context.input.push });
}

/** Withdraw a client, ending its keys, sessions, grants, consents and OAuth tokens with it. */
async function revoke(
    context: MethodCallOf<typeof client, "revoke">,
): Promise<ResultOf<typeof client, "revoke">> {
    // withdraw the client first, as a phone's sessions revoke it too
    const { target } = context;
    Revocation.requireUnrevoked(target, "client");
    const revoked = await context.update({ revokedAt: context.now });

    // read its standing keys and sessions
    const keys = await Key.unrevoked(context, client, target.id);
    const sessions = await context
        .read(session)
        .findMany({ where: { client: { id: target.id }, revokedAt: { isNull: true } } });

    // read the person's grants to it
    const delegate = principal.client.reference(Scope.universe.id, target.id);
    const grants = await context.read(grant).findMany({ where: { delegate } });

    // end the keys, sessions, grants and the provider's grants to it, then the client
    await OAuthConsent.withdraw(context, target.id);
    await context.mutate(context.caller, [
        ...keys.map((row) => key.call("revoke", key.target(row))),
        ...sessions.map((row) => session.call("revoke", session.target(row))),
        ...grants.map((row) => grant.call("revoke", grant.target(row))),
    ]);

    // end the sessions at spaces it opened or was bound to
    await SpaceSession.revoke(context, { client: { id: target.id } });

    // end a federated client's publishing under its account's name
    if (target.kind === "federated") {
        await StoreRelationship.delete(context, await publishing(context, target));
    }

    return revoked;
}

/** Revoke the computers' clients whose person withdrew their consent. */
async function requireConsent({
    rows,
    database,
    mutate,
}: ObjectReconciliation<typeof client>): Promise<void> {
    // find the clients without a consent
    const consents = await database
        .snapshot()
        .read(oauthConsent.table)
        .findMany({ where: { clientId: { in: rows.map((row) => row.id) } } });
    const consented = new Set(consents.map((consent) => consent.clientId));
    const refused = rows.filter((row) => !consented.has(row.id));

    // revoke them
    await mutate(refused.map((row) => client.call("revoke", client.target(row))));
}

/** Read the session a call authenticated with, and refuse a call without one. */
function callingSession(context: MethodCall): Session["id"] {
    // read the session credential the call presented
    const { credential } = context.caller;
    if (credential?.kind !== "session") {
        throw AccountError.of("SESSION_DENIED", "call is forbidden: missing signed-in session");
    }

    return session.identifier(credential.id);
}

/** Require a token's expiry within its lifetime and its permissions declared and usable. */
async function requireIssuable(context: MethodCallOf<typeof client, "issue">): Promise<void> {
    // require an expiry in the future within the longest lifetime
    const issued = context.input;
    if (issued.expiresAt <= context.now || issued.expiresAt > context.now + LIFETIME_MILLISECONDS) {
        throw AccountError.of(
            "TOKEN_EXPIRY_INVALID",
            "token expiry is invalid: must be within 366 days from now",
        );
    }

    // require each permission in one scope, the wildcard's too
    const unscoped = issued.permissions.find((entry) => entry.scope === undefined);
    if (unscoped !== undefined) {
        const { permission } = unscoped;
        const named = GrantPermission.name(permission);
        throw AccountError.of(
            "PERMISSION_SCOPE_REQUIRED",
            `scope of token permission '${named}' is required`,
        );
    }

    // require each listed permission declared by the served objects
    const listed = issued.permissions.flatMap(({ permission }) =>
        permission === WILDCARD || permission === PRESENT ? [] : [permission],
    );
    for (const permission of listed) {
        const served = context.objects.filter(
            (object) => object.typeReference.packageId === permission.packageId,
        );
        const isDeclared =
            served.some(
                (object) =>
                    object.policy.name === permission.type &&
                    object.permissions.includes(permission.name),
            ) ||
            (permission.name === SCOPE_READ &&
                context.objects.some((object) =>
                    object.scopes.some(
                        (scope) =>
                            scope.typeReference.packageId === permission.packageId &&
                            scope.policy.name === permission.type,
                    ),
                ));
        if (served.length > 0 && !isDeclared) {
            throw AccountError.of(
                "PERMISSION_INVALID",
                `permission '${permission.type}.${permission.name}' is invalid: unknown`,
            );
        }
    }

    // require each permission's scope to be one the holder may use
    const scopes = [...new Set(issued.permissions.flatMap((permission) => permission.scope ?? []))];
    const usable = await userScopes(context, scopes);
    const unusable = scopes.find((scope) => !usable.includes(scope));
    if (unusable !== undefined) {
        throw AccountError.of(
            "SCOPE_UNUSABLE_INVALID",
            `token scope '${unusable}' is invalid: not usable by the token`,
        );
    }
}

/** List the scopes a user's token may act in. */
async function userScopes(context: MethodCall, scopes: readonly string[]): Promise<string[]> {
    // find the named accounts, organizations and spaces
    const accounts = await context
        .read(account)
        .findMany({ where: { id: { in: Identifier.filter("account", scopes) } } });
    const organizations = await context
        .read(organization)
        .findMany({ where: { id: { in: Identifier.filter("organization", scopes) } } });
    const spaces = await Placement.find(context, Identifier.filter("space", scopes));

    return [
        context.scope,
        ...[...accounts, ...organizations].map((row) => row.id),
        ...spaces.map((row) => row.space),
    ];
}
