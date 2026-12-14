import { user } from "@destack/account/object";
import type { ObjectReplica } from "@destack/object/client";
import { type Identifier, schema } from "@destack/schema";
import { setting } from "@destack/setting/object";

/** The person a view runs for, whose profile and settings every page follows. */
export class ViewPerson {
    /** The person's user id, which is also their own scope. */
    readonly id: Identifier<"user">;

    /** Take the person by their user id. */
    constructor(id: string) {
        this.id = schema.identifier("user").parse(id);
    }

    /** Follow the person's profile and settings and wait for their first rows. */
    async follow(replica: ObjectReplica): Promise<void> {
        // follow the profile and settings in the person's scope
        const profile = replica.$collection(user);
        const settings = replica.$collection(setting);

        // settle once both have their first rows
        await Promise.all([
            profile.findMany({ scopes: "every", where: { id: this.id } }).subscribe().ready,
            settings.findMany({ where: { scope: this.id } }).subscribe().ready,
        ]);
    }
}
