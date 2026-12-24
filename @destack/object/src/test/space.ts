import type { Environment } from "@destack/environment";
import { anyone, none, permission, principal, relation, type RoleRequest } from "@destack/access";
import { Scope, type Subject } from "@destack/sync";
import { TestAccess } from "@destack/access/test";
import type { DatabaseConnection } from "@destack/db/database";
import { defineObject, shareable } from "../index.ts";
import { argument, plural, t } from "@destack/locale";

/** The spaces the example objects live in. */
export const space = defineObject({
    name: "space",
    plural: "spaces",
    title: t`${plural(argument("count"), { one: "space", other: "spaces" })}`,
    scope: "universe",
    fields: {},
    container: "partition",
    access: {
        relations: { reader: { subjects: [principal.user, anyone.all()] } },
        permissions: {
            read: relation("reader"),
            write: none(),
            manage: none(),
            members: permission("read"),
        },
        relationships: { read: "members" },
    },
    traits: [shareable({ by: "manage" })],
});

/** The role that makes everyone signed in a member of a public test space, giving nothing else. */
export const MEMBER_ROLE: RoleRequest = {
    name: "signed-in",
    description: "Belong to the space",
    permissions: [],
};

/** The role that lets anyone see a public test space, giving nothing in it. */
export const VISITOR_ROLE: RoleRequest = {
    name: "visitor",
    description: "See the space",
    permissions: [],
};

/** Reference a space as the principal its server's work runs as. */
export function spacePrincipal(id: string): Subject {
    return principal.space.reference(Scope.universe.id, id);
}

/** Record a space with itself as owner, public unless private. */
export async function openSpace(
    database: DatabaseConnection,
    environment: Pick<Environment, "clock" | "crypto" | "random">,
    id: string,
    visibility: "public" | "private" = "public",
): Promise<void> {
    // record the space's scope, with the space as owner as its creation binds it
    const object = space.reference(Scope.universe.id, id);
    const fixture = new TestAccess(database, environment);
    await fixture.replicateScope(object, space.policy);
    await fixture.replicateOwner(object, spacePrincipal(id), 0);

    // relate anyone to a public space as its reader, and everyone signed in as a member
    if (visibility === "public") {
        await fixture.replicateRelationship(object, "reader", anyone.reference("*", "*"), 0);
        await fixture.replicateRole(object, MEMBER_ROLE, principal.user.reference("*", "*"), 0);
    }
}

/** Refuse reconnecting a client with an unmoved scope. */
export function unmoved(holder: string): never {
    throw new TypeError(`scope moved to '${holder}' in a test without moves`);
}
