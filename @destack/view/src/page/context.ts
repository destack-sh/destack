import { type Accessor, createContext, createMemo, createRoot, useContext } from "solid-js";
import { abortable } from "@destack/environment";
import type { BrowserEnvironment } from "@destack/environment/browser";
import type { TelemetryScope } from "@destack/telemetry";
import type {
    ClientOptions,
    Endpoint,
    ObjectReplica,
    ObjectConnection,
    ObjectStoreDescription,
} from "@destack/object/client";
import type { LocaleTag } from "@destack/locale";
import type { TimeZone } from "@destack/schema";
import type { ComponentDefaults } from "@destack/theme";
import { ViewCategory } from "@destack/package";
import { CATEGORY_PARAMETER, HOST_PARAMETER, type ViewContext } from "../declare/context.ts";
import type { View } from "../declare/view.ts";
import type { ObjectLookup } from "../scope/lookup.ts";
import type { ActionRegistry } from "./action.ts";
import type { Action } from "@destack/object";
import type { PageDeclarations } from "./view.ts";
import { ViewError } from "../error/error.ts";

/** The event a page's consents fire each time its person gives one. */
export const CONSENT_EVENT = "consent";

/** A mounted view. */
export interface ViewMount {
    /** What the host gives the view. */
    readonly context: ViewContext;
    /** The clients of the scopes the view opens, by scope: the server's, then the device's. */
    readonly clients: Accessor<ReadonlyMap<string, ObjectReplica>>;
    /** Open another space with the objects the view opens in spaces, until the signal aborts. */
    readonly open: (scope: string, signal: AbortSignal) => Promise<ObjectReplica>;
    /** Describe what the machine serves. */
    readonly describe: () => Promise<ObjectStoreDescription>;
    /** How the view calls the packages it declares, by package identifier. */
    readonly packages: ReadonlyMap<string, ClientOptions>;
    /** Address a path below the page's origin with the page's credential. */
    readonly origin: (path: string) => Endpoint;
    /** The consents the page's person gives, each a `consent` event. */
    readonly consents: EventTarget;
    /** Connect to a scope at the store below a path of the page's origin, as the page. */
    readonly connect: (path: string, scope: string) => ObjectConnection;
    /** The mount's lifetime, ending as the view unmounts or its render passes its deadline. */
    readonly signal: AbortSignal;
    /** The page hosting the view, null for none. */
    readonly host: ViewHost | null;
    /** Mount another installation's view, null off a browser page. */
    readonly attach: ViewAttach | null;
}

/** The verbs of mounted views. */
export const ViewMount = {
    /** Mount a view with no browser behind it, which reaches only the given scopes. */
    detached(options: {
        /** What the host gives the view. */
        readonly context: ViewContext;
        /** The clients of the scopes the view opens, by scope. */
        readonly clients: Accessor<ReadonlyMap<string, ObjectReplica>>;
        /** The mount's lifetime. */
        readonly signal: AbortSignal;
        /** Open another space, refused by default. */
        readonly open?: ViewMount["open"];
        /** How the view calls the packages it declares, none by default. */
        readonly packages?: ViewMount["packages"];
        /** The page hosting the view, none by default. */
        readonly host?: ViewHost | null;
    }): ViewMount {
        // refuse what only a browser reaches: its store, origin, connections and other spaces
        return {
            context: options.context,
            clients: options.clients,
            signal: options.signal,
            open: options.open ?? requireBrowser("open"),
            packages: options.packages ?? new Map(),
            host: options.host ?? null,
            describe: requireBrowser("describe"),
            origin: requireBrowser("origin"),
            connect: requireBrowser("connect"),
            consents: new EventTarget(),
            attach: null,
        };
    },
};

/** The page hosting a view. */
export type ViewHost =
    | {
          readonly kind: "frame";
          /** The shell's origin. */
          readonly origin: string;
          /** The category the shell opens the view in. */
          readonly category: ViewCategory;
      }
    | {
          readonly kind: "mount";
          /** The shell's origin. */
          readonly origin: string;
          /** The app's end of the channel to the shell. */
          readonly port: MessagePort;
          /** The element the app renders into. */
          readonly element: HTMLElement;
          /** The category the shell opens the view in. */
          readonly category: ViewCategory;
      };

/** The page hosting a view. */
export const ViewHost = {
    /** Read the page's host from its address, as its server renders it, null for none. */
    read(address: URL): ViewHost | null {
        // take the host from the address, the same on the server and in the browser
        const given = address.searchParams.get(HOST_PARAMETER);
        if (given === null) {
            return null;
        }

        // refuse a host that is not an address
        const host = URL.parse(given);
        if (host === null) {
            throw new TypeError(`host '${given}' is invalid: must be an address`);
        }

        // open it as the main view unless the shell gives another category
        const category = ViewCategory.parse(address.searchParams.get(CATEGORY_PARAMETER) ?? "main");

        return { kind: "frame", origin: host.origin, category };
    },

    /** Read the parameters a host gives a page's address, which the page keeps as it moves. */
    parameters(address: URL): [string, string][] {
        return [HOST_PARAMETER, CATEGORY_PARAMETER].flatMap((name) => {
            const value = address.searchParams.get(name);

            return value === null ? [] : [[name, value]];
        });
    },
};

/** Mount a client view's page module in an element until the signal aborts. */
export type ViewAttach = (
    url: string,
    page: {
        /** The view's context. */
        readonly context: ViewContext;
        /** The view's origin with its base. */
        readonly root: string;
        /** The view origin's bearer session. */
        readonly session: string;
        /** The page's end of the view's channel, and its element. */
        readonly host: Extract<ViewHost, { readonly kind: "mount" }>;
        /** The page's actions. */
        readonly actions: ActionRegistry;
        /** The language the page shows. */
        readonly locale: Accessor<LocaleTag>;
        /** The time zone the page writes instants in. */
        readonly timeZone: Accessor<TimeZone>;
        /** The page's component defaults. */
        readonly components: Accessor<readonly ComponentDefaults[]>;
    },
    signal: AbortSignal,
) => Promise<void>;

/** A client view's page. */
export class ViewModule {
    /** The view. */
    readonly view: View;
    /** The package's actions, theme and icons. */
    readonly declared: PageDeclarations;
    /** The package's device worker. */
    readonly worker: URL;

    /** Create a view's page. */
    constructor(view: View, declared: PageDeclarations, worker: URL) {
        this.view = view;
        this.declared = declared;
        this.worker = worker;
    }

    /** List the actions the page offers: the package's, then the view's. */
    actions(): Action[] {
        return [
            ...this.declared.actions.flatMap((declaration) => this.view.action(declaration) ?? []),
            ...this.view.offered(),
        ];
    }
}

/** What a hostless render's reads wait on: a host that never comes. */
const HOSTLESS = new Promise<never>(() => {});

/** A render's wait for a host: forever, reported once the render's lifetime ends. */
export class HostWait {
    /** The render's lifetime and what its end reports, absent to wait without a report. */
    readonly lifetime:
        | { readonly signal: AbortSignal; readonly expired: () => unknown }
        | undefined;
    /** The wait the reads share, made on the first, since Solid retries a read until it settles. */
    #waiting: Accessor<never> | undefined;

    /** Wait for a host, reported at the end of a render's lifetime when given. */
    constructor(lifetime?: { readonly signal: AbortSignal; readonly expired: () => unknown }) {
        this.lifetime = lifetime;
    }

    /** Hold a read without a host pending, which ends the page with its fallbacks. */
    fail(): never {
        // name the wait once the render's deadline passes
        const { lifetime } = this;
        if (this.#waiting === undefined && lifetime !== undefined) {
            abortable(HOSTLESS, lifetime.signal).catch(() => {
                if (ViewError.is(lifetime.signal.reason, "RENDER_UNAVAILABLE")) {
                    globalThis.reportError(lifetime.expired());
                }
            });
        }

        // wait on one shared wait, a source of its own that Solid retries the reads on
        this.#waiting ??= createRoot(() => createMemo(async () => await HOSTLESS));

        return this.#waiting();
    }
}

/** The wait of reads without a host, pending for good, which every hostless render shares. */
const HOSTLESS_WAIT = new HostWait();

/** The mounted view, whose reads wait until a host mounts it, as prerenders run before any. */
export const ViewMountContext = createContext<Accessor<ViewMount>>(() => HOSTLESS_WAIT.fail());

/** What the mount's machine serves, described once per mount, which every reader shares. */
export const DescriptionContext = createContext<Accessor<ObjectStoreDescription>>(() =>
    HOSTLESS_WAIT.fail(),
);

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

/** Refuse a call of a detached mount's part that only a browser has. */
function requireBrowser(part: string): () => never {
    return () => {
        throw ViewError.of(
            "BROWSER_REQUIRED",
            `browser is required: the view calls its mount's '${part}'`,
        );
    };
}
