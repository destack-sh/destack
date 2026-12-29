import { EVERY_SCOPE } from "@destack/object";
import { user } from "@destack/account/object";
import type { ObjectReplica } from "@destack/object/client";
import { type Identifier, schema } from "@destack/schema";
import type { SettingPlacement } from "@destack/setting";
import { SettingValue } from "@destack/setting/object";
import { theme } from "../setting/display.ts";

/** The person a view runs for. */
export class ViewPerson {
    /** The person's user id and own scope. */
    readonly id: Identifier<"user">;

    /** Take the person by their user id. */
    constructor(id: string) {
        this.id = schema.identifier("user").parse(id);
    }

    /** Follow the person's profile and style until their first rows arrive. */
    async follow(
        replica: ObjectReplica,
        place: Pick<SettingPlacement, "space" | "installation"> = {},
    ): Promise<void> {
        // follow the profile, and the settings a page's style reads
        const profile = replica
            .$collection(user)
            .findMany({ scope: EVERY_SCOPE, where: { id: this.id } })
            .subscribe();
        const settings = SettingValue.values(replica, theme.reference.packageId, {
            ...place,
            scope: this.id,
        }).subscribe();

        // wait for the first rows and close both subscriptions
        try {
            await Promise.all([profile.ready, settings.ready]);
        } finally {
            await Promise.all([profile.close(), settings.close()]);
        }
    }
}
