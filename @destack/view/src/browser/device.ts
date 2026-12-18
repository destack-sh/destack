import { principal } from "@destack/access";
import { BrowserClient } from "@destack/account/browser";
import type { Environment } from "@destack/environment";
import type { BrowserCapability } from "@destack/environment/browser";
import { DeviceElection } from "@destack/object/client/election";
import { OriginPath } from "@destack/package";
import { schema } from "@destack/schema";
import type { Subject } from "@destack/sync";
import { CONTEXT_ELEMENT, ViewContext } from "../declare/context.ts";
import { ViewError } from "../error/error.ts";
import { LOG_PARAMETER } from "../declare/context.ts";
import { DeviceRequest } from "./request.ts";

export { BrowserEnvironment } from "@destack/environment/browser";

/** A page's device: the person's device of an installation. */
export class PageDevice {
    /** The view's context the page was served with. */
    readonly context: ViewContext;
    /** The device's name: the installation, then the person. */
    readonly name: string;
    /** The page's election to lead the device, running its worker while it leads. */
    readonly election: DeviceElection;
    /** The browser's device storing the person's device-scoped objects, absent for an agent. */
    readonly subject: Promise<Subject | undefined>;

    /** Stand with a context, the device's name, its election and the browser's device subject. */
    private constructor(
        context: ViewContext,
        name: string,
        election: DeviceElection,
        subject: Promise<Subject | undefined>,
    ) {
        // set the device's fields
        this.context = context;
        this.name = name;
        this.election = election;
        this.subject = subject;
    }

    /** Start the device of a context, asking its worker once the browser's device is known. */
    static start(
        worker: URL,
        context: ViewContext,
        authorization: { readonly root: string; readonly session: string | null },
        subject: Promise<Subject | undefined>,
        environment: Environment<"workers" | BrowserCapability>,
    ): PageDevice {
        // ask for the person's device of the installation, at the page's log level
        const name = `${context.installation}.${context.user.id}`;
        const address = new URL(environment.navigation.currentEntry.url);
        const request = subject.then((device) =>
            schema.jsonObject().parse(
                DeviceRequest.parse({
                    name,
                    caller: context.user,
                    ...(device === undefined ? {} : { device }),
                    root: authorization.root,
                    session: authorization.session,
                    build: context.build,
                    log: address.searchParams.get(LOG_PARAMETER),
                }),
            ),
        );

        // lead the device
        const election = DeviceElection.start(
            name,
            context.build,
            DeviceElection.worker(worker, name, request, environment),
            environment,
        );

        return new PageDevice(context, name, election, subject);
    }

    /** Start the device of the page's context. */
    static read(worker: URL, environment: Environment<"workers" | BrowserCapability>): PageDevice {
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

        return PageDevice.start(worker, context, authorization, subject, environment);
    }
}
