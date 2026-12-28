import type { FindResult } from "@destack/object";
import { type JSX, LayoutCatalog, LayoutQuery, useClient } from "@destack/view";
import { ActionDialog } from "../action/index.ts";
import { ObjectLayoutContent } from "../object-layout/index.ts";
import {
    ConnectionDialogAccounts,
    ConnectionDialog,
    ConnectionStatus,
} from "../connection/index.ts";
import { event, calendarSource } from "./calendar.ts";

/** Render the events of all calendars, with the dialog that follows more of them. */
export default function Events(): JSX.Element {
    // read them by their layout
    const client = useClient({ event });
    const query = new LayoutQuery<FindResult<typeof event, typeof event>>(client.event, {
        catalog: new LayoutCatalog(event),
        within: {},
    });

    return (
        <>
            {/* How far the calendars are, and their events */}
            <ConnectionStatus definition={calendarSource} />
            <ObjectLayoutContent query={query}>{null}</ObjectLayoutContent>

            {/* The accounts to follow calendars of */}
            <ConnectionDialog definition={calendarSource}>
                <ConnectionDialogAccounts />
            </ConnectionDialog>
            <ActionDialog />
        </>
    );
}
