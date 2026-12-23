import { accessRelationship, accessRole, Contact, principal, role } from "@destack/access";
import type { Snapshot } from "@destack/db/database";
import { type ObjectController, type ObjectReconciliation, relationship } from "@destack/object";
import { present, schema } from "@destack/schema";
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

    // relate the person the same way, and the address no longer
    for (const row of shared.filter((each) => ends(each) > now)) {
        const revoke = relationship.call("delete", { ...relationship.in(row.scope), id: row.id });
        const own = owned.find(
            (each) =>
                ObjectReference.key(each.object) === ObjectReference.key(row.object) &&
                each.relation === row.relation &&
                each.roleId === row.roleId,
        );

        // move it to a person without one of their own
        if (own === undefined) {
            await mutate([
                relationship.call("claim", { ...relationship.in(row.scope), id: row.id, subject }),
            ]);
        }
        // keep the person's own where it lasts as long
        else if (ends(own) >= ends(row)) {
            await mutate([revoke]);
        }
        // let their own last as long otherwise
        else {
            const via =
                row.relation === null
                    ? { role: await roleOf(view, row.roleId) }
                    : { relation: row.relation };
            const expiry = row.expiresAt === null ? {} : { expiresAt: row.expiresAt };
            await mutate([
                relationship.call("touch", { object: row.object, ...via, subject, ...expiry }),
                revoke,
            ]);
        }
    }
}

/** Read when a relationship ends, infinity for one without an expiry. */
function ends(row: { readonly expiresAt: number | null }): number {
    return row.expiresAt ?? Infinity;
}

/** Read the reference of a bound role. */
async function roleOf(view: Snapshot, id: string | null): Promise<ObjectReference> {
    const key = schema.identifier("role").parse(id);
    const row = await view.read(accessRole).findFirst({ where: { id: key } });

    return role.reference(present(row, `the role '${key}'`).scope, key);
}
