import { AccessContext, Caller, Grant } from "@destack/access";
import { Account, user } from "@destack/account/object";
import { now } from "@destack/db";
import type { ObjectReconciliation, ObjectServer } from "@destack/object";
import { present, schema } from "@destack/schema";
import { ConnectionError } from "../error/error.ts";
import { connection } from "../object/connection.ts";
import { loan } from "../object/loan.ts";
import { type ConnectionCredential, Runner } from "./token.ts";

/** The time between two checks of a loan, one call to the universe each: an hour. */
const CHECK_MILLISECONDS = 60 * 60_000;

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
                requireInside(await context.query(await context.delegated(), call));

                // call it as the person knows the account
                const lent = present(
                    await context.read(connection.table).findFirst({
                        where: { id: connection.identifier(context.input.parent.id) },
                    }),
                    "the connection of a new loan",
                );
                const title = lent.title ?? lent.name;

                return await next(
                    context.with({ input: { ...context.input, title, checkedAt: context.now } }),
                );
            },
            lease: {
                prepare: async (context) => {
                    // require the person in the space now
                    const { target } = context;
                    requireInside(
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

                    return await tokens.lease(context, row);
                },
                handle: async (context) => context.prepared,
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

/** Ask the universe whether a person is in a space. */
function membership(personId: string, spaceId: string) {
    return user.call("checkSpace", {
        id: user.identifier(personId),
        space: schema.identifier("space").parse(spaceId),
    });
}

/** Refuse a loan whose person is not in the borrower's space. */
function requireInside({ isInside }: { readonly isInside: boolean }): void {
    if (!isInside) {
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

    // keep a loan for the next while, or end it
    for (const row of rows) {
        const { isInside } = await store.query(
            caller,
            membership(row.person.id, row.borrower.scope),
        );
        await runner.mutate(runner.self, [
            isInside
                ? loan.call("update", { ...loan.target(row), checkedAt: at })
                : loan.call("delete", loan.target(row)),
        ]);
    }
}
