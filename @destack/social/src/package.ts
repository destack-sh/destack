import { t } from "@destack/locale";
import { definePackage, textChunk } from "@destack/object";
import { notice, subscription } from "@destack/notification/object";
import { SocialError } from "./error/error.ts";
import { comment, favourite, mentioning, presence, reaction, review } from "./object/index.ts";

/** The social package: comments, reactions, favourites, reviews and presence. */
export default definePackage({
    title: t.context("title")`Social`,
    description: t`Attach comments, reactions, favourites, reviews and presence to any object, notifying mentioned and participating principals.`,
    icon: "messages-square",
    objects: [comment, reaction, favourite, review, presence, ...mentioning.objects],
    capabilities: [
        {
            name: "main",
            reason: t`Notify the people your changes mention`,
            on: "install",
            grants: {
                // read the text a change mentions someone in, and notify them, for the editor whose change it is
                user: {
                    space: [
                        textChunk.permission("read"),
                        comment.permission("read"),
                        subscription.permission("subscribe"),
                        notice.permission("create"),
                    ],
                },
            },
        },
    ],
    errors: SocialError,
});
