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

/** A calendar that a person follows at a provider. */
export const calendar = defineObject(
    {
        name: "calendar",
        plural: "calendars",
        icon: "calendar",
        title: t`${plural(argument("count"), { one: "calendar", other: "calendars" })}`,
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
    (method) => ({ create: method.create({ title: t.context("action")`Connect a calendar` }) }),
);

/** Connect a calendar by an action of its own. */
export const connectCalendar = defineAction({
    name: "calendar.connect",
    title: t.context("action")`Connect a calendar`,
    icon: "link",
    input: {},
});

/** An event of a calendar. */
export const event = defineObject({
    name: "event",
    plural: "events",
    icon: "calendar-days",
    title: t`${plural(argument("count"), { one: "event", other: "events" })}`,
    scope: [principal.space],
    fields: {
        /** The title. */
        title: field.string().labeled(t.context("label")`title`),
    },
    access: {
        permissions: { read: through("parent", "read"), write: through("parent", "write") },
    },
    traits: [nested({ in: calendar, delete: "cascade", add: "write" }), presentable({})],
});

/** A calendar at a provider. */
const CalendarRecord = defineRecord({
    name: "calendar",
    values: schema.object({
        /** The name. */
        name: schema.string(),
    }),
});

/** What fills a calendar. */
export const calendarSource = defineSource({
    name: "calendar",
    object: calendar,
    record: CalendarRecord,
    fields: ["name"],
});

/** What fills a calendar, with a dialog that an action without a method opens. */
export const connectedSource = defineSource({
    name: "connected",
    action: connectCalendar,
    object: calendar,
    record: CalendarRecord,
    fields: ["name"],
});

/** The collection of the calendars in an account. */
export const CALENDARS = CalendarRecord.reference;

/** The collection of the events in a calendar. */
export const EVENTS = { ...CALENDARS, name: "event" };

/** An account at the provider, by its loan. */
interface Account {
    /** The loan. */
    readonly loan: string;
    /** The title. */
    readonly title: string;
    /** The calendars. */
    readonly calendars: readonly string[];
    /** The problem of reading it, absent for none. */
    readonly problem?: bridges.SourceProblem;
}

/** The accounts at the provider, by their loan, each with its calendars. */
const ACCOUNTS: readonly Account[] = [
    {
        loan: "loan-01a2a3e4-0000-7000-8000-0000000000a1",
        title: "ada@example.org",
        calendars: ["ada@example.org"],
    },
    {
        loan: "loan-01a2a3e4-0000-7000-8000-0000000000a2",
        title: "team@example.org",
        calendars: ["Work", "Holidays"],
    },
    {
        loan: "loan-01a2a3e4-0000-7000-8000-0000000000a3",
        title: "old@example.org",
        calendars: [],
        problem: "Unauthorized",
    },
    {
        loan: "loan-01a2a3e4-0000-7000-8000-0000000000a4",
        title: "press@example.org",
        calendars: Array.from({ length: 30 }, (_each, index) => `Calendar ${index + 1}`),
    },
    { loan: "loan-01a2a3e4-0000-7000-8000-0000000000a5", title: "new@example.org", calendars: [] },
    {
        loan: "loan-01a2a3e4-0000-7000-8000-0000000000a6",
        title: "away@example.org",
        calendars: [],
        problem: "Unreachable",
    },
    {
        loan: "loan-01a2a3e4-0000-7000-8000-0000000000a7",
        title: "odd@example.org",
        calendars: [],
        problem: "Invalid",
    },
];

/** The name of a bridge that has the accounts. */
export const CONNECTED_BRIDGE = "connected";

/** The name of a bridge whose account has one calendar. */
export const SINGLE_BRIDGE = "single";

/** The name of a bridge whose account needs a new sign-in. */
export const EXPIRED_BRIDGE = "expired";

/** The name of a bridge whose account has more calendars than one page. */
export const LONG_BRIDGE = "long";

/** The name of a bridge whose account has no calendars. */
export const EMPTY_BRIDGE = "blank";

/** The name of a bridge whose provider does not answer. */
export const AWAY_BRIDGE = "away";

/** The name of a bridge that cannot read its account. */
export const ODD_BRIDGE = "odd";

/** The name of a bridge beside which the universe bridges none. */
export const LAST_BRIDGE = "last";

/** The name of a bridge beside which nobody can read the bridges. */
export const ALONE_BRIDGE = "alone";

/** The name of a bridge of public addresses. */
export const PUBLIC_BRIDGE = "public";

/** The address of a calendar that has a name. */
export const PUBLIC_ADDRESS = "https://school.example.org/calendar.ics";

/** The bridge that the universe bridges to a space without one. */
const OFFER: bridges.BridgePackage = {
    package: {
        packageId: calendar.package.id,
        type: "package",
        scope: "space-01a29d3d-60cf-7055-8653-4898ee74b0b1",
        id: "package-01a29d3d-60cf-7055-8653-4898ee74b0a1",
    },
    title: "Google",
    description: t`Calendars and email.`,
    icon: { icon: "logo/google" },
    publisher: "example",
    isPublic: false,
};

/** The accounts of each bridge, by its name. */
const BRIDGES: ReadonlyMap<string, readonly Account[]> = new Map([
    [CONNECTED_BRIDGE, ACCOUNTS.slice(0, 2)],
    [SINGLE_BRIDGE, ACCOUNTS.slice(0, 1)],
    [EXPIRED_BRIDGE, ACCOUNTS.slice(2, 3)],
    [LONG_BRIDGE, ACCOUNTS.slice(3, 4)],
    [EMPTY_BRIDGE, ACCOUNTS.slice(4, 5)],
    [AWAY_BRIDGE, ACCOUNTS.slice(5, 6)],
    [ODD_BRIDGE, ACCOUNTS.slice(6)],
]);

/** Report whether an installation is a bridge with a provider. */
function isKnown({ name }: Pick<Installation, "name">): boolean {
    return name !== LAST_BRIDGE && name !== ALONE_BRIDGE;
}

/** Describe how the provider of a bridge appears. */
function appearanceOf({
    scope,
    id,
    title,
    icon,
    name,
}: Pick<Installation, "scope" | "id" | "title" | "icon" | "name">): bridges.ProviderAppearance {
    return {
        installation: installation.reference(scope, id),
        title: title ?? name,
        icon: icon ?? { icon: "calendar" },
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
                    providers: installed.filter(isKnown).map((bridge) => ({
                        ...appearanceOf(bridge),
                        packageId: bridge.packageId,
                        borrower: installation.reference(call.scope, bridge.id),
                        follower: installation.reference(call.scope, bridge.id),
                        publisher: "example",
                        ...(bridge.name === PUBLIC_BRIDGE
                            ? {
                                  account: null,
                                  collections: [{ collection: EVENTS, of: null, isPublic: true }],
                              }
                            : {
                                  account: {
                                      issuer: "https://accounts.example.org",
                                      resource: "https://calendars.example.org",
                                      scopes: ["calendars"],
                                  },
                                  collections: [
                                      { collection: CALENDARS, of: null, isPublic: false },
                                      { collection: EVENTS, of: CALENDARS, isPublic: false },
                                  ],
                              }),
                        loans: (BRIDGES.get(bridge.name) ?? []).map((account) => ({
                            loan: loan.reference(call.scope, account.loan),
                            title: account.title,
                        })),
                    })),
                };
            },
            handle: async (call) => await Promise.resolve(call.prepared),
        },
        bridges: {
            authorize: async () => await Promise.resolve(),
            prepare: async (call) => {
                // bridge the bridge to a space without one
                const installed = await call.read(installation).findMany({});
                if (installed.some(({ name }) => name === ALONE_BRIDGE)) {
                    throw BridgeError.of("SOURCE_UNAVAILABLE", "universe is unavailable", {
                        data: { problem: "Unreachable" },
                    });
                }

                return {
                    bridges: installed.every(({ name }) => name === PUBLIC_BRIDGE) ? [OFFER] : [],
                };
            },
            handle: async (call) => await Promise.resolve(call.prepared),
        },
        preview: {
            authorize: async () => await Promise.resolve(),
            prepare: async (call) => {
                // refuse http and a page without a calendar
                const { address, loan: lent } = call.input;
                if (lent === undefined && !address.startsWith("https://")) {
                    throw BridgeError.of("ADDRESS_INVALID", "address is invalid: must be https");
                } else if (lent === undefined && address !== PUBLIC_ADDRESS) {
                    throw BridgeError.of("SOURCE_UNAVAILABLE", "address is unavailable", {
                        data: { problem: "Invalid" },
                    });
                }

                // refuse with the problem of the account
                const account = ACCOUNTS.find((each) => each.loan === call.input.loan?.id);
                const problem = account?.problem;
                if (problem !== undefined) {
                    throw BridgeError.of("SOURCE_UNAVAILABLE", "account is unavailable", {
                        data: { problem },
                    });
                }

                // list its calendars
                const records = (account?.calendars ?? []).map((name) =>
                    CalendarRecord.record(name, { name }),
                );

                return await Promise.resolve({
                    root: lent === undefined ? { name: "School holidays" } : null,
                    records,
                    deleted: "unknown" as const,
                    unreadable: [],
                    isCreatable: false,
                    next:
                        account?.title === "press@example.org"
                            ? { kind: "page" as const, cursor: "2" }
                            : { kind: "later" as const, cursor: null },
                    interval: null,
                });
            },
            handle: async (call) => {
                const { root, records, unreadable, next } = call.prepared;
                const hasMore = next.kind === "page";

                return await Promise.resolve({ root, records, unreadable, hasMore });
            },
        },
        // create a calendar for each address
        add: {
            authorize: async () => await Promise.resolve(),
            prepare: async (call) => {
                const { address } = call.input;

                return await Promise.resolve({ address, title: address, subject: null });
            },
            handle: async (call) => {
                // create the calendar
                const { definition, collection, address, values } = call.input;
                const [created] = await call.mutate(call.caller, [
                    calendar.call("create", {
                        ...calendar.in(call.scope),
                        ...CalendarRecord.values.parse(values),
                    }),
                ]);

                // follow the address in it
                const object = calendar.reference(created.scope, created.id);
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
        // stand in for the handler of a view
        refresh: (call) => call.update({ dueAt: call.now }),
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

/** A reader of calendars. */
export const reader = defineView({
    name: "reader",
    title: t.context("title")`Reader`,
    objects: [calendar, event, source, record, installation, revision],
    component: () => import("./root.tsx"),
    routes: [
        defineRoute("/events", { collection: event, component: () => import("./events.tsx") }),
    ],
});
