import { space } from "@destack/account/object";
import type { DatabaseConnection, Projection } from "@destack/db/database";
import type { Environment } from "@destack/environment";
import { relationship, Shareable } from "@destack/object";
import { ObjectRemote } from "@destack/object/client";
import { Caller, principal } from "@destack/access";
import type { Identifier } from "@destack/schema";
import { RequestId, Scope } from "@destack/sync";

/** The space's relation for a person a share lets find the space. */
const GUEST = "guest";

/** Projects a space's guests to the universe: the people its objects are shared with. */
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
                    fields: ["relation", "subjectType", "subjectId"],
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

    /** Add the people the space's objects are shared with as its guests. */
    async #project(key: string, remote: ObjectRemote): Promise<void> {
        // act only for the hosted space
        if (key !== this.#spaceId) {
            return;
        }

        // read the space's row
        const reader = this.#database.snapshot();
        const row = await reader.read(space.table).findFirst({ where: { id: this.#spaceId } });

        // wait for the space's row to replicate
        if (row === undefined) {
            return;
        }

        // read the people a role shares the space's objects with
        const user = principal.user.name;
        const related = await reader
            .read(relationship.table)
            .findMany({ where: { object: { scope: row.id }, subject: { type: user } } });
        const shared = related.filter(
            (each) => each.relation !== null && Shareable.isRole(each.relation),
        );
        const wanted = new Set(shared.map((each) => each.subject.id));

        // read the space's guests at the universe, as its replica has them
        const guests = await reader.read(relationship.table).findMany({
            where: {
                object: { type: space.name, id: row.id },
                relation: GUEST,
                subject: { type: user },
            },
        });
        const known = new Set(guests.map((each) => each.subject.id));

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
