import { space } from "@destack/account/object";
import { and, eq } from "@destack/db";
import type { DatabaseConnection, Projection } from "@destack/db/database";
import type { Environment } from "@destack/environment";
import { relationship } from "@destack/object";
import { ObjectRemote } from "@destack/object/client";
import { Caller, principal } from "@destack/access";
import type { Identifier } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";

/** The space's relation for a person who may find it, as a page guest of a workspace. */
const GUEST = "guest";

/** Projects a space's guests to the universe: the people its objects relate to. */
export class SpaceGuest {
    /** The hosted space identifier. */
    readonly #spaceId: Identifier<"space">;
    /** The space's database connection. */
    readonly #database: DatabaseConnection;
    /** The machine's environment. */
    readonly #environment: Environment;

    /** Project the guests of one hosted space from its database. */
    constructor(options: {
        readonly spaceId: Identifier<"space">;
        readonly database: DatabaseConnection;
        readonly environment: Environment;
    }) {
        this.#spaceId = options.spaceId;
        this.#database = options.database;
        this.#environment = options.environment;
    }

    /** Declare the projection writing the space's guests at the universe as the space. */
    projection(remote: ObjectRemote): Projection {
        return {
            name: "destack.space.guest",
            key: "id",
            result: "process",
            all: [{ table: space.table, column: "id" }],
            reads: [
                // take the space of a relationship to one of its objects
                {
                    table: relationship.table,
                    fields: ["subjectType", "subjectId"],
                    on: { id: "objectScope" },
                },
                // take the space of a relationship to the space itself
                {
                    table: relationship.table,
                    fields: ["relation", "subjectType", "subjectId"],
                    on: { id: "objectId" },
                },
            ],
            project: async (key) => this.#project(key, remote),
        };
    }

    /** Add the people related to the space's objects as its guests. */
    async #project(key: string, remote: ObjectRemote): Promise<void> {
        // act only for the hosted space
        if (key !== this.#spaceId) {
            return;
        }
        const reader = this.#database.snapshot();
        const row = await reader.read(space.table).findFirst({ where: { id: this.#spaceId } });
        if (row === undefined) {
            return;
        }

        // read the people related to the space's objects
        const table = relationship.table;
        const user = principal.user.name;
        const related = await this.#database
            .select({ subjectId: table.subjectId })
            .from(table)
            .where(and(eq(table.objectScope, row.id), eq(table.subjectType, user)));
        const wanted = new Set(related.map((each) => each.subjectId));

        // read the space's guests at the universe, as its replica has them
        const guests = await this.#database
            .select({ subjectId: table.subjectId })
            .from(table)
            .where(
                and(
                    eq(table.objectType, space.name),
                    eq(table.objectId, row.id),
                    eq(table.relation, GUEST),
                    eq(table.subjectType, user),
                ),
            );
        const known = new Set(guests.map((each) => each.subjectId));

        // add each new person
        // TODO #Incomplete: remove a guest after their last share (SHARE-GUEST)
        const object = space.reference(row.scope, row.id);
        const calls = [...wanted.difference(known)].map((subjectId) =>
            relationship.call("touch", {
                ...relationship.in(row.scope),
                object,
                relation: GUEST,
                subject: principal.user.reference(Scope.universe.id, subjectId),
            }),
        );

        // write them at the universe as the space
        if (calls.length > 0) {
            await ObjectRemote.mutate(
                remote,
                row.scope,
                { id: RequestId.create(this.#environment), calls },
                Caller.of(principal.space.reference(Scope.universe.id, row.id)),
            );
        }
    }
}
