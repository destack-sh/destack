import * as accountObject from "@destack/account/object";
import { type LocaleTag, SOURCE_LOCALE } from "@destack/locale";
import { principal } from "@destack/access";
import { Destination } from "@destack/message/object";
import { type MethodCall, ObjectError } from "@destack/object";
import { type Identifier, schema, TimeZone } from "@destack/schema";
import type { Subject } from "@destack/sync";

/** The capability of delivering a person's notifications from their home. */
export const DELIVER_CAPABILITY = "deliver";

/** A destination a person receives notifications at: a desktop, a browser or an email address. */
export type RecipientDestination = Exclude<Destination, { readonly channel: "webhook" }>;

/** Where a person receives notifications beyond the inbox, and in which language. */
export class Recipient {
    /** The language the person reads. */
    readonly locale: LocaleTag;
    /** The person's time zone. */
    readonly timeZone: TimeZone;
    /** The destinations the person receives messages at: desktops, browsers and email. */
    readonly destinations: readonly RecipientDestination[];

    /** List a person's destinations from account's recipient row. */
    constructor(row: accountObject.Recipient, person: Identifier<"user">) {
        // take the language and time zone
        this.locale = row.locale;
        this.timeZone = row.timeZone;

        // list the desktops, the browsers with their person, and the email address
        this.destinations = [
            ...row.desktops.map((id) => ({ channel: "desktop" as const, client: id })),
            ...row.browsers.map(({ id }) => ({
                channel: "push" as const,
                client: id,
                user: person,
            })),
            ...(row.email === undefined ? [] : [{ channel: "email" as const, address: row.email }]),
        ];
    }

    /** Read the language and time zone of a principal, refusing one whose row has yet to arrive. */
    static async profile(
        context: Pick<MethodCall, "read">,
        subject: Subject,
    ): Promise<Pick<Recipient, "locale" | "timeZone">> {
        // read the source messages in UTC for a principal without a profile
        if (!principal.user.is(subject)) {
            return { locale: SOURCE_LOCALE, timeZone: TimeZone.utc };
        }

        // read the person's public profile
        const profile = await context
            .read(accountObject.user)
            .findFirst({ where: { id: accountObject.user.identifier(subject.id) } });

        // refuse a person whose row has yet to arrive
        if (profile === undefined) {
            throw ObjectError.of(
                "REPLICA_UNAVAILABLE",
                `principal '${subject.id}' is unavailable: its row has not replicated yet`,
            );
        }

        // take the profile's language and time zone
        const { locale, timeZone } = profile;

        return { locale, timeZone };
    }

    /** Read where a person receives notifications through account's query, acting for the home. */
    static async read(context: MethodCall, person: Subject): Promise<Recipient> {
        const id = schema.identifier("user").parse(person.id);
        const call = accountObject.user.call("recipient", { id });

        return new Recipient(await context.query(await context.delegated(), call), id);
    }

    /** Report whether the person still receives messages at a destination. */
    addresses(to: Destination): boolean {
        return this.destinations.some((known) => Destination.same(known, to));
    }
}
