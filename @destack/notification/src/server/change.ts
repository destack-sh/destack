import { TABLE } from "@destack/db";
import { Localization } from "@destack/locale";
import { activity, ObjectAppearance, type ObjectReconciliation } from "@destack/object";
import { present, schema } from "@destack/schema";
import { Subject } from "@destack/sync";
import { announcement } from "../object/announcement.ts";
import { changed } from "../object/change.ts";
import { subscription } from "../object/subscription.ts";

/** The locale of the source messages, which a change notice's fallback titles render in. */
const SOURCE_LOCALE = "en";

/** Subscribe a session's caller to its object, and announce the session to the subscribers. */
export async function announceChange(
    reconciliation: ObjectReconciliation<typeof announcement>,
): Promise<void> {
    // skip a session announced already, and an announcement key no session has
    const key = schema.identifier("activity").safeParse(reconciliation.key);
    if (reconciliation.rows.length > 0 || !key.success) {
        return;
    }

    // read the session, none once its object left
    const view = reconciliation.database.snapshot();
    const session = await view.read(activity.table).findFirst({ where: { id: key.data } });
    if (session === undefined) {
        return;
    }

    // skip a type that does not attach the subscriptions and announcements change notices need
    const { parent, caller } = session;
    const scope = schema.identifier("space").parse(session.scope);
    const source = { ...parent, scope };
    const type = present(
        reconciliation.store.objects.find((object) => object.policy.is(source)),
        `the type of ${parent.type} ${parent.id}`,
    );
    if (!type.attaches(subscription) || !type.attaches(announcement)) {
        return;
    }

    // read the object's title, and whether the session is its first
    const row = present(
        await view.read(type.table).findFirst({ where: { id: parent.id } }),
        `${parent.type} '${parent.id}'`,
    );
    const title = ObjectAppearance.title(
        type,
        type.table[TABLE].encode(row),
        Localization.of(SOURCE_LOCALE, []),
        undefined,
    );
    const earlier = await view.read(activity.table).findFirst({
        where: { scope: session.scope, parent, id: { lt: session.id } },
    });

    // subscribe the caller, and announce the session as of its start to those subscribed then
    await reconciliation.mutate([
        subscription.call("findOrCreate", {
            ...subscription.in(scope),
            parent,
            owner: Subject.object(caller),
            reason: earlier === undefined ? "author" : "participating",
        }),
        announcement.call("post", {
            ...announcement.in(scope),
            parent: source,
            packageId: changed.reference.packageId,
            name: changed.name,
            key: key.data,
            author: Subject.object(caller),
            audience: { kind: "subscribers" },
            excluded: [],
            thread: parent.id,
            payload: { title },
            postedAt: session.startedAt,
            cursor: null,
            expandedAt: null,
        }),
    ]);
}
