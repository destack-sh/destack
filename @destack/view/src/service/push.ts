import { ObjectPermalink } from "@destack/object";
import { HOME_INSTALLATION } from "@destack/account/object";
import { ViewAddress } from "../declare/address.ts";
import type { Clock } from "@destack/environment";
import { schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import type { ServiceEvent } from "./service.ts";

/** Half of the 1000 ms after a press in which Firefox lets a worker open a page, so both fit. */
const OPEN_MILLISECONDS = 500;

/** A push as its notification shows it. */
const ServicePush = schema.looseObject({
    /** The notification, whose later push replaces an earlier one. */
    id: schema.string(),
    /** The object to open. */
    object: ObjectReference,
    /** What happened. */
    title: schema.string(),
    /** The object's title, absent for several objects. */
    subtitle: schema.string().exactOptional(),
    /** The words, empty for none. */
    body: schema.string(),
});

/** What a service worker shows pushes with. */
export interface PushScope {
    /** The origin of the pages. */
    readonly location: { readonly origin: string };
    /** The registration, which shows the notifications. */
    readonly registration: {
        readonly showNotification: (
            title: string,
            options: NotificationOptions & { readonly renotify: boolean },
        ) => Promise<void>;
    };
    /** The pages of the origin. */
    readonly clients: {
        readonly matchAll: (options: {
            readonly type: "window";
            readonly includeUncontrolled: boolean;
        }) => Promise<readonly PushPage[]>;
        readonly openWindow: (url: string) => Promise<unknown>;
    };
    /** Listen to the events of a type. */
    readonly addEventListener: {
        (type: "push", listener: (event: PushEvent) => void): void;
        (type: "notificationclick", listener: (event: PressEvent) => void): void;
    };
}

/** A page of the origin (Service Workers 4.2). */
export interface PushPage {
    /** Whether the page is a tab or window of its own, or a frame in another page. */
    readonly frameType: string;
    /** Send a message with the port to answer on. */
    readonly postMessage: (message: unknown, transfer: Transferable[]) => void;
    /** Show the page. */
    readonly focus: () => Promise<unknown>;
}

/** A push to the worker (Push API 10). */
export interface PushEvent extends ServiceEvent {
    /** The payload, null for a push without one. */
    readonly data: { readonly json: () => unknown } | null;
}

/** A press on a notification (Notifications API 2.10). */
export interface PressEvent extends ServiceEvent {
    /** The notification. */
    readonly notification: { readonly data: unknown; readonly close: () => void };
}

/** Show each push as a notification, and open the object of a pressed one. */
export function notify(scope: PushScope, clock: Clock): void {
    // show a push in place of an earlier one of the same notification
    scope.addEventListener("push", (event) => {
        // write the object's title and the words as lines
        const push = ServicePush.parse(event.data?.json());
        const { id, object, title, subtitle, body } = push;
        const lines = [subtitle, body].filter((line) => line !== undefined && line !== "");

        // replace by the notification's identifier
        event.waitUntil(
            scope.registration.showNotification(title, {
                body: lines.join("\n"),
                tag: id,
                renotify: true,
                data: object,
            }),
        );
    });

    // open the object of a pressed notification
    scope.addEventListener("notificationclick", (event) => {
        event.notification.close();
        const object = ObjectReference.parse(event.notification.data);
        event.waitUntil(open(scope, clock, object));
    });
}

/** Open an object in the page the person used last, or in a new one. */
async function open(scope: PushScope, clock: Clock, object: ObjectReference): Promise<void> {
    // ask the page used last, which the browser lists first
    const clients = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
    const page = clients.find((each) => each.frameType === "top-level");
    const isOpen = page !== undefined && (await request(page, clock, object));

    // show the page, or open one
    await (isOpen
        ? page.focus()
        : scope.clients.openWindow(
              new URL(
                  ViewAddress.path({
                      installation: HOME_INSTALLATION,
                      path: ObjectPermalink.of(object),
                  }),
                  scope.location.origin,
              ).href,
          ));
}

/** Request a page to open an object, and report whether the page did in time. */
async function request(page: PushPage, clock: Clock, object: ObjectReference): Promise<boolean> {
    const { port1: port, port2: answer } = new MessageChannel();

    return await new Promise<boolean>((resolve) => {
        // give up once the time is over
        const timeout = clock.setTimeout(() => resolve(false), OPEN_MILLISECONDS);
        port.addEventListener("message", () => {
            clock.clearTimeout(timeout);
            resolve(true);
        });
        port.start();

        // send the object with the port to answer on
        page.postMessage(object, [answer]);
    }).finally(() => port.close());
}
