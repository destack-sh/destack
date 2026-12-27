import { principal, through } from "@destack/access";
import { defineRecord } from "@destack/bridge/record";
import { defineSource } from "@destack/bridge/declare";
import * as bridges from "@destack/bridge/object";
import { BridgeError } from "@destack/bridge/error";
import { loan } from "@destack/connection/object";
import { type Installation, installation } from "@destack/installation/object";
import { argument, plural, t } from "@destack/locale";
import {
    authored,
    defineAction,
    defineObject,
    field,
    nested,
    presentable,
    revision,
} from "@destack/object";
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

/** Connect a feed by an action of its own. */
export const connectFeed = defineAction({
    name: "feed.connect",
    title: t.context("action")`Connect a feed`,
    icon: "link",
    input: {},
});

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
export const ENTRIES = { ...FEEDS, name: "entry" };

/** An account at the provider, by its loan. */
interface Account {
    /** The loan. */
    readonly loan: string;
    /** The title. */
    readonly title: string;
    /** The feeds. */
    readonly feeds: readonly string[];
    /** The problem of reading it, absent for none. */
    readonly problem?: bridges.SourceProblem;
}

/** The accounts at the provider, by their loan, each with its feeds. */
const ACCOUNTS: readonly Account[] = [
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
    {
        loan: "loan-01a2a3e4-0000-7000-8000-0000000000a3",
        title: "old@example.org",
        feeds: [],
        problem: "Unauthorized",
    },
    {
        loan: "loan-01a2a3e4-0000-7000-8000-0000000000a4",
        title: "press@example.org",
        feeds: Array.from({ length: 30 }, (_each, index) => `Review ${index + 1}`),
    },
    { loan: "loan-01a2a3e4-0000-7000-8000-0000000000a5", title: "new@example.org", feeds: [] },
    {
        loan: "loan-01a2a3e4-0000-7000-8000-0000000000a6",
        title: "away@example.org",
        feeds: [],
        problem: "Unreachable",
    },
    {
        loan: "loan-01a2a3e4-0000-7000-8000-0000000000a7",
        title: "odd@example.org",
        feeds: [],
        problem: "Invalid",
    },
];

/** The name of a bridge that has the accounts. */
export const CONNECTED_BRIDGE = "connected";

/** The name of a bridge whose account needs a new sign-in. */
export const EXPIRED_BRIDGE = "expired";

/** The name of a bridge whose account has more feeds than one page. */
export const LONG_BRIDGE = "long";

/** The name of a bridge whose account has no feeds. */
export const EMPTY_BRIDGE = "blank";

/** The name of a bridge whose provider does not answer. */
export const AWAY_BRIDGE = "away";

/** The name of a bridge that cannot read its account. */
export const ODD_BRIDGE = "odd";

/** The accounts of each bridge, by its name. */
const BRIDGES: ReadonlyMap<string, readonly Account[]> = new Map([
    [CONNECTED_BRIDGE, ACCOUNTS.slice(0, 2)],
    [EXPIRED_BRIDGE, ACCOUNTS.slice(2, 3)],
    [LONG_BRIDGE, ACCOUNTS.slice(3, 4)],
    [EMPTY_BRIDGE, ACCOUNTS.slice(4, 5)],
    [AWAY_BRIDGE, ACCOUNTS.slice(5, 6)],
    [ODD_BRIDGE, ACCOUNTS.slice(6)],
]);

/** Describe how the provider of a bridge appears. */
function appearanceOf({
    scope,
    id,
    title,
    name,
}: Pick<Installation, "scope" | "id" | "title" | "name">): bridges.ProviderAppearance {
    return {
        installation: installation.reference(scope, id),
        title: title ?? name,
        icon: { icon: "rss" },
    };
}

/** Sources whose bridge answers with the accounts above. */
export const source = bridges.source.implement({
    methods: {
        providers: {
            authorize: async () => await Promise.resolve(),
            prepare: async (call) => {
                const installed = await call.read(installation).findMany({});

                return {
                    providers: installed.map((bridge) => ({
                        ...appearanceOf(bridge),
                        borrower: installation.reference(call.scope, bridge.id),
                        app: installation.reference(call.scope, bridge.id),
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
                        loans: (BRIDGES.get(bridge.name) ?? []).map((account) => ({
                            loan: loan.reference(call.scope, account.loan),
                            title: account.title,
                        })),
                    })),
                };
            },
            handle: async (call) => await Promise.resolve(call.prepared),
        },
        preview: {
            authorize: async () => await Promise.resolve(),
            prepare: async (call) => {
                // refuse with the problem of the account
                const account = ACCOUNTS.find((each) => each.loan === call.input.loan?.id);
                const problem = account?.problem;
                if (problem !== undefined) {
                    throw BridgeError.of("SOURCE_UNAVAILABLE", "account is unavailable", {
                        data: { problem },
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
        // create a feed for each address
        add: {
            authorize: async () => await Promise.resolve(),
            prepare: async (call) => {
                const { address } = call.input;

                return await Promise.resolve({ address, title: address, subject: null });
            },
            handle: async (call) => {
                // create the feed
                const { definition, collection, address, values } = call.input;
                const [created] = await call.mutate(call.caller, [
                    feed.call("create", {
                        ...feed.in(call.scope),
                        ...FeedRecord.values.parse(values),
                    }),
                ]);

                // follow the address in it
                const object = feed.reference(created.scope, created.id);
                const parent = { parent: object, definition, collection, address };
                await call.mutate(call.caller, [
                    bridges.source.call("follow", { ...bridges.source.in(call.scope), ...parent }),
                ]);

                return { object };
            },
        },
        // follow without the account, which only a real sign-in makes
        follow: {
            handle: async (call, next) => {
                // read the provider from its bridge
                const { loan: _loan, ...input } = call.input;
                const { packageId } = input.collection;
                const bridge = await call.read(installation).findFirst({ where: { packageId } });
                const provider = bridge === undefined ? null : appearanceOf(bridge);
                const read = { title: input.address, provider, count: 240, dueAt: call.now };

                return await next(call.with({ input: { ...input, ...read } }));
            },
        },
        // stand in for the handlers, which only the views of a package load
        poll: async (call) => await Promise.resolve(call.target),
        unfollow: (call) => call.update({ endedAt: call.now }),
    },
});

/** Records that store what a scenario gives them. */
export const record = bridges.record.implement({
    methods: {
        replace: (call) => {
            const { refusedAt = null, refusedReason = null } = call.input;

            return call.update({ refusedAt, refusedReason });
        },
    },
});

/** A reader of feeds, whose scenarios render one part at a time. */
export const reader = defineView({
    name: "reader",
    title: t.context("title")`Reader`,
    objects: [feed, entry, source, record, installation, revision],
    component: () => import("./root.tsx"),
    routes: [
        defineRoute("/entries", { collection: entry, component: () => import("./entries.tsx") }),
    ],
});
