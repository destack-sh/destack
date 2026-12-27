import type { ExternalClient } from "@destack/resource";
import { NativeCrypto } from "@destack/environment/bun";
import { STRIPE_API } from "../declare/connection.ts";
import { StripeSignature } from "../provider/stripe/signature.ts";

/** The API key the fixture accepts. */
const API_KEY = "sk_test_destack";

/** A month in seconds, the fixture's billing period. */
const MONTH_SECONDS = 30 * 86_400;

/** A Stripe object as the fixture stores it. */
type StripeObject = Record<string, unknown>;

/** An event the fixture delivers to the webhook endpoint. */
export interface StripeDelivery {
    /** The event type, such as invoice.paid. */
    readonly type: string;
    /** The object the event is about. */
    readonly object: StripeObject;
}

/** A route of the fixture's API: its method, its path pattern and its handler. */
interface Route {
    /** The HTTP method. */
    readonly method: string;
    /** The path pattern, its identifier captured. */
    readonly pattern: RegExp;
    /** Answer a request's parameters, with the captured identifier, or refuse it. */
    readonly handle: (parameters: StripeObject, id: string) => StripeObject | Response;
}

/** An in-process Stripe serving the API subset finance uses, after stripe-mock. */
export class TestStripe {
    /** The bound API, adding the key to each call as the egress lends the platform's connection. */
    readonly api: ExternalClient = {
        url: STRIPE_API,
        fetch: (path, init = {}) => {
            const headers = new Headers(init.headers);
            headers.set("authorization", `Bearer ${API_KEY}`);

            return this.fetch(new Request(`${STRIPE_API}${path}`, { ...init, headers }));
        },
    };
    /** The stored objects, by identifier. */
    readonly objects = new Map<string, StripeObject>();
    /** The answers stored per idempotency key. */
    readonly #answers = new Map<string, StripeObject>();
    /** The signing secrets of the webhook endpoints, by identifier. */
    readonly #secrets = new Map<string, string>();
    /** The count of objects created, which numbers identifiers. */
    #created = 0;
    /** The current time, in seconds. */
    now: number;
    /** The routes of the API. */
    readonly #routes: readonly Route[];

    /** Start the fixture at a time in UTC epoch milliseconds. */
    constructor(now: number) {
        this.now = Math.floor(now / 1000);
        this.#routes = [
            this.#route("POST", /^\/v1\/accounts$/u, (input) =>
                this.#create("acct", {
                    object: "account",
                    ...input,
                    charges_enabled: false,
                    payouts_enabled: false,
                }),
            ),
            this.#route("POST", /^\/v1\/account_links$/u, (input) => ({
                object: "account_link",
                url: `https://connect.stripe.test/setup/${String(input["account"])}`,
            })),
            this.#route("POST", /^\/v1\/customers$/u, (input) => this.#create("cus", input)),
            this.#route("POST", /^\/v1\/customers\/([^/]+)$/u, (input, id) =>
                this.#update(id, input),
            ),
            this.#route("POST", /^\/v1\/products$/u, (input) => this.#create("prod", input)),
            this.#route("POST", /^\/v1\/prices$/u, (input) => this.#create("price", input)),
            this.#route("POST", /^\/v1\/invoiceitems$/u, (input) =>
                this.#create("ii", { object: "invoiceitem", ...input }),
            ),
            this.#route("POST", /^\/v1\/checkout\/sessions$/u, (input) => this.#checkout(input)),
            this.#route("GET", /^\/v1\/checkout\/sessions\/([^/]+)$/u, (_input, id) =>
                this.#read(id),
            ),
            this.#route("POST", /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/u, (_input, id) =>
                this.#object(id)["status"] === "open"
                    ? this.#update(id, { status: "expired" })
                    : Response.json(
                          {
                              error: {
                                  type: "invalid_request_error",
                                  message: `Only Checkout Sessions with a status in ["open"] can be expired.`,
                              },
                          },
                          { status: 400 },
                      ),
            ),
            this.#route("GET", /^\/v1\/subscriptions\/([^/]+)$/u, (_input, id) => this.#read(id)),
            this.#route("GET", /^\/v1\/invoices\/([^/]+)$/u, (_input, id) => this.#read(id)),
            this.#route("GET", /^\/v1\/accounts\/([^/]+)$/u, (_input, id) => this.#read(id)),
            this.#route("GET", /^\/v1\/customers\/([^/]+)$/u, (_input, id) => this.#read(id)),
            this.#route("GET", /^\/v1\/events\/([^/]+)$/u, (_input, id) => this.#read(id)),
            this.#route("GET", /^\/v1\/webhook_endpoints$/u, () => ({
                object: "list",
                data: this.#all("we"),
            })),
            this.#route("POST", /^\/v1\/webhook_endpoints$/u, (input) => {
                // answer the signing secret on creation alone, as Stripe does
                const created = this.#create("we", {
                    object: "webhook_endpoint",
                    status: "enabled",
                    ...input,
                    enabled_events: Object.values(asObject(input["enabled_events"])),
                });
                const secret = `whsec_test_${String(created["id"])}`;
                this.#secrets.set(String(created["id"]), secret);

                return { ...created, secret };
            }),
            this.#route("DELETE", /^\/v1\/webhook_endpoints\/([^/]+)$/u, (_input, id) => {
                this.objects.delete(id);
                this.#secrets.delete(id);

                return { id, object: "webhook_endpoint", deleted: true };
            }),
            this.#route("POST", /^\/v1\/subscriptions\/([^/]+)$/u, (input, id) =>
                this.#change(id, input),
            ),
            this.#route("DELETE", /^\/v1\/subscriptions\/([^/]+)$/u, (_input, id) =>
                this.#update(id, { status: "canceled", canceled_at: this.now }),
            ),
        ];
    }

    /** Answer an API request as Stripe would, storing an answer per idempotency key. */
    readonly fetch = async (request: Request): Promise<Response> => {
        // refuse a request without the key
        if (request.headers.get("authorization") !== `Bearer ${API_KEY}`) {
            return Response.json({ error: { message: "invalid api key" } }, { status: 401 });
        }

        // answer a repeated key as before
        const key = request.headers.get("idempotency-key");
        const answered = key === null ? undefined : this.#answers.get(key);
        if (answered !== undefined) {
            return Response.json(answered);
        }

        // route the request with its form parameters
        const url = new URL(request.url);
        const form = request.method === "GET" ? url.search.slice(1) : await request.text();
        const parameters = decodeForm(form);
        for (const route of this.#routes) {
            const matched =
                route.method === request.method ? route.pattern.exec(url.pathname) : null;
            if (matched !== null) {
                const answer = route.handle(parameters, matched[1] ?? "");
                if (answer instanceof Response) {
                    return answer;
                } else if (key !== null) {
                    this.#answers.set(key, answer);
                }

                return Response.json(answer);
            }
        }

        return Response.json(
            { error: { message: `no route ${request.method} ${url.pathname}` } },
            { status: 404 },
        );
    };

    /** Tell of a subscription's changed items. */
    updated(subscriptionId: string): StripeDelivery[] {
        return [{ type: "customer.subscription.updated", object: this.#object(subscriptionId) }];
    }

    /** Tell of a subscription canceled at its customer's request. */
    canceled(subscriptionId: string): StripeDelivery[] {
        return [{ type: "customer.subscription.deleted", object: this.#object(subscriptionId) }];
    }

    /** Read where an object stands, such as a Checkout session. */
    status(id: string): unknown {
        return this.#object(id)["status"];
    }

    /** Complete a Checkout session as its buyer pays. */
    complete(sessionId: string): StripeDelivery[] {
        // start the subscription with the session's prices for a month
        const session = this.#object(sessionId);
        const lines = asObjects(session["line_items"]);
        const subscription = this.#create("sub", {
            object: "subscription",
            customer: session["customer"],
            status: "active",
            cancel_at_period_end: false,
            canceled_at: null,
            trial_end: null,
            items: { data: [] },
        });
        const items = lines.map((line) => this.#item(String(subscription["id"]), line));
        const started = this.#update(String(subscription["id"]), { items: { data: items } });

        // complete the session and invoice the period
        const completed = this.#update(sessionId, {
            status: "complete",
            subscription: started["id"],
        });

        // invoice the first period, its start alone, paid
        const first = this.#invoice(started, "subscription_create");

        return [
            { type: "checkout.session.completed", object: completed },
            { type: "invoice.paid", object: this.pay(String(first["id"])) },
        ];
    }

    /** Start a subscription's next period: draft the invoice closing the old one, then advance. */
    renew(subscriptionId: string): StripeDelivery[] {
        // draft the invoice of the ended period
        const subscription = this.#object(subscriptionId);
        const drafted = this.#invoice(subscription, "subscription_cycle");

        // move each item's period a month on
        const items = asObjects(asObject(subscription["items"])["data"]).map((item) => ({
            ...item,
            current_period_start: item["current_period_end"],
            current_period_end: Number(item["current_period_end"]) + MONTH_SECONDS,
        }));
        const renewed = this.#update(subscriptionId, { items: { data: items } });

        return [
            { type: "invoice.created", object: drafted },
            { type: "customer.subscription.updated", object: renewed },
        ];
    }

    /** Finalize and pay a draft invoice with the invoice items added to it. */
    pay(invoiceId: string): StripeObject {
        // add up the invoice's own amount and its items
        const drafted = this.#object(invoiceId);
        const lines = this.#all("ii").filter((item) => item["invoice"] === invoiceId);
        const total =
            Number(drafted["subtotal"]) +
            lines.reduce((sum, line) => sum + Number(line["amount"]), 0);

        return this.#update(invoiceId, {
            status: "paid",
            subtotal: total,
            total,
            amount_paid: total,
        });
    }

    /** Finish a connected account's onboarding, enabling charges and payouts. */
    onboard(accountId: string): StripeDelivery[] {
        const account = this.#update(accountId, { charges_enabled: true, payouts_enabled: true });

        return [{ type: "account.updated", object: account }];
    }

    /** Store events and post each signed to the endpoint at a URL, returning each status. */
    async deliver(
        deliveries: readonly StripeDelivery[],
        endpoint: (request: Request) => Promise<Response>,
        url: string,
    ): Promise<number[]> {
        const statuses: number[] = [];
        for (const delivery of deliveries) {
            // store the event, which the API serves by its identifier
            const event = this.#create("evt", {
                object: "event",
                type: delivery.type,
                data: { object: delivery.object },
            });

            // post it signed with the secret of the endpoint at the URL, as Stripe delivers it
            const body = JSON.stringify(event);
            const headers = await new StripeSignature().sign(
                { id: String(event["id"]), event: delivery.type, body, sentAt: this.now * 1000 },
                this.secret(url),
                NativeCrypto,
            );
            headers.set("content-type", "application/json");
            const response = await endpoint(new Request(url, { method: "POST", headers, body }));
            statuses.push(response.status);
        }

        return statuses;
    }

    /** Read the signing secret of the endpoint at a URL, refusing a URL without one. */
    secret(url: string): string {
        // find the endpoint at the URL and its secret
        const endpoint = this.#all("we").find((each) => each["url"] === url);
        const secret =
            endpoint === undefined ? undefined : this.#secrets.get(String(endpoint["id"]));
        if (secret === undefined) {
            throw new TypeError(`the stripe fixture has no endpoint at '${url}'`);
        }

        return secret;
    }

    /** List the stored objects of a kind by their identifier's prefix, oldest first. */
    list(prefix: string): StripeObject[] {
        return this.#all(prefix);
    }

    /** Declare a route. */
    #route(method: string, pattern: RegExp, handle: Route["handle"]): Route {
        return { method, pattern, handle };
    }

    /** Create an object under a new identifier of a prefix. */
    #create(prefix: string, input: StripeObject): StripeObject {
        // number the identifier and store the object
        const id = `${prefix}_${String(++this.#created).padStart(6, "0")}`;
        const created = { id, created: this.now, ...input };
        this.objects.set(id, created);

        return created;
    }

    /** Merge parameters into a stored object. */
    #update(id: string, input: StripeObject): StripeObject {
        const updated = { ...this.#object(id), ...input };
        this.objects.set(id, updated);

        return updated;
    }

    /** Read a stored object, refusing an unknown one. */
    #object(id: string): StripeObject {
        const found = this.objects.get(id);
        if (found === undefined) {
            throw new TypeError(`the stripe fixture has no '${id}'`);
        }

        return found;
    }

    /** Read a stored object as the API serves it, answering 404 for a missing one. */
    #read(id: string): StripeObject | Response {
        const found = this.objects.get(id);
        if (found === undefined) {
            return Response.json(
                {
                    error: {
                        type: "invalid_request_error",
                        code: "resource_missing",
                        message: `No such object: '${id}'`,
                    },
                },
                { status: 404 },
            );
        }

        return found;
    }

    /** List the stored objects of a prefix. */
    #all(prefix: string): StripeObject[] {
        return [...this.objects.values()].filter((each) =>
            String(each["id"]).startsWith(`${prefix}_`),
        );
    }

    /** Open a Checkout session paying at its page. */
    #checkout(input: StripeObject): StripeObject {
        const created = this.#create("cs", {
            object: "checkout.session",
            status: "open",
            subscription: null,
            ...input,
        });
        const id = String(created["id"]);

        return this.#update(id, { url: `https://checkout.stripe.test/pay/${id}` });
    }

    /** Replace a subscription's items: delete the ones marked deleted and add the new prices. */
    #change(id: string, input: StripeObject): StripeObject {
        // read the items, the deleted ones and the new prices
        const current = asObjects(asObject(this.#object(id)["items"])["data"]);
        const changes = asObjects(input["items"]);
        const deleted = new Set(
            changes.filter((each) => each["deleted"] === "true").map((each) => each["id"]),
        );
        const added = changes
            .filter((each) => each["price"] !== undefined)
            .map((line) => this.#item(id, line));

        return this.#update(id, {
            items: { data: [...current.filter((item) => !deleted.has(item["id"])), ...added] },
        });
    }

    /** Create a subscription item of a line, for a month from now. */
    #item(subscriptionId: string, line: StripeObject): StripeObject {
        const quantity =
            line["quantity"] === undefined ? {} : { quantity: Number(line["quantity"]) };

        return this.#create("si", {
            object: "subscription_item",
            subscription: subscriptionId,
            price: this.#object(String(line["price"])),
            ...quantity,
            current_period_start: this.now,
            current_period_end: this.now + MONTH_SECONDS,
        });
    }

    /** Draft an invoice of a subscription's licensed prices for its current period. */
    #invoice(subscription: StripeObject, reason: string): StripeObject {
        // charge the licensed prices of the period
        const items = asObjects(asObject(subscription["items"])["data"]);
        const licensed = items.filter(
            (item) => asObject(asObject(item["price"])["recurring"])["usage_type"] === "licensed",
        );
        const total = licensed.reduce(
            (sum, item) =>
                sum +
                Number(asObject(item["price"])["unit_amount"] ?? 0) * Number(item["quantity"] ?? 1),
            0,
        );
        const first = asObject(items[0]);
        const price = asObject(first["price"]);

        return this.#create("in", {
            object: "invoice",
            customer: subscription["customer"],
            number: `DS-${String(this.#created).padStart(4, "0")}`,
            status: "draft",
            currency: price["currency"],
            subtotal: total,
            total_taxes: [],
            total,
            amount_paid: 0,
            period_start:
                reason === "subscription_create" ? this.now : first["current_period_start"],
            period_end: reason === "subscription_create" ? this.now : first["current_period_end"],
            hosted_invoice_url: "https://invoice.stripe.test/i",
            invoice_pdf: "https://invoice.stripe.test/i.pdf",
            billing_reason: reason,
            parent: { subscription_details: { subscription: subscription["id"] } },
        });
    }
}

/** Decode a Stripe form into nested objects, reading arrays as index-keyed objects. */
export function decodeForm(form: string): StripeObject {
    const decoded: StripeObject = {};
    for (const [name, value] of new URLSearchParams(form)) {
        // walk the bracketed path, creating nested objects
        const path = name.replaceAll("]", "").split("[");
        let target = decoded;
        for (const key of path.slice(0, -1)) {
            const next = target[key];
            const nested: StripeObject = isObject(next) ? next : {};
            target[key] = nested;
            target = nested;
        }
        target[path.at(-1) ?? name] = value;
    }

    return decoded;
}

/** Decide whether a value is an object the fixture stores. */
function isObject(value: unknown): value is StripeObject {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read a value as an object. */
function asObject(value: unknown): StripeObject {
    if (typeof value !== "object" || value === null) {
        throw new TypeError("the stripe fixture expected an object");
    }

    return { ...value };
}

/** Read an array, or an index-keyed object a form decoded, as a list of objects. */
function asObjects(value: unknown): StripeObject[] {
    if (value === undefined) {
        return [];
    }

    return Object.values(Array.isArray(value) ? value : asObject(value)).map(asObject);
}
