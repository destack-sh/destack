import { type Content, message } from "@destack/message/object";
import { type MethodCall } from "@destack/object";
import { type Identifier } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import type { RecipientDestination } from "../message/index.ts";

/** Send a home's message for a notification. */
export async function createMessage(
    context: MethodCall,
    to: RecipientDestination,
    content: Content | undefined,
    source: ObjectReference,
): Promise<Identifier<"message">> {
    const [created] = await context.mutate(context.self, [
        message.call("create", {
            ...message.in(context.scope),
            to,
            source: Subject.object(source),
            ...(content === undefined ? {} : { content }),
        }),
    ]);

    return created.id;
}
