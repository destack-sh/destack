import { type Accessor, createContext, NotReadyError, useContext } from "solid-js";
import { abortable } from "@destack/environment";
import type { BrowserEnvironment } from "@destack/environment/browser";
import type { TelemetryScope } from "@destack/telemetry";
import type {
    ClientOptions,
    Endpoint,
    ObjectReplica,
    ObjectConnection,
} from "@destack/object/client";
import type { ViewContext } from "../declare/context.ts";
import type { ObjectLookup } from "../scope/lookup.ts";
import type { ActionRegistry } from "./action.ts";

/** A mounted view. */
export interface ViewMount {
    /** What the host gives the view. */
    readonly context: ViewContext;
    /** The clients of the scopes the view opens, by scope: the server's, then the device's. */
    readonly clients: Accessor<ReadonlyMap<string, ObjectReplica>>;
    /** Open another space with the objects the view opens in spaces, until the signal aborts. */
    readonly open: (scope: string, signal: AbortSignal) => Promise<ObjectReplica>;
    /** How the view calls the packages it declares, by package identifier. */
    readonly packages: ReadonlyMap<string, ClientOptions>;
    /** Address a path below the page's origin with the page's credential. */
    readonly origin: (path: string) => Endpoint;
    /** Connect to a scope at the store below a path of the page's origin, as the page. */
    readonly connect: (path: string, scope: string) => ObjectConnection;
    /** The mount's lifetime, ending as the view unmounts or its render passes its deadline. */
    readonly signal: AbortSignal;
    /** The origin of the page framing the view, its space's installation, null for none. */
    readonly host: string | null;
}

/** What a hostless render's reads wait on: a host that never comes, as at build. */
const HOSTLESS = new Promise<never>(() => {});

/** The mounted view, whose reads wait until a host mounts it, as prerenders run before any. */
export const ViewMountContext = createContext<Accessor<ViewMount>>(() => {
    throw new NotReadyError(HOSTLESS);
});

/** A render's wait for a host: forever, as at build, or refused once the render's lifetime ends. */
export class HostWait {
    /** The render's lifetime and what refuses its reads once it ends, absent to wait forever. */
    readonly lifetime: { readonly signal: AbortSignal; readonly refuse: () => unknown } | undefined;
    /** The wait the reads share, made on the first, as Solid retries a read until it settles. */
    #waiting: Promise<never> | undefined;

    /** Wait for a host, within a render's lifetime when given. */
    constructor(lifetime?: { readonly signal: AbortSignal; readonly refuse: () => unknown }) {
        this.lifetime = lifetime;
    }

    /** Fail a read without a host: refused once the lifetime ended, else as not ready yet. */
    fail(): never {
        // refuse a read once the lifetime ended, as a settled read
        const { lifetime } = this;
        if (lifetime?.signal.aborted === true) {
            throw lifetime.refuse();
        }

        // wait on the one shared wait, refused as the lifetime ends
        this.#waiting ??=
            lifetime === undefined
                ? HOSTLESS
                : abortable(HOSTLESS, lifetime.signal, lifetime.refuse);
        throw new NotReadyError(this.#waiting);
    }
}

/** The environment views and components run in, which every render provides. */
export const EnvironmentContext = createContext<BrowserEnvironment>();

/** The objects a mounted view shows by reference, none outside a mounted view. */
export const ObjectLookupContext = createContext<ObjectLookup | null>(null);

/** The actions a page's components handle while they are mounted, which every render provides. */
export const ActionRegistryContext = createContext<ActionRegistry>();

/** Read the environment the rendering runs in. */
export function useEnvironment(): BrowserEnvironment {
    return useContext(EnvironmentContext);
}

/** The telemetry of the package rendering, on the server and in the browser alike. */
export const TelemetryContext = createContext<TelemetryScope>();

/** Read the telemetry of the package rendering. */
export function useTelemetry(): TelemetryScope {
    return useContext(TelemetryContext);
}

/** Follow the mounted view, each read waiting at its loading boundary until a host mounts it. */
export function useMount(): Accessor<ViewMount> {
    return useContext(ViewMountContext);
}

/** Follow what the host gives the mounted view. */
export function useView(): Accessor<ViewContext> {
    const mount = useMount();

    return () => mount().context;
}
