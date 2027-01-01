import { Message } from "@destack/locale";
import type { Content } from "@destack/message/object";
import { type Action, ActionCallDescription, TITLE_LINE } from "@destack/object";
import { DeclarationName } from "@destack/package";
import { schema } from "@destack/schema";
import type { Notice } from "../object/notice.ts";

/** What a notification says without links: an object, what happened to it and the words. */
export class NotificationContent {
    /** The object's title, absent for a summary of several. */
    readonly object: string | undefined;
    /** What happened. */
    readonly title: string;
    /** What was written or changed, empty for none. */
    readonly body: string;

    /** Take an object's title, what happened to it and the words. */
    constructor(content: Pick<NotificationContent, "object" | "title" | "body">) {
        this.object = content.object;
        this.title = content.title;
        this.body = content.body;
    }

    /** Read what a notice says. */
    static of({
        change,
        title,
        body,
    }: Pick<Notice, "change" | "title" | "body">): NotificationContent {
        return new NotificationContent({
            object: TITLE_LINE.plain(change.title),
            title: TITLE_LINE.plain(title),
            body: TITLE_LINE.plain(body),
        });
    }

    /** Write the object and what happened on one line, as an email's subject. */
    line(): string {
        return this.object === undefined ? this.title : `${this.object}: ${this.title}`;
    }

    /** Write an email. */
    email(): Content {
        return { channel: "email", subject: this.line(), text: this.body };
    }

    /** Write the object over what happened and the words, as a banner shows them. */
    banner(): { readonly title: string; readonly body: string } {
        // lead with what happened where it is of several objects
        if (this.object === undefined) {
            return { title: this.title, body: this.body };
        }

        // put the words last, which a locked screen cuts first
        const lines = [this.title, this.body].filter((line) => line !== "");

        return { title: this.object, body: lines.join("\n") };
    }
}

/** The content a declaration writes: what happened, over who did it. */
export const NotificationContentDefinition = schema.object({
    /** What happened, without its object. */
    title: Message,
});
/** The content a declaration writes. */
export interface NotificationContentDefinition {
    /** What happened, without its object, such as "Ada mentioned you". */
    readonly title: Message<"actor">;
}

/** The text field a notification's action asks for, in the recipient's language. */
const NotificationActionText = schema.object({
    /** The field's placeholder. */
    placeholder: schema.string().min(1),
    /** The send button's label. */
    button: schema.string().min(1),
});

/** The text field an action asks for, as its build describes it. */
const NotificationActionTextDescription = schema.object({
    /** The field's placeholder, a text where an earlier release wrote it. */
    placeholder: Message.or(schema.string().min(1)),
    /** The send button's label, a text where an earlier release wrote it. */
    button: Message.or(schema.string().min(1)),
});

/** A notification's action as its recipient sees it, as the Web Notifications API's: its button. */
export const NotificationAction = schema.object({
    /** The declared action's name. */
    name: DeclarationName,
    /** The button's label, in the recipient's language. */
    title: schema.string().min(1),
    /** Whether the action removes its target for good. */
    isDestructive: schema.boolean().exactOptional(),
    /** The text field it asks for. */
    text: NotificationActionText.exactOptional(),
});
/** A notification's action as its recipient sees it. */
export type NotificationAction = schema.Infer<typeof NotificationAction>;

/** A notification's action as its build describes it: its button and the method it calls. */
export const NotificationActionDescription = NotificationAction.extend({
    /** The button's label. */
    title: Message,
    /** The text field it asks for. */
    text: NotificationActionTextDescription.exactOptional(),
    /** The call it makes on the declaring package's type, the recipient's text as `text`. */
    call: ActionCallDescription,
});
/** A notification's action as its build describes it. */
export type NotificationActionDescription = schema.Infer<typeof NotificationActionDescription>;

/** An action beside a notification, as its package defines it: a declared action it offers. */
export interface NotificationActionDefinition {
    /** The declared action, which calls a mutating method of the source's type. */
    readonly action: Action;
    /** The text field it asks for, given to the method as `text`. */
    readonly text?: { readonly placeholder: Message; readonly button: Message };
}
