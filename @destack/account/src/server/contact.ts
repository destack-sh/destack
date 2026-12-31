import { accessRelationship, Contact, principal, Relationship } from "@destack/access";
import type { RecordImage } from "@destack/db";
import { type ObjectController, type ObjectReconciliation, relationship } from "@destack/object";
import { type Call, ObjectReference, Scope, type Subject } from "@destack/sync";
import { type User, user } from "../object/user.ts";

/** The relationships of contacts. */
const CONTACTS = { subjectType: principal.contact.name };

/** Relate each person to what others shared with their verified email address. */
export const contactControllers: readonly ObjectController<typeof user>[] = [
    // select each address with a share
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
    // select each person with a changed address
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

    // relate the person the same way, one share at a time
    for (const calls of Addressee.claim(shared, owned, subject, now)) {
        await mutate(calls);
    }
}

/** An address that something is shared with, until its person claims it. */
export const Addressee = {
    /** List the calls that replace an address by its person, for each current share with it. */
    claim(
        shared: readonly RecordImage<typeof accessRelationship>[],
        owned: readonly RecordImage<typeof accessRelationship>[],
        subject: Subject,
        now: number,
    ): Call[][] {
        // skip expired shares, and relations, which follow from the shares
        const current = shared.filter(
            (row) => row.roleId !== null && Relationship.until(row) > now,
        );

        return current.map((row) => {
            // find the person's own share
            const place = relationship.in(row.scope);
            const own = owned.find(
                (each) =>
                    ObjectReference.key(each.object) === ObjectReference.key(row.object) &&
                    each.roleId === row.roleId,
            );

            // leave the person's own where it lasts as long
            if (own !== undefined && Relationship.until(own) >= Relationship.until(row)) {
                return [relationship.call("delete", { ...place, id: row.id })];
            }
            // move it to the person otherwise, in place of their own
            else {
                const replaced = own === undefined ? [] : [own];

                return [
                    ...replaced.map(({ id }) => relationship.call("delete", { ...place, id })),
                    relationship.call("claim", { ...place, id: row.id, subject }),
                ];
            }
        });
    },
};
