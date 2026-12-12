import { type MethodCallOf, type NextOf, type ResultOf } from "@destack/object";
import { Account, HOME_SPACE, account } from "../object/account.ts";
import { space } from "../object/space.ts";

/** Implement accounts. */
export function implementAccount(): typeof account {
    return account.implement({
        methods: {
            create: {
                relate: (context, object) => Account.creation(context, object),
                handle: create,
            },
        },
    });
}

/** Create an account with its home space. */
async function create(
    context: MethodCallOf<typeof account, "create">,
    next: NextOf<typeof account, "create">,
): Promise<ResultOf<typeof account, "create">> {
    // create the account
    const created = await next(context);

    // create its home space
    await context.mutate(context.self, [
        space.call("create", {
            ...space.target({ scope: created.id, id: Account.home(created.id) }),
            name: HOME_SPACE,
            title: created.name,
        }),
    ]);

    return created;
}
