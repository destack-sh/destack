import { AccessContext, Caller, Grant } from "@destack/access";
import { Account, user } from "@destack/account/object";
import { now } from "@destack/db";
import type { ObjectReconciliation, ObjectServer, ResultOf } from "@destack/object";
import { present, schema } from "@destack/schema";
import { ConnectionError } from "../error/error.ts";
import { connection } from "../object/connection.ts";
import { loan } from "../object/loan.ts";
import { receiver } from "../object/receiver.ts";
import { type ConnectionCredential, Runner } from "./token.ts";

/** The time between two checks of a loan, a day, as each lease checks it too. */
const CHECK_MILLISECONDS = 24 * 60 * 60_000;

/** Serve loans: each leases its connection while its person is in the borrower's space. */
export function loanServer(tokens: ConnectionCredential): ObjectServer<typeof loan> {
    return {
        methods: {
            create: async (context, next) => {
                // refuse to lend what is not the person's own
                const person = present(context.caller.subject, "the person who lends");
                if (context.scope !== Account.home(Account.personal(person.id))) {
                    throw ConnectionError.of(
                        "LOAN_DENIED",
                        "loan is forbidden: its connection is not in the person's own home",
                    );
                }

                // refuse to lend to an app of a space that the person is not in
                const call = membership(person.id, context.input.borrower.scope);
                requireMembership(await context.query(await context.delegated(), call));

                // title it by the account, for its API unless given another
                const lent = present(
                    await context.read(connection.table).findFirst({
                        where: { id: connection.identifier(context.input.parent.id) },
                    }),
                    "the connection of a new loan",
                );
                const title = lent.title ?? lent.name;
                const { subject } = lent;
                const resource = context.input.resource ?? lent.spec.resource;

                // refuse an API that the account is not for
                await tokens.requireResource(context, lent, resource);

                return await next(
                    context.with({
                        input: {
                            ...context.input,
                            title,
                            subject,
                            resource,
                            checkedAt: context.now,
                        },
                    }),
                );
            },
            lease: {
                prepare: async (context) => {
                    // require the person in the space now
                    const { target } = context;
                    requireMembership(
                        await context.query(
                            await context.delegated(),
                            membership(target.person.id, target.borrower.scope),
                        ),
                    );

                    // require the scopes it was made for
                    const found = await context
                        .read(connection.table)
                        .findFirst({ where: { id: connection.identifier(target.parent.id) } });
                    const row = present(found, "the connection of a loan");
                    const missing = target.scopes.filter((scope) => !row.granted.includes(scope));
                    if (missing.length > 0) {
                        throw ConnectionError.of(
                            "SCOPES_REQUIRED",
                            `scope '${missing.join(" ")}' of connection '${row.id}' is required`,
                            { data: { scopes: missing } },
                        );
                    }

                    // lease it for the API of the loan, while the account is for it
                    const resource = target.resource ?? row.spec.resource;
                    await tokens.requireResource(context, row, resource);

                    return { ...(await tokens.lease(context, row)), resource };
                },
                handle: async (context) => context.prepared,
            },
            watch: {
                prepare: async (context) => {
                    // watch the account of its connection
                    const id = connection.identifier(context.target.parent.id);
                    const row = await context.read(connection.table).findFirst({ where: { id } });

                    return {
                        target: await tokens.watch(
                            context,
                            present(row, "the connection of a loan"),
                        ),
                    };
                },
                handle: async (context) => {
                    // find where the reports go now
                    const { scope, target } = context;
                    const { receiver: url, token } = context.input;
                    const self = tokens.self(context.now);
                    const known = await context
                        .read(receiver.table)
                        .findFirst({ where: { parent: { id: target.id } } });

                    // store the address that the reports go to
                    if (context.prepared.target !== null) {
                        const parent = loan.reference(scope, target.id);
                        await context.mutate(self, [
                            known === undefined
                                ? receiver.call("create", {
                                      ...receiver.in(scope),
                                      parent,
                                      url,
                                      token,
                                  })
                                : receiver.call("update", {
                                      ...receiver.target(known),
                                      url,
                                      token,
                                  }),
                        ]);
                    }
                    // forget the last one without reports
                    else if (known !== undefined) {
                        await context.mutate(self, [
                            receiver.call("delete", receiver.target(known)),
                        ]);
                    }

                    return context.prepared;
                },
            },
        },
        controllers: [
            {
                name: "check",
                when: { checkedAt: { lte: now.minus({ milliseconds: CHECK_MILLISECONDS }) } },
                reconcile: check,
            },
        ],
    };
}

/** Ask the universe how a person is in a space. */
function membership(personId: string, spaceId: string) {
    return user.call("membership", {
        id: user.identifier(personId),
        space: schema.identifier("space").parse(spaceId),
    });
}

/** Refuse a loan whose person is not in the borrower's space. */
function requireMembership(found: ResultOf<typeof user, "membership">): void {
    if (found === null) {
        throw ConnectionError.of(
            "LOAN_DENIED",
            "loan is forbidden: its person is not in the borrower's space",
        );
    }
}

/** End each loan whose person left the borrower's space. */
async function check({ rows, store, now: at }: ObjectReconciliation<typeof loan>) {
    // ask as the installation for its space, and change the loans as the space
    const runner = Runner.of(store);
    const delegate = Caller.principal(store.as(loan, at));
    const parties = { delegator: Caller.principal(runner.self), delegate };
    const caller = AccessContext.of(await Grant.act(store.database.snapshot(), parties, at), at);

    // record the check of each loan, or end it
    for (const row of rows) {
        const found = await store.query(caller, membership(row.person.id, row.borrower.scope));
        await runner.mutate(runner.self, [
            found === null
                ? loan.call("delete", loan.target(row))
                : loan.call("update", { ...loan.target(row), checkedAt: at }),
        ]);
    }
}
