import { Message } from "@destack/locale";
import { type Action, ActionCallDescription } from "@destack/object";
import { DeclarationName } from "@destack/package";
import { schema } from "@destack/schema";

/** The content every channel shows, rendered in its recipient's locale. */
export const NotificationContent = schema.object({
    /** The headline. */
    title: schema.string(),
    /** The text. */
    body: schema.string(),
});
/** The content every channel shows, rendered in its recipient's locale. */
export type NotificationContent = schema.Infer<typeof NotificationContent>;

/** The content a declaration writes: the headline, over the title, the actor and the change. */
export const NotificationContentDefinition = schema.object({
    /** The headline. */
    title: Message,
});
/** The content a declaration writes. */
export interface NotificationContentDefinition {
    /** The headline. */
    readonly title: Message<"title" | "actor" | "change">;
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
