import { EVERY_SCOPE } from "@destack/object";
import { user } from "@destack/account/object";
import type { ObjectReplica } from "@destack/object/client";
import { type Identifier, schema } from "@destack/schema";
import { setting } from "@destack/setting/object";

/** The person a view runs for. */
export class ViewPerson {
    /** The person's user id and own scope. */
    readonly id: Identifier<"user">;

    /** Take the person by their user id. */
    constructor(id: string) {
        this.id = schema.identifier("user").parse(id);
    }

    /** Follow the person's profile and settings until their first rows arrive. */
    async follow(replica: ObjectReplica): Promise<void> {
        // follow the profile and settings in the person's scope
        const profile = replica
            .$collection(user)
            .findMany({ scope: EVERY_SCOPE, where: { id: this.id } })
            .subscribe();
        const settings = replica
            .$collection(setting)
            .findMany({ where: { scope: this.id } })
            .subscribe();

        // wait for the first rows and close both subscriptions
        try {
            await Promise.all([profile.ready, settings.ready]);
        } finally {
            await Promise.all([profile.close(), settings.close()]);
        }
    }
}
