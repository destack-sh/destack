import { AccessContext, Caller, Grant, principal } from "@destack/access";
import { client, type Recipient, user } from "@destack/account/object";
import { Scope } from "@destack/sync";
import { count, eq, now, Table } from "@destack/db";
import type { Deriver } from "@destack/identity";
import { type ObjectReconciliation, type ObjectServer, Report, SYNCED } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { nth, present, schema } from "@destack/schema";
import { endpoint } from "../object/endpoint.ts";
import { RetryPolicy } from "@destack/environment";
import {
    type Destination,
    type Message,
    message,
    messageAttempt,
    MessageKey,
    RETRYING,
    SENT_CONDITION,
    SEND_CONTROLLER,
    task,
} from "../object/index.ts";
import type { Delivery, MessageProvider, Outcome } from "../provider/index.ts";
import type { PushProvider } from "../push/index.ts";
import { MessageError } from "../error/error.ts";

/** How refused sends retry by default: 5 s doubling to 15 min, 8 attempts over about an hour. */
const RETRY = RetryPolicy.of({
    initialInterval: 5_000,
    maximumInterval: 15 * 60_000,
    maximumAttempts: 8,
    jitter: "full",
});

/** The messages sent at once by default: 16 in flight at 50 to 500 ms send 30 to 320 a second. */
const CONCURRENCY = 16;

/** A destination of one person, whose account keeps where it goes. */
type PersonalDestination = Extract<Destination, { readonly channel: "email" | "push" }>;

/** How an installation sends its messages: each channel's providers and its keys. */
export interface MessageOptions {
    /** The provider of each channel served here, refusing a message on a channel without one. */
    readonly providers: {
        /** The provider of email messages. */
        readonly email?: MessageProvider;
        /** The provider of push messages, which also answers the key browsers subscribe with. */
        readonly push?: PushProvider;
        /** The provider of webhook messages. */
        readonly webhook?: MessageProvider;
    };
    /** The installation's keys, whose content key opens its messages' content. */
    readonly keys: Pick<Deriver, "derivePrivateKey">;
    /** How refused sends retry, about an hour of eight attempts by default. */
    readonly retry?: RetryPolicy;
}

/** Serve messages: a controller sends each through its channel's provider. */
export function messageServer(options: MessageOptions): ObjectServer<typeof message> {
    const sending = { ...options, retry: options.retry ?? RETRY };

    return {
        methods: {
            create: async (call, next) => {
                // refuse a message on a channel no provider here serves
                const { content, ...input } = call.input;
                const { to } = input;
                if (to.channel !== "desktop" && options.providers[to.channel] === undefined) {
                    throw MessageError.of(
                        "CHANNEL_UNSUPPORTED",
                        `sending ${to.channel} messages on this machine is not supported`,
                    );
                }

                // let only an endpoint's managers post webhooks to it, with its secret
                if (to.channel === "webhook") {
                    const source = call.input.source;
                    await call.require(endpoint.permission("manage"), source);
                }
                // email and push only from the person's home, where they receive the channel
                else if (to.channel !== "desktop") {
                    const recipient = await call.query(
                        await call.delegated(),
                        user.call("recipient", { id: to.user }),
                    );
                    if (address(to, recipient) === undefined) {
                        throw MessageError.of(
                            "RECIPIENT_GONE_NOT_FOUND",
                            to.channel === "email"
                                ? `email address of user '${to.user}' not found`
                                : `push subscription of client '${to.client}' not found`,
                        );
                    }
                }

                // show a desktop message at once, without content
                if (to.channel === "desktop") {
                    return next(
                        call.with({
                            input: { ...input, status: "sent", settledAt: call.now },
                        }),
                    );
                }
                // refuse a provider's message without its content
                else if (content === undefined) {
                    throw MessageError.of("CONTENT_REQUIRED", `${to.channel} content is required`);
                }

                // seal the content before anything is stored
                const key = await MessageKey.derive(options.keys, call.environment);
                const ciphertext = await key.seal(content, call.scope);

                return next(call.with({ input: { ...input, ciphertext } }));
            },
            serverKey: async () => {
                // refuse pushes on a machine without a push provider
                const push = options.providers.push;
                if (push === undefined) {
                    throw MessageError.of(
                        "CHANNEL_UNSUPPORTED",
                        "sending push messages on this machine is not supported",
                    );
                }

                return { key: await push.applicationServerKey() };
            },
        },
        controllers: [
            // send pending messages, and each refused one again once its next try is due
            {
                name: SEND_CONTROLLER,
                when: {
                    status: "pending",
                    OR: [{ retryAt: { isNull: true } }, { retryAt: { lte: now } }],
                },
                concurrency: CONCURRENCY,
                reconcile: (reconciliation) => reconcile(reconciliation, sending),
            },
        ],
    };
}

/** Send a due message and record its outcome, dropping its sealed content once it settles. */
async function reconcile(
    reconciliation: ObjectReconciliation<typeof message>,
    options: Required<MessageOptions>,
): Promise<void> {
    // read the key's one message whole at its current revision
    const row = nth(reconciliation.rows, 0);
    const whole = Table.record(
        message.table,
        nth(
            await reconciliation.database
                .select()
                .from(message.table)
                .where(eq(message.table.id, row.id)),
            0,
        ),
    );

    // send it and record the try with its next try's time, if any
    const attempts = (await countAttempts(reconciliation, whole)) + 1;
    const outcome = await attempt(options, whole, reconciliation.store);
    const drawn = RetryPolicy.draw(`${whole.id} ${attempts}`);
    const settled = settle(outcome, options.retry, attempts, reconciliation.now, drawn);
    await observe(reconciliation, whole, outcome, settled);
}

/** Record a try of a message with the controller's report: its fields and its decision. */
async function observe(
    reconciliation: ObjectReconciliation<typeof message>,
    row: Message,
    outcome: Outcome,
    observed: ReturnType<typeof settle>,
): Promise<void> {
    // forget a browser its push service forgot, as the space its recipient lets read its clients
    const { to } = row;
    const isGone = to.channel === "push" && observed.decision.reason === "RECIPIENT_GONE_NOT_FOUND";
    const forget = isGone
        ? [
              task.start(
                  { call: client.call("unsubscribe", { id: to.client, scope: to.user }) },
                  {
                      actor: principal.space.reference(
                          Scope.universe.id,
                          schema.identifier("space").parse(row.scope),
                      ),
                  },
              ),
          ]
        : [];

    // record the try and the observation with it, starting the task in the message's space
    await reconciliation.mutate(
        [
            messageAttempt.call("create", {
                ...messageAttempt.in(row.scope),
                parent: { id: row.id },
                outcome,
            }),
            Report.call(message, row, observed, SENT_CONDITION),
            ...forget,
        ],
        { scope: row.scope },
    );
}

/** Address a destination as its person receives it, absent without an address or subscription. */
function address(to: PersonalDestination, recipient: Recipient): Delivery | undefined {
    // address an email
    if (to.channel === "email") {
        return recipient.email === undefined ? undefined : { ...to, address: recipient.email };
    }
    // address a browser by its subscription
    else {
        const browser = recipient.browsers.find((each) => each.id === to.client);

        return browser === undefined ? undefined : { ...to, url: browser.url, keys: browser.keys };
    }
}

/** Read where a message goes now, absent once its person no longer receives the channel. */
async function deliver(whole: Message, store: ObjectStore): Promise<Delivery | undefined> {
    // pass a webhook and a desktop on
    const { to } = whole;
    if (to.channel === "webhook" || to.channel === "desktop") {
        return to;
    }

    // read the person's recipient for their home, the message's space
    const time = store.clock.now();
    const delegator = principal.space.reference(Scope.universe.id, whole.scope);
    const delegate = Caller.principal(store.as(message, time));
    const caller = await Grant.act(store.database.snapshot(), { delegator, delegate }, time);
    const call = user.call("recipient", { id: to.user });

    return address(to, await store.query(AccessContext.of(caller, time), call));
}

/** Open a message's content and send it through its channel's provider, if one exists here. */
async function attempt(
    options: Pick<MessageOptions, "providers" | "keys">,
    whole: Message,
    store: ObjectStore,
): Promise<Outcome> {
    // fail a message whose channel this machine stopped serving since its creation
    const { channel } = whole.to;
    const provider = channel === "desktop" ? undefined : options.providers[channel];
    if (provider === undefined) {
        return {
            kind: "failed",
            refusal: {
                reason: "CHANNEL_UNSUPPORTED",
                message: `this machine does not send ${channel} messages`,
            },
        };
    }

    // fail a message its person no longer receives
    const delivery = await deliver(whole, store);
    if (delivery === undefined) {
        const refusal = {
            reason: "RECIPIENT_GONE_NOT_FOUND" as const,
            message:
                channel === "email"
                    ? "the person does not have an email address"
                    : "the browser receives no pushes",
        };

        return { kind: "failed", refusal };
    }

    // open the content right before the provider sends it
    const sealed = present(whole.ciphertext, "an unsettled message's ciphertext");
    const key = await MessageKey.derive(options.keys, store.environment);
    const content = await key.open(sealed, whole.scope);
    const source = whole.source;

    return provider.send({ ...whole, to: delivery, source, content }, store);
}

/** Count a message's recorded tries. */
async function countAttempts(
    reconciliation: ObjectReconciliation<typeof message>,
    whole: Pick<Message, "id">,
): Promise<number> {
    const [tried] = await reconciliation.database
        .select({ count: count() })
        .from(messageAttempt.table)
        .where(eq(messageAttempt.table.parentId, whole.id));

    return present(tried, "a count's row").count;
}

/** Decide a message's fields and send condition after a try. */
function settle(
    outcome: Outcome,
    retry: RetryPolicy,
    attempts: number,
    time: number,
    drawn: number,
) {
    // settle a sent message
    if (outcome.kind === "sent") {
        return {
            fields: { status: "sent" as const, settledAt: time, retryAt: null, ciphertext: null },
            decision: { status: "true" as const, reason: SYNCED, message: "" },
        };
    }
    // try again after the provider's wait or the policy's interval, while the policy allows
    else if (outcome.kind === "deferred" && RetryPolicy.isRetried(retry, attempts)) {
        const wait =
            outcome.after === undefined
                ? RetryPolicy.interval(retry, attempts, () => drawn)
                : Math.min(outcome.after, retry.maximumInterval);
        const retryAt = time + Math.ceil(wait);

        return {
            fields: { retryAt },
            decision: {
                status: "unknown" as const,
                reason: RETRYING,
                message: outcome.refusal.message,
            },
        };
    }
    // fail a refusal for good or one the policy no longer retries
    else {
        return {
            fields: {
                status: "failed" as const,
                settledAt: time,
                retryAt: null,
                ciphertext: null,
            },
            decision: {
                status: "false" as const,
                reason: outcome.refusal.reason,
                message: outcome.refusal.message,
            },
        };
    }
}
