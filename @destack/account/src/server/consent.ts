import { accessGrant, principal } from "@destack/access";
import type { MethodContextOf, NextOf, ResultOf } from "@destack/object";
import { grant } from "@destack/object";
import { Scope, Subject } from "@destack/sync";
import { oauthConsent } from "../object/oauth-consent.ts";

/** Implement consents. */
export function implementOAuthConsent(): typeof oauthConsent {
    return oauthConsent.implement({ methods: { revoke } });
}

/** Revoke a consent with the grant it gave its installation, as the person. */
async function revoke(
    context: MethodContextOf<typeof oauthConsent, "revoke">,
    next: NextOf<typeof oauthConsent, "revoke">,
): Promise<ResultOf<typeof oauthConsent, "revoke">> {
    // find the grant the consent gave, if it still stands
    const consent = context.target;
    const person = principal.user.reference(Scope.universe.id, consent.scope);
    const granted =
        consent.grant === null
            ? undefined
            : await context.read(accessGrant).findFirst({
                  where: {
                      delegator: Subject.object(person),
                      delegate: Subject.object(consent.grant.delegate),
                  },
              });

    // revoke the grant as the person, then the consent
    if (granted !== undefined) {
        await context.mutate(context.caller, [grant.call("revoke", grant.target(granted))]);
    }

    return await next();
}
