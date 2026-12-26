import type { SessionConsent } from "@destack/account/client";
import type { SpaceAddress } from "@destack/account/address";
import type { PlacementEndpoint } from "@destack/account/object";
import type { ObjectConnection, ObjectStoreDescription } from "@destack/object/client";
import type { Identifier } from "@destack/schema";

/** Where a space lives, and its address. */
export type CommandPlace = PlacementEndpoint & { readonly address: SpaceAddress };

/** How a connection asks the person to confirm it is them. */
type CommandConsent = Pick<Required<SessionConsent>, "elevate">;

/** The connections, descriptions and places of a command, or of every command a machine runs. */
export class CommandCache {
    /** The open connections by store, package and scope. */
    readonly #connections = new Map<string, Promise<ObjectConnection>>();
    /** The consent of the latest command to use each connection. */
    readonly #consents = new Map<string, CommandConsent>();
    /** The latest description of each store, by its digest. */
    readonly #descriptions = new Map<
        string,
        { readonly digest: string; readonly opened: Promise<ObjectStoreDescription> }
    >();
    /** Why the cache closed, absent while it is open. */
    #reason: string | undefined;
    /** Where each space lives. */
    readonly #places = new Map<Identifier<"space">, Promise<CommandPlace>>();

    /** Open a connection once, asking the person through the latest command that uses it. */
    connection(
        key: string,
        consent: CommandConsent,
        open: (consent: CommandConsent) => Promise<ObjectConnection>,
    ): Promise<ObjectConnection> {
        // ask at the terminal of this command from here on
        // NOTE #Incomplete: commands that share a connection at once all ask at the latest one's terminal
        this.#consents.set(key, consent);
        const latest: CommandConsent = {
            elevate: (stepUp) => (this.#consents.get(key) ?? consent).elevate(stepUp),
        };

        return CommandCache.#once(this.#connections, key, async () => {
            // close one that a running command opens after the cache closed
            const opened = await open(latest);
            if (this.#reason !== undefined) {
                opened.close(this.#reason);
            }

            return opened;
        });
    }

    /** Open a store's description once, replacing the one of an earlier digest. */
    description(
        store: string,
        digest: string,
        open: () => Promise<ObjectStoreDescription>,
    ): Promise<ObjectStoreDescription> {
        // take the description of the same digest
        const known = this.#descriptions.get(store);
        if (known?.digest === digest) {
            return known.opened;
        }

        // replace it, forgetting one that fails to open
        const opened = open();
        this.#descriptions.set(store, { digest, opened });
        opened.catch(() => {
            if (this.#descriptions.get(store)?.opened === opened) {
                this.#descriptions.delete(store);
            }
        });

        return opened;
    }

    /** Find where a space lives once. */
    place(space: Identifier<"space">, find: () => Promise<CommandPlace>): Promise<CommandPlace> {
        return CommandCache.#once(this.#places, space, find);
    }

    /** Forget where the spaces live, as a space may have moved. */
    forgetPlaces(): void {
        this.#places.clear();
    }

    /** Close every connection, saying why, and forget the rest. */
    close(reason: string): void {
        // close each connection once it opened, as a failed one has told its command
        this.#reason = reason;
        for (const connection of this.#connections.values()) {
            void connection.then(
                (opened) => opened.close(reason),
                () => undefined,
            );
        }

        // forget them all
        this.#connections.clear();
        this.#consents.clear();
        this.#descriptions.clear();
        this.#places.clear();
    }

    /** Take a key's value, else open it once for all callers, forgetting one that fails. */
    static #once<Key, Value>(
        values: Map<Key, Promise<Value>>,
        key: Key,
        open: () => Promise<Value>,
    ): Promise<Value> {
        // take the value, open or opening
        const known = values.get(key);
        if (known !== undefined) {
            return known;
        }

        // open it, for the next caller to try again after a failure
        const opened = open();
        values.set(key, opened);
        opened.catch(() => {
            if (values.get(key) === opened) {
                values.delete(key);
            }
        });

        return opened;
    }
}
