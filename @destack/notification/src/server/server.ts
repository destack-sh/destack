import { type MethodCall, relationship, type RowShape, Shape } from "@destack/object";
import type { TableCondition } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { principal } from "@destack/access";
import { Account, account, space } from "@destack/account/object";
import { notice } from "../object/notice.ts";
import type { ImplementationInput } from "@destack/object/server";
import type { PackageId } from "@destack/package";
import { NotificationError } from "../error/error.ts";
import { Localization } from "@destack/locale";
import { type Duration, fromJsonSchema, type Identifier, schema } from "@destack/schema";
import {
    NOTIFICATION_KIND,
    NotificationType,
    type NotifyInput,
} from "../notification/notification.ts";
import { Recipient } from "../message/recipient.ts";
import { type ObjectReference, Scope, type Subject } from "@destack/sync";
import type notificationPackage from "../package.ts";
import { implementNotice } from "./notice.ts";
import { implementAnnouncement } from "./announcement.ts";
import { implementNotification } from "./notification.ts";
import { implementSummary } from "./summary.ts";
import type { NotificationOptions } from "./options.ts";
import { implementSubscription } from "./subscription.ts";
import { implementReceipt } from "./receipt.ts";

/** How long a push service stores a message for an offline browser by default: one day. */
const PUSH_TTL: Duration = { days: 1 };

/** The default email delay: a quarter hour, as chat and issue trackers commonly wait. */
const EMAIL_DELAY: Duration = { minutes: 15 };

/** The recipients of one announcement batch by default, as many as one notify call lists. */
const BATCH = 100;

/** The keys reconciled at once by default. */
const CONCURRENCY = 16;

/** The home a store serves: its space and the person whose personal account it is the home of. */
interface Home {
    /** The home space. */
    readonly space: Identifier<"space">;
    /** The person whose home it is. */
    readonly person: Subject;
}

/** The notification package's server in a store: its tuning. */
export class NotificationServer {
    /** The recipients of one announcement batch. */
    readonly batch: number;
    /** The keys each controller reconciles at once. */
    readonly concurrency: number;
    /** How long a push service stores a message for an offline browser. */
    readonly pushTtl: Duration;
    /** How long an email waits for the notification to be read elsewhere. */
    readonly emailDelay: Duration;

    /** Serve notifications with the given tuning, the defaults elsewhere. */
    constructor(options: NotificationOptions) {
        // take each option, else its default
        this.batch = options.batch ?? BATCH;
        this.concurrency = options.concurrency ?? CONCURRENCY;
        this.pushTtl = options.pushTtl ?? PUSH_TTL;
        this.emailDelay = options.emailDelay ?? EMAIL_DELAY;
    }

    /** Read a notification the space's installed release declares, refusing an undeclared one. */
    async notification(
        context: Pick<MethodCall, "declarations">,
        packageId: PackageId,
        name: string,
    ): Promise<NotificationType> {
        // look the notification up in the release's declarations
        const declarations = await context.declarations(NOTIFICATION_KIND, packageId);
        const declared = declarations.find((each) => each.name === name);
        if (declared === undefined) {
            throw NotificationError.of(
                "NOTIFICATION_INVALID",
                `notification '${name}' is invalid: unknown to this package`,
            );
        }

        // rebuild its payload schema
        const { package: declaring, payload, actions, ...definition } = declared.description;

        return new NotificationType(
            declaring,
            { ...definition, payload: fromJsonSchema(payload) },
            actions,
        );
    }

    /** Notify a notice's recipients of an occurrence, rendered in each person's locale. */
    async notify(
        context: MethodCall,
        input: NotifyInput,
        at: { readonly occurredAt: number; readonly actor: Subject },
    ): Promise<void> {
        // render with the declaring release's catalogs in each recipient's locale
        const { packageId, name } = input;
        const declared = await this.notification(context, packageId, name);
        const localize = async (person: Subject) =>
            this.localization(context, packageId, await Recipient.place(context, person));
        await declared.notify(localize, context, input, at);
    }

    /** Bind a person's place to the translations of the release a call's space installs. */
    async localization(
        context: Pick<MethodCall, "catalogs">,
        packageId: PackageId,
        place: Pick<Recipient, "locale" | "timeZone">,
    ): Promise<Localization> {
        return Localization.of(place.locale, await context.catalogs(packageId), {
            timeZone: place.timeZone,
        });
    }

    /** Define the package's server: its types, their delivery and summaries, and home follows. */
    definition(): ImplementationInput<typeof notificationPackage> {
        return {
            objects: [
                implementNotice(this),
                implementAnnouncement(this),
                implementSubscription(),
                implementReceipt(),
                implementNotification(this),
                implementSummary(this),
            ],
            follows: [relationship, space, notice],
            shapes: NotificationServer.#homeShapes(),
        };
    }

    /** Follow a home's person's relationships and notices in related spaces, on their behalf. */
    static #homeShapes(): readonly RowShape[] {
        return [
            // follow the person's relationships where the store's own space is their home
            Shape.per(space, {
                reads: [account.table],
                parameters: (view, home) => NotificationServer.#home(view, home),
                where: (home) => ({ id: { in: home === undefined ? [] : [home.space] } }),
                shape: async (_row, home) =>
                    home === undefined
                        ? undefined
                        : {
                              scope: Scope.universe.id,
                              queries: [
                                  relationship.query({
                                      scopes: "every",
                                      where: {
                                          subject: {
                                              type: principal.user.name,
                                              id: home.person.id,
                                          },
                                      },
                                  }),
                              ],
                              subject: home.person,
                          },
            }),
            // follow the person's notices in each space a relationship relates them to
            Shape.per(relationship, {
                reads: [account.table],
                parameters: (view, home) => NotificationServer.#home(view, home),
                where: (home) => NotificationServer.#personal(home),
                shape: async (row, home) => {
                    const related = NotificationServer.#relatedSpace(row.object);

                    return home === undefined || related === undefined || related === home.space
                        ? undefined
                        : NotificationServer.#notices(related, home.person);
                },
            }),
            // follow the spaces of an account the person relates to, decided for the person
            Shape.per(relationship, {
                reads: [account.table],
                parameters: (view, home) => NotificationServer.#home(view, home),
                where: (home) => NotificationServer.#personal(home),
                shape: async (row, home) => {
                    const related = schema.identifier("account").safeParse(row.object.id);

                    return home === undefined || !related.success
                        ? undefined
                        : {
                              scope: Scope.universe.id,
                              queries: [
                                  space.query({ scopes: "every", where: { scope: related.data } }),
                              ],
                              subject: home.person,
                          };
                },
            }),
            // follow the person's notices in a space of an account they relate to
            Shape.per(space, {
                reads: [account.table, relationship.table],
                parameters: (view, home) => NotificationServer.#related(view, home),
                where: (home) => ({
                    scope: { in: home === undefined ? [] : home.related },
                    id: { notIn: home === undefined ? [] : [home.space] },
                }),
                shape: async (row, home) =>
                    home === undefined
                        ? undefined
                        : NotificationServer.#notices(row.id, home.person),
            }),
        ];
    }

    /** Read the home the store's space is, with its person, none outside a personal home. */
    static async #home(view: Snapshot, home: string | undefined): Promise<Home | undefined> {
        // read the person whose home the space is
        const person = home === undefined ? undefined : await Account.homeOwner(view, home);

        return home === undefined || person === undefined
            ? undefined
            : { space: schema.identifier("space").parse(home), person };
    }

    /** Read the home with the objects its person relates to, such as accounts. */
    static async #related(
        view: Snapshot,
        scope: string | undefined,
    ): Promise<(Home & { readonly related: readonly Identifier<"account">[] }) | undefined> {
        // read the home's person
        const home = await NotificationServer.#home(view, scope);
        if (home === undefined) {
            return undefined;
        }

        // read the objects the person relates to
        const relationships = await view
            .read(relationship.table)
            .findMany({ where: { subject: { id: home.person.id } } });

        // keep the accounts among them
        const related = relationships.flatMap((row) => {
            const parsed = schema.identifier("account").safeParse(row.object.id);

            return parsed.success ? [parsed.data] : [];
        });

        return { ...home, related };
    }

    /** Match the relationships of a home's person, none outside a home. */
    static #personal(home: Home | undefined): TableCondition<typeof relationship.table> {
        return home === undefined ? { id: { in: [] } } : { subject: { id: home.person.id } };
    }

    /** Follow a person's notices in a space, decided for the person. */
    static #notices(scope: string, person: Subject): Shape {
        return {
            scope,
            queries: [notice.query({ where: { recipient: { id: person.id } } })],
            subject: person,
        };
    }

    /** Read the space a relationship's object is or lives in, absent outside spaces. */
    static #relatedSpace(object: ObjectReference): string | undefined {
        // take a space object, else a space its object lives in
        if (space.identifies(object.id)) {
            return object.id;
        } else if (space.identifies(object.scope)) {
            return object.scope;
        }

        return undefined;
    }
}
