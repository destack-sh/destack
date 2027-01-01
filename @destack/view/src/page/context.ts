import { type Accessor, createContext, useContext } from "solid-js";
import type { BrowserEnvironment } from "@destack/environment/browser";
import type { Failure } from "@destack/error";
import type { TelemetryScope } from "@destack/telemetry";
import type {
    ClientOptions,
    ElevatedMutation,
    Endpoint,
    ObjectReplica,
    ObjectConnection,
    ObjectStoreDescription,
} from "@destack/object/client";
import type { LocaleTag } from "@destack/locale";
import { type PackageId, ViewCategory } from "@destack/package";
import { ObjectType, RelationGraph } from "@destack/object";
import {
    CATEGORY_PARAMETER,
    HOST_PARAMETER,
    PANEL_PARAMETER,
    type ViewContext,
} from "../declare/context.ts";
import type { View, ViewCover, ViewErroredProperties } from "../declare/view.ts";
import type { Component } from "../solid/component.ts";
import type { ObjectLookup } from "../scope/lookup.ts";
import type { RefusedChange } from "../scope/sync.ts";
import type { PageAuthorization } from "../browser/authorization.ts";
import type { ActionRegistry } from "./action.ts";
import type { Action } from "@destack/object";
import type { SwatchName } from "@destack/style";
import { present, type Version } from "@destack/schema";
import type { PageDeclarations, PagePackage } from "./view.ts";
import { ViewError } from "../error/error.ts";

/** How a view reads what the machine serves. */
export interface ViewDescribeOptions {
    /** Whether the machine is read again, where an earlier description suffices by default. */
    readonly isCurrent: boolean;
}

/** A mounted view. */
export interface ViewMount {
    /** What the host gives the view. */
    readonly context: ViewContext;
    /** The clients of the scopes the view opens, by scope: the server's, then the device's. */
    readonly clients: Accessor<ReadonlyMap<string, ObjectReplica>>;
    /** The relations between the types the view opens. */
    readonly relations: RelationGraph;
    /** The covers the view draws for its objects. */
    readonly covers: readonly ViewCover[];
    /** Open another space with the objects the view opens in spaces, until the signal aborts. */
    readonly open: (scope: string, signal: AbortSignal) => Promise<ObjectReplica>;
    /** Describe what the machine serves in a scope, the view's space by default. */
    readonly describe: (
        scope?: string,
        options?: ViewDescribeOptions,
    ) => Promise<ObjectStoreDescription>;
    /** How the view calls the packages it declares, by package identifier. */
    readonly packages: ReadonlyMap<string, ClientOptions>;
    /** Address a path below the page's origin with the page's credential. */
    readonly origin: (path: string) => Endpoint;
    /** Leave the page for its person to lift a refusal, then send its call, false if it stays. */
    readonly consent: (refusal: Failure, sending?: ElevatedMutation | RefusedChange) => boolean;
    /** The page's requests to its person, null off a browser page. */
    readonly authorization: PageAuthorization | null;
    /** Connect to a scope at the store below a path of the page's origin, as the page. */
    readonly connect: (path: string, scope: string) => ObjectConnection;
    /** The mount's lifetime, ending as the view unmounts or its render passes its deadline. */
    readonly signal: AbortSignal;
    /** The page hosting the view, null for none. */
    readonly host: ViewHost | null;
    /** Mount another installation's view, null off a browser page. */
    readonly attach: ViewAttach | null;
    /** Register the locales an installed package's catalogs serve at this page's origin. */
    readonly catalogs?: (packageId: PackageId, locales: readonly LocaleTag[]) => void;
}

/** The verbs of mounted views. */
export const ViewMount = {
    /** Mount a view with no browser behind it, which reaches only the given scopes. */
    of(options: {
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
        // relate each type of the clients once
        const types = ObjectType.distinct(
            [...options.clients().values()].flatMap((client) => client.$objects.value),
        );

        // refuse what only a browser reaches: its store, origin, connections and other spaces
        return {
            context: options.context,
            clients: options.clients,
            relations: new RelationGraph(types),
            covers: [],
            signal: options.signal,
            open: options.open ?? requireBrowser("open"),
            packages: options.packages ?? new Map(),
            host: options.host ?? null,
            describe: requireBrowser("describe"),
            origin: requireBrowser("origin"),
            connect: requireBrowser("connect"),
            consent: requireBrowser("consent"),
            authorization: null,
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
          /** The panel of the view the shell opens, null for its routes. */
          readonly panel: string | null;
      }
    | {
          readonly kind: "mount";
          /** The shell's origin. */
          readonly origin: string;
          /** The app's end of the channel to the shell. */
          readonly port: MessagePort;
          /** The element the app renders into. */
          readonly element: HTMLElement;
          /** The address of the view's page at its origin, the app's first entry. */
          readonly url: string;
          /** The category the shell opens the view in. */
          readonly category: ViewCategory;
          /** The panel of the view the shell opens, null for its routes. */
          readonly panel: string | null;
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

        // open it as the main view unless the shell gives another category, and its routes unless it gives a panel
        const category = ViewCategory.parse(address.searchParams.get(CATEGORY_PARAMETER) ?? "main");
        const panel = address.searchParams.get(PANEL_PARAMETER);

        return { kind: "frame", origin: host.origin, category, panel };
    },

    /** Read the parameters a host gives a page's address, which the page keeps as it moves. */
    parameters(address: URL): [string, string][] {
        return [HOST_PARAMETER, CATEGORY_PARAMETER, PANEL_PARAMETER].flatMap((name) => {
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
        /** Read the bearer session of the view origin. */
        readonly session: () => Promise<string>;
        /** The page's end of the view's channel, and its element. */
        readonly host: Extract<ViewHost, { readonly kind: "mount" }>;
        /** The page's actions. */
        readonly actions: ActionRegistry;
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

/** Refuse a mount read on a page without a mount, such as a static page. */
export function unmounted(): never {
    throw ViewError.of("VIEW_INVALID", "view is invalid: reads a mount on a page without one");
}

/** The part the kit draws while a view waits, none outside the kit. */
export const ViewLoadingContext = createContext<Component | null>(null);

/** The part the kit draws when a view fails, none outside the kit. */
export const ViewErroredContext = createContext<Component<ViewErroredProperties> | null>(null);

/** The mounted view. */
export const ViewMountContext = createContext<Accessor<ViewMount>>(unmounted);

/** The color of the page's package, null for a library. */
export const PackageColorContext = createContext<SwatchName | null>(null);

/** A release the origin serves in place of one on the page. */
export interface ReloadRelease {
    /** The app, null for Destack itself. */
    readonly package: PagePackage | null;
    /** The version, null where the origin does not send it. */
    readonly version: Version | null;
}

/** The releases the origin serves in place of those on the page. */
export const ReloadReleasesContext = createContext<Accessor<readonly ReloadRelease[]>>(() => []);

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

/** Follow the releases the origin serves in place of those on the page. */
export function useReloadReleases(): Accessor<readonly ReloadRelease[]> {
    return useContext(ReloadReleasesContext);
}

/** Follow whether the origin serves a newer build than the page. */
export function useOutdated(): Accessor<boolean> {
    const releases = useReloadReleases();

    return () => releases().length > 0;
}

/** Read the color of the page's package, null for a library. */
export function usePackageColor(): SwatchName | null {
    return useContext(PackageColorContext);
}

/** Follow the mounted view. */
export function useMount(): Accessor<ViewMount> {
    return useContext(ViewMountContext);
}

/** Follow the relations of a type, as the replica that reads its objects has them. */
export function useObjectRelations(object: Accessor<ObjectType>): Accessor<RelationGraph> {
    const mount = useMount();

    return () => {
        const { table, name } = object();
        const replica = [...mount().clients().values()].find(({ $objects: objects }) =>
            objects.value.some((each) => each.table === table),
        );

        return present(replica, `the replica of the type '${name}'`).$relations;
    };
}

/** Follow what the host gives the mounted view. */
export function useView(): Accessor<ViewContext> {
    const mount = useMount();

    return () => mount().context;
}

/** Refuse a browser-only call on a mount without a browser. */
export function requireBrowser(part: string): () => never {
    return () => {
        throw ViewError.of(
            "BROWSER_REQUIRED",
            `browser is required: the view calls its mount's '${part}'`,
        );
    };
}
