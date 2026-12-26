import { t } from "@destack/locale";
import type { FindResult } from "@destack/object";
import { type JSX, LayoutCatalog, LayoutQuery, useClient } from "@destack/view";
import { ActionDialog } from "../action/index.ts";
import { ObjectLayoutContent } from "../object-layout/index.ts";
import { SourceAccounts, SourceDialog, SourceNotice } from "../source/index.ts";
import { entry, feed, feedSource } from "./feed.ts";

/** Render the entries of all feeds, with the dialog that follows more of them. */
export default function Entries(): JSX.Element {
    // read them by their layout
    const client = useClient({ entry });
    const query = new LayoutQuery<FindResult<typeof entry, typeof entry>>(client.entry, {
        catalog: new LayoutCatalog(entry),
        within: {},
    });

    return (
        <>
            {/* How far the feeds are, and their entries */}
            <SourceNotice definition={feedSource} />
            <ObjectLayoutContent query={query}>{null}</ObjectLayoutContent>

            {/* The accounts to follow feeds of */}
            <SourceDialog
                action={feed.action("create")}
                title={t.context("action")`Connect a feed`}
                definition={feedSource}
            >
                <SourceAccounts />
            </SourceDialog>
            <ActionDialog />
        </>
    );
}
