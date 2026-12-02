import { plural, t } from "@destack/locale";
import type { ObjectConnectionState } from "@destack/object";
import * as style from "@destack/style";
import { color } from "@destack/theme/tokens.stylex";
import { text } from "@destack/theme/text";
import { type JSX, omit, useLocale } from "@destack/view";
import { type ElementPartProperties, renderPart } from "../part/index.ts";

/** The styles of a sync status. */
const styles = style.create({
    status: {
        color: color.mutedForeground,
    },
});

/** The properties of a sync status, the native element's attributes included. */
export type SyncStatusProperties = Omit<JSX.HTMLAttributes<HTMLSpanElement>, "class" | "children"> &
    ElementPartProperties & {
        /** Whether the replicas answer. */
        readonly connection: ObjectConnectionState;
        /** How many changes wait for their homes. */
        readonly waiting: number;
    };

/** Tell a person when changes cannot reach their homes yet, and nothing while they can. */
export function SyncStatus(properties: SyncStatusProperties): JSX.Element {
    // read the status as people read it, nothing while online
    const locale = useLocale();
    const status = () => {
        const { connection, waiting } = properties;
        const changes = locale.render(
            t`${plural(waiting, { one: "# change waiting", other: "# changes waiting" })}`,
        );

        // tell of the changes waiting while offline
        if (connection === "offline") {
            const offline = locale.render(t.context("label")`Offline`);

            return waiting === 0 ? offline : `${offline} · ${changes}`;
        }
        // tell of the first answer awaited
        else if (connection === "connecting") {
            return locale.render(t.context("label")`Connecting…`);
        }
        // tell nothing while online
        else {
            return "";
        }
    };

    // say it in a live region, which assistive technology reads on change
    const rest = omit(properties, "connection", "waiting");

    return renderPart("span", "sync-status", rest, [text.sm, styles.status], {
        role: "status",
        get "data-state"() {
            return properties.connection;
        },
        get children() {
            return status();
        },
    });
}
