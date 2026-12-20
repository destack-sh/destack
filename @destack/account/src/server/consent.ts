import { accessGrant, principal } from "@destack/access";
import type { MethodCallOf, NextOf, ResultOf } from "@destack/object";
import { grant } from "@destack/object";
import { Scope, Subject } from "@destack/sync";
import { oauthConsent } from "../object/oauth-consent.ts";

/** Implement consents. */
export function implementOAuthConsent(): typeof oauthConsent {
    return oauthConsent.implement({ methods: { revoke } });
}

/** Revoke a consent and the person's grants to its delegate, to act and to run agents. */
async function revoke(
    context: MethodCallOf<typeof oauthConsent, "revoke">,
    next: NextOf<typeof oauthConsent, "revoke">,
): Promise<ResultOf<typeof oauthConsent, "revoke">> {
    // find the grants the consent gave that still stand
    const consent = context.target;
    const person = principal.user.reference(Scope.universe.id, consent.scope);
    const granted =
        consent.delegate === null
            ? []
            : await context.read(accessGrant).findMany({
                  where: {
                      delegator: Subject.object(person),
                      delegate: Subject.object(consent.delegate),
                  },
              });

    // revoke the grants as the person, then the consent
    const calls = granted.map((row) => grant.call("revoke", grant.target(row)));
    if (calls.length > 0) {
        await context.mutate(context.caller, calls);
    }

    return await next();
}
