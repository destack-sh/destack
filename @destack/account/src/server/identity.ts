import { Caller, principal } from "@destack/access";
import type { MethodContextOf, NextOf, ResultOf } from "@destack/object";
import { IdentityOperation } from "@destack/identity";
import { schema } from "@destack/schema";
import { Scope, Subject } from "@destack/sync";
import { identity, Identity, operation } from "../object/identity.ts";
import { placement } from "../object/placement.ts";
import type {} from "@destack/package/import-meta";
import { AccountError } from "../error/error.ts";

/** Implement identities. */
export function implementIdentity(): typeof identity {
    return identity.implement({
        methods: {
            create,
            keys: (call) => Identity.keys(call, call.target.subject, call.environment.crypto),
        },
    });
}

/** Start an identity as the machine serving its space, or as the store for the universe. */
async function create(
    context: MethodContextOf<typeof identity, "create">,
    next: NextOf<typeof identity, "create">,
): Promise<ResultOf<typeof identity, "create">> {
    // require the identity's first operation
    const { subject } = context.input;
    const claims = IdentityOperation.read(context.input.operation);
    if (claims.subject !== subject || claims.previous !== null) {
        throw AccountError.of(
            "IDENTITY_INVALID",
            `operation is invalid: it does not start an identity of '${subject}'`,
        );
    }

    // require the universe for itself, else the machine serving the space
    const sender = Caller.sender(context.caller);
    const isUniverse =
        subject === Scope.universe.id && Subject.same(sender, Caller.principal(context.self));
    const spaceId = schema.identifier("space").safeParse(subject);
    const served = spaceId.success
        ? await context.read(placement).findFirst({ where: { space: { id: spaceId.data } } })
        : undefined;
    const isServing =
        served !== undefined &&
        sender !== undefined &&
        principal.machine.is(sender) &&
        sender.id === served.machine.id;
    if (!isUniverse && !isServing) {
        throw AccountError.of(
            "IDENTITY_START_DENIED",
            `identity of '${subject}' is forbidden: only the machine serving it can start it`,
        );
    }

    // create the identity and append its first operation
    const created = await next();
    await context.mutate(context.caller, [
        operation.call("create", {
            ...operation.in(Scope.universe.id),
            parent: { id: created.id },
            operation: context.input.operation,
        }),
    ]);

    return created;
}
