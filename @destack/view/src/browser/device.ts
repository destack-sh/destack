import { principal } from "@destack/access";
import { BrowserClient } from "@destack/account/browser";
import { UserAgent } from "@destack/account/object";
import type { Environment, WorkerFailure, WorkerThread } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import type { ObjectType } from "@destack/object";
import type { ObjectStoreDescription } from "@destack/object/client";
import { ChannelReplica } from "@destack/object/client/browser";
import { DeviceElection } from "@destack/object/client/election";
import { OriginPath, type PackageId } from "@destack/package";
import { type Identifier, type JsonObject, schema } from "@destack/schema";
import type { Subject } from "@destack/sync";
import { CONTEXT_ELEMENT, LOG_PARAMETER, ViewContext } from "../declare/context.ts";
import { ViewError } from "../error/error.ts";
import type { ViewDescribeOptions } from "../page/context.ts";
import { DeviceRequest } from "./request.ts";

export { BrowserEnvironment } from "@destack/environment/browser";

/** A page's device: the person's device of an installation. */
export class PageDevice {
    /** The view's context the page was served with. */
    readonly context: ViewContext;
    /** The device's name: the installation, then the device's scope. */
    readonly name: string;
    /** The session token authorizing the device, absent when cookie-authorized. */
    readonly session: string | null;
    /** The browser's device storing the person's device-scoped objects, absent for an agent. */
    readonly subject: Promise<Subject | undefined>;

    /** The page's election to lead the device, absent before its first use. */
    #election: DeviceElection | undefined;
    /** Start the page's election. */
    readonly #elect: () => DeviceElection;
    /** The window's one channel to the device, joined on first use and shared by attached views. */
    #base: ChannelReplica | undefined;
    /** The last store descriptions of the window, by scope. */
    readonly #descriptions = new Map<string, Promise<ObjectStoreDescription>>();
    /** The reads of store descriptions under way, by scope. */
    readonly #describing = new Map<string, Promise<ObjectStoreDescription>>();
    /** Terminate the page's worker while another tab leads the device. */
    readonly #discard: () => void;

    /** Stand with a context, the device's name, session, election and browser subject. */
    private constructor(
        context: ViewContext,
        name: string,
        session: string | null,
        elect: () => DeviceElection,
        subject: Promise<Subject | undefined>,
        discard: () => void,
    ) {
        // set the device's fields
        this.context = context;
        this.name = name;
        this.session = session;
        this.#elect = elect;
        this.subject = subject;
        this.#discard = discard;
    }

    /** The page's election to lead the device, started at the first read. */
    get election(): DeviceElection {
        this.#election ??= this.#elect();

        return this.#election;
    }

    /** Whether an attached trusted view in this window shares this user's device. */
    sharesUser(context: ViewContext): boolean {
        return context.user.id === this.context.user.id;
    }

    /** The installation a mounted view acts as, absent for the page's own. */
    actor({ installation, space }: ViewContext): Subject | undefined {
        return installation.id === this.context.installation.id
            ? undefined
            : principal.installation.reference(space, installation.id);
    }

    /** Open a scope's replica over this window's single device channel, for a package's view. */
    open(
        scope: string,
        objects: Readonly<Record<string, ObjectType>>,
        subject: Subject | undefined,
        environment: Environment<"workers" | BrowserCapability>,
        actor: Subject | undefined,
        packageId: PackageId,
    ): { readonly replica: ChannelReplica; readonly isBase: boolean } {
        // reuse the window's channel once joined
        if (this.#base !== undefined) {
            return { replica: this.#base.$at(scope, objects, actor, packageId), isBase: false };
        }

        // join the device's channel once for this window
        const base = ChannelReplica.open({
            name: this.name,
            election: this.election,
            objects,
            scope,
            caller: this.context.user,
            actor,
            package: packageId,
            ...(subject === undefined ? {} : { device: subject }),
            environment,
        });
        this.#base = base;
        void base.$ready.then(
            () => this.#discard(),
            () => undefined,
        );

        return { replica: base, isBase: true };
    }

    /** Describe a scope's store to every view in this window, as last read or read again. */
    describe(
        scope: string,
        replica: ChannelReplica,
        options: ViewDescribeOptions = { isCurrent: false },
    ): Promise<ObjectStoreDescription> {
        // return the last description
        const last = this.#descriptions.get(scope);
        if (last !== undefined && !options.isCurrent) {
            return last;
        }

        // read once for the views that read at the same time, separating current checks from initial reads
        const key = options.isCurrent ? `${scope}\0current` : scope;
        const reading =
            this.#describing.get(key) ??
            this.#describe(scope, replica, last).finally(() => this.#describing.delete(key));
        this.#describing.set(key, reading);
        if (last === undefined && !options.isCurrent) {
            this.#descriptions.set(scope, reading);
        }

        return reading;
    }

    /** Read the description of a scope's store, the last one while the packages are the same. */
    async #describe(
        scope: string,
        replica: ChannelReplica,
        last: Promise<ObjectStoreDescription> | undefined,
    ): Promise<ObjectStoreDescription> {
        try {
            // return the last description with the types read so far
            const current = await replica.$describe(scope);
            const known = await last;
            if (known?.digest === current.digest) {
                return known;
            }
            this.#descriptions.set(scope, Promise.resolve(current));

            return current;
        } catch (error) {
            // read again at the next use after a first failure
            if (last === undefined) {
                this.#descriptions.delete(scope);
            }
            throw error;
        }
    }

    /** Register the browser as a client of the page's person, and link the page's session. */
    async registerClient(
        environment: Environment<BrowserCapability>,
    ): Promise<Identifier<"client">> {
        const { title, platform } = new UserAgent(navigator.userAgent);
        const client = PageDevice.#client(this.context, environment);

        return await client.bind({
            name: title,
            ...(platform === undefined ? {} : { platform }),
        });
    }

    /** Close the window's channel and end its election. */
    async close(): Promise<void> {
        // close the base channel before ending the election and terminating an unused worker
        if (this.#base !== undefined) {
            await this.#base.$close();
        }
        await this.#election?.close();
        this.#discard();
    }

    /** Read the browser's client, which the origin of a context registers. */
    static #client(
        context: ViewContext,
        environment: Environment<BrowserCapability>,
    ): BrowserClient {
        return new BrowserClient({
            path: `${context.base}${OriginPath.session}`,
            origin: new URL(environment.navigation.currentEntry.url).origin,
            environment,
        });
    }

    /** Read the scope a context's device opens at: the person's, or the space for a visitor. */
    static #scopeOf({ user, space }: ViewContext): string {
        return principal.anonymous.is(user) ? space : user.id;
    }

    /** Name the device of a context, one per installation and scope. */
    static nameOf(context: ViewContext): string {
        return `${context.installation.id}.${PageDevice.#scopeOf(context)}`;
    }

    /** Request the device of an installation, at the page's log level. */
    static #request(
        context: ViewContext,
        authorization: { readonly root: string; readonly session: string | null },
        subject: Promise<Subject | undefined>,
        environment: Environment<"workers" | BrowserCapability>,
    ): Promise<JsonObject> {
        // read the page's log level
        const address = new URL(environment.navigation.currentEntry.url);

        // ask once the browser's device is known
        return subject.then((device) => {
            const request: DeviceRequest = {
                name: PageDevice.nameOf(context),
                scope: PageDevice.#scopeOf(context),
                caller: context.user,
                ...(device === undefined ? {} : { device }),
                root: authorization.root,
                session: authorization.session,
                build: context.build,
                installation: context.installation.name,
                link: context.link,
                log: address.searchParams.get(LOG_PARAMETER),
                logLevel: context.logLevel ?? "info",
            };

            return schema.jsonObject().parse(request);
        });
    }

    /** Make the device of a context, asking its worker once the browser's device is known. */
    static of(
        worker: URL,
        context: ViewContext,
        authorization: { readonly root: string; readonly session: string | null },
        subject: Promise<Subject | undefined>,
        environment: Environment<"workers" | BrowserCapability>,
        thread?: WorkerThread,
        failure?: Promise<WorkerFailure>,
    ): PageDevice {
        // request the device of the installation
        const name = PageDevice.nameOf(context);
        const request = PageDevice.#request(context, authorization, subject, environment);

        // run the page's worker if this tab leads, else terminate it once another tab serves
        let unused = thread;
        const adopt = () => {
            const first = unused;
            unused = undefined;

            return first;
        };
        const discard = () => adopt()?.terminate();

        // lead the device
        const elect = () =>
            DeviceElection.start(
                name,
                context.link,
                DeviceElection.worker(worker, name, request, environment, adopt, failure),
                environment,
            );

        return new PageDevice(context, name, authorization.session, elect, subject, discard);
    }

    /** Start the device of the page's context, a visitor's at its first scope. */
    static read(
        worker: URL,
        environment: Environment<"workers" | BrowserCapability>,
        thread?: WorkerThread,
        failure?: Promise<WorkerFailure>,
    ): PageDevice {
        // read the view's context from the page
        const element = document.getElementById(CONTEXT_ELEMENT);
        if (element === null) {
            throw ViewError.of(
                "PAGE_CONTEXT_BROKEN",
                `the page has no '${CONTEXT_ELEMENT}' context`,
            );
        }
        const context = ViewContext.parse(JSON.parse(element.textContent));

        // read this browser's device from the session
        const origin = new URL(environment.navigation.currentEntry.url).origin;
        const subject = principal.user.is(context.user)
            ? PageDevice.#client(context, environment).device()
            : Promise.resolve(undefined);

        // authorize by the origin's cookie
        const authorization = { root: `${origin}${context.base}`, session: null };

        // use the worker of the page's entry
        const device = PageDevice.of(
            worker,
            context,
            authorization,
            subject,
            environment,
            thread,
            failure,
        );

        // lead the device before the view loads, except for a visitor
        if (!principal.anonymous.is(context.user)) {
            void device.election;
        }

        return device;
    }
}
