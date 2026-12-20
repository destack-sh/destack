import type { Choice } from "@destack/object";
import { present } from "@destack/schema";
import { useContext } from "solid-js";
import { ShellContext } from "../frame/shell.tsx";
import { ObjectLookupContext } from "../page/context.ts";
import { useLocale } from "../page/locale.ts";

/** Read the principals the person may mention: the shell's in an app, else the page's own. */
export function usePrincipals(): () => Promise<readonly Choice[]> {
    // read the shell around the page and the page's own lookup
    const shell = useContext(ShellContext);
    const lookup = present(useContext(ObjectLookupContext), "the lookup of a mounted view");
    const locale = useLocale();

    return async () =>
        shell === null ? await lookup.principals(locale()) : await shell.principals();
}
