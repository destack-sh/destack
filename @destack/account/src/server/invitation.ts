import { Contact, principal, INVITATION_PAGE, Invitation } from "@destack/access";
import { type MethodCallOf, type ResultOf, Shareable } from "@destack/object";
import { Scope } from "@destack/sync";
import { user } from "../object/user.ts";

/** List the pending invitations addressed to a user, or to the user's email once verified. */
export async function invitations(
    context: MethodCallOf<typeof user, "invitations">,
): Promise<ResultOf<typeof user, "invitations">> {
    // address the user and the email's contact
    const { target } = context;
    const person = principal.user.reference(Scope.universe.id, target.id);
    const contacts =
        target.email === null || !target.emailVerified
            ? []
            : [Contact.subject(Contact.email(target.email))];

    // read a page of the pending invitations to either
    const items = await Invitation.addressed(
        context,
        [person, ...contacts],
        { limit: INVITATION_PAGE },
        context.now,
    );

    return { items };
}

/** Accept an invitation addressed to the user. */
export async function accept(
    context: MethodCallOf<typeof user, "accept">,
): Promise<ResultOf<typeof user, "accept">> {
    return await Shareable.accept(context, context.input.invitation);
}
