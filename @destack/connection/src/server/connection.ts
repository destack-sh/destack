import { and, eq, now, Table } from "@destack/db";
import {
    type Condition,
    type MethodCallOf,
    type ObjectReconciliation,
    type ObjectServer,
    PROVISION_CONTROLLER,
    Report,
    type ResultOf,
} from "@destack/object";
import { RetryPolicy } from "@destack/environment";
import { space } from "@destack/account/object";
import { nth, present } from "@destack/schema";
import { ConnectionError } from "../error/error.ts";
import { authorizationRequest } from "../object/authorization-request.ts";
import {
    Connection,
    type ConnectionProtocol,
    type ConnectionProtocolKind,
    connection,
    AUTHORIZED,
    type ConnectionLease,
    DISCONNECTED,
    AUTHORIZED_CONDITION,
    REFRESH_CONTROLLER,
} from "../object/connection.ts";
import { EGRESS_PROVIDER } from "@destack/resource";
import {
    PERSON_KINDS,
    REFRESH_MARGIN,
    SUPPLIED_KINDS,
    ConnectionCredential,
    Runner,
} from "./token.ts";
import { ConnectionAuthorization } from "./authorization.ts";
import type { Material } from "../credential/credential.ts";

/** How failed refreshes retry: 5 s doubling to 15 min with full jitter, as message's sends do. */
const RETRY = RetryPolicy.of({
    initialInterval: 5_000,
    maximumInterval: 15 * 60_000,
    jitter: "full",
});

/** Serve connections. */
export function connectionServer(tokens: ConnectionCredential): ObjectServer<typeof connection> {
    const authorization = new ConnectionAuthorization(tokens);

    return {
        methods: {
            create: {
                authorize: async (context) => {
                    // require the space, client and exchange source the connection's kind needs
                    requireInstallable(context.input.protocol.kind, context.chain, tokens);
                    requireClient(context.input);
                    await Connection.requireSource(context);
                },
                // address it below the egress, due now
                handle: async (context, next) => {
                    // take the identifier the call gives, else a new one
                    const id = connection.identifier(
                        context.id ?? connection.generateId(context.environment),
                    );

                    // read the approval that the space requires, none in an account
                    const { scope } = context;
                    const approval = space.identifies(scope)
                        ? (present(
                              await context.read(space).findFirst({
                                  where: { id: space.identifier(scope) },
                              }),
                              `the space '${scope}'`,
                          ).approval ?? null)
                        : null;

                    // create it complete
                    const input = {
                        ...context.input,
                        id,
                        provider: EGRESS_PROVIDER,
                        reference: id,
                        approval,
                        renewAt: context.now,
                    };

                    return await next(context.with({ input }));
                },
            },
            // refresh a changed connection now
            update: {
                handle: (context, next) =>
                    next(context.with({ input: { ...context.input, renewAt: context.now } })),
            },
            rotate: {
                authorize: async (context) => {
                    // require an open connection whose kind sends the material
                    requireOpen(context.target);
                    requireMaterial(context.target.protocol, context.input.material);
                },
                prepare: async (context) => {
                    // store the material before the write, as a creation does
                    await tokens.write(context, context.target, {
                        material: context.input.material,
                    });

                    return {};
                },
                // store the material, due now
                handle: (context) =>
                    context.updateStatus({
                        storedAt: context.now,
                        failures: 0,
                        renewAt: context.now,
                    }),
            },
            lease: {
                prepare: (context) => lease(context.target, tokens, context),
                handle: async (context) => context.prepared,
            },
            authorize: {
                authorize: async (context) => requireOpen(context.target),
                prepare: (context) => authorization.start(context),
                handle: (context) => authorization.started(context),
            },
            complete: {
                prepare: (context) => authorization.exchange(context),
                handle: (context) => authorization.complete(context),
            },
            disconnect: {
                authorize: async (context) => requireOpen(context.target),
                handle: (context) => disconnect(context, tokens),
            },
        },
        controllers: [
            // reconcile a deleted or due connection
            {
                name: REFRESH_CONTROLLER,
                when: {
                    OR: [{ deletedAt: { isNotNull: true } }, { renewAt: { lte: now } }],
                },
                reconcile: (reconciliation) => reconcile(reconciliation, tokens, authorization),
            },
        ],
    };
}

/** Refuse material for a kind that authorizes instead, or material of another kind. */
function requireMaterial(protocol: ConnectionProtocol, material: Material): void {
    const isSupplied = SUPPLIED_KINDS.has(protocol.kind) || protocol.kind === "jwt";
    if (!isSupplied || material.kind !== protocol.kind) {
        throw ConnectionError.of(
            "MATERIAL_INVALID",
            isSupplied
                ? `a ${protocol.kind} connection sends ${protocol.kind} material, not ${material.kind}`
                : `a ${protocol.kind} connection is authorized, never supplied material`,
        );
    }
}

/** Lease an authorized connection's protocol and current credential. */
async function lease(
    row: Connection,
    tokens: ConnectionCredential,
    runner: Runner,
): Promise<ConnectionLease> {
    // require an authorized connection, or one whose live token fails to refresh
    if (!Connection.isLeasable(row, runner.now)) {
        throw ConnectionError.of(
            "CONNECTION_BLOCKED",
            `cannot use connection '${row.id}': not authorized`,
        );
    }
    const credential = await tokens.current(runner, row, runner.now);

    return { protocol: row.protocol, credential, resource: row.spec.resource };
}

/** Mark a connection disconnected and due now, for its controller to withdraw its credential. */
async function disconnect(
    context: MethodCallOf<typeof connection, "disconnect">,
    tokens: ConnectionCredential,
): Promise<ResultOf<typeof connection, "disconnect">> {
    // decide it disconnected under the refresh condition
    const fields = { expiresAt: null, renewAt: context.now };
    const [observed] = await context.mutate(tokens.self(context.now), [
        Report.call(
            connection,
            context.target,
            { decision: DISCONNECTED, fields },
            AUTHORIZED_CONDITION,
        ),
    ]);

    return observed;
}

/** Revoke a connection's tokens at their server or uninstall its integration, then destroy them. */
async function withdraw(
    runner: Runner,
    withdrawn: Connection,
    tokens: ConnectionCredential,
): Promise<void> {
    // read the credential the vault stores, none before the first was stored
    const isRetained = withdrawn.storedAt !== null;
    const token = isRetained ? (await tokens.read(runner, withdrawn)).token : undefined;

    // uninstall an installed integration through its issuer
    if (withdrawn.protocol.kind === "installation" && withdrawn.subject !== null) {
        const issued = await tokens.issuer(runner, withdrawn.integration);
        await issued.uninstall(withdrawn.subject);
    }
    // revoke the refresh token, or else the access token, at the authorization server
    else if (token !== undefined && withdrawn.integration !== null) {
        const { server } = await tokens.integration(runner, withdrawn.integration);
        await (token.refreshToken === undefined
            ? server.revoke(token.accessToken, "access_token")
            : server.revoke(token.refreshToken, "refresh_token"));
    }

    // remove the stored credential
    await tokens.remove(runner, withdrawn.id);
}

/** Reconcile a connection's credential, then record when it is next due. */
async function reconcile(
    reconciliation: ObjectReconciliation<typeof connection>,
    tokens: ConnectionCredential,
    authorization: ConnectionAuthorization,
): Promise<void> {
    // read the key's one connection at its current revision
    const [found] = await reconciliation.database
        .select()
        .from(connection.table)
        .where(eq(connection.table.id, nth(reconciliation.rows, 0).id));
    if (found === undefined) {
        return;
    }
    const current = Table.record(connection.table, found);

    // destroy a deleted connection's credential before it goes
    if (current.deletedAt !== null) {
        await finalize(reconciliation, current, tokens);
    }
    // act on a live one, its authorization judged again at each generation, and record when it is next due
    else {
        const judged = current.conditions[AUTHORIZED_CONDITION];
        if (judged !== undefined && judged.observedGeneration < current.generation) {
            const { status, reason, message } = judged;
            const decision = { status, reason, message };
            const runner = Runner.of(reconciliation.store);
            await runner.mutate(runner.self, [
                Report.call(connection, current, { decision }, AUTHORIZED_CONDITION),
            ]);
        }
        const renewAt = await advance(reconciliation, current, tokens, authorization);
        await schedule(reconciliation, current, renewAt);
    }
}

/** Act on a live connection's credential, returning when it is next due, null for never. */
async function advance(
    reconciliation: ObjectReconciliation<typeof connection>,
    current: Connection,
    tokens: ConnectionCredential,
    authorization: ConnectionAuthorization,
): Promise<number | null> {
    // read the connection's authorization
    const runner = Runner.of(reconciliation.store);
    const authorized = Connection.authorization(current);
    const isAuthorized = authorized?.status === "true";
    const reason = authorized?.reason;
    const kind = current.protocol.kind;

    // withdraw a revoked connection's credential once, then leave it
    if (reason === "Disconnected") {
        if (current.storedAt !== null) {
            await withdraw(runner, current, tokens);
            await tokens.observe(runner, current, DISCONNECTED, { storedAt: null });
        }

        return null;
    }
    // mark a supplied kind authorized once its material is stored, and pending until a rotation stores it
    else if (SUPPLIED_KINDS.has(kind)) {
        const isStored = current.storedAt !== null;
        if (isStored && !isAuthorized) {
            await tokens.observe(runner, current, AUTHORIZED, {});
        } else if (!isStored && reason !== "Pending") {
            await tokens.observe(
                runner,
                current,
                { status: "unknown", reason: "Pending", message: "waiting for its material" },
                {},
            );
        }

        return null;
    }
    // poll a device authorization or wait for a person to authorize the others
    else if (PERSON_KINDS.has(kind) && isAwaitingPerson(authorized)) {
        return awaitPerson(reconciliation, current, tokens, authorization);
    }
    // obtain or refresh a token before it expires
    else if (reason !== "Expired") {
        return renewToken(runner, current, tokens, reconciliation.now);
    }
    // leave an expired grant for a person to authorize again
    else {
        return null;
    }
}

/** Record when a connection is next due, unless it has that time already or is gone. */
async function schedule(
    reconciliation: ObjectReconciliation<typeof connection>,
    row: Connection,
    renewAt: number | null,
): Promise<void> {
    // read the connection as the reconcile left it
    const [current] = await reconciliation.database
        .select()
        .from(connection.table)
        .where(eq(connection.table.id, row.id));
    if (current === undefined || current.renewAt === renewAt) {
        return;
    }

    // observe the due time at the connection's revision
    const runner = Runner.of(reconciliation.store);
    await runner.mutate(runner.self, [
        Report.call(connection, current, { fields: { renewAt } }, AUTHORIZED_CONDITION),
    ]);
}

/** Withdraw a deleted connection's credential as a revocation does, then let it go. */
async function finalize(
    reconciliation: ObjectReconciliation<typeof connection>,
    current: Connection,
    tokens: ConnectionCredential,
): Promise<void> {
    // withdraw the credential
    const runner = Runner.of(reconciliation.store);
    await withdraw(runner, current, tokens);

    // release the connection as the space
    const finalizer = PROVISION_CONTROLLER;
    await runner.mutate(runner.self, [
        connection.call("finalize", { ...connection.target(current), finalizer }),
    ]);
}

/** Poll a due device authorization, or mark it pending for a person, returning the next poll. */
async function awaitPerson(
    reconciliation: ObjectReconciliation<typeof connection>,
    current: Connection,
    tokens: ConnectionCredential,
    authorization: ConnectionAuthorization,
): Promise<number | null> {
    // mark the connection pending until a person authorizes it
    if (Connection.authorization(current) === undefined) {
        const message = "waiting for a person to authorize the connection";
        const pending = { status: "unknown", reason: "Pending", message } as const;
        await tokens.observe(Runner.of(reconciliation.store), current, pending, {});
    }

    // poll a pending device authorization once its poll is due
    const [request] = await reconciliation.database
        .select()
        .from(authorizationRequest.table)
        .where(
            and(
                eq(authorizationRequest.table.parentId, current.id),
                eq(authorizationRequest.table.kind, "device"),
            ),
        );
    if (request !== undefined) {
        return current.renewAt !== null && current.renewAt > reconciliation.now
            ? current.renewAt
            : authorization.poll(
                  reconciliation,
                  current,
                  Table.record(authorizationRequest.table, request),
              );
    }

    return null;
}

/** Obtain a connection's token, or refresh it before it expires, returning its next refresh. */
async function renewToken(
    runner: Runner,
    current: Connection,
    tokens: ConnectionCredential,
    time: number,
): Promise<number | null> {
    // leave a stored token that never expires as it is
    const isRetained = Connection.isLeasable(current, time) && current.storedAt !== null;
    if (isRetained && current.expiresAt === null) {
        return null;
    }

    // wait out a failed refresh's retry, else until the refresh is due, then obtain or refresh it
    const isRetrying = current.failures > 0 && current.renewAt !== null;
    const due = isRetrying
        ? current.renewAt
        : isRetained && current.expiresAt !== null
          ? current.expiresAt - REFRESH_MARGIN
          : time;
    if (due !== null && due > time) {
        return due;
    }

    return refresh(runner, current, tokens, time);
}

/** Refresh a connection's token, recording failures but a refused grant, returning its next try. */
async function refresh(
    runner: Runner,
    row: Connection,
    tokens: ConnectionCredential,
    time: number,
): Promise<number | null> {
    try {
        const { token } = await tokens.refresh(runner, row, time);

        return ConnectionCredential.renewal(token?.expiresAt, time);
    } catch (error) {
        // pass on a failure that is no connection refusal
        if (!ConnectionError.is(error)) {
            throw error;
        }
        // retry a failure besides a refused grant, keeping a token that has not lapsed leasable
        else if (!ConnectionCredential.isGrantExpired(error)) {
            const failures = row.failures + 1;
            const failing = { status: "false", reason: "Failing", message: error.message } as const;
            await tokens.observe(runner, row, failing, { failures });

            const drawn = RetryPolicy.draw(`${row.id} ${failures}`);

            return time + Math.ceil(RetryPolicy.interval(RETRY, failures, () => drawn));
        }
        // leave a refused grant expired, for a person to authorize again
        else {
            return null;
        }
    }
}

/** Report whether a connection waits for a person: never authorized, pending, or denied. */
function isAwaitingPerson(authorization: Condition | undefined): boolean {
    return (
        authorization === undefined ||
        authorization.reason === "Pending" ||
        authorization.reason === "Denied"
    );
}

/** Refuse an installation connection outside its integration's primary. */
function requireInstallable(
    kind: ConnectionProtocolKind,
    chain: readonly string[],
    tokens: ConnectionCredential,
): void {
    if (kind === "installation" && !tokens.isPrimary(chain)) {
        throw ConnectionError.of(
            "PRIMARY_DENIED",
            "installation connection is forbidden: belongs to its integration's primary",
        );
    }
}

/** Refuse a connection without the client its kind authorizes through. */
function requireClient(input: MethodCallOf<typeof connection, "create">["input"]): void {
    // read whether the connection has a client: its integration, or one its resource's server registers
    const { protocol } = input;
    const hasClient = input.integration !== undefined || protocol.kind === "authorization-code";

    // refuse a missing client
    if (!SUPPLIED_KINDS.has(protocol.kind) && !hasClient) {
        throw ConnectionError.of(
            "INTEGRATION_REQUIRED",
            `integration is required: a ${protocol.kind} connection needs its integration`,
        );
    }
}

/** Refuse to authorize or disconnect a disconnected connection. */
function requireOpen(target: Connection): void {
    if (Connection.authorization(target)?.reason === "Disconnected") {
        throw ConnectionError.of(
            "CONNECTION_BLOCKED",
            `cannot use connection '${target.id}': disconnected`,
        );
    }
}
