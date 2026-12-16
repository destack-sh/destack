import { t } from "@destack/locale";
import { definePackage } from "@destack/object";
import { SocialError } from "./error/error.ts";
import { comment, favorite, presence, reaction, review } from "./object/index.ts";

/** The social package: comments, reactions, favorites, reviews and presence. */
export default definePackage({
    title: t.context("title")`Social`,
    description: t`Attach comments, reactions, favorites, reviews and presence to any object, notifying mentioned and participating principals.`,
    icon: "messages-square",
    objects: [comment, reaction, favorite, review, presence],
    errors: SocialError,
});
