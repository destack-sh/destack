import type { DeclarationReference } from "@destack/package/declare";
import { type Accessor, createSignal } from "../solid/reactive.ts";
import { StatusRegistry, type StatusItem } from "../status/status.ts";
import { FrameChannel } from "./channel.ts";
import type { FrameSync } from "./method.ts";

/** What Home knows of a framed app and asks of it: its statuses, its sync, its actions. */
export class FrameControl {
    /** The app's statuses, in the order they first showed. */
    readonly statuses = new StatusRegistry();
    /** The app's sync, connecting until it sets its own. */
    readonly sync: Accessor<FrameSync>;
    /** Replace the sync. */
    readonly #setSync: (sync: FrameSync) => void;
    /** The channel the app opened last, none before it opens one. */
    #channel: FrameChannel<"home"> | undefined;

    /** Create the control of a frame whose app opened no channel yet. */
    constructor() {
        // start connecting until the app sets its sync
        const [sync, setSync] = createSignal<FrameSync>(
            { connection: "connecting", waiting: 0 },
            { ownedWrite: true },
        );
        this.sync = sync;
        this.#setSync = (next) => void setSync(next);
    }

    /** Accept each channel the frame's app opens until the signal aborts. */
    attach(frame: HTMLIFrameElement, signal: AbortSignal): void {
        // follow the app's statuses and sync, starting without statuses on each new channel
        const handlers = {
            "status.show": (item: StatusItem) => this.statuses.show(item),
            "status.hide": ({ status }: { readonly status: DeclarationReference }) =>
                this.statuses.hide(status),
            "sync.set": (sync: FrameSync) => this.#setSync(sync),
        };
        FrameChannel.accept(frame, handlers, signal, (channel) => {
            this.#channel = channel;
            this.statuses.clear();
        });
    }

    /** Ask the app to start one of its actions, as a click on its status does. */
    async act(action: DeclarationReference): Promise<void> {
        // refuse before the app opened a channel, as it then shows no status to act on
        const channel = this.#channel;
        if (channel === undefined) {
            throw new TypeError("frame is invalid: its app opened no channel yet");
        }
        await channel.request("action.run", { action });
    }
}
