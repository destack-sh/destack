import { present, schema, TimeZone } from "@destack/schema";
import type { UniverseOrigin } from "../address/address.ts";
import { LocaleTag } from "@destack/locale";
import type { Client } from "./client.ts";
import type { Session } from "./session.ts";
import type { User } from "./user.ts";

/** The longest push service URL a browser hands out. */
const PUSH_URL_LENGTH = 2048;

/** A browser's uncompressed P-256 key: 65 bytes as 87 base64url characters, 0x04 reading as B. */
const PUBLIC_KEY = /^B[A-Za-z0-9_-]{86}$/u;

/** A browser's authentication secret: 16 bytes as 22 base64url characters (RFC 8291 3.2). */
const AUTH_SECRET = /^[A-Za-z0-9_-]{22}$/u;

/** A browser's Web Push subscription, as the Push API hands it out (RFC 8030, RFC 8291). */
export const PushSubscription = schema.object({
    /** The push service URL the browser receives pushes at. */
    url: schema.url({ protocol: /^https$/u }).max(PUSH_URL_LENGTH),
    /** The browser's keys encrypting each push, base64url encoded. */
    keys: schema.object({
        /** The browser's uncompressed P-256 public key. */
        p256dh: schema.string().regex(PUBLIC_KEY),
        /** The authentication secret. */
        auth: schema.string().regex(AUTH_SECRET),
    }),
});
/** A browser's Web Push subscription. */
export type PushSubscription = schema.Infer<typeof PushSubscription>;

/** The schema of a recipient. */
const RecipientSchema = schema.object({
    /** The desktop clients showing the person's notifications. */
    desktops: schema.array(schema.identifier("client")),
    /** The browser clients receiving the person's pushes, with their subscriptions. */
    browsers: schema.array(PushSubscription.extend({ id: schema.identifier("client") })),
    /** The person's verified email address, absent without one. */
    email: schema.email().exactOptional(),
    /** The IANA time zone the person lives in. */
    timeZone: TimeZone,
    /** The language and region the person reads. */
    locale: LocaleTag,
    /** What emails to the person link. */
    links: schema.object({
        /** The universe's origin, below which every object has a permanent link. */
        origin: schema.url(),
        /** The page of the person's notification settings. */
        settings: schema.url(),
        /** The platform's icon. */
        icon: schema.url(),
    }),
});
/** Where a person receives notifications beyond an inbox, and in which language. */
export const Recipient = Object.assign(RecipientSchema, {
    /** Read where a person receives notifications from their profile, clients and live sessions. */
    of(
        person: Pick<User, "email" | "emailVerified" | "timeZone" | "locale">,
        clients: readonly Pick<Client, "id" | "kind" | "push" | "revokedAt">[],
        sessions: readonly Pick<Session, "client">[],
        universe: UniverseOrigin,
    ): Recipient {
        const live = clients.filter((client) => client.revokedAt === null);
        const clientIds = new Set(sessions.map(({ client }) => client?.id));

        return {
            desktops: live.filter((client) => client.kind === "native").map((client) => client.id),
            browsers: live.flatMap((client) =>
                client.kind === "browser" && client.push !== null && clientIds.has(client.id)
                    ? [{ id: client.id, ...client.push }]
                    : [],
            ),
            ...(person.emailVerified && person.email !== null ? { email: person.email } : {}),
            timeZone: present(person.timeZone, "the person's time zone"),
            locale: person.locale,
            links: {
                origin: universe.origin,
                settings: universe.page("notificationSettings").href,
                icon: new URL("/icon.png", universe.url(universe.domains.site)).href,
            },
        };
    },
});
/** Where a person receives notifications beyond an inbox, and in which language. */
export type Recipient = schema.Infer<typeof RecipientSchema>;
