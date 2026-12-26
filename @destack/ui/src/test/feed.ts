import { principal, through } from "@destack/access";
import { defineRecord } from "@destack/bridge/record";
import { defineSource } from "@destack/bridge/declare";
import * as bridges from "@destack/bridge/object";
import { BridgeError } from "@destack/bridge/error";
import { loan } from "@destack/connection/object";
import { installation } from "@destack/installation/object";
import { argument, plural, t } from "@destack/locale";
import { authored, defineObject, field, nested, presentable, revision } from "@destack/object";
import { schema } from "@destack/schema";
import { defineRoute, defineView } from "@destack/view/declare";

/** A feed that a person follows at a provider. */
export const feed = defineObject(
    {
        name: "feed",
        plural: "feeds",
        icon: "rss",
        title: t`${plural(argument("count"), { one: "feed", other: "feeds" })}`,
        scope: [principal.space],
        fields: {
            /** The name. */
            name: field.string(schema.string().min(1)).labeled(t.context("label")`name`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [authored({ by: "write" }), presentable({})],
    },
    (method) => ({ create: method.create({ title: t.context("action")`New feed` }) }),
);

/** An entry of a feed, which only its source creates. */
export const entry = defineObject({
    name: "entry",
    plural: "entries",
    icon: "file-text",
    title: t`${plural(argument("count"), { one: "entry", other: "entries" })}`,
    scope: [principal.space],
    fields: {
        /** The title. */
        title: field.string().labeled(t.context("label")`title`),
    },
    access: {
        permissions: { read: through("parent", "read"), write: through("parent", "write") },
    },
    traits: [nested({ in: feed, delete: "cascade", add: "write" }), presentable({})],
});

/** A feed at a provider. */
const FeedRecord = defineRecord({
    name: "feed",
    values: schema.object({
        /** The name. */
        name: schema.string(),
    }),
});

/** What fills a feed. */
export const feedSource = defineSource({
    name: "feed",
    object: feed,
    record: FeedRecord,
    fields: ["name"],
});

/** The collection of the feeds in an account. */
export const FEEDS = FeedRecord.reference;

/** The collection of the entries in a feed. */
const ENTRIES = { ...FEEDS, name: "entry" };

/** The accounts at the provider, by their loan, each with its feeds. */
const ACCOUNTS = [
    {
        loan: "loan-01a2a3e4-0000-7000-8000-0000000000a1",
        title: "ada@example.org",
        feeds: ["ada@example.org"],
    },
    {
        loan: "loan-01a2a3e4-0000-7000-8000-0000000000a2",
        title: "team@example.org",
        feeds: ["News", "Releases"],
    },
    { loan: "loan-01a2a3e4-0000-7000-8000-0000000000a3", title: "old@example.org", feeds: [] },
    {
        loan: "loan-01a2a3e4-0000-7000-8000-0000000000a4",
        title: "press@example.org",
        feeds: ["Reviews", "Interviews"],
    },
] as const;

/** The name of a bridge that has the accounts. */
export const CONNECTED_BRIDGE = "connected";

/** The name of a bridge whose account needs a new sign-in. */
export const EXPIRED_BRIDGE = "expired";

/** The name of a bridge whose account has more feeds than one page. */
export const LONG_BRIDGE = "long";

/** The accounts of each bridge, by its name. */
const BRIDGES: ReadonlyMap<string, readonly (typeof ACCOUNTS)[number][]> = new Map([
    [CONNECTED_BRIDGE, ACCOUNTS.slice(0, 2)],
    [EXPIRED_BRIDGE, ACCOUNTS.slice(2, 3)],
    [LONG_BRIDGE, ACCOUNTS.slice(3)],
]);

/** Sources whose bridge answers with the accounts above. */
export const source = bridges.source.implement({
    methods: {
        providers: {
            prepare: async (call) => {
                const installed = await call.read(installation).findMany({});

                return {
                    providers: installed.map(({ id, name }) => ({
                        installation: installation.reference(call.scope, id),
                        borrower: installation.reference(call.scope, id),
                        publisher: "example",
                        account: {
                            issuer: "https://accounts.example.org",
                            resource: "https://feeds.example.org",
                            scopes: ["feeds"],
                        },
                        collections: [
                            { collection: FEEDS, of: null, isPublic: false },
                            { collection: ENTRIES, of: FEEDS, isPublic: false },
                        ],
                        loans: (BRIDGES.get(name) ?? []).map((account) => ({
                            loan: loan.reference(call.scope, account.loan),
                            title: account.title,
                        })),
                    })),
                };
            },
            handle: async (call) => await Promise.resolve(call.prepared),
        },
        preview: {
            prepare: async (call) => {
                // refuse an account that needs a new sign-in
                const account = ACCOUNTS.find((each) => each.loan === call.input.loan?.id);
                if (account?.feeds.length === 0) {
                    throw BridgeError.of("SOURCE_UNAVAILABLE", "account is unavailable", {
                        data: { problem: "Unauthorized" },
                    });
                }

                // list its feeds
                const records = (account?.feeds ?? []).map((name) =>
                    FeedRecord.record(name, { name }),
                );

                return await Promise.resolve({
                    root: null,
                    records,
                    gone: "unknown" as const,
                    refusals: [],
                    isCreatable: false,
                    cursor: null,
                    hasMore: account?.title === "press@example.org",
                    interval: null,
                });
            },
            handle: async (call) => {
                const { root, records, refusals, hasMore } = call.prepared;

                return await Promise.resolve({ root, records, refusals, hasMore });
            },
        },
        // follow without the account, which only a real sign-in makes
        follow: {
            handle: async (call, next) => {
                const { loan: _loan, ...input } = call.input;
                const title = input.address;

                return await next(
                    call.with({ input: { ...input, title, count: 240, dueAt: call.now } }),
                );
            },
        },
        poll: async (call) => await Promise.resolve(call.target),
    },
});

/** A reader of feeds, whose scenarios render one part at a time. */
export const reader = defineView({
    name: "reader",
    title: t.context("title")`Reader`,
    objects: [feed, entry, source, installation, revision],
    component: () => import("./root.tsx"),
    routes: [
        defineRoute("/entries", { collection: entry, component: () => import("./entries.tsx") }),
    ],
});
