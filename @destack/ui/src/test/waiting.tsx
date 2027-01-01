import { ObjectConnectionState } from "@destack/object";
import { ObjectQuery, Observable, Subscription } from "@destack/object/client";
import { waitAborted } from "@destack/environment";
import { type JSX, type LayoutSource, useClient } from "@destack/view";
import { session, type Session } from "./session.ts";
import { SessionLayout } from "./sessions.tsx";

/** Render the calendar of sessions whose server is online without an answer yet. */
export default function Waiting(): JSX.Element {
    // read no session on the device, and never the server's answer
    const client = useClient({ session });
    const source: LayoutSource<Session> = {
        groups: () =>
            ObjectQuery.of(session, {}, new Observable(ObjectConnectionState.online), () =>
                Subscription.from<readonly never[]>({
                    ready: new Promise(() => {}),
                    read: async () => [],
                    latest: () => undefined,
                    async *watch(signal) {
                        const position = { log: "sessions", epoch: "0", sequence: 0 };
                        yield { value: [], position, isComplete: false };
                        await waitAborted(signal);
                    },
                    close: async () => {},
                }),
            ),
        totals: (options) => client.session.totals(options),
        facet: (options) => client.session.facet(options),
        countBy: (options) => client.session.countBy(options),
        totalsBy: (options) => client.session.totalsBy(options),
    };

    return <SessionLayout source={source} />;
}
