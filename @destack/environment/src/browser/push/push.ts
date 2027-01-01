import { BrowserError } from "../error.ts";

/** Whether the origin shows notifications: the person's choice, or a browser without push. */
export type PushPermission = NotificationPermission | "unsupported";

/** A browser's subscription to an origin's pushes (Push API 8). */
export interface PushSubscription {
    /** The push service URL the browser receives pushes at. */
    readonly url: string;
    /** The keys encrypting each push, base64url encoded (RFC 8291). */
    readonly keys: {
        /** The browser's uncompressed P-256 public key. */
        readonly p256dh: string;
        /** The authentication secret. */
        readonly auth: string;
    };
}

/** The origin's pushes and the notifications they show. */
export interface Push {
    /** Read the permission. */
    readonly permission: () => PushPermission;
    /** Request the permission in the person's gesture. */
    readonly request: () => Promise<PushPermission>;
    /** Report whether the browser has a subscription. */
    readonly isSubscribed: () => Promise<boolean>;
    /** Subscribe with a server's key in place of an earlier subscription. */
    readonly subscribe: (key: string) => Promise<PushSubscription>;
    /** Remove the subscription and close every notification. */
    readonly unsubscribe: () => Promise<void>;
    /** Open what the person presses in this page, until the returned function runs. */
    readonly onPress: (open: (data: unknown) => void) => () => void;
    /** Close the notifications with some tags. */
    readonly close: (tags: readonly string[]) => Promise<void>;
}

/** Pushes. */
export const Push: { readonly system: Push } = {
    /** The browser's pushes. */
    system: {
        permission: () => (isSupported() ? Notification.permission : "unsupported"),
        request: async () =>
            isSupported() ? await Notification.requestPermission() : "unsupported",
        isSubscribed: async () => {
            const subscription = await (await readRegistration())?.pushManager.getSubscription();

            return subscription !== null && subscription !== undefined;
        },
        subscribe: async (key) => {
            // remove an earlier subscription, which may have another key
            const { pushManager } = await navigator.serviceWorker.ready;
            await (await pushManager.getSubscription())?.unsubscribe();

            // subscribe, and read the address and the keys
            const subscription = await pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: key,
            });
            const { endpoint, keys: { ["p256dh"]: p256dh, ["auth"]: auth } = {} } =
                subscription.toJSON();
            if (endpoint === undefined || p256dh === undefined || auth === undefined) {
                throw BrowserError.of(
                    "PUSH_SUBSCRIPTION_INVALID",
                    "push subscription is invalid: missing its URL or keys",
                );
            }

            return { url: endpoint, keys: { p256dh, auth } };
        },
        unsubscribe: async () => {
            // remove the subscription, then close the notifications
            const registration = await readRegistration();
            await (await registration?.pushManager.getSubscription())?.unsubscribe();
            for (const notification of (await registration?.getNotifications()) ?? []) {
                notification.close();
            }
        },
        onPress: (open) => {
            // follow nothing in a browser without pushes
            if (!isSupported()) {
                return () => {};
            }

            // open what the worker sends, then answer
            const { serviceWorker } = navigator;
            const listen = (event: MessageEvent) => {
                open(event.data);
                event.ports[0]?.postMessage(null);
            };
            serviceWorker.addEventListener("message", listen);

            return () => serviceWorker.removeEventListener("message", listen);
        },
        close: async (tags) => {
            const registration = await readRegistration();
            for (const notification of (await registration?.getNotifications()) ?? []) {
                if (tags.includes(notification.tag)) {
                    notification.close();
                }
            }
        },
    },
};

/** Read the page's service worker, absent without one or without pushes. */
async function readRegistration(): Promise<ServiceWorkerRegistration | undefined> {
    return isSupported() ? await navigator.serviceWorker.getRegistration() : undefined;
}

/** Report whether the browser has pushes, which a page that is not secure lacks. */
function isSupported(): boolean {
    return (
        "serviceWorker" in navigator && "PushManager" in globalThis && "Notification" in globalThis
    );
}
