import { waitAborted } from "@destack/environment";
import type { ObjectReference } from "@destack/sync";
import { type PRESENCE_STATES, presence, type PresencePlace } from "../presence/presence.ts";
import type { ObjectReplica } from "./replica.ts";

/** The milliseconds between two moves of a presence at least, five a second for a moving cursor. */
export const PRESENCE_INTERVAL = 200;

/** What a present person does. */
export type PresenceStatus = (typeof PRESENCE_STATES)[number];

/** Where a person is on an object, as shown to the others on the object. */
export interface PresenceState {
    /** What the person does. */
    readonly status: PresenceStatus;
    /** The shared values of the person's place, by place key. */
    readonly place: PresencePlace;
}

/** A person's own presence on an object, moving at most every interval. */
export class Presence {
    /** The replica of the object's scope. */
    readonly #replica: ObjectReplica;
    /** The object the person is on. */
    readonly #parent: ObjectReference;
    /** Report a write the home refused. */
    readonly #report: (error: unknown) => void;
    /** Where the person is, undefined while away. */
    #state: PresenceState | undefined;
    /** The state sent last, as text, undefined while the home has none. */
    #sent: string | undefined;
    /** The identifier of the stored presence, undefined while the home has none. */
    #id: string | undefined;
    /** Whether a write runs. */
    #isWriting: boolean;
    /** The controller of the stay, which aborts as the person leaves, undefined while away. */
    #stay: AbortController | undefined;

    /** Start away from an object, as the replica's caller. */
    constructor(replica: ObjectReplica, parent: ObjectReference, report: (error: unknown) => void) {
        // start without a state
        this.#replica = replica;
        this.#parent = parent;
        this.#report = report;
        this.#isWriting = false;
    }

    /** Show where the person is on the object. */
    show(state: PresenceState): void {
        // follow the presence from the first state on
        this.#state = state;
        if (this.#stay === undefined) {
            this.#stay = new AbortController();
            this.#follow(this.#stay.signal);
        }
        this.#write();
    }

    /** Leave the object. */
    leave(): void {
        // follow no more, and delete the presence
        this.#state = undefined;
        this.#stay?.abort();
        this.#stay = undefined;
        this.#write();
    }

    /** Follow the presence, which a home deletes once nobody follows or the connection is lost. */
    #follow(signal: AbortSignal): void {
        // follow the rows of this party
        const { $party: party, $source: source } = this.#replica;
        const rows = this.#replica.$collection(presence).findMany({ where: { party } }).subscribe();

        // show the state again once the connection returns
        const stop = source.connection.listen(({ status }) => {
            if (status === "online") {
                this.#sent = undefined;
                this.#write();
            }
        });

        // stop as the person leaves
        const end = () => {
            stop();
            rows.close().catch(this.#report);
        };
        signal.addEventListener("abort", end, { once: true });
    }

    /** Write until the home has the latest state, unless a write runs. */
    #write(): void {
        if (!this.#isWriting) {
            this.#send().catch(this.#report);
        }
    }

    /** Send each latest state, an interval apart, until the replica ends. */
    async #send(): Promise<void> {
        // send until the home has the latest state
        this.#isWriting = true;
        const { $end: end, $environment: environment } = this.#replica;
        const { clock } = environment;
        while (!end.aborted && this.#isBehind()) {
            await this.#sendLatest().catch(this.#report);

            // wait for the interval, unless the person leaves
            if (this.#stay !== undefined) {
                await waitAborted(clock.timeout(PRESENCE_INTERVAL), this.#stay.signal);
            }
        }
        this.#isWriting = false;
    }

    /** Report whether the home has yet to read the latest state. */
    #isBehind(): boolean {
        return this.#state === undefined
            ? this.#id !== undefined
            : JSON.stringify(this.#state) !== this.#sent;
    }

    /** Send the latest state, or delete the presence of a person who left. */
    async #sendLatest(): Promise<void> {
        // show the latest state
        const presences = this.#replica.$collection(presence);
        const state = this.#state;
        if (state !== undefined) {
            this.#sent = JSON.stringify(state);
            const { packageId, type, id } = this.#parent;
            const parent = { packageId, type, id };
            const party = this.#replica.$party;
            const shown = await presences.set({ parent, party, ...state });
            this.#id = shown.id;
        }
        // delete the presence, which the home reads as leaving
        else if (this.#id !== undefined) {
            const id = this.#id;
            this.#sent = undefined;
            this.#id = undefined;
            await presences.delete({ id });
        }
    }
}
