import { Address } from "@destack/object";
import { defineSetting } from "@destack/setting/declare";
import { t } from "@destack/locale";
import { generalGroup } from "./group.ts";

/** The address a new window opens, or null for the person's home. */
export const start = defineSetting({
    name: "start",
    group: generalGroup,
    title: t.context("title")`Start page`,
    description: t`New windows open on this page.`,
    schema: Address.nullable(),
    default: null,
    scope: "user",
});
