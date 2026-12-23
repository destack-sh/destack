import { schema } from "@destack/schema";
import { defineSetting } from "@destack/setting/declare";
import { SpaceAddress, SpaceName } from "../address/index.ts";
import { t } from "@destack/locale";
import { spacesGroup } from "./group.ts";

/** The short names a person calls spaces by, merged key by key from every scope. */
export const spaceAliases = defineSetting({
    name: "space.aliases",
    group: spacesGroup,
    isHidden: true,
    title: t.context("title")`Short names`,
    description: t`Type work instead of work--example.`,
    schema: schema.record(SpaceName, SpaceAddress),
    default: {},
    scope: "user",
    merge: "key",
});
