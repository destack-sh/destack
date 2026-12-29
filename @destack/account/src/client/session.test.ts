import { AccessError } from "@destack/access";
import { TokenCache } from "@destack/access/token";
import { Deadline, REQUEST_TIMEOUT_MILLISECONDS } from "@destack/environment";
import { Base64Url } from "@destack/identity";
import { CallError } from "@destack/object";
import { Bookmark } from "@destack/object/client";
import { testSimulation } from "@destack/object/test";
import { Identifier } from "@destack/schema";
import { expect, test } from "@destack/test";
import accountPackage from "../package.ts";
import { Issuer } from "./issuer.ts";
import { Session } from "./session.ts";
import { UserIdentity } from "./user.ts";

/** How long a person takes to confirm: longer than a request may take. */
const CONFIRM_MILLISECONDS = REQUEST_TIMEOUT_MILLISECONDS + 10_000;

/** An unsigned account token that expires an hour into the simulation. */
const TOKEN = `${Base64Url.encode('{"alg":"none"}')}.${Base64Url.encode('{"exp":3600}')}.`;

test("send a call after a slow confirmation", async () => {
    // refuse the first request until the person confirms, noting the time each request has left
    await using simulation = testSimulation({ start: 0 });
    const environment = simulation.environment("device");
    const { clock, telemetry } = environment;
    const requests: { at: number; left: number | undefined }[] = [];
    const remaining = () => Deadline.get(telemetry.context.active())?.remaining();
    const send = async () => {
        requests.push({ at: clock.now(), left: remaining() });
        const refusal = AccessError.of(
            "ASSURANCE_UNAUTHENTICATED",
            "authentication required: sign in again",
            {
                data: {
                    permission: { packageId: accountPackage.id, type: "space", name: "restore" },
                    scope: "universe",
                    objectId: null,
                    assurance: 1,
                },
            },
        );

        return requests.length === 1
            ? Response.json(CallError.of(refusal)?.toJSON(), { status: 401 })
            : new Response("restored");
    };
    const bookmark = new Bookmark();
    const issuer = new Issuer("https://universe.test/oauth", send, environment, bookmark);
    const tokens = { cache: new TokenCache(), issue: async () => TOKEN };
    const credential = new UserIdentity(
        Identifier.create("user", environment),
        issuer,
        tokens,
        environment,
    );
    const session = new Session(credential, {
        universe: "https://universe.test",
        send,
        bookmark,
        environment,
    });

    // call below a deadline, as a client does
    const confirmed: (number | undefined)[] = [];
    const elevate = async () => {
        confirmed.push(remaining());
        await clock.sleep(CONFIRM_MILLISECONDS);

        return session;
    };
    const context = Deadline.set(
        telemetry.context.active(),
        Deadline.after(REQUEST_TIMEOUT_MILLISECONDS, clock),
    );
    const request = new Request("https://universe.test/store/call", { method: "POST" });
    const calling = telemetry.context.with(context, () =>
        session.send(request, accountPackage.id, "universe", { elevate }),
    );
    await simulation.run(CONFIRM_MILLISECONDS);
    const response = await calling;

    // expect the whole time of a request after the confirmation
    expect({ requests, confirmed, answer: await response.text() }).toEqual({
        requests: [
            { at: 0, left: REQUEST_TIMEOUT_MILLISECONDS },
            { at: CONFIRM_MILLISECONDS, left: REQUEST_TIMEOUT_MILLISECONDS },
        ],
        confirmed: [undefined],
        answer: "restored",
    });
});
