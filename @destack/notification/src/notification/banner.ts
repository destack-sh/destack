import { type Content, PUSH_DATA_BYTES } from "@destack/message/object";
import { schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { INTERRUPTION_LEVELS, type InterruptionLevel, type Notice } from "../object/notice.ts";
import { Notification, notification } from "../object/notification.ts";
import { NotificationAction, NotificationContent } from "./content.ts";

/** How urgently each interruption level's push goes out, as RFC 8030's urgencies. */
const URGENCY = {
    silent: "very-low",
    passive: "very-low",
    active: "normal",
    timeSensitive: "high",
    critical: "high",
} as const satisfies Record<InterruptionLevel, string>;

/** The fields of a banner. */
const bannerSchema = schema.object({
    /** The notification. */
    id: schema.identifier("notification"),
    /** The home of the person. */
    scope: schema.identifier("space"),
    /** The notice. */
    notice: schema.object({
        /** The space of the notice. */
        scope: schema.string(),
        /** The notice's identifier. */
        id: schema.identifier("notice"),
    }),

    /** The object to open. */
    object: ObjectReference,

    /** What happened. */
    title: schema.string(),
    /** The object's title, absent for several objects. */
    subtitle: schema.string().exactOptional(),
    /** The words, empty for none. */
    body: schema.string(),
    /** The interruption level. */
    interruption: schema.enum(INTERRUPTION_LEVELS),
    /** The buttons. */
    actions: schema.array(NotificationAction),
});

/** A notification on a device. */
export const Banner = Object.assign(bannerSchema, {
    /** Write the banner of a notification. */
    of(
        row: Pick<Notification, "id" | "scope">,
        notice: Pick<
            Notice,
            | "id"
            | "scope"
            | "host"
            | "reason"
            | "change"
            | "title"
            | "body"
            | "interruption"
            | "actions"
        >,
    ): Banner {
        const { title, object, body } = NotificationContent.of(notice);

        return {
            // identify the notification and its notice
            id: row.id,
            scope: schema.identifier("space").parse(row.scope),
            notice: { scope: notice.scope, id: notice.id },

            // open a request in the inbox, which has its answers, and anything else at its object
            object:
                notice.reason === "requested"
                    ? notification.reference(row.scope, row.id)
                    : notice.host,

            // write the texts and the actions
            title,
            ...(object === undefined ? {} : { subtitle: object }),
            body,
            interruption: notice.interruption,
            actions: [...notice.actions],
        };
    },

    /** Write the push of a banner, with a lifetime in seconds and its longest texts cut to fit. */
    push(banner: Banner, ttl: number): Content {
        // cut the words first, then the titles
        const data = { ...banner };
        for (const field of ["body", "subtitle", "title"] as const) {
            const excess = byteLength(data) - PUSH_DATA_BYTES;
            const text = data[field];
            if (excess > 0 && text !== undefined) {
                data[field] = cut(text, byteLength(text) - excess);
            }
        }

        return {
            channel: "push",
            data,
            urgency: URGENCY[banner.interruption],
            ttl,
            topic: Notification.topic(banner.id),
        };
    },
});
/** A notification on a device. */
export type Banner = schema.Infer<typeof bannerSchema>;

/** Count the bytes of a value's JSON. */
function byteLength(value: unknown): number {
    return new TextEncoder().encode(JSON.stringify(value)).length;
}

/** Cut a text between characters to the bytes of its JSON, with an ellipsis. */
function cut(text: string, bytes: number): string {
    // add characters while they fit beside the quotes and the ellipsis
    let length = byteLength("…");
    let end = 0;
    for (const { segment, index } of new Intl.Segmenter("und").segment(text)) {
        length += byteLength(segment) - byteLength("");
        if (length > bytes) {
            break;
        }
        end = index + segment.length;
    }

    return `${text.slice(0, end)}…`;
}
