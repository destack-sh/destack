import { user } from "@destack/account/object";
import type { ObjectReplica } from "@destack/object/client";
import { schema } from "@destack/schema";
import { setting } from "@destack/setting/object";

/** Follow the person's settings and profile, settling once their first rows arrive. */
export async function syncOwn(replica: ObjectReplica, scope: string): Promise<void> {
    // follow the profile and settings of the person's own scope
    const profile = replica.$collection(user);
    const settings = replica.$collection(setting);

    // settle once both have their first rows
    await Promise.all([
        profile
            .findMany({ scopes: "every", where: { id: schema.identifier("user").parse(scope) } })
            .subscribe().ready,
        settings.findMany({ where: { scope } }).subscribe().ready,
    ]);
}
