import type { Setting } from "@destack/setting";
import { defineSetting } from "@destack/setting/declare";
import { schema } from "@destack/schema";
import { t } from "@destack/locale";
import { ObjectReference, RequestId } from "@destack/sync";
import { signInGroup } from "../setting/group.ts";

/** The space a computer's terminal acts in without a --space, as `destack switch` sets it. */
export const currentSpace = defineSetting({
    name: "space",
    group: signInGroup,
    title: t.context("title")`Default space`,
    description: t`Commands use this space unless you choose another.`,
    schema: schema.identifier("space").nullable(),
    default: null,
    scope: "device",
    isHidden: true,
});

/** The login a computer's terminal and desktop act as while several people are signed in. */
export const currentLogin = defineSetting({
    name: "login",
    group: signInGroup,
    title: t.context("title")`Active account`,
    description: t`The terminal and desktop app act as this account.`,
    schema: schema.identifier("login").nullable(),
    default: null,
    scope: "device",
    isHidden: true,
});

/** The last change each person made in each space at a computer's terminal. */
export const lastChanges = defineSetting({
    name: "changes",
    group: signInGroup,
    title: t.context("title")`Last changes`,
    schema: schema.array(
        schema.object({
            /** The login of the person. */
            login: schema.identifier("login"),
            /** The space the terminal acted in. */
            space: schema.identifier("space"),
            /** The object. */
            object: ObjectReference,
            /** The request that changed it. */
            request: RequestId.schema,
        }),
    ),
    default: [],
    scope: "device",
    isHidden: true,
});

/** The settings of a computer's device, which it stores as local objects. */
export const NATIVE_SETTINGS: readonly Setting[] = [currentSpace, currentLogin, lastChanges];
