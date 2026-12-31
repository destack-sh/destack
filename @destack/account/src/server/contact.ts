import { accessRelationship, Contact, principal } from "@destack/access";
import { type ObjectController, type ObjectReconciliation, relationship } from "@destack/object";
import { ObjectReference, Scope } from "@destack/sync";
import { type User, user } from "../object/user.ts";

/** The relationships of contacts. */
const CONTACTS = { subjectType: principal.contact.name };

/** Relate each person to what others shared with their verified email address. */
export const contactControllers: readonly ObjectController<typeof user>[] = [
    // take each address something is shared with
    {
        name: "claim",
        by: ["id"],
        for: { table: accessRelationship, column: "subjectId", where: CONTACTS },
        reads: [
            {
                table: accessRelationship,
                where: CONTACTS,
                fields: ["subjectId"],
                on: { subjectId: "subjectId" },
            },
        ],
        reconcile: async (reconciliation) => {
            const { address } = Contact.read(reconciliation.key);
            const person = await reconciliation.database
                .snapshot()
                .read(user.table)
                .findFirst({ where: { email: address } });
            await claim(person, reconciliation);
        },
    },
    // take each person whose address changes
    // NOTE #Performance: a new release reads every user once
    {
        name: "verify",
        reads: [{ table: user.table, fields: ["email", "emailVerified"], on: { id: "id" } }],
        reconcile: async (reconciliation) => {
            for (const person of reconciliation.rows) {
                await claim(person, reconciliation);
            }
        },
    },
];

/** Replace a person's verified address by the person where something is shared with it. */
async function claim(
    person: Pick<User, "id" | "email" | "emailVerified" | "suspendedAt" | "deletedAt"> | undefined,
    { database, now, mutate }: Pick<ObjectReconciliation, "database" | "now" | "mutate">,
): Promise<void> {
    // require a proven address of an active person
    const isProven =
        person?.emailVerified === true && person.suspendedAt === null && person.deletedAt === null;
    if (!isProven || person.email === null) {
        return;
    }

    // read what is shared with the address now, and with the person
    const view = database.snapshot();
    const contact = Contact.subject(Contact.email(person.email));
    const subject = principal.user.reference(Scope.universe.id, person.id);
    const relationships = view.read(accessRelationship);
    const shared = await relationships.findMany({ where: { subject: contact } });
    const owned = await relationships.findMany({ where: { subject } });

    // leave out ended shares, and relations, which follow from the shares
    const claimed = shared.filter((row) => row.roleId !== null && ends(row) > now);

    // relate the person the same way, and the address no longer
    for (const row of claimed) {
        const revoke = relationship.call("delete", { ...relationship.in(row.scope), id: row.id });
        const own = owned.find(
            (each) =>
                ObjectReference.key(each.object) === ObjectReference.key(row.object) &&
                each.roleId === row.roleId,
        );

        // keep the person's own where it lasts as long
        if (own !== undefined && ends(own) >= ends(row)) {
            await mutate([revoke]);
        }
        // move it to the person otherwise, in place of their own
        else {
            const place = relationship.in(row.scope);
            await mutate([
                ...(own === undefined
                    ? []
                    : [relationship.call("delete", { ...place, id: own.id })]),
                relationship.call("claim", { ...place, id: row.id, subject }),
            ]);
        }
    }
}

/** Read when a relationship ends, infinity for one without an expiry. */
function ends(row: { readonly expiresAt: number | null }): number {
    return row.expiresAt ?? Infinity;
}
