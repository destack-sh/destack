import { AccessContext, Caller, Grant, principal } from "@destack/access";
import { AccountError } from "@destack/account/error";
import { client, type Recipient, space, user } from "@destack/account/object";
import { type ObjectReference, RequestId, Scope } from "@destack/sync";
import { count, eq, now, Table } from "@destack/db";
import type { Deriver } from "@destack/identity";
import {
    Limits,
    type MethodCall,
    type ObjectReconciliation,
    type ObjectServer,
    Report,
    SYNCED,
} from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { MailMarkup } from "@destack/email/letterhead";
import { nth, present, schema } from "@destack/schema";
import { endpoint } from "../object/endpoint.ts";
import { RetryPolicy } from "@destack/environment";
import {
    type Content,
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
import { type Delivery, type MessageProvider, Outcome } from "../provider/index.ts";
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

/** The limit that counts the emails to the person of a home. */
const EMAIL_LIMIT = "@destack/message/email";

/** The emails to the person of a home: about three each waking hour, which nobody reads through. */
const EMAIL_RATE = { count: 50, every: { days: 1 } };

/** A destination of one person, whose account keeps where it goes. */
type PersonalDestination = Extract<Destination, { readonly user: string }>;

/** A destination of somebody outside the space, whose address an object keeps. */
type ObjectDestination = Extract<Destination, { readonly object: ObjectReference }>;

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
                // email somebody outside the space at the address in one of its objects
                else if ("object" in to) {
                    await requireCard(call, to, content);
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

                // store the message
                const created = await next(call.with({ input: { ...input, ciphertext } }));

                // require the permission to email outside the space
                if ("object" in to) {
                    const reference = message.reference(call.scope, created.id);
                    await call.require(message.permission("email"), reference);
                }

                return created;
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
    const outcome = await attempt(options, whole, attempts, reconciliation.store);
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
        const { email, links } = recipient;

        return email === undefined ? undefined : { ...to, address: email, links };
    }
    // address a browser by its subscription
    else {
        const browser = recipient.browsers.find((each) => each.id === to.client);

        return browser === undefined ? undefined : { ...to, url: browser.url, keys: browser.keys };
    }
}

/** Require a card for the address in an object the caller reads. */
async function requireCard(
    call: MethodCall,
    to: ObjectDestination,
    content: Content | undefined,
): Promise<void> {
    // require the permission to read the object
    const { object, field } = to;
    const type = call.requireType(object);
    await call.require(type.permission("read"), object);

    // require an address of the space's own object
    const row = await call.read(type.table).findFirst({ where: { id: object.id } });
    if (object.scope !== call.scope || !schema.email().safeParse(row?.[field]).success) {
        throw MessageError.of(
            "ADDRESS_FIELD_INVALID",
            `field '${field}' of ${object.type} '${object.id}' is invalid: not an email address`,
        );
    }

    // require the markup of the email's parts
    if (content?.channel !== "email" || !("html" in content)) {
        throw MessageError.of("CONTENT_INVALID", "email content is invalid: not a card");
    }
    MailMarkup.require(content.html);
}

/** Read where a message goes now, refusing one its recipient no longer receives. */
async function deliver(whole: Message, attempts: number, store: ObjectStore): Promise<Delivery> {
    // pass a webhook and a desktop on
    const { to } = whole;
    if (to.channel === "webhook" || to.channel === "desktop") {
        return to;
    }

    // act as the message's space
    const time = store.clock.now();
    const delegator = principal.space.reference(Scope.universe.id, whole.scope);
    const delegate = Caller.principal(store.as(message, time));
    const parties = { delegator, delegate };
    const acting = await Grant.act(store.database.snapshot(), parties, time);
    const caller = AccessContext.of(acting, time);
    if ("object" in to) {
        return await allow(whole, to, caller, store);
    }

    // count an email to the person of the home once
    if (to.channel === "email" && attempts === 1) {
        const wait = await Limits.take(store.database, EMAIL_LIMIT, whole.scope, EMAIL_RATE, time);
        if (wait !== undefined) {
            throw MessageError.of(
                "EMAIL_EXHAUSTED",
                `email exceeds the limit of ${EMAIL_RATE.count} a day per home`,
            );
        }
    }

    // read the person's recipient for their home
    const recipient = await store.query(caller, user.call("recipient", { id: to.user }));
    const delivery = address(to, recipient);
    if (delivery === undefined) {
        throw MessageError.of(
            "RECIPIENT_GONE_NOT_FOUND",
            to.channel === "email"
                ? "the person does not have an email address"
                : "the browser receives no pushes",
        );
    }

    return delivery;
}

/** Read the address in an object, and let the space email it. */
async function allow(
    whole: Message,
    to: ObjectDestination,
    caller: AccessContext,
    store: ObjectStore,
): Promise<Delivery> {
    // read the address, refusing one that was deleted
    const view = store.database.snapshot();
    const type = store.requireType(to.object);
    const row = await view.read(type.table).findFirst({ where: { id: to.object.id } });
    const parsed = schema.email().safeParse(row?.[to.field]);
    if (!parsed.success || (row?.["deletedAt"] ?? null) !== null) {
        throw MessageError.of(
            "RECIPIENT_GONE_NOT_FOUND",
            `email address of ${to.object.type} '${to.object.id}' not found`,
        );
    }

    // count the email once, however often it is tried
    const { scope } = present(
        await view.read(space.table).findFirst({ where: { id: space.identifier(whole.scope) } }),
        `space '${whole.scope}'`,
    );
    const { crypto } = store.environment;
    const key = `${whole.id}:${parsed.data}`;
    const id = await RequestId.derive(whole.createdAt, key, crypto);
    const input = { ...space.target({ scope, id: whole.scope }), address: parsed.data };
    try {
        const [sender] = await store.mutate(caller, {
            id,
            calls: [space.call("allowEmail", input)],
        });

        return { ...to, address: parsed.data, sender };
    } catch (cause) {
        // refuse an address that stopped the emails, and an email beyond the limits
        if (
            AccountError.is(cause, "ADDRESS_BLOCKED") ||
            AccountError.is(cause, "EMAIL_EXHAUSTED")
        ) {
            throw MessageError.of(cause.reason, cause.message, { cause });
        }
        throw cause;
    }
}

/** Open a message's content and send it through its channel's provider, if one exists here. */
async function attempt(
    options: Pick<MessageOptions, "providers" | "keys">,
    whole: Message,
    attempts: number,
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

    // fail a message its recipient does not receive
    const delivery = await deliver(whole, attempts, store).catch((error: unknown) => {
        if (MessageError.is(error)) {
            return error;
        }
        throw error;
    });
    if (MessageError.is(delivery)) {
        const { reason, message: text } = delivery;

        return { kind: "failed", refusal: { reason, message: text } };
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
