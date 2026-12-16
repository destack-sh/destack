import { t } from "@destack/locale";
import { defineAction } from "@destack/object";
import { schema } from "@destack/schema";
import { destinations } from "./navigation";

/** The formats a page's source comes in. */
const PageFormat = schema.enum(["markdown", "text"]);
/** A format a page's source comes in. */
export type PageFormat = schema.Infer<typeof PageFormat>;

/** Go to a place: a section of the page, a page of the site, or a place off it. */
export const go = defineAction({
    name: "go",
    title: t.context("action")`go to`,
    icon: "arrow-right",
    input: { href: schema.string() },
    keybinding: destinations.map(({ keybinding, href }) => ({ keys: keybinding, input: { href } })),
});

/** Copy the command that installs Destack. */
export const copyInstall = defineAction({
    name: "install.copy",
    title: t.context("action")`copy install command`,
    icon: "square-terminal",
});

/** Copy the prompt that sets Destack up with an agent. */
export const copyPrompt = defineAction({
    name: "prompt.copy",
    title: t.context("action")`copy agent prompt`,
    icon: "bot",
});

/** Download Destack for the visitor's machine. */
export const download = defineAction({
    name: "download",
    title: t.context("action")`download Destack`,
    icon: "download",
});

/** Copy the page's source. */
export const copyPage = defineAction({
    name: "page.copy",
    title: t.context("action")`copy page`,
    icon: "copy",
    input: { format: PageFormat },
});

/** View the page's source. */
export const viewPage = defineAction({
    name: "page.view",
    title: t.context("action")`view page source`,
    icon: "file-code",
    input: { format: PageFormat },
});

/** Open the site's menu. */
export const openMenu = defineAction({
    name: "menu.open",
    title: t.context("action")`open menu`,
    icon: "menu",
});
