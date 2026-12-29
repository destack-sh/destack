import {
    AccessContext,
    Caller,
    type Contact,
    LinkSecret,
    type PermissionReference,
    principal,
} from "@destack/access";
import { Authorizer } from "@destack/access/authorizer";
import * as accountObject from "@destack/account/object";
import { installation, type Installation } from "@destack/installation/object";
import type { Identifier } from "@destack/schema";
import { Scope } from "@destack/sync";
import type { Space } from "../space/space.ts";

/** The types whose rows decide who may open an installation. */
const OPENING_TYPES = [
    installation,
    accountObject.space,
    accountObject.account,
    accountObject.organization,
    accountObject.group,
    accountObject.user,
    accountObject.agent,
];

/** Decides who may open a space's installations by the rows the space has, however old. */
export class OriginAccess {
    /** The space. */
    readonly #space: Space;
    /** The access rules of the types an opening reads. */
    readonly #authorizer: Authorizer;

    /** Read the access rules over a space's rows. */
    constructor(space: Space) {
        // compile the rules over the tables the space stores, taking rows of any age
        const { database } = space;
        const { tables } = database;
        this.#space = space;
        this.#authorizer = new Authorizer(
            OPENING_TYPES.map((type) => type.policy),
            OPENING_TYPES.map((type) => type.mapping),
            {
                replicated: new Set(tables.filter((table) => database.replicates(table))),
                tables: new Set(tables),
                partition: space.id,
                lag: Number.POSITIVE_INFINITY,
            },
        );
    }

    /** Report whether a person with some contacts and link secrets may open an installation. */
    async isOpen(
        person: Identifier<"user">,
        found: Installation,
        presented: {
            readonly contacts: readonly Contact[];
            readonly linkSecrets: readonly string[];
        },
    ): Promise<boolean> {
        // resolve the person in the space
        const { database, id, machine } = this.#space;
        const { crypto } = machine.environment;
        const snapshot = database.snapshot();
        const subject = principal.user.reference(Scope.universe.id, person);
        const context = AccessContext.of(
            { ...Caller.of(subject), contacts: [...presented.contacts] },
            machine.clock.now(),
            {
                linkSecrets: await Promise.all(
                    presented.linkSecrets.map((secret) => LinkSecret.digest(secret, crypto)),
                ),
            },
        );
        const refused = this.#space.refuse(context, "read");
        if (refused !== undefined) {
            throw refused;
        }
        const access = await this.#authorizer.resolve(snapshot, id, context);

        // decide on the installation
        const permission: PermissionReference = installation.permission("open");
        const target = installation.reference(id, found.id);

        return (await this.#authorizer.check(snapshot, permission, target, access)).isAllowed;
    }
}
