import { principal } from "@destack/access";
import { BrowserClient } from "@destack/account/browser";
import type { Environment } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import type { ObjectType } from "@destack/object";
import type { ObjectStoreDescription } from "@destack/object/client";
import { ChannelReplica } from "@destack/object/client/browser";
import { DeviceElection } from "@destack/object/client/election";
import { OriginPath } from "@destack/package";
import { type JsonObject, schema } from "@destack/schema";
import { ObjectTypeReference, type Subject } from "@destack/sync";
import { CONTEXT_ELEMENT, LOG_PARAMETER, ViewContext } from "../declare/context.ts";
import { ViewError } from "../error/error.ts";
import { DeviceRequest } from "./request.ts";

export { BrowserEnvironment } from "@destack/environment/browser";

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
    /** The object type keys already known to the device's worker. */
    readonly #declared = new Set<string>();
    /** The store descriptions cached for the window, by scope. */
    readonly #descriptions = new Map<string, Promise<ObjectStoreDescription>>();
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

    /** Whether an attached trusted view in this window shares this user's device. */
    sharesUser(context: ViewContext): boolean {
        return context.user.id === this.context.user.id;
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

        // record the initial types served by this device's worker
        for (const object of Object.values(objects)) {
            this.#declared.add(ObjectTypeReference.key(object.typeReference));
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

    /** Declare any object types this device's worker lacks yet, fetched from the given scope. */
    async declare(scope: string, objects: Readonly<Record<string, ObjectType>>): Promise<void> {
        // skip types already declared on this device's worker
        const base = this.#base;
        if (base === undefined) {
            return;
        }
        const lacking = Object.values(objects)
            .map((object) => object.typeReference)
            .filter((reference) => !this.#declared.has(ObjectTypeReference.key(reference)));
        if (lacking.length === 0) {
            return;
        }

        // ask the worker to declare the lacking types from this scope
        const declarer = base.$at(scope, {});
        try {
            await declarer.$declare(lacking);
            for (const reference of lacking) {
                this.#declared.add(ObjectTypeReference.key(reference));
            }
        } finally {
            await declarer.$close();
        }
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

    /** Close the window's channel and end its election. */
    async close(): Promise<void> {
        // close the base channel before ending the election and terminating any unused worker
        if (this.#base !== undefined) {
            await this.#base.$close();
        }
        await this.election.close();
        this.#discardPreloaded();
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
