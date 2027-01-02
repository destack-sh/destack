import { device, layout, ObjectType, property, relationship } from "@destack/object";
import type { Caller } from "@destack/access";
import { TokenCache } from "@destack/access/token";
import { LEVELS, type Clock, type Network } from "@destack/environment";
import { Failure } from "@destack/error";
import { OriginPath, SessionToken } from "@destack/package";
import { Digest, present, schema } from "@destack/schema";
import { Subject } from "@destack/sync";
import { account, space, user } from "@destack/account/object";
import { deviceSetting, setting } from "@destack/setting/object";

/** Every part a scope plays for a page, whose object types the person's device stores together. */
const DEVICE_ROLES = ["user", "device", "account", "space", "universe"] as const;

/** The parts a scope plays for a page, each opening its own object types. */
export const DeviceRole = Object.assign(schema.enum(DEVICE_ROLES), {
    /** List the parts a page's scopes may play: the person's and the device's only on a device. */
    played(subject: Subject | undefined): DeviceRole[] {
        return DEVICE_ROLES.filter(
            (role) => (role !== "user" && role !== "device") || subject !== undefined,
        );
    },

    /** List the object types some parts open among some types, keyed by type. */
    objects(
        objects: readonly ObjectType[],
        roles: readonly (typeof DEVICE_ROLES)[number][],
    ): Readonly<Record<string, ObjectType>> {
        return Object.fromEntries(
            roles.flatMap((role) => Object.entries(ObjectType.keyed(this.types(role, objects)))),
        );
    },

    /** List the object types one part opens among some types. */
    types(role: (typeof DEVICE_ROLES)[number], objects: readonly ObjectType[]): ObjectType[] {
        switch (role) {
            // the person's profile and settings
            case "user":
                return [setting, user];
            // the device's own settings, and the types living on the device alone
            case "device":
                return [
                    deviceSetting,
                    ...objects.filter(
                        (object) =>
                            object.storage === "local" &&
                            object.scopes.some((each) => each.same(device)),
                    ),
                ];
            // the types living in an account, with its relationships
            case "account":
                return [...objects.filter((object) => object.livesInType(account)), relationship];
            // the types living in a space, with its relationships, settings, layouts and properties
            case "space":
                return [
                    ...objects.filter((object) => object.livesInType(space)),
                    relationship,
                    setting,
                    layout,
                    property,
                ];
            // every shared type, with relationships and settings
            case "universe":
                return [
                    ...objects.filter((object) => object.storage !== "local"),
                    relationship,
                    setting,
                ];
        }
    },
});
/** The part a scope plays for a page. */
export type DeviceRole = schema.Infer<typeof DeviceRole>;

/** What a page's tab asks its device worker for: the person's objects of the package's views. */
export const DeviceRequest = Object.assign(
    schema.object({
        /** The device's name, one per installation and scope, shared by its tabs. */
        name: schema.string().min(1),
        /** The device's own scope: the person's, or the page's space for a visitor. */
        scope: schema.string().min(1),
        /** The person signed in, or the visitor. */
        caller: Subject,
        /** The browser's device storing device-scoped local objects. */
        device: Subject.exactOptional(),
        /** The page's origin with its base, which serves the package and the homes. */
        root: schema.string().min(1),
        /** The root's bearer session, null for a cookie. */
        session: schema.string().min(1).nullable(),
        /** The image of the build a released page runs from, null for source. */
        build: Digest.nullable(),
        /** The name of the page's installation. */
        installation: schema.string().min(1),
        /** The build's image as its machine links it to the platform. */
        link: Digest,
        /** The lowest level the page's address asks its console to log, null for none. */
        log: schema.string().min(1).nullable(),
        /** The lowest level of the log records the worker emits without one. */
        logLevel: schema.enum(LEVELS),
    }),
    {
        /** Add the root's session to a request, none for a cookie. */
        authorize(request: Request, session: string | null): Request {
            // leave the cookie to the browser
            if (session === null) {
                return request;
            }

            // send the session as bearer
            const headers = new Headers(request.headers);
            headers.set("authorization", `Bearer ${session}`);

            return new Request(request, { headers });
        },

        /** Exchange the root's session for a mounted installation's (RFC 8693). */
        async exchange(
            { root, session }: { readonly root: string; readonly session: string | null },
            installation: string,
            environment: { readonly network: Pick<Network, "fetch"> },
        ): Promise<string> {
            // request the installation's session as the page
            const form = new URLSearchParams({
                grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
                audience: installation,
            });
            const request = new Request(`${root}${OriginPath.token}`, {
                method: "POST",
                body: form,
            });
            const authorized = DeviceRequest.authorize(request, session);
            const response = await environment.network.fetch(authorized);

            // fail with the origin's refusal
            if (!response.ok) {
                throw Failure.error(await Failure.read(response));
            }

            return SessionToken.parse(await response.json()).access_token;
        },

        /** Sign calls as the mounted installation that acts, in its session. */
        signing(
            root: { readonly root: string; readonly session: string | null },
            environment: {
                readonly network: Pick<Network, "fetch">;
                readonly clock: Pick<Clock, "now">;
            },
        ): (signer: Pick<Caller, "actors">) => (call: Request) => Promise<Request> {
            const sessions = new TokenCache();

            return (signer) => {
                const actor = present(signer.actors.at(-1), "the installation acting");

                return async (call) => {
                    // reuse the installation's session until shortly before it ends
                    const session = await sessions.token(
                        Subject.key(actor),
                        environment.clock.now(),
                        () => DeviceRequest.exchange(root, actor.id, environment),
                    );

                    return DeviceRequest.authorize(call, session);
                };
            };
        },
    },
);
/** What a page's tab asks its device worker for. */
export type DeviceRequest = schema.Infer<typeof DeviceRequest>;
