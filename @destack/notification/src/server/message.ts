import { type Content, MessageKey, message } from "@destack/message/object";
import { type MethodCall, TITLE_LINE } from "@destack/object";
import { Duration, type Identifier } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import type { RecipientDestination } from "../message/index.ts";
import type { NotificationContent } from "../notification/content.ts";
import type { Notice } from "../object/notice.ts";
import { Notification } from "../object/notification.ts";
import type { InterruptionLevel } from "../object/notice.ts";
import type { NotificationServer } from "./server.ts";

/** How urgently each interruption level's push goes out, as RFC 8030's urgencies. */
const URGENCY = {
    silent: "very-low",
    passive: "very-low",
    active: "normal",
    timeSensitive: "high",
    critical: "high",
} as const satisfies Record<InterruptionLevel, string>;

/** The notification a push shows, with its notice. */
export interface Push {
    /** The notification. */
    readonly notification: Notification["id"];
    /** Its notice as of its last occurrence. */
    readonly notice: Notice;
}

/** Read the key the home's message content is sealed to. */
export async function readMessageKey(context: MethodCall): Promise<MessageKey> {
    const sealing = message.call("contentKey", message.in(context.scope));

    return MessageKey.of((await context.query(context.self, sealing)).key, context.environment);
}

/** Send a home's message for a notification, its content sealed to the home's message key. */
export async function createMessage(
    context: MethodCall,
    key: MessageKey,
    to: RecipientDestination,
    content: Content | undefined,
    source: ObjectReference,
): Promise<Identifier<"message">> {
    // seal the content, showing a desktop message without content
    const ciphertext = content === undefined ? undefined : await key.seal(content, context.scope);

    // create the message for its notification
    const [created] = await context.mutate(context.self, [
        message.call("create", {
            ...message.in(context.scope),
            to,
            source: Subject.object(source),
            ...(ciphertext === undefined ? {} : { ciphertext }),
        }),
    ]);

    return created.id;
}

/** Compose a message's content for its destination: none to a desktop, an email, or a push. */
export function compose(
    server: NotificationServer,
    to: RecipientDestination,
    content: NotificationContent,
    push: Push | undefined,
    home: string,
): Content | undefined {
    // write it without links
    const plain = {
        title: TITLE_LINE.plain(content.title),
        body: TITLE_LINE.plain(content.body),
    };

    // show a desktop message without content
    if (to.channel === "desktop") {
        return undefined;
    }
    // email the content
    else if (to.channel === "email") {
        return { channel: "email", subject: plain.title, text: plain.body };
    }

    // push a summary, or one notification with its notice and actions
    const data =
        push === undefined
            ? { scope: home, content: plain, actions: [] }
            : {
                  notification: push.notification,
                  scope: home,
                  content: plain,
                  notice: { scope: push.notice.scope, id: push.notice.id },
                  actions: push.notice.actions.map((action) => ({
                      name: action.name,
                      title: action.title,
                      isDestructive: action.isDestructive === true,
                      hasText: action.text !== undefined,
                  })),
              };
    const level = push === undefined ? "passive" : push.notice.interruption;

    return {
        channel: "push",
        data,
        urgency: URGENCY[level],
        ttl: Duration.seconds(server.pushTtl),
        ...(push === undefined ? {} : { topic: Notification.topic(push.notification) }),
    };
}
