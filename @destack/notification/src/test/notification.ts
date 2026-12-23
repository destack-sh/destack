import { Role } from "@destack/access";
import type { Crypto, Environment } from "@destack/environment";
import * as account from "@destack/account/object";
import accountPackage from "@destack/account/package";
import type { TestPerson } from "@destack/account/test";
import { and, asc, eq, type SQL, Table } from "@destack/db";
import type { Simulation, SimulatedClock } from "@destack/environment/simulation";
import { CatalogSource, type LocaleTag } from "@destack/locale";
import { type TestMailAnswer, TestMailTransport } from "@destack/mail/test";
import { mailConnector } from "@destack/mail/transport";
import { MAIL_PROVIDER, subscribeBrowser, TestMessage, type Browser } from "@destack/message/test";
import { message, SENT_CONDITION } from "@destack/message/object";
import { MethodCall, receipt, ViewSource } from "@destack/object";
import objectPackage from "@destack/object/package";
import { implementPackage } from "@destack/object/server";
import { testBuild, type TestCaller } from "@destack/object/test";
import type { BuildReader } from "@destack/package/manifest";
import { type Identifier, present, schema } from "@destack/schema";
import type { Setting } from "@destack/setting";
import { describeSetting } from "@destack/setting/inspect";
import settingPackage from "@destack/setting/package";
import { ids, TestPackage, TestSpace, type TestSpaceOptions } from "@destack/machine/test";
import { type Call, type ObjectReference, RequestId, type Subject } from "@destack/sync";
import { testHost } from "@destack/test/host";
import germanCatalog from "../../locale/de.json" with { type: "json" };
import { Inbox } from "../notification/inbox.ts";
import { ENGINE_RULES } from "../server/server.ts";
import { notice, Notification, notification, subscription, summary } from "../object/index.ts";
import notificationPackage from "../package.ts";
import { NotificationServer } from "../server/server.ts";
import {
    allowed,
    delivery,
    email,
    off,
    quietAllowed,
    quietHours,
    summaryChannels,
    summaryTimes,
    timeSensitive,
} from "../setting/setting.ts";
import {
    agenda,
    document,
    draft,
    folder,
    journal,
    meeting,
    notesPackage,
    notesServer,
    openNotesBuild,
    outline,
} from "./notes.ts";

/** When the fixture's world starts: Monday 28 September 2026, 10:00 UTC, noon in Zurich. */
const START = Date.UTC(2026, 8, 28, 10, 0);

/** The origin of the push service the people's browsers subscribe at. */
export const PUSH_ORIGIN = "https://push.example";

/** The port HTTPS origins listen at (RFC 9110 4.2.2). */
const HTTPS_PORT = 443;

/** The status a push service answers an accepted push with (RFC 8030 5). */
const CREATED = 201;

/** The status a push service answers a forgotten subscription with (RFC 8030 7.3). */
const GONE = 410;

/** The time a jump runs before its target: two 10 s feed heartbeats, inside access's 30 s lag. */
const CATCH_UP_MILLISECONDS = 20_000;

/** The types a person's home serves, which calls address in the home. */
const HOME_TYPES: ReadonlySet<string> = new Set([
    notification.name,
    summary.name,
    receipt.name,
    message.name,
]);

/** The people the tests act as and notify, each signed in under their name. */
export const PEOPLE = ["alice", "bob", "carol", "dave", "erin"] as const;

/** A person the tests act as and notify. */
export type Person = (typeof PEOPLE)[number];

/** A person's personal home, served beside the space. */
export interface TestHome {
    /** The hosted home. */
    readonly space: TestSpace;
    /** The person's caller in the home, with their client's tokens. */
    readonly caller: TestCaller;
}

/** A push a browser's push service received. */
export interface TestPush {
    /** The subscription URL it went to. */
    readonly url: string;
    /** The urgency header. */
    readonly urgency: string;
    /** The lifetime header, in seconds. */
    readonly ttl: number;
    /** The topic header. */
    readonly topic: string;
    /** The encrypted body. */
    readonly body: Uint8Array<ArrayBuffer>;
}

/** A push service on a simulated network, storing each push and forgetting some subscriptions. */
export class TestPushService {
    /** The pushes received, in order. */
    readonly requests: TestPush[] = [];
    /** The subscription URLs the service forgot. */
    readonly gone = new Set<string>();

    /** Listen at the push origin of a simulation's network, as its own node. */
    static listen(simulation: Simulation): TestPushService {
        // answer each push at the origin's host as a node of that name
        const service = new TestPushService();
        const { hostname } = new URL(PUSH_ORIGIN);
        simulation.network.server(hostname).http({
            hostname,
            port: HTTPS_PORT,
            fetch: (request) => service.#receive(request),
        });

        return service;
    }

    /** Store a push with its headers, answering a forgotten subscription as gone. */
    async #receive(request: Request): Promise<Response> {
        const { url, headers } = request;
        this.requests.push({
            url,
            urgency: present(headers.get("Urgency"), "the urgency"),
            ttl: Number(present(headers.get("TTL"), "the lifetime")),
            topic: present(headers.get("Topic"), "the topic"),
            body: await request.bytes(),
        });

        return new Response(null, { status: this.gone.has(url) ? GONE : CREATED });
    }
}

/** A space with the documents application and notifications, and five people with their homes. */
export class TestNotification implements AsyncDisposable {
    /** The space holding the documents and their notifications. */
    readonly space: TestSpace;
    /** The clock the servers read. */
    readonly clock: SimulatedClock;
    /** The people the tests act as, signed in at the universe. */
    readonly people: Readonly<Record<Person, TestPerson>>;
    /** The people's hosted homes, each served on first use. */
    readonly #hosted: ReadonlyMap<Person, TestSpace>;
    /** The homes opened so far, by person. */
    readonly #homes = new Map<Person, Promise<TestHome>>();
    /** Every space the world hosts, by identifier. */
    readonly #spaces: ReadonlyMap<Identifier<"space">, TestSpace>;
    /** The other spaces opened so far, such as the account's home. */
    readonly #others: TestHome[] = [];
    /** The mail transport the homes' messages send through. */
    readonly mails: TestMailTransport;
    /** The push service the people's browsers subscribe at. */
    readonly pushes: TestPushService;
    /** The space's selection, which every call of its types spreads. */
    readonly scope = { spaceId: ids.space };
    /** Each person's caller in the space, with their client's tokens. */
    readonly #callers: Readonly<Record<Person, TestCaller>>;

    /** The world the space's servers run in, its store's. */
    get environment(): Environment {
        return this.space.environment;
    }

    /** Open the space, its people and their homes. */
    private constructor(fields: {
        readonly space: TestSpace;
        readonly people: Readonly<Record<Person, TestPerson>>;
        readonly hosted: ReadonlyMap<Person, TestSpace>;
        readonly spaces: ReadonlyMap<Identifier<"space">, TestSpace>;
        readonly mails: TestMailTransport;
        readonly pushes: TestPushService;
    }) {
        // store the space, its people, their homes and the outside systems
        this.space = fields.space;
        this.clock = fields.space.simulation.clock;
        this.people = fields.people;
        this.#hosted = fields.hosted;
        this.#spaces = fields.spaces;
        this.mails = fields.mails;
        this.pushes = fields.pushes;
        this.#callers = {
            alice: fields.space.person(fields.people.alice),
            bob: fields.space.person(fields.people.bob),
            carol: fields.space.person(fields.people.carol),
            dave: fields.space.person(fields.people.dave),
            erin: fields.space.person(fields.people.erin),
        };
    }

    /** Serve the space with its people's homes, mails answering in turn. */
    static async open(
        options: {
            /** The people of one page of an audience, the server's default when absent. */
            readonly batch?: number;
            /** The answers the mail transport gives in turn, every email sent when absent. */
            readonly mails?: readonly TestMailAnswer[];
        } = {},
    ): Promise<TestNotification> {
        // copy the fixture's world with the mail bound to the transport and the notifications batched as asked
        const { batch } = options;
        const mails = new TestMailTransport(options.mails);
        const servers = SPACE_OPTIONS.servers.map((server) =>
            batch === undefined || server.package.id !== notificationPackage.id
                ? server
                : implementPackage(
                      notificationPackage,
                      new NotificationServer({ batch }).definition(),
                  ),
        );
        const { space, spaces } = await TestSpace.copy(TestNotification.fixture(), {
            ...SPACE_OPTIONS,
            servers,
            connectors: [mailConnector(MAIL_PROVIDER, mails)],
        });

        // serve the space beside the push service, finding each person's hosted home
        const pushes = TestPushService.listen(space.simulation);
        await space.serve();
        const person = (name: Person) => space.universe.person(TestNotification.#email(name));
        const people = {
            alice: person("alice"),
            bob: person("bob"),
            carol: person("carol"),
            dave: person("dave"),
            erin: person("erin"),
        };
        const hosted = new Map(
            PEOPLE.map((name) => [
                name,
                present(
                    [...spaces.values()].find((each) => each.owner.id === people[name].id),
                    `the home of ${name}`,
                ),
            ]),
        );

        return new TestNotification({ space, people, hosted, spaces, mails, pushes });
    }

    /** Read notification as a package a space installs, with message beside it. */
    static async packages(crypto: Crypto): Promise<TestPackage[]> {
        return [
            await TestMessage.package(crypto),
            {
                handle: notificationPackage,
                build: await TestNotification.build(crypto),
                server: implementPackage(
                    notificationPackage,
                    new NotificationServer({}).definition(),
                ),
                connectors: [],
                providers: [],
            },
        ];
    }

    /** Write the notification build: its package, its settings and German catalog. */
    static build(crypto: Crypto): Promise<BuildReader> {
        return testBuild(notificationPackage, crypto, {
            declared: [
                ...[
                    allowed,
                    delivery,
                    timeSensitive,
                    off,
                    quietHours,
                    quietAllowed,
                    summaryTimes,
                    summaryChannels,
                    email,
                ].map((declared) => ({
                    kind: "setting",
                    kindPackageId: settingPackage.id,
                    name: declared.name,
                    description: describeSetting(declared),
                })),
                ...ENGINE_RULES.map((declared) => ({
                    kind: "notification",
                    kindPackageId: notificationPackage.id,
                    name: declared.name,
                    description: declared.describe(),
                })),
            ],
            files: new Map([
                [
                    "locale/de.json",
                    new TextEncoder().encode(
                        JSON.stringify(CatalogSource.compile(CatalogSource.parse(germanCatalog))),
                    ),
                ],
            ]),
        });
    }

    /** Define the fixture of the fixture's world, which every test copies. */
    static fixture() {
        return TestSpace.fixture(SPACE_OPTIONS, {
            name: "notification",
            value: schema.null(),
            spaces: [
                { id: ids.space, account: ids.account, name: "space" },
                { id: account.Account.home(ids.account), account: ids.account, name: "home" },
                ...PEOPLE.map((name) => ({ home: TestNotification.#email(name) })),
            ],
            write: (space, _directory, spaces) => TestNotification.#write(space, spaces),
        });
    }

    /** Install the packages in the space and each home, and relate the people as guests. */
    static async #write(
        space: TestSpace,
        spaces: ReadonlyMap<Identifier<"space">, TestSpace>,
    ): Promise<null> {
        // install each package in dependency order
        await space.serve();
        for (const installed of PACKAGES) {
            await space.install(installed.build);
        }

        // install the messages and notifications in each person's home
        for (const home of spaces.values()) {
            if (home.id !== space.id) {
                await home.serve();
                for (const installed of HOME_PACKAGES) {
                    await home.install(installed.build);
                }
            }
        }

        // serve again
        await space.serve();

        // name each person and invite them as a guest
        for (const name of PEOPLE) {
            const person = space.universe.person(TestNotification.#email(name));
            await person.client(accountPackage).user.update({
                id: person.id,
                name,
            });
            await TestNotification.#relate(space, person, { relation: "guest" });
        }

        // let them create in the space and own it, by a role that reads nothing
        const subjects = PEOPLE.map(
            (name) => space.universe.person(TestNotification.#email(name)).subject,
        );
        const created = [document, folder, draft, journal, outline, meeting, agenda].map((object) =>
            object.permission("create"),
        );
        await space.role("author", [account.space.permission("list"), ...created], subjects);

        // wait for the people's profiles
        await space.simulation.idle();

        return null;
    }

    /** Address a person by name. */
    static #email(name: Person): string {
        return `${name}@example.test`;
    }

    /** Read a person as a principal. */
    subject(person: Person): Subject {
        return this.people[person].subject;
    }

    /** Serve a person's home, which must run before anything it does falls due. */
    home(person: Person): Promise<TestHome> {
        // serve each home once
        const known = this.#homes.get(person);
        if (known !== undefined) {
            return known;
        }
        const space = present(this.#hosted.get(person), `the home of ${person}`);
        const home = (async () => {
            await space.serve();

            return { space, caller: space.person(this.people[person]) };
        })();
        this.#homes.set(person, home);

        return home;
    }

    /** Serve another space of the world, such as the account's home, until the fixture closes. */
    async serve(id: Identifier<"space">): Promise<void> {
        const space = present(this.#spaces.get(id), `the hosted space ${id}`);
        await space.serve();
        this.#others.push({ space, caller: space.person(space.owner) });
    }

    /** Read a person's home's selection, which the calls of the home's types spread. */
    homeScope(person: Person): { readonly spaceId: Identifier<"space"> } {
        return { spaceId: present(this.#hosted.get(person), `the home of ${person}`).id };
    }

    /** Call as a person through their client's tokens, in their home for its types. */
    async call<Result>(person: Person, called: Call<Result>): Promise<Result> {
        // find the called procedure on the person's client of the type's package, in the store serving it
        const home = HOME_TYPES.has(called.type.type) ? await this.home(person) : undefined;
        const space = home?.space ?? this.space;
        const caller = home?.caller ?? this.#callers[person];
        const { type, handle } = present(space.type(called.type), "the called type");
        const client: unknown = Reflect.get(caller.client(handle), type.name);
        const procedure: unknown = Reflect.get(Object(client), called.method);
        if (typeof procedure !== "function") {
            throw new TypeError(`${type.name} has no method '${called.method}'`);
        }

        // address a get's object by its identifier and scope, as the collection reads it
        const input = schema.jsonObject().parse(called.input);
        const field = type.route.field;
        const reference = () => ({
            id: schema.string().parse(input["id"]),
            ...(field === undefined ? {} : { scope: schema.string().parse(input[field]) }),
        });

        // pass any other method its input, naming a mutation's request
        const isMutation = type.method(called.method).mutates;
        const named = isMutation ? { requestId: RequestId.create(this.environment) } : {};
        const argument = called.method === "get" ? reference() : { ...input, ...named };
        const answered: unknown = await Reflect.apply(procedure, undefined, [argument]);

        // read the answer as the method's result, parsed by its output schema
        const [result] = MethodCall.results([type], [called], [answered]);

        return result;
    }

    /** Make a person a member reading the space: its owner relates them as a viewer. */
    async join(person: Person): Promise<void> {
        await TestNotification.#relate(this.space, this.people[person], {
            role: Role.VIEWER,
        });
        await this.simulation.idle();
    }

    /** Relate a person to the space at the universe as its owner, as a guest or a viewer. */
    static async #relate(
        space: TestSpace,
        person: TestPerson,
        given: { readonly relation: "guest" } | { readonly role: ObjectReference },
    ): Promise<void> {
        await space.owner.client(objectPackage).relationship.create({
            object: account.space.reference(space.account, space.id),
            ...given,
            subject: person.subject,
        });
    }

    /** Set a person's time zone or language on their profile, as they edit it. */
    async contact(
        person: Person,
        profile: { readonly timeZone?: string; readonly locale?: LocaleTag },
    ): Promise<void> {
        const signedIn = this.people[person];
        await signedIn.client(accountPackage).user.update({
            id: signedIn.id,
            ...profile,
        });
    }

    /** Set a person's value of a setting in their own scope, as they choose it. */
    async set<Value extends schema.Schema>(
        person: Person,
        declared: Setting<Value>,
        value: schema.Infer<Value>,
        place: Parameters<Setting<Value>["write"]>[1] = {},
    ): Promise<void> {
        const signedIn = this.people[person];
        await signedIn.client(settingPackage).setting.create({
            scope: signedIn.id,
            ...declared.write(value, place),
        });
    }

    /** Read the native client a person signed in with, which shows their desktop notifications. */
    client(person: Person): Identifier<"client"> {
        return this.people[person].clientId;
    }

    /** Sign another desktop client of a person in at their account, answering the client. */
    async desktop(person: Person): Promise<Identifier<"client">> {
        const signedIn = this.people[person];
        const created = await signedIn.client(accountPackage).client.create({
            scope: signedIn.id,
            name: "Desktop",
            kind: "native",
        });

        return created.id;
    }

    /** Subscribe a person's browser to pushes at a path of the push service. */
    async browser(
        person: Person,
        path: string,
    ): Promise<{
        readonly id: Identifier<"client">;
        readonly url: string;
        readonly browser: Browser;
    }> {
        // create the person's browser client at their account, and store its subscription
        const signedIn = this.people[person];
        const clients = signedIn.client(accountPackage).client;
        const browser = await subscribeBrowser(this.environment);
        const created = await clients.create({
            scope: signedIn.id,
            name: "Browser",
            kind: "browser",
        });
        const url = `${PUSH_ORIGIN}${path}`;
        await clients.subscribe({
            scope: signedIn.id,
            id: created.id,
            push: { url, keys: browser.keys },
        });

        return { id: created.id, url, browser };
    }

    /** Revoke one of a person's clients at their account, as they sign it out. */
    async revoke(person: Person, id: Identifier<"client">): Promise<void> {
        const signedIn = this.people[person];
        await signedIn.client(accountPackage).client.revoke({
            scope: signedIn.id,
            id,
        });
    }

    /** Read the space's subscriptions, by creation order. */
    async subscriptions() {
        const { table } = subscription;

        const rows = await this.space.database
            .select()
            .from(table)
            .where(eq(table.scope, this.scope.spaceId))
            .orderBy(asc(table.createdAt), asc(table.id));

        return rows.map((row) => Table.record(table, row));
    }

    /** Read the space's notices, by recipient and creation order. */
    async notices() {
        return await this.#notices(eq(notice.table.scope, this.scope.spaceId));
    }

    /** Read a person's notices in the space, by creation order. */
    async noticesOf(person: Person) {
        const { table } = notice;

        return await this.#notices(
            and(
                eq(table.scope, this.scope.spaceId),
                eq(table.recipientId, this.subject(person).id),
            ),
        );
    }

    /** Read the notices a condition selects, by recipient and creation order. */
    async #notices(where: SQL) {
        const { table } = notice;
        const rows = await this.space.database
            .select()
            .from(table)
            .where(where)
            .orderBy(asc(table.recipientId), asc(table.createdAt), asc(table.id));

        return rows.map((row) => Table.record(table, row));
    }

    /** Read a person's inbox: their home's notifications, notice replicas and receipts. */
    async inbox(person: Person): Promise<Inbox> {
        // read the home's notifications and receipts through its store's relations
        const { space } = await this.home(person);
        const { database } = space;
        const store = await space.store();
        const collections = ViewSource.collections(
            { notification, notice, receipt },
            store.relations,
            (table) => database.snapshot().read(table),
            () => ({
                subject: space.owner.subject,
                scope: space.id,
                moment: { now: this.clock.now(), timeZone: "UTC" },
                installation: undefined,
            }),
        );
        const rows = await collections.notification.findMany({ with: { notice: true } });
        const receipts = await collections.receipt.findMany({});

        return new Inbox(rows, receipts, this.clock.now());
    }

    /** Read a person's messages of a notification, by channel. */
    async messages(person: Person, id: string) {
        const { database } = (await this.home(person)).space;
        const rows = await database.select().from(message.table);

        return rows
            .map((row) => Table.record(message.table, row))
            .filter((row) => Notification.from(row) === id)
            .map((row) => ({
                to: row.to,
                status: row.status,
                reason: row.conditions[SENT_CONDITION]?.reason ?? null,
            }))
            .toSorted((left, right) => left.to.channel.localeCompare(right.to.channel));
    }

    /** The simulation running the space's world. */
    get simulation(): Simulation {
        return this.space.simulation;
    }

    /** Move the world on by some minutes, then run what fell due. */
    wait(minutes: number): Promise<void> {
        return this.reach(this.clock.now() + minutes * 60_000);
    }

    /** Jump the world to a time, running its last moments so the follows catch up. */
    async reach(at: number): Promise<void> {
        // jump to a moment before the time, then run the rest on time
        const catchingUp = Math.max(this.clock.now(), at - CATCH_UP_MILLISECONDS);
        await this.simulation.jump(catchingUp);
        await this.simulation.run(at);
    }

    /** List the homes and other spaces opened so far. */
    async #served(): Promise<TestHome[]> {
        return [...(await Promise.all(this.#homes.values())), ...this.#others];
    }

    /** Close the homes and the space. */
    async [Symbol.asyncDispose](): Promise<void> {
        for (const home of await this.#served()) {
            await home.space[Symbol.asyncDispose]();
        }
        await this.space[Symbol.asyncDispose]();
        await this.space[Symbol.asyncDispose]();
    }
}

/** The packages the space installs in dependency order: messages, notifications, documents. */
export const PACKAGES: readonly TestPackage[] = [
    ...(await TestNotification.packages(testHost().crypto)),
    {
        handle: notesPackage,
        build: await openNotesBuild(
            testHost().crypto,
            await TestNotification.build(testHost().crypto),
        ),
        server: notesServer,
        connectors: [],
        providers: [],
    },
];

/** The packages each person's home installs: messages and notifications. */
const HOME_PACKAGES = PACKAGES.filter((each) => each.handle !== notesPackage);

/** The world the fixture's tests copy: its packages, shipped servers and builds, and start. */
const SPACE_OPTIONS = {
    ...TestPackage.options(PACKAGES),
    start: START,
} satisfies TestSpaceOptions;
