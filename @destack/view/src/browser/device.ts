import { principal } from "@destack/access";
import { BrowserClient } from "@destack/account/browser";
import type { Environment } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import { ObjectDescription, type ObjectType } from "@destack/object";
import type { ObjectStoreDescription } from "@destack/object/client";
import { ChannelReplica } from "@destack/object/client/browser";
import { type BrowserTabWorker, DeviceElection } from "@destack/object/client/election";
import { OriginPath } from "@destack/package";
import { type JsonObject, schema } from "@destack/schema";
import { ObjectTypeReference, RequestId, type Subject } from "@destack/sync";
import { CONTEXT_ELEMENT, LOG_PARAMETER, ViewContext } from "../declare/context.ts";
import { ViewError } from "../error/error.ts";
import { DeviceRequest } from "./request.ts";

export { BrowserEnvironment } from "@destack/environment/browser";

/** A host worker's reply to a mounted app's request to host its device. */
const HostAnswer = schema.discriminatedUnion("kind", [
    schema.object({ kind: schema.literal("host-ready") }),
    schema.object({ kind: schema.literal("host-serving"), id: schema.string() }),
    schema.object({
        kind: schema.literal("host-failed"),
        id: schema.string(),
        message: schema.string(),
    }),
]);

/** A page's device: the person's device of an installation. */
export class PageDevice {
    /** The view's context the page was served with. */
    readonly context: ViewContext;
    /** The device's name: the installation, then the person. */
    readonly name: string;
    /** The session token authorizing the device, absent when cookie-authorized. */
    readonly session: string | null;
    /** The page's election to lead the device, running its worker while it leads. */
    readonly election: DeviceElection;
    /** The browser's device storing the person's device-scoped objects, absent for an agent. */
    readonly subject: Promise<Subject | undefined>;

    /** The window's one channel to the device, joined on first use and shared by attached views. */
    #base: ChannelReplica | undefined;
    /** The store descriptions cached for the window, by scope. */
    readonly #descriptions = new Map<string, Promise<ObjectStoreDescription>>();
    /** The hosted child installation devices shared by mounted views in this window, by name. */
    readonly #hosted = new Map<string, { readonly device: PageDevice; count: number }>();
    /** Terminate a pre-started worker if another tab already led the device election. */
    readonly #discardPreloaded: () => void;

    /** Stand with a context, the device's name, session, election and browser subject. */
    private constructor(
        context: ViewContext,
        name: string,
        session: string | null,
        election: DeviceElection,
        subject: Promise<Subject | undefined>,
        discardPreloaded: () => void = () => undefined,
    ) {
        // set the device's fields
        this.context = context;
        this.name = name;
        this.session = session;
        this.election = election;
        this.subject = subject;
        this.#discardPreloaded = discardPreloaded;
    }

    /** Whether an attached view in this window shares this device and its grant. */
    sharesGrant(context: ViewContext, session: string | null): boolean {
        return (
            `${context.installation.id}.${context.user.id}` === this.name &&
            (this.session === null || session === this.session)
        );
    }

    /** Open a scope's replica over this window's single device channel. */
    open(
        scope: string,
        objects: Readonly<Record<string, ObjectType>>,
        subject: Subject | undefined,
        environment: Environment<"workers" | BrowserCapability>,
    ): { readonly replica: ChannelReplica; readonly isBase: boolean } {
        // reuse the window's channel once joined
        if (this.#base !== undefined) {
            return { replica: this.#base.$at(scope, objects), isBase: false };
        }

        // join the device's channel once for this window
        const base = ChannelReplica.open({
            name: this.name,
            election: this.election,
            objects,
            scope,
            caller: this.context.user,
            ...(subject === undefined ? {} : { device: subject }),
            environment,
        });
        this.#base = base;
        void base.$ready.then(
            () => this.#discardPreloaded(),
            () => undefined,
        );

        return { replica: base, isBase: true };
    }

    /** Reuse or host a child installation's device inside this window's running user worker. */
    acquireHosted(
        context: ViewContext,
        authorization: { readonly root: string; readonly session: string | null },
        types: readonly ObjectTypeReference[],
        descriptions: readonly ObjectDescription[],
        environment: Environment<"workers" | BrowserCapability>,
    ): { readonly device: PageDevice; readonly release: () => Promise<void> } {
        // share one hosted device per installation across every mounted view in this window
        const name = `${context.installation.id}.${context.user.id}`;
        let entry = this.#hosted.get(name);
        if (entry === undefined) {
            const device = PageDevice.host(
                context,
                authorization,
                this.subject,
                types,
                descriptions,
                environment,
            );
            entry = { device, count: 0 };
            this.#hosted.set(name, entry);
        }
        entry.count += 1;
        const current = entry;

        return {
            device: current.device,
            release: async () => {
                current.count -= 1;
                if (current.count === 0 && this.#hosted.get(name) === current) {
                    this.#hosted.delete(name);
                    await current.device.close();
                }
            },
        };
    }

    /** Describe a scope's store once for every view in this window. */
    describe(scope: string, replica: ChannelReplica): Promise<ObjectStoreDescription> {
        // return the cached description when already requested, evicting on failure
        let description = this.#descriptions.get(scope);
        if (description === undefined) {
            description = replica.$describe(scope).catch((error: unknown) => {
                if (this.#descriptions.get(scope) === description) {
                    this.#descriptions.delete(scope);
                }
                throw error;
            });
            this.#descriptions.set(scope, description);
        }

        return description;
    }

    /** Close the window's channel, hosted child devices, and end its election. */
    async close(): Promise<void> {
        // stop any hosted child devices before ending the worker's election
        const children = [...this.#hosted.values()];
        this.#hosted.clear();
        await Promise.all(children.map((each) => each.device.close()));

        // close the base channel before ending the election and terminating any unused worker
        if (this.#base !== undefined) {
            await this.#base.$close();
        }
        await this.election.close();
        this.#discardPreloaded();
    }

    /** Host a mounted app's device inside the window's already-running user worker. */
    static host(
        context: ViewContext,
        authorization: { readonly root: string; readonly session: string | null },
        subject: Promise<Subject | undefined>,
        types: readonly ObjectTypeReference[],
        descriptions: readonly ObjectDescription[],
        environment: Environment<"workers" | BrowserCapability>,
    ): PageDevice {
        // ask for the installation's device with its own grant session
        const name = `${context.installation.id}.${context.user.id}`;
        const request = PageDevice.#request(context, authorization, subject, environment);

        // ask the user's already-running worker to host this installation's device
        const worker: BrowserTabWorker = async () => {
            // open the user's worker host control channel
            const asked = await request;
            const id = RequestId.create(environment);
            const port = environment.broadcast.open(`destack:${context.user.id}:host`);
            const command = {
                kind: "host",
                id,
                request: asked,
                types: [...types],
                descriptions: [...descriptions],
            };

            // wait for the worker to confirm serving, resending once if the worker announces readiness after us
            const answer = await new Promise<
                | { readonly kind: "host-serving" }
                | { readonly kind: "host-failed"; readonly message: string }
            >((resolve) => {
                let isSentOnReady = false;
                const subscription = port.on((message) => {
                    const parsed = HostAnswer.safeParse(message);
                    if (!parsed.success) {
                        return;
                    }
                    if (parsed.data.kind === "host-ready" && !isSentOnReady) {
                        isSentOnReady = true;
                        port.send(command);
                    } else if (
                        (parsed.data.kind === "host-serving" ||
                            parsed.data.kind === "host-failed") &&
                        parsed.data.id === id
                    ) {
                        subscription[Symbol.dispose]();
                        resolve(parsed.data);
                    }
                });
                port.send(command);
            });
            if (answer.kind === "host-failed") {
                port.close();
                throw ViewError.of(
                    "PAGE_CONTEXT_BROKEN",
                    `cannot host device '${name}': ${answer.message}`,
                );
            }

            return async () => {
                port.send({ kind: "stop", name });
                port.close();
            };
        };

        // lead the installation's device election using the hosted worker
        const election = DeviceElection.start(name, context.build, worker, environment);

        return new PageDevice(context, name, authorization.session, election, subject);
    }

    /** Ask for the person's device of an installation, at the page's log level. */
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
                name: `${context.installation.id}.${context.user.id}`,
                caller: context.user,
                ...(device === undefined ? {} : { device }),
                root: authorization.root,
                session: authorization.session,
                build: context.build,
                log: address.searchParams.get(LOG_PARAMETER),
            };

            return schema.jsonObject().parse(request);
        });
    }

    /** Start the device of a context, asking its worker once the browser's device is known. */
    static start(
        worker: URL,
        context: ViewContext,
        authorization: { readonly root: string; readonly session: string | null },
        subject: Promise<Subject | undefined>,
        environment: Environment<"workers" | BrowserCapability>,
        preloaded?: ReturnType<Environment<"workers">["workers"]["start"]>,
    ): PageDevice {
        // ask for the person's device of the installation
        const name = `${context.installation.id}.${context.user.id}`;
        const request = PageDevice.#request(context, authorization, subject, environment);

        // adopt a pre-started worker if this tab leads, else terminate it once another tab serves
        let unused = preloaded;
        const takePreloaded = () => {
            const adopted = unused;
            unused = undefined;

            return adopted;
        };
        const discardPreloaded = () => {
            unused?.terminate();
            unused = undefined;
        };

        // lead the device
        const election = DeviceElection.start(
            name,
            context.build,
            DeviceElection.worker(worker, name, request, environment, takePreloaded),
            environment,
        );

        return new PageDevice(
            context,
            name,
            authorization.session,
            election,
            subject,
            discardPreloaded,
        );
    }

    /** Start the device of the page's context. */
    static read(
        worker: URL,
        environment: Environment<"workers" | BrowserCapability>,
        preloaded?: ReturnType<Environment<"workers">["workers"]["start"]>,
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
            ? new BrowserClient({
                  path: `${context.base}${OriginPath.session}`,
                  origin,
                  environment,
              }).device()
            : Promise.resolve(undefined);

        // authorize by the origin's cookie
        const authorization = { root: `${origin}${context.base}`, session: null };

        return PageDevice.start(worker, context, authorization, subject, environment, preloaded);
    }
}
