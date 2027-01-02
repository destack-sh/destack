import { Failure } from "@destack/error";
import { canonicalize, schema } from "@destack/schema";
import type { MethodCallOf, ObjectReconciliation, ObjectServer } from "@destack/object";
import { Caller, principal } from "@destack/access";
import { ConnectionError } from "../error/error.ts";
import { integration } from "../object/integration.ts";
import { watch } from "../object/watch.ts";
import { type ConnectionCredential, Runner } from "./token.ts";
import { IntegrationWebhookServer } from "./webhook.ts";

/** The most connections that watch one account, as a person has few homes and bridges. */
const MAX_WATCHES = 20;

/** Serve watches: each report goes to the home of the connection. */
export function watchServer(tokens: ConnectionCredential): ObjectServer<typeof watch> {
    return {
        controllers: [
            {
                name: "report",
                when: { reportedAt: { isNotNull: true } },
                reconcile: (reconciliation) => report(reconciliation, tokens),
            },
        ],
    };
}

/** Pass each report to its connection, and end a watch that no borrower needs. */
async function report(
    { rows, store }: ObjectReconciliation<typeof watch>,
    tokens: ConnectionCredential,
): Promise<void> {
    const runner = Runner.of(store);
    for (const row of rows) {
        // ask the home, where a deleted connection is not found
        const isWatched = await tokens.report(runner, row).catch((error: unknown) => {
            if (Failure.of(error).code === "NOT_FOUND") {
                return false;
            }
            throw error;
        });

        // end the watch, or clear the report unless another one came
        const current = await runner.read(watch.table).findFirst({ where: { id: row.id } });
        if (current !== undefined && !isWatched) {
            await runner.mutate(runner.self, [watch.call("delete", watch.target(current))]);
        } else if (current !== undefined && current.reportedAt === row.reportedAt) {
            await runner.mutate(runner.self, [
                watch.call("update", { ...watch.target(current), reportedAt: null }),
            ]);
        }
    }
}

/** Find the account of an access token as a digest. */
export async function findAccount(
    call: MethodCallOf<typeof integration, "watch", unknown>,
    tokens: ConnectionCredential,
): Promise<{ readonly account: string }> {
    // require a webhook
    const { id, webhook } = call.target;
    if (webhook === null) {
        throw ConnectionError.of(
            "WEBHOOK_UNSUPPORTED",
            `watch of integration '${id}' is not supported: has no webhook`,
        );
    }

    // ask the provider whose token it is
    const headers = { accept: "application/json", authorization: `Bearer ${call.input.token}` };
    const response = await tokens.options.fetch(
        new Request(webhook.identity.url, { headers, redirect: "manual" }),
    );
    if (!response.ok) {
        await response.body?.cancel();
        throw ConnectionError.of(
            "SERVER_UNREACHABLE",
            `could not read the account at '${new URL(webhook.identity.url).host}': answered ${response.status}`,
        );
    }
    const answer = schema.json().parse(await response.json());

    return {
        account: await tokens.options.reports.digest(
            id,
            IntegrationWebhookServer.identity(webhook, answer),
        ),
    };
}

/** Require an installation that watches for a connection. */
export function requireWatcher(call: MethodCallOf<typeof integration, "watch", unknown>): void {
    if (!principal.installation.is(Caller.sender(call.caller))) {
        throw ConnectionError.of("PRIMARY_DENIED", "watch is forbidden: must be an installation");
    }
}

/** Create or renew the watch of a connection. */
export async function watchAccount(
    call: MethodCallOf<typeof integration, "watch">,
    tokens: ConnectionCredential,
): Promise<Record<never, never>> {
    // find the watches of the account
    const { target, input, now } = call;
    const { account } = call.prepared;
    const parent = integration.reference(target.scope, target.id);
    const rows = await call
        .read(watch.table)
        .findMany({ where: { account, parent: { id: target.id } } });
    const installation = Caller.sender(call.caller);
    const key = canonicalize([installation, input.connection]);
    const known = rows.find((row) => canonicalize([row.installation, row.connection]) === key);

    // refuse more than an account needs
    if (known === undefined && rows.length >= MAX_WATCHES) {
        throw ConnectionError.of(
            "WATCH_BLOCKED",
            `cannot watch the account: has ${MAX_WATCHES} watches`,
        );
    }

    // create or renew the watch
    const { connection } = input;
    await call.mutate(tokens.self(now), [
        known === undefined
            ? watch.call("create", {
                  ...watch.in(target.scope),
                  parent,
                  account,
                  installation,
                  connection,
                  renewedAt: now,
              })
            : watch.call("update", { ...watch.target(known), renewedAt: now }),
    ]);

    return {};
}
