import { accessRelationship, Contact, principal } from "@destack/access";
import type { RecordImage } from "@destack/db";
import { type ObjectController, type ObjectReconciliation, relationship } from "@destack/object";
import { type Call, ObjectReference, Scope, type Subject } from "@destack/sync";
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

    // relate the person the same way, one share at a time
    for (const calls of Addressee.claim(shared, { subject, owned, now })) {
        await mutate(calls);
    }
}

/** A person with a proven address, and what they have themselves. */
interface Claimant {
    /** The person. */
    readonly subject: Subject;
    /** The relationships with the person. */
    readonly owned: readonly RecordImage<typeof accessRelationship>[];
    /** The time of the claim, in UTC epoch milliseconds. */
    readonly now: number;
}

/** An address that something is shared with, until its person claims it. */
export const Addressee = {
    /** List the calls that replace an address by its person, for each current share with it. */
    claim(
        shared: readonly RecordImage<typeof accessRelationship>[],
        { subject, owned, now }: Claimant,
    ): Call[][] {
        // leave out ended shares, and relations, which follow from the shares
        const claimed = shared.filter((row) => row.roleId !== null && ends(row) > now);

        return claimed.map((row) => {
            // find the person's own share
            const place = relationship.in(row.scope);
            const own = owned.find(
                (each) =>
                    ObjectReference.key(each.object) === ObjectReference.key(row.object) &&
                    each.roleId === row.roleId,
            );

            // keep the person's own where it lasts as long
            if (own !== undefined && ends(own) >= ends(row)) {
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

/** Read when a relationship ends, infinity for one without an expiry. */
function ends(row: { readonly expiresAt: number | null }): number {
    return row.expiresAt ?? Infinity;
}
