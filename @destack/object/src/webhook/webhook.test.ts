import { expect, refusal, test } from "@destack/test";
import { Failure } from "@destack/error";
import { schema } from "@destack/schema";
import { ResourceHandle, type Secret } from "@destack/resource";
import { describeWebhook } from "../inspect/index.ts";
import { testSimulation } from "../test/index.ts";
import { StandardSignature, TokenSignature, WebhookSignature } from "./signature.ts";
import { defineWebhook, WebhookPath } from "./webhook.ts";

/** The module the tests declare their webhooks in: this package. */
const MODULE = { package: import.meta.destack.package };

/** The Standard Webhooks reference example of "sign function works". */
const STANDARD_EXAMPLE = {
    secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
    message: {
        id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
        event: "",
        body: '{"test": 2432232314}',
        sentAt: 1614265330 * 1000,
    },
    signature: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
};

/** The delivery time, a minute after the Standard Webhooks example. */
const NOW = STANDARD_EXAMPLE.message.sentAt + 60_000;

/** Post a signed body. */
function post(headers: Headers, body: string): Request {
    return new Request("https://hooks.test/webhooks/standard", { method: "POST", headers, body });
}

test("sign the reference example", async () => {
    const world = testSimulation().environment("sender");
    const standard = await new StandardSignature().sign(
        STANDARD_EXAMPLE.message,
        STANDARD_EXAMPLE.secret,
        world.crypto,
    );
    expect([...standard.entries()]).toEqual([
        ["webhook-id", "msg_p5jXN8AQM9LWM0D4loKWxJek"],
        ["webhook-signature", STANDARD_EXAMPLE.signature],
        ["webhook-timestamp", "1614265330"],
    ]);
});

test("read verified event types", async () => {
    // accept the reference signature among others
    const { crypto } = testSimulation().environment("hooks");
    const signature = new StandardSignature();
    const body = '{"type":"repository.pushed","data":{"ref":"refs/heads/main"}}';
    const message = { ...STANDARD_EXAMPLE.message, body };
    const headers = await signature.sign(message, STANDARD_EXAMPLE.secret, crypto);
    headers.set("webhook-signature", `v1,bm90IGEgc2lnbmF0dXJl ${headers.get("webhook-signature")}`);
    const verified = await signature.verify(
        post(headers, body),
        [STANDARD_EXAMPLE.secret],
        {},
        NOW,
        crypto,
    );
    expect(verified).toEqual({
        id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
        event: "repository.pushed",
        payload: { type: "repository.pushed", data: { ref: "refs/heads/main" } },
        parameters: {},
        receivedAt: NOW,
    });

    // refuse a payload without an event type
    const untyped = '{"data":{}}';
    const untypedHeaders = await signature.sign(
        { ...message, body: untyped },
        STANDARD_EXAMPLE.secret,
        crypto,
    );
    expect(
        await refusal(
            signature.verify(
                post(untypedHeaders, untyped),
                [STANDARD_EXAMPLE.secret],
                {},
                NOW,
                crypto,
            ),
        ),
    ).toEqual(["BAD_REQUEST", "EVENT_TYPE_REQUIRED", "standard webhook payload type is required"]);
});

test("describe declared webhooks", () => {
    // declare a webhook verified with a bound secret
    const secret = new ResourceHandle<Secret>(MODULE.package, "payments-secret");
    const webhook = defineWebhook(
        { name: "payments", template: "/{account}", signature: new StandardSignature(), secret },
        MODULE,
    );

    expect(describeWebhook(webhook)).toEqual({
        name: "payments",
        template: "/{account}",
        signature: { name: "standard", options: {} },
        secret: { packageId: MODULE.package.id, name: "payments-secret" },
    });

    // describe one without a bound secret by its options
    const options = { header: "x-token", id: ["x-channel", "x-number"] };
    const reports = defineWebhook(
        { name: "report", signature: new TokenSignature(options) },
        MODULE,
    );
    expect(describeWebhook(reports)).toEqual({
        name: "report",
        template: "/",
        signature: { name: "token", options },
        secret: null,
    });
});

test("verify tokens by a scheme from a manifest", async () => {
    // send a token with an identifier of two headers and no body
    const environment = testSimulation().environment("hooks");
    const options = { header: "x-token", id: ["x-channel", "x-number"] };
    const signature = WebhookSignature.of({ name: "token", options });
    const message = { id: "channel-1 7", event: "", body: "", sentAt: NOW };
    const headers = await signature.sign(message, "secret", environment.crypto);
    const verify = signature.verifier(environment);
    const send = (secret: string) => verify(post(headers, ""), [secret], { source: "a" }, NOW);

    expect([...headers.entries()]).toEqual([
        ["x-channel", "channel-1"],
        ["x-number", "7"],
        ["x-token", "secret"],
    ]);
    expect(await send("secret")).toEqual({
        id: "channel-1 7",
        event: null,
        payload: null,
        parameters: { source: "a" },
        receivedAt: NOW,
    });
    expect(await refusal(send("secret-2"))).toEqual([
        "UNAUTHORIZED",
        "SIGNATURE_UNAUTHENTICATED",
        "authentication required: webhook token does not match",
    ]);

    // refuse a delivery without a part of its identifier
    headers.delete("x-number");
    expect(await refusal(send("secret"))).toEqual([
        "UNAUTHORIZED",
        "SIGNATURE_UNAUTHENTICATED",
        "authentication required: webhook header 'x-number' is missing",
    ]);
});

test("match path parameters", async () => {
    const path = new WebhookPath("/repositories/{repository}");
    const matched = (pathname: string) => {
        try {
            return path.match(pathname);
        } catch (error) {
            return Failure.of(error).message;
        }
    };

    expect(path.format({ repository: "example site" })).toBe("/repositories/example%20site");
    expect([
        matched("/repositories/example%20site"),
        matched("/repositories"),
        matched("/repositories/example/site"),
        matched("/projects/example"),
        matched("/repositories/%E0"),
    ]).toEqual([
        { repository: "example site" },
        "webhook path '/repositories' not found",
        "webhook path '/repositories/example/site' not found",
        "webhook path '/projects/example' not found",
        "webhook path '/repositories/%E0' not found",
    ]);
});

/** Read a declaration's refusal, or that it is accepted. */
function verdict(declare: () => unknown): string | string[] {
    try {
        declare();

        return "accepted";
    } catch (error) {
        // read each refusal
        return error instanceof schema.Error
            ? error.issues.map((issue) => issue.code)
            : Failure.of(error).message;
    }
}

test("refuse invalid templates", () => {
    expect([
        verdict(() => new WebhookPath("/")),
        verdict(() => new WebhookPath("")),
        verdict(() => new WebhookPath("/{repository}/")),
        verdict(() => new WebhookPath("/{Repository}")),
        verdict(() => new WebhookPath("/{repository}/{repository}")),
    ]).toEqual([
        "accepted",
        ["invalid_format"],
        ["invalid_format"],
        ["invalid_format"],
        "webhook path repeats a parameter: '/{repository}/{repository}'",
    ]);
});
