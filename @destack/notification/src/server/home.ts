import { principal } from "@destack/access";
import { Account, space, user } from "@destack/account/object";
import { defineShape, type Follow, relationship } from "@destack/object";
import { schema } from "@destack/schema";
import { Scope, ObjectReference } from "@destack/sync";
import { activityShape } from "../object/activity.ts";

/** A person's own relationships, which their home follows at the universe on their behalf. */
export const relationshipShape = defineShape({
    name: "person-relationship",
    parameters: schema.object({ person: schema.identifier("user") }),
    objects: [relationship],
    queries: ({ person }) => [
        relationship.query({
            scopes: "every",
            where: { subject: { type: principal.user.name, id: person } },
        }),
    ],
});

/** The spaces of an account a person relates to, which their home follows at the universe. */
export const accountSpaceShape = defineShape({
    name: "account-space",
    parameters: schema.object({ account: schema.identifier("account") }),
    objects: [space],
    queries: ({ account }) => [space.query({ scopes: "every", where: { scope: account } })],
});

/** Follow a home's person's relationships and activities in related spaces, on their behalf. */
export const HOME_FOLLOWS: readonly Follow[] = [
    relationshipShape.per(space, {
        key: async (row, view, home) => {
            // follow the person's relationships where the store's own space is their home
            const person =
                home === undefined || row.id !== home
                    ? undefined
                    : await Account.homeOwner(view, home);

            return person === undefined
                ? undefined
                : {
                      key: { scope: Scope.universe.id, person: user.identifier(person.id) },
                      subject: person,
                  };
        },
    }),
    activityShape.per(relationship, {
        key: async (row, view, home) => {
            // follow nothing outside a home, or for another principal's relationship
            const person = home === undefined ? undefined : await Account.homeOwner(view, home);
            if (person === undefined || row.subject.id !== person.id) {
                return undefined;
            }

            // map a relationship on a space, or on an object in one, to the space
            const related = relatedSpace(row.object);

            return related === undefined || related === home
                ? undefined
                : { key: { scope: related, recipient: person.id }, subject: person };
        },
    }),
    accountSpaceShape.per(relationship, {
        key: async (row, view, home) => {
            // follow the spaces of an account the person relates to, decided for the person
            const person = home === undefined ? undefined : await Account.homeOwner(view, home);
            const related = schema.identifier("account").safeParse(row.object.id);
            if (person === undefined || row.subject.id !== person.id || !related.success) {
                return undefined;
            }

            return {
                key: { scope: Scope.universe.id, account: related.data },
                subject: person,
            };
        },
    }),
    activityShape.per(space, {
        key: async (row, view, home) => {
            // follow nothing outside a home, nor in the home itself
            const person = home === undefined ? undefined : await Account.homeOwner(view, home);
            if (person === undefined || row.id === home) {
                return undefined;
            }

            // follow a space of an account the person relates to
            const related = await view.read(relationship.table).findMany({
                where: { object: { id: row.scope }, subject: { id: person.id } },
            });

            return related.length === 0
                ? undefined
                : { key: { scope: row.id, recipient: person.id }, subject: person };
        },
    }),
];

/** Read the space a relationship's object is or lives in, absent outside spaces. */
function relatedSpace(object: ObjectReference): string | undefined {
    // take a space object, else a space its object lives in
    if (space.identifies(object.id)) {
        return object.id;
    } else if (space.identifies(object.scope)) {
        return object.scope;
    }

    return undefined;
}
