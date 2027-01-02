import type { ExportReference, RunImport } from "@destack/object/workload";
import {
    accessGrant,
    accessRelationship,
    AccessContext,
    Caller,
    installedPackage,
    permission,
    type Permission,
    principal,
    Role,
    subjectSet,
    through,
    union,
} from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { Account, space } from "@destack/account/object";
import { connection, loan } from "@destack/connection/object";
import connectionPackage from "@destack/connection/package";
import { blobPackTable, eq, sql, Table, TABLE } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { TaskGroup } from "@destack/environment";
import { Failure } from "@destack/error";
import { InstallationError } from "@destack/installation/error";
import installationPackage from "@destack/installation/package";
import { Markdown } from "@destack/object/markdown";
import { describeWebhook } from "@destack/object/inspect";
import objectPackage from "@destack/object/package";
import { argument, plural, t } from "@destack/locale";
import {
    authored,
    CallError,
    comment,
    defineObject,
    defineWebhook,
    field,
    file,
    nested,
    ObjectFile,
    type ObjectOf,
    type ObjectType,
    Package,
    PackageMount,
    RICH_TEXT,
    shareable,
    TextSpan,
    TokenSignature,
    trashable,
    WEBHOOK_KIND,
} from "@destack/object";
import { defineServer } from "@destack/object/server";
import {
    installation,
    testInstalled,
    testLocal,
    TestObjectStore,
    testServerContext,
    worldTelemetry,
} from "@destack/object/test";
import { PackageVersion } from "@destack/package";
import { MemoryBuild } from "@destack/package/manifest";
import {
    Identifier,
    type JsonObject,
    JsonValue,
    nth,
    present,
    schema,
    Uuid,
} from "@destack/schema";
import { type Call, type ObjectReference, RequestId, Scope } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import {
    type CollectionContext,
    type ProviderClient,
    type ProviderResponse,
    COLLECTION_KIND,
    defineCollection,
    defineSource,
    SOURCE_KIND,
    SourceDescription,
    type Write,
    type WatchInput,
} from "../declare/index.ts";
import { Creation, source, record } from "../object/index.ts";
import { CLIENT_INTERVAL, WAKE_BURST, WAKE_INTERVAL, WATCHED_INTERVAL } from "../object/source.ts";
import bridgePackage from "../package.ts";
import { RecordFile, defineRecord, RecordKey } from "../record/index.ts";
import { controlSource } from "./control.ts";
import { recordServer } from "./load.ts";
import { Provider, type ProviderEnvironment } from "./provider.ts";
import { SourceWebhook } from "./webhook.ts";
import recordHandler from "../object/record.handler.ts";
import sourceHandler from "../object/source.handler.ts";
import { sourceServer } from "./source.ts";

/** The person who follows. */
const ADA = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000001");

/** Another person. */
const BOB = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000002");

/** The space. */
const SPACE = space.reference(Scope.universe.id, "space-01996ab0-0000-7000-8000-000000000330");

/** The installation of the app. */
const APP = schema
    .identifier("installation")
    .parse("installation-01996ab0-0000-7000-8000-0000000000aa");

/** The installation of the bridge. */
const BRIDGE = schema
    .identifier("installation")
    .parse("installation-01996ab0-0000-7000-8000-0000000000bb");

/** The installations of a space. */
const { installation: stored } = installationPackage.objects;

/** The revisions of objects. */
const { revision: history } = objectPackage.objects;

/** A minute in milliseconds. */
const MINUTE = 60_000;

/** An hour in milliseconds. */
const HOUR = 60 * MINUTE;

/** The grant of an app. */
const GRANT = schema.identifier("grant").parse("grant-01996ab0-0000-7000-8000-0000000000cc");

/** A package without an installation. */
const AGENDA_MISSING = PackageVersion.shape.id.parse(
    "package-01996ab0-0000-7000-8000-0000000000d9",
);

/** The host of the file. */
const HOST = "holidays.example.org";

/** The package of the app. */
const AGENDA = {
    package: PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000a9",
        name: "@example/agenda",
        version: "2026.10.0",
    }),
};

/** The package of the bridge. */
const FILES = {
    package: PackageVersion.parse({
        id: "package-01996ab0-0000-7000-8000-0000000000b9",
        name: "@example/files",
        version: "2026.10.0",
    }),
};

/** An agenda of the app. */
const agenda = defineObject(
    {
        name: "agenda",
        plural: "agendas",
        title: t`${plural(argument("count"), { one: "agenda", other: "agendas" })}`,
        scope: space,
        fields: { name: field.string().labeled(t.context("label")`name`) },
        attachments: [comment.attach({ by: "comment" })],
        access: { permissions: {} },
        traits: [shareable({}), authored({ by: "write" }), trashable({ by: "write" })],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
        list: method.list(),
    }),
    AGENDA,
);

/** Access through the parent. */
const BELOW = {
    permissions: { read: through("parent", "read"), write: through("parent", "write") },
} as const;

/** An entry in an agenda. */
const entry = defineObject(
    {
        name: "entry",
        plural: "entries",
        title: t`${plural(argument("count"), { one: "entry", other: "entries" })}`,
        scope: space,
        fields: {
            // hide the title from the history
            title: field
                .string()
                .guard({ read: "write" })
                .labeled(t.context("label")`title`),
            notes: field.text(RICH_TEXT).labeled(t.context("label")`notes`),
            place: field
                .string()
                .optional()
                .labeled(t.context("label")`place`),
            topic: field
                .string()
                .optional()
                .labeled(t.context("label")`topic`),
            follows: field
                .reference((): ObjectType => entry)
                .local()
                .optional()
                .labeled(t.context("label")`follows`),
        },
        access: BELOW,
        traits: [
            nested({ in: agenda, add: "write", delete: "trash", move: "write" }),
            authored({ by: "write" }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
        list: method.list(),
    }),
    AGENDA,
);

/** A guest of an entry, which only the store writes. */
const guest = defineObject(
    {
        name: "guest",
        plural: "guests",
        title: t`${plural(argument("count"), { one: "guest", other: "guests" })}`,
        scope: space,
        fields: { address: field.string().labeled(t.context("label")`address`) },
        access: BELOW,
        traits: [nested({ in: entry, add: "write", delete: "trash" }), authored({ by: "write" })],
    },
    (method) => ({
        create: method.create({ permission: "write", visibility: "package" }),
        update: method.update({ permission: "write", visibility: "package" }),
        list: method.list(),
    }),
    AGENDA,
);

/** A conversation in an agenda. */
const conversation = defineObject(
    {
        name: "conversation",
        plural: "conversations",
        title: t`${plural(argument("count"), { one: "conversation", other: "conversations" })}`,
        scope: space,
        fields: { topic: field.string().labeled(t.context("label")`topic`) },
        access: BELOW,
        traits: [
            nested({ in: agenda, add: "write", delete: "trash" }),
            authored({ by: "write" }),
            trashable({ by: "write" }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write" }),
        list: method.list(),
    }),
    AGENDA,
);

/** A letter of an agenda with a planned time, in no conversation until sent. */
const letter = defineObject(
    {
        name: "letter",
        plural: "letters",
        title: t`${plural(argument("count"), { one: "letter", other: "letters" })}`,
        scope: space,
        fields: {
            agenda: field
                .reference(agenda, { delete: "cascade" })
                .local()
                .immutable()
                .labeled(t.context("label")`agenda`),
            text: field.string().labeled(t.context("label")`text`),
            page: field.file().optional().hidden(),
            pictures: field.json(schema.array(RecordFile)).default([]).hidden(),
            answers: field
                .reference((): ObjectOf<{ identity: "letter" }> => letter, { delete: "null" })
                .local()
                .optional()
                .labeled(t.context("label")`answers`),
            isQuoted: field
                .boolean()
                .default(false)
                .labeled(t.context("label")`quoted`),
            state: field
                .enum({
                    draft: { title: t.context("option")`Draft` },
                    sent: { title: t.context("option")`Sent` },
                })
                .default("draft")
                .labeled(t.context("label")`state`),
            sendAt: field
                .time()
                .optional()
                .labeled(t.context("label")`send at`),
        },
        access: {
            permissions: {
                list: permission("read"),
                read: through("agenda", "read"),
                write: union(
                    through("agenda", "write"),
                    subjectSet(installedPackage, agenda.package.id, "installation", "chain"),
                ),
            },
        },
        attachments: [file.attach({ by: "write" })],
        traits: [
            nested({
                in: conversation,
                optional: true,
                add: "write",
                delete: "trash",
                move: "write",
            }),
            authored({ by: "write" }),
            trashable({ by: "write" }),
        ],
    },
    (method) => ({
        create: method.create({ permission: "write" }),
        update: method.update({ permission: "write", visibility: "package" }),
        edit: method.update({ permission: "write" }),
        list: method.list(),
    }),
    AGENDA,
);

/** A file at the provider. */
const ListRecord = defineRecord(
    { name: "list", values: schema.object({ name: schema.string() }) },
    FILES,
);

/** An event in a file, with a field that the app ignores. */
const EventRecord = defineRecord(
    {
        name: "event",
        values: schema.object({
            title: schema.string(),
            notes: schema.string(),
            place: schema.string().exactOptional(),
            topic: schema.string().exactOptional(),
            follows: RecordKey.nullable().exactOptional(),
        }),
    },
    FILES,
);

/** A guest of an event. */
const GuestRecord = defineRecord(
    { name: "guest", values: schema.object({ address: schema.string() }) },
    FILES,
);

/** A conversation at the provider. */
const ConversationRecord = defineRecord(
    { name: "conversation", values: schema.object({ topic: schema.string() }) },
    FILES,
);

/** A letter at the provider. */
const LetterRecord = defineRecord(
    {
        name: "letter",
        values: schema.object({
            text: schema.string(),
            state: schema.enum(["draft", "sent"]),
            page: schema.string().exactOptional(),
            pictures: schema.array(RecordFile).exactOptional(),
        }),
    },
    FILES,
);

/** The source of agendas. */
const agendaSource = defineSource(
    {
        name: "agenda",
        object: agenda,
        record: ListRecord,
        fields: ["name"],
        inside: [
            {
                object: entry,
                record: EventRecord,
                fields: ["title", "topic", "follows", { name: "notes", format: "markdown" }],
            },
            { object: guest, record: GuestRecord, fields: ["address"] },
            { object: conversation, record: ConversationRecord, fields: ["topic"] },
            {
                object: letter,
                record: LetterRecord,
                root: "agenda",
                fields: [
                    "text",
                    "state",
                    { name: "page", format: "html" },
                    { name: "pictures", format: "files" },
                ],
                createAt: "sendAt",
                include: { field: "answers", when: "isQuoted" },
            },
        ],
    },
    AGENDA,
);

/** A source of the bridge's package that fills agendas of the app. */
const mirrorSource = defineSource(
    { name: "mirror", object: agenda, record: ListRecord, fields: ["name"] },
    FILES,
);

/** The items of a file. */
const ITEMS = schema.array(
    schema.object({
        /** The key. */
        key: schema.string(),
        /** The values. */
        values: EventRecord.values,
        /** The addresses of the guests. */
        guests: schema.array(schema.string()),
        /** The position of the event among its guests. */
        event: schema.enum(["before", "after", "missing"]).exactOptional(),
        /** Whether the file has all guests of the event. */
        isWhole: schema.boolean().exactOptional(),
    }),
);
/** An item of a file. */
type Item = schema.Infer<typeof ITEMS>[number];

/** The events of a file, in full listings. */
const events = defineCollection(
    { name: "event", records: [EventRecord, GuestRecord], cursor: schema.string() },
    (method) => ({ list: method.list() }),
    FILES,
);

/** The files. */
const lists = defineCollection(
    { name: "list", records: [ListRecord] },
    (method) => ({ list: method.list() }),
    FILES,
);

/** The code for events. */
const handleEvents = events.handle({
    list: async ({ cursor }, { provider }) => {
        // request the file by version
        const { status, headers, body } = await provider.fetch("", {
            headers: cursor === null ? {} : { "if-none-match": cursor },
        });
        if (status === 304) {
            return {
                records: [],
                deleted: [],
                isCreatable: true,
                next: { kind: "later", cursor },
            };
        } else if (status !== 200) {
            throw new Error(`the file answered ${status}`);
        }

        // list each event with its guests
        const { etag } = headers;

        return {
            root: { name: "Holidays" },
            records: ITEMS.parse(JSON.parse(body)).flatMap(
                ({ key, values, guests, event = "before", isWhole = false }) => {
                    const listed = guests.map((guestAddress) => ({
                        type: GuestRecord.reference,
                        key: `${key}/${guestAddress}`,
                        parent: EventRecord.key(key),
                        values: { address: guestAddress },
                        version: null,
                        updatedAt: null,
                        fields: null,
                        isDeletable: true,
                    }));
                    const own = EventRecord.record(key, values, { isWhole });

                    return {
                        before: [own, ...listed],
                        after: [...listed, own],
                        missing: listed,
                    }[event];
                },
            ),
            deleted: etag?.startsWith('"unknown') === true ? "unknown" : "unlisted",
            isCreatable: true,
            next:
                etag !== undefined && /^"(stuck|endless)/u.test(etag)
                    ? { kind: "page", cursor: etag }
                    : { kind: "later", cursor: etag ?? null },
        };
    },
});

/** The base URL of the API. */
const API = "https://api.example.org/v1";

/** Ada's home. */
const HOME = Account.home(Account.personal(ADA));

/** The loan of Ada's account. */
const LOAN = loan.reference(HOME, "loan-01996ab0-0000-7000-8000-000000000441");

/** The loan of the same account, connected again. */
const NEW_LOAN = loan.reference(HOME, "loan-01996ab0-0000-7000-8000-000000000451");

/** The loan of another account. */
const OTHER_LOAN = loan.reference(HOME, "loan-01996ab0-0000-7000-8000-000000000452");

/** One byte more than the server reads of an answer. */
const HUGE_BYTES = 8 * 1024 * 1024 + 1;

/** The reports of the items' provider. */
const reports = defineWebhook(
    {
        name: "report",
        template: "/{source}",
        signature: new TokenSignature({ header: "x-token", id: ["x-report"] }),
    },
    FILES,
);

/** The items of an account, changed on both sides. */
const items = defineCollection(
    {
        name: "item",
        records: [EventRecord],
        account: { issuer: "https://auth.example.org", resource: API, scopes: ["items"] },
        isBusy: ({ status }) => status === 403,
        cursor: schema.string(),
        paths: ["/items/*", "/watch", "/watch/*"],
    },
    (method) => ({
        list: method.list(),
        watch: method.watch({ webhook: reports }),
        create: method.create(),
        update: method.update({ fields: ["title", "notes", "topic", "follows"] }),
        delete: method.delete(),
    }),
    FILES,
);

/** The items of an account whose client reports the changes. */
const sharedItems = defineCollection(
    {
        name: "shared",
        records: [EventRecord],
        account: { issuer: "https://auth.example.org", resource: API, scopes: ["items"] },
        interval: { minutes: 15 },
        cursor: schema.string(),
        paths: ["/items/*", "/watch"],
    },
    (method) => ({
        list: method.list(),
        watch: method.watch({ by: "client" }),
        update: method.update({ fields: ["title"] }),
    }),
    FILES,
);

/** The target of the client's webhook. */
const TOPIC = "projects/example/topics/items";

/** An item of the API. */
const ApiItem = schema.object({
    key: schema.string(),
    values: EventRecord.values,
    version: schema.number(),
    updatedAt: schema.number().exactOptional(),
    isLocked: schema.boolean(),
});
/** An item of the API. */
type ApiItem = schema.Infer<typeof ApiItem>;

/** Convert an item to a record. */
const entryOf = ({ key, values, version, updatedAt, isLocked }: ApiItem) =>
    EventRecord.record(key, values, {
        version: String(version),
        updatedAt: updatedAt ?? null,
        ...(isLocked ? { fields: [], isDeletable: false } : {}),
    });

/** Convert the API's answer to a change. */
const writeOf = ({ status, body }: ProviderResponse): Write => {
    if (status === 409 || status === 412) {
        return { kind: "conflict" };
    } else if (status === 423) {
        return { kind: "refused", reason: "readonly", message: body };
    } else if (status === 422) {
        return { kind: "refused", reason: "invalid", message: body };
    } else if (status === 204) {
        return { kind: "written", record: null };
    } else if (status === 200) {
        return { kind: "written", record: entryOf(ApiItem.parse(JSON.parse(body))) };
    } else {
        throw new TypeError(`answer is invalid: status ${status}`);
    }
};

/** The code for shared items. */
const handleShared = sharedItems.handle({
    list: async (_input, { provider }) => {
        const { body } = await provider.fetch("/items");

        return {
            records: schema.array(ApiItem).parse(JSON.parse(body)).map(entryOf),
            deleted: "unlisted",
            unreadable: [],
            isCreatable: false,
            next: { kind: "later", cursor: null },
        };
    },
    watch: async ({ id, receiver }, { provider }) => {
        const answer = await provider.fetch("/watch", {
            method: "POST",
            body: { id, url: receiver },
        });
        const { body } = provider.require("/watch", answer);

        return { state: {}, endsAt: schema.number().parse(JSON.parse(body)) };
    },
    update: async ({ key, values, version }, { provider }) =>
        writeOf(await provider.fetch(`/items/${key}`, { method: "PATCH", version, body: values })),
});

/** What a provider was asked to call. */
const Watched = schema.object({ url: schema.string(), token: schema.string() });

/** The code for items. */
const handleItems = items.handle({
    list: async ({ cursor }, { provider }) => {
        const answer = await provider.fetch("/items", {
            headers: cursor === null ? {} : { page: cursor },
        });
        const { status, headers, body, isTooLarge } = answer;
        if (isTooLarge) {
            return {
                records: [],
                deleted: "unknown",
                unreadable: [
                    { key: null, title: "Every item", reason: "The answer is too large." },
                ],
                isCreatable: true,
                next: { kind: "later", cursor: null },
            };
        } else if (status === 410) {
            return { kind: "expired" };
        }
        const { next, deleted } = headers;
        const listed = schema.array(ApiItem).parse(JSON.parse(body));
        const isRiddle = ({ values }: ApiItem) => values.title.startsWith("Riddle");
        const isTorn = ({ values }: ApiItem) => values.title === "Torn";

        return {
            records: listed.filter((each) => !isRiddle(each)).map(entryOf),
            deleted:
                deleted === "listed" ? listed.filter(isTorn).map(({ key }) => key) : "unlisted",
            unreadable: listed.filter(isRiddle).map(({ key, values: { title } }) => ({
                key,
                title,
                reason: "Nobody can read it.",
            })),
            isCreatable: headers["access"] !== "reader",
            next:
                next === undefined
                    ? { kind: "later", cursor: null }
                    : { kind: "page", cursor: next },
        };
    },
    watch: async ({ id, receiver, token }, { provider }) => {
        const answer = await provider.fetch("/watch", {
            method: "POST",
            body: { id, url: receiver, token },
        });
        if (answer.status === 400) {
            const { status, body: reason } = answer;

            return reason === "unsupported"
                ? { kind: "unsupported" }
                : { kind: "refused", status, reason };
        }
        const { body } = provider.require("/watch", answer);

        return { state: { id }, endsAt: schema.number().parse(JSON.parse(body)) };
    },
    unwatch: async ({ state }, { provider }) => {
        await provider.fetch(`/watch/${schema.string().parse(state["id"])}`, { method: "DELETE" });
    },
    create: async ({ key, values }, { provider }) =>
        writeOf(
            await provider.fetch(
                values["title"] === "Escape" ? "/messages/send" : `/items/${key}`,
                {
                    method: "POST",
                    body: values,
                },
            ),
        ),
    update: async ({ key, values, version }, { provider }) =>
        writeOf(await provider.fetch(`/items/${key}`, { method: "PATCH", version, body: values })),
    delete: async ({ key, version }, { provider }) =>
        writeOf(await provider.fetch(`/items/${key}`, { method: "DELETE", version })),
});

/** The letters of an account, sent from drafts. */
const letters = defineCollection(
    {
        name: "letter",
        records: [ConversationRecord, LetterRecord],
        account: { issuer: "https://auth.example.org", resource: API, scopes: ["items"] },
        paths: ["/drafts", "/drafts/send"],
    },
    (method) => ({
        list: method.list(),
        read: method.read(),
        create: method.create({
            records: [LetterRecord],
            files: { path: "/upload/drafts", size: 200 },
            included: { size: 1000 },
        }),
    }),
    FILES,
);

/** A letter of the API. */
const ApiLetter = schema.object({
    id: schema.string(),
    text: schema.string(),
    /** The identifier of the conversation. */
    conversation: schema.string(),
    /** The key given to `create`. */
    key: schema.string().nullable(),
    /** The HTML. */
    page: schema.string().exactOptional(),
    /** The pictures of the HTML. */
    pictures: schema.array(RecordFile).exactOptional(),
    /** The values of the letters inside. */
    included: schema.array(schema.jsonObject()).exactOptional(),
});
/** A letter of the API. */
type ApiLetter = schema.Infer<typeof ApiLetter>;

/** Convert a letter to the records of its conversation and itself. */
const lettersOf = ({ id, text, conversation: at, key, page, pictures }: ApiLetter) => ({
    parent: ConversationRecord.record(`conversation/${at}`, { topic: "Trip" }),
    letter: LetterRecord.record(
        `letter/${id}`,
        {
            text,
            state: "sent",
            ...(page === undefined ? {} : { page }),
            ...(pictures === undefined ? {} : { pictures }),
        },
        { parent: ConversationRecord.key(`conversation/${at}`), isDeletable: false, creation: key },
    ),
});

/** Read all letters of the API. */
const readLetters = async (provider: ProviderClient) =>
    schema.array(ApiLetter).parse((await provider.get("/letters"))?.["letters"]);

/** The code for letters. */
const handleLetters = letters.handle({
    list: async (_input, { provider }) => {
        const listed = (await readLetters(provider)).map(lettersOf);
        const parents = new Map(listed.map(({ parent }) => [parent.key, parent]));

        return {
            records: [...parents.values(), ...listed.map((each) => each.letter)],
            deleted: "unlisted",
            isCreatable: true,
            next: { kind: "later", cursor: null },
        };
    },
    read: async ({ key, file: name }) =>
        await Promise.resolve(
            name === "gone"
                ? { kind: "missing" }
                : {
                      kind: "file",
                      name,
                      type: "text/plain",
                      size: name === "huge" ? 60_000_000 : 5,
                      path: `/letters/${key.split("/")[1]}/${name}`,
                      property: "data",
                  },
        ),
    create: async ({ key, parent, values, files, included, progress }, { provider }) => {
        // store a draft, with any files
        if (progress === undefined) {
            const place = parent === null ? {} : { conversation: parent.key.split("/")[1] };
            const inside = included === undefined ? {} : { included };
            const body = { key, text: present(values["text"], "the text"), ...place, ...inside };
            const drafted =
                files.length === 0
                    ? await provider.fetch("/drafts", { method: "POST", body })
                    : await provider.upload("/upload/drafts", {
                          headers: { "content-type": "text/plain" },
                          body: [
                              JSON.stringify(body),
                              ...files.flatMap(({ key: id, name, type, size, contentId = "" }) => [
                                  `\n\n${name} ${type} ${size}${contentId}\n`,
                                  { file: id },
                              ]),
                          ],
                      });
            const answer: unknown = JSON.parse(provider.require("/drafts", drafted).body);

            return { kind: "started", progress: schema.jsonObject().parse(answer) };
        }

        // send it, or find the letter after its draft is gone
        const sent = await provider.fetch("/drafts/send", { method: "POST", body: progress });
        if (sent.status !== 404) {
            provider.require("/drafts/send", sent);
        }
        const found = (await readLetters(provider)).find((each) => each.key === key);
        if (found === undefined) {
            return { kind: "refused", reason: "unconfirmed" };
        }
        const made = lettersOf(found);

        return { kind: "written", record: made.letter, parents: [made.parent] };
    },
});

/** The letters of an account with a trash, by their conversations. */
const chats = defineCollection(
    {
        name: "chat",
        records: [ConversationRecord, LetterRecord],
        account: { issuer: "https://auth.example.org", resource: API, scopes: ["items"] },
        paths: ["/chats/*"],
    },
    (method) => ({
        list: method.list(),
        update: method.update({ fields: ["topic"] }),
        delete: method.delete(),
        restore: method.restore(),
    }),
    FILES,
);

/** A conversation of the API. */
const ApiChat = schema.object({
    id: schema.string(),
    topic: schema.string(),
    /** The identifiers of its letters outside the trash. */
    letters: schema.array(schema.string()),
    /** The identifiers of its letters in the trash. */
    trash: schema.array(schema.string()),
    /** When the conversation and its letters were created, by their identifiers. */
    times: schema.record(schema.string(), schema.number()).exactOptional(),
});
/** A conversation of the API. */
type ApiChat = schema.Infer<typeof ApiChat>;

/** Convert a conversation outside the trash to its records. */
const chatOf = ({ id, topic, letters: listed, times = {} }: ApiChat) =>
    listed.length === 0
        ? []
        : [
              ConversationRecord.record(
                  `conversation/${id}`,
                  { topic },
                  { createdAt: times[id] ?? null },
              ),
              ...listed.map((each) =>
                  LetterRecord.record(
                      `letter/${each}`,
                      { text: each, state: "sent" },
                      {
                          parent: ConversationRecord.key(`conversation/${id}`),
                          createdAt: times[each] ?? null,
                      },
                  ),
              ),
          ];

/** Send a change of a conversation or a letter, and answer with its record. */
const changeChat = async (
    key: string,
    body: JsonObject,
    { provider }: CollectionContext,
): Promise<Write> => {
    const response = await provider.fetch(`/chats/${key.replace("/", "-")}`, {
        method: "POST",
        body,
    });
    if (response.status === 404) {
        return { kind: "refused", reason: "unknown" };
    }
    const changed = ApiChat.parse(JSON.parse(provider.require("/chats", response).body));

    return { kind: "written", record: chatOf(changed).find((each) => each.key === key) ?? null };
};

/** The code for conversations. */
const handleChats = chats.handle({
    list: async (_input, { provider }) => {
        const listed = schema.array(ApiChat).parse((await provider.get("/chats"))?.["chats"]);

        return {
            records: listed.flatMap(chatOf),
            deleted: "unlisted",
            next: { kind: "later", cursor: null },
        };
    },
    update: async ({ key, values }, context) => await changeChat(key, values, context),
    delete: async ({ key }, context) => await changeChat(key, { isTrashed: true }, context),
    restore: async ({ key }, context) => await changeChat(key, { isTrashed: false }, context),
});

/** The package with its objects. */
const agendaPackage = Package.of(agenda.package, {
    objects: [agenda, entry, guest, conversation, letter],
});

/** The account of each lease. */
const LEASE = {
    protocol: { kind: "key" as const, header: "authorization" },
    credential: { material: { kind: "key" as const, key: "key-of-ada" } },
    resource: API,
};

/** Build an item. */
const item = (key: string, title: string, given: Partial<Item & { notes: string }> = {}): Item => ({
    key,
    values: { title, notes: given.notes ?? "A holiday." },
    guests: given.guests ?? [],
});

/** Run an export of the bridge with JSON values. */
async function run(
    reference: ExportReference,
    input: readonly JsonValue[],
    imports: Readonly<Record<string, RunImport>>,
): Promise<JsonValue> {
    const { signal } = new AbortController();
    const [value = null] = input;

    // find the export
    const { subpath } = reference;
    const handle = subpath.includes("shared")
        ? handleShared
        : subpath.includes("item")
          ? handleItems
          : subpath.includes("letter")
            ? handleLetters
            : subpath.includes("chat")
              ? handleChats
              : handleEvents;

    return await handle(value, async (name, given) => {
        const answer = await present(imports[name], `the import ${name}`)(given, signal);

        // read a response as the machine does, without a body over 8 MiB
        if (!(answer instanceof Response)) {
            return answer;
        }
        const { status, headers } = answer;
        const body = await answer.text();
        const isTooLarge = body.length > 8 * 1024 * 1024;

        return {
            status,
            headers: Object.fromEntries(headers),
            body: isTooLarge ? "" : body,
            ...(isTooLarge ? { isTooLarge } : {}),
        };
    });
}

/** Answer the calls of a lease from the one loan that a person has now. */
function answersOf(
    personId: string | undefined,
    now: () => {
        readonly isTaken: boolean;
        readonly loan: ObjectReference;
        readonly app: ObjectReference;
        readonly account: string;
        readonly subject: string | null;
    },
) {
    return async <Result>(call: Call<Result>): Promise<Result> => {
        // describe the loan
        const { isTaken, loan: lent, app, account: title, subject } = now();
        const row = {
            ...lent,
            title,
            subject,
            createdAt: 0,
            person: { id: personId },
            installation: app,
            object: installation.reference(SPACE.id, BRIDGE),
        };

        // answer the call
        const isFound = !isTaken && call.input["id"] === lent.id;
        const answers: Readonly<Record<string, unknown>> = {
            list: { items: isTaken ? [] : [row] },
            ...(isFound ? { get: row, lease: LEASE } : {}),
        };
        const answer = answers[call.method];
        if (answer === undefined) {
            throw CallError.missing("loan", JSON.stringify(call.input["id"]));
        }

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- each answer has the shape of its method
        return (await Promise.resolve(answer)) as Result;
    };
}

/** Send a megabyte again and again, or break off after the first. */
function unended(isTorn: boolean): ReadableStream<Uint8Array<ArrayBuffer>> {
    let count = 0;

    return new ReadableStream({
        pull: (controller) => {
            count += 1;
            if (isTorn && count > 1) {
                throw new TypeError("connection lost");
            }
            controller.enqueue(new Uint8Array(1024 * 1024).fill(32));
        },
    });
}

/** Open a space with an app, an agenda and a provider. */
async function open() {
    // serve a file
    const simulation = testSimulation();
    const served: {
        items: string | readonly Item[];
        status: number;
        version: number;
        reads: number;
        isInstalled: boolean;
        /** How many of the next runs lose their isolate. */
        lost: number;
        /** Whether the file ends as written, breaks off or never ends. */
        body: "whole" | "torn" | "large";
        /** How a listing ends. */
        ending: "unseen" | "unknown" | "stuck" | "endless";
    } = {
        items: [item("new-year", "New Year")],
        status: 200,
        version: 1,
        reads: 0,
        isInstalled: true,
        lost: 0,
        body: "whole",
        ending: "unseen",
    };
    simulation.network.server(HOST).http({
        hostname: HOST,
        port: 443,
        fetch: (request) => {
            served.reads += 1;
            const page = served.ending === "endless" ? `-${served.reads}` : "";
            const etag = `"${served.ending}-${served.version}${page}"`;
            const isRead = request.headers.get("if-none-match") === etag;
            if (isRead && served.ending !== "stuck") {
                return new Response(null, { status: 304 });
            }
            const text =
                typeof served.items === "string" ? served.items : JSON.stringify(served.items);
            const body = served.body === "whole" ? text : unended(served.body === "torn");

            return new Response(body, {
                status: served.status,
                headers: { etag },
            });
        },
    });

    // serve letters, sent from drafts
    const post: {
        /** The letters sent. */
        letters: ApiLetter[];
        /** The drafts by their identifiers. */
        drafts: Map<string, ApiLetter>;
        /** The number of drafts made. */
        made: number;
        /** The number of answers to lose. */
        answers: number;
        /** The number of files read. */
        files: number;
        /** The files of the drafts, as received. */
        uploads: string[];
        /** Whether a file stops in the middle. */
        isStalled: boolean;
        /** The number of drafts to lose. */
        drops: number;
        /** Whether the provider is down. */
        isDown: boolean;
        /** What happens before the next letter is sent. */
        onSend: (() => Promise<void>) | undefined;
    } = {
        letters: [],
        drafts: new Map(),
        made: 0,
        answers: 0,
        files: 0,
        uploads: [],
        isStalled: false,
        drops: 0,
        isDown: false,
        onSend: undefined,
    };
    const deliver = async (request: Request, pathname: string): Promise<Response> => {
        // fail while it is down
        if (post.isDown) {
            return new Response(null, { status: 503 });
        }

        // list the letters
        if (request.method === "GET") {
            const isFile = !pathname.endsWith("/letters");
            post.files += isFile ? 1 : 0;

            // stop in the middle of a file
            if (isFile && post.isStalled) {
                return new Response(
                    new ReadableStream({
                        start: (controller) => {
                            controller.enqueue(new TextEncoder().encode('{ "size": 5'));
                        },
                    }),
                );
            }

            return isFile
                ? new Response('{ "size": 5, "data": "cm9wZXM\\u003d" }')
                : Response.json({ letters: post.letters });
        }

        // store a draft
        const [text = "", ...uploads] = (await request.text()).split("\n\n");
        const body = schema.jsonObject().parse(JSON.parse(text));
        post.uploads.push(...uploads);
        if (pathname.endsWith("/drafts")) {
            post.made += 1;
            const id = `draft-${post.made}`;
            const drafted = { conversation: `new-${post.made}`, ...body, id };
            post.drafts.set(id, ApiLetter.parse(drafted));

            return Response.json({ id });
        }

        // send one under a new identifier
        const { onSend } = post;
        post.onSend = undefined;
        await onSend?.();
        const id = schema.string().parse(body["id"]);
        const draft = post.drafts.get(id);
        post.drafts.delete(id);
        if (draft === undefined || post.drops > 0) {
            post.drops -= draft === undefined ? 0 : 1;

            return new Response(null, { status: 404 });
        }
        post.letters.push({ ...draft, id: `sent-${id}` });
        if (post.answers > 0) {
            post.answers -= 1;

            return new Response(null, { status: 503 });
        }

        return new Response(null, { status: 204 });
    };

    // serve conversations with a trash
    const chat: {
        /** The conversations. */
        chats: ApiChat[];
        /** The changes received. */
        changes: string[];
        /** Whether the provider is down. */
        isDown: boolean;
        /** The number of answers to lose. */
        answers: number;
        /** What happens before the next change. */
        onChange: (() => void) | undefined;
    } = { chats: [], changes: [], isDown: false, answers: 0, onChange: undefined };
    const converse = async (request: Request, pathname: string): Promise<Response> => {
        // list the conversations
        if (chat.isDown) {
            return new Response(null, { status: 503 });
        } else if (request.method === "GET") {
            return Response.json({ chats: chat.chats });
        }

        // find the conversation, or that of a letter
        chat.onChange?.();
        chat.onChange = undefined;
        const [, kind, id = ""] = /(\w+)-(\w+)$/u.exec(pathname) ?? [];
        const isWhole = kind === "conversation";
        const isInside = (each: ApiChat) => [...each.letters, ...each.trash].includes(id);
        const at = chat.chats.findIndex((each) => (isWhole ? each.id === id : isInside(each)));
        const found = chat.chats[at];
        const body = schema
            .object({
                isTrashed: schema.boolean().exactOptional(),
                topic: schema.string().exactOptional(),
            })
            .parse(await request.json());
        const change =
            body.isTrashed === undefined ? body.topic : body.isTrashed ? "trash" : "restore";
        chat.changes.push(`${change} ${id}`);
        if (found === undefined) {
            return new Response(null, { status: 404 });
        }

        // move its letters, or change its topic
        const all = [...found.letters, ...found.trash].toSorted();
        const moved = isWhole ? all : [id];
        const { isTrashed = false } = body;
        const trash = isTrashed
            ? all.filter((each) => found.trash.includes(each) || moved.includes(each))
            : found.trash.filter((each) => body.topic !== undefined || !moved.includes(each));
        const changed = {
            ...found,
            topic: isTrashed && isWhole ? "" : (body.topic ?? found.topic),
            letters: all.filter((each) => !trash.includes(each)),
            trash,
        };
        chat.chats[at] = changed;
        if (chat.answers > 0) {
            chat.answers -= 1;

            return new Response(null, { status: 503 });
        }

        return Response.json(changed);
    };

    // serve an API with versions, refusals and lost answers
    const api = new Map<string, ApiItem>();
    const lost: {
        /** The number of answers to lose. */
        answers: number;
        /** The number of changes received. */
        writes: number;
        /** Whether the loan ended. */
        isTaken: boolean;
        /** The loan of the account. */
        loan: ObjectReference;
        /** Whether the person may only read. */
        isReadonly: boolean;
        /** Whether each listing is over the limit of an answer. */
        isHuge: boolean;
        /** The title of the account. */
        account: string;
        /** The provider's identifier of the account, null for none. */
        subject: string | null;
        /** The app that the account is lent for. */
        app: ObjectReference;
        /** The requests over the limit. */
        limited: "nothing" | "writes" | "all";
        /** How a listing reports deletions. */
        deleted: "unlisted" | "listed";
        /** The page size. */
        pageSize: number;
        /** The number of pages read. */
        pages: number;
        /** Whether the next page expires, or every page. */
        isExpired: boolean | "always";
        /** An item that some listings miss. */
        missed: { readonly key: string; listings: number } | undefined;
        /** Whether the provider can call the space. */
        isReached: boolean;
        /** The target of the client's webhook, null for a client without one. */
        target: string | null;
        /** What happens to a watch at the home of the account. */
        fault: "away" | "broken" | undefined;
        /** Where the home of the account reports changes. */
        reported: Pick<WatchInput, "receiver" | "token"> | undefined;
        /** The number of watches made. */
        made: number;
        /** The number of watches to refuse. */
        refusals: number;
        /** The code of each refusal. */
        refusal: string;
        /** The number of requests for a watch. */
        asked: number;
        /** What each watch was asked with, by its identifier. */
        watches: Map<string, unknown>;
        /** A hook for each page, by its first key. */
        onPage: ((at: string) => Promise<void>) | undefined;
        /** A hook for each change. */
        onWrite: ((body: unknown) => Promise<void>) | undefined;
    } = {
        answers: 0,
        writes: 0,
        isTaken: false,
        loan: LOAN,
        isReadonly: false,
        isHuge: false,
        account: "ada@example.org",
        subject: null,
        app: installation.reference(SPACE.id, APP),
        limited: "nothing",
        deleted: "unlisted",
        pageSize: 1000,
        pages: 0,
        isExpired: false,
        missed: undefined,
        isReached: false,
        target: TOPIC,
        fault: undefined,
        reported: undefined,
        made: 0,
        refusals: 0,
        refusal: "forbidden",
        asked: 0,
        watches: new Map(),
        onPage: undefined,
        onWrite: undefined,
    };
    simulation.network.server("api.example.org").http({
        hostname: "api.example.org",
        port: 443,
        fetch: async (request) => {
            const { pathname } = new URL(request.url);
            const key = pathname.split("/")[3];
            if (request.headers.get("authorization") !== "key-of-ada") {
                return new Response(null, { status: 401 });
            }
            // read and send letters
            else if (/\/(?:letters|drafts)/u.test(pathname)) {
                return await deliver(request, pathname);
            }
            // read and change conversations
            else if (pathname.includes("/chats")) {
                return await converse(request, pathname);
            }
            // start a watch of a week, or end one
            else if (pathname.includes("/watch")) {
                if (request.method === "DELETE") {
                    lost.watches.delete(present(pathname.split("/").at(-1), "the watch"));

                    return new Response(null, { status: 204 });
                }
                lost.asked += 1;
                if (lost.refusals > 0) {
                    lost.refusals -= 1;

                    return new Response(lost.refusal, { status: 400 });
                }
                const { id, ...rest } = schema
                    .looseObject({ id: schema.string() })
                    .parse(await request.json());
                lost.watches.set(id, rest);
                lost.made += 1;

                return Response.json(simulation.clock.now() + 7 * 24 * HOUR);
            } else if (lost.limited === "all" || (lost.limited === "writes" && key !== undefined)) {
                return new Response(null, { status: 403 });
            } else if (key === undefined) {
                const at = request.headers.get("page") ?? "";
                lost.pages += 1;
                if (lost.isHuge) {
                    return new Response(new Uint8Array(HUGE_BYTES));
                }
                await lost.onPage?.(at);
                if (lost.isExpired === "always" || (lost.isExpired && at !== "")) {
                    lost.isExpired &&= lost.isExpired === "always" && "always";

                    return new Response(null, { status: 410 });
                }
                const { missed } = lost;
                const isMissed = missed !== undefined && missed.listings > 0;
                const listed = [...api.values()]
                    .filter((each) => each.key >= at && !(isMissed && each.key === missed.key))
                    .toSorted((one, other) => (one.key < other.key ? -1 : 1));
                const next = listed[lost.pageSize]?.key;
                if (isMissed && next === undefined) {
                    missed.listings -= 1;
                }

                return Response.json(listed.slice(0, lost.pageSize), {
                    headers: {
                        deleted: lost.deleted,
                        access: lost.isReadonly ? "reader" : "writer",
                        ...(next === undefined ? {} : { next }),
                    },
                });
            }

            // check the version
            const known = api.get(key);
            const { method } = request;
            lost.writes += 1;
            const body: unknown = method === "DELETE" ? null : await request.json();
            await lost.onWrite?.(body);
            if (lost.isReadonly) {
                return new Response("Ask the owner for access.", { status: 423 });
            }
            if (method === "DELETE" && known === undefined) {
                return new Response(null, { status: 204 });
            } else if (method === "POST" ? known !== undefined : known === undefined) {
                return new Response(null, { status: 409 });
            } else if (
                known !== undefined &&
                request.headers.get("if-match") !== String(known.version)
            ) {
                return new Response(null, { status: 412 });
            }

            // store the item, with a trimmed title
            if (method === "DELETE") {
                api.delete(key);
            } else {
                const given = EventRecord.values.partial().parse(body);
                if (
                    given.title === given.title?.toUpperCase() &&
                    /[A-Z]/u.test(given.title ?? "")
                ) {
                    const isLoudest = given.title === "LOUDEST";

                    return new Response(
                        isLoudest ? new Uint8Array(HUGE_BYTES) : "Titles must not shout.",
                        { status: 422 },
                    );
                }
                if (given.title === "Teapot") {
                    return new Response(null, { status: 418 });
                }
                const values = EventRecord.values.parse({
                    title: "",
                    notes: "",
                    ...known?.values,
                    ...given,
                });
                api.set(key, {
                    key,
                    values: { ...values, title: values.title.trim() },
                    version: (known?.version ?? 0) + 1,
                    isLocked: false,
                });
            }

            // lose the answer
            if (lost.answers > 0) {
                lost.answers -= 1;

                return new Response(null, { status: 503 });
            }

            return method === "DELETE"
                ? new Response(null, { status: 204 })
                : Response.json(api.get(key));
        },
    });

    // install the app and the bridge
    const environment = simulation.environment("store");
    const app = await testServerContext(PackageVersion.of(agendaPackage), SPACE.id, environment);
    const host = await testServerContext(PackageVersion.of(bridgePackage), SPACE.id, environment);
    const declared = [
        {
            owner: agenda.package,
            kind: SOURCE_KIND,
            name: "agenda",
            description: agendaSource.description,
        },
        {
            owner: FILES.package,
            kind: SOURCE_KIND,
            name: "mirror",
            description: mirrorSource.description,
        },
        {
            owner: FILES.package,
            kind: COLLECTION_KIND,
            name: "event",
            description: events.description,
        },
        {
            owner: FILES.package,
            kind: COLLECTION_KIND,
            name: "item",
            description: items.description,
        },
        {
            owner: FILES.package,
            kind: COLLECTION_KIND,
            name: "shared",
            description: sharedItems.description,
        },
        {
            owner: FILES.package,
            kind: COLLECTION_KIND,
            name: "letter",
            description: letters.description,
        },
        {
            owner: FILES.package,
            kind: COLLECTION_KIND,
            name: "chat",
            description: chats.description,
        },
        {
            owner: FILES.package,
            kind: WEBHOOK_KIND,
            name: "report",
            description: describeWebhook(reports),
        },
        {
            owner: FILES.package,
            kind: COLLECTION_KIND,
            name: "list",
            description: lists.description,
        },
    ];
    const builds = new Map(
        await Promise.all(
            [agenda.package, FILES.package, PackageVersion.of(bridgePackage)].map(
                async (owner) =>
                    [
                        owner.id,
                        await MemoryBuild.of(
                            owner,
                            declared
                                .filter((each) => each.owner === owner)
                                .map(({ kind, name, description }) => ({
                                    ...kind.identity,
                                    name,
                                    description,
                                })),
                            environment.crypto,
                        ),
                    ] as const,
            ),
        ),
    );
    const appBuild = present(builds.get(agendaPackage.id), "the build of the app");
    const { network, clock, crypto, telemetry } = environment;
    const webhook = new SourceWebhook(host);
    const providers: ProviderEnvironment = {
        network,
        clock,
        crypto,
        telemetry,
        lease: async (reference, options, { read }) =>
            await Provider.lease(reference, options, {
                read,
                query: answersOf(options.personId, () => lost),
            }),
        webhook: {
            address: async (...given) =>
                lost.isReached ? await webhook.address(...given) : undefined,
            loanAddress: async (id) => await webhook.loanAddress(id),
        },
        report: async (_store, _loan, address) => {
            if (lost.fault === "away") {
                throw CallError.http("BAD_GATEWAY", { message: "the home is away" });
            } else if (lost.fault === "broken") {
                throw new TypeError("the home is broken");
            }
            lost.reported = lost.target === null ? undefined : address;

            return await Promise.resolve(lost.target);
        },
        run: async (_packageId, reference, input, imports) => {
            if (!served.isInstalled) {
                throw InstallationError.of("INSTALLATION_NOT_FOUND", "installation not found");
            }

            // end the isolate of the run
            if (served.lost > 0) {
                served.lost -= 1;
                throw Failure.error({
                    code: "SERVICE_UNAVAILABLE",
                    domain: "@destack/machine",
                    reason: "ISOLATE_UNAVAILABLE",
                    message: "isolate is unavailable: ended",
                });
            }

            return await run(reference, input, imports);
        },
    };
    const objects = await TestObjectStore.open({
        simulation,
        release: async (_view, _scope, packageId) => builds.get(packageId),
        tables: [...stored.tables],
        scopes: [space.reference(Scope.universe.id, HOME)],
        packages: [
            Package.of(PackageVersion.of(connectionPackage), {
                objects: Object.values(connectionPackage.objects),
            }),
            Package.of(PackageVersion.of(objectPackage), {
                objects: [...Object.values(objectPackage.objects), installation],
            }),
            ...testInstalled({ ...app, installation: APP, build: appBuild }, [
                testLocal(defineServer(agendaPackage, {})),
            ]),
            ...testInstalled(host, [
                testLocal(
                    defineServer(bridgePackage, {
                        mounts: { webhooks: webhook.fetch },
                        handlers: [recordHandler, sourceHandler],
                        objects: {
                            record: recordServer(providers),
                            source: sourceServer(providers),
                        },
                        kinds: [
                            {
                                kind: SOURCE_KIND,
                                controllers: (store, description) =>
                                    controlSource(store, SourceDescription.parse(description)),
                            },
                        ],
                    }),
                ),
            ]),
        ],
        scope: SPACE,
        visibility: "private",
        owners: [principal.user.reference(Scope.universe.id, ADA)],
    });
    for (const [id, name, packageId] of [
        [APP, "agenda", agenda.package.id],
        [host.installation, "bridge", bridgePackage.id],
        [BRIDGE, "files", FILES.package.id],
    ] as const) {
        const row = { id, scope: SPACE.id, createdAt: 0, updatedAt: 0, packageId, name };
        await objects.database.transaction(async (transaction) => {
            await transaction
                .insert(installation.table)
                .values(Table.completeRow(installation.table, row));

            // add the installation to the space
            await transaction.insert(stored.table).values(
                Table.completeRow(stored.table, {
                    ...row,
                    source: { kind: "distribution" },
                }),
            );
        });
    }
    const access = new TestAccess(objects.database, objects.environment);
    await access.approve(principal.installation.reference(SPACE.id, APP));
    await access.approve(principal.installation.reference(SPACE.id, host.installation));
    await access.approve(principal.installation.reference(SPACE.id, BRIDGE));

    // let the bridge package see the loans in Ada's home
    const borrower = principal.installation.reference(SPACE.id, host.installation);
    await access.replicateRelationship(LOAN, "borrower", borrower);

    // run the controllers
    let tasks = new TaskGroup();
    tasks.run((signal) => objects.store.run(signal));
    const restart = async () => {
        await tasks.close().catch(() => {});
        tasks = new TaskGroup();
        tasks.run((signal) => objects.store.run(signal));
    };
    const running = new AsyncDisposableStack();
    running.use(objects);
    running.defer(async () => {
        await tasks.close().catch(() => {});
    });

    // follow the file as Ada
    const ada = objects.as(ADA);
    const { scope } = objects;
    const parent = await ada
        .client(agendaPackage)
        .agenda.create({ spaceId: scope, name: "Holidays" });
    const settle = async () => {
        // run until nothing is due
        const { database } = objects;
        const isLeft = async () =>
            (await database.snapshot().read(source.table).findMany({})).some(
                ({ dueAt }) => dueAt === simulation.clock.now() + 1,
            );
        await objects.store.idle();
        while (await isLeft()) {
            await simulation.jump(simulation.clock.now() + 1);
            await objects.store.idle();
        }
    };
    // install a new release of the app or of the provider's bridge
    const update = async (
        owner: PackageVersion,
        descriptions: Readonly<Record<string, JsonObject>> = {},
    ) => {
        // build the release with the changed declarations
        const release = declared
            .filter((each) => each.owner === owner)
            .map(({ kind, name, description }) => ({
                ...kind.identity,
                name,
                description: { ...description, ...descriptions[name] },
            }));
        builds.set(owner.id, await MemoryBuild.of(owner, release, environment.crypto));

        // run its revision
        const revision = installationPackage.objects.installationRevision;
        const currentId = revision.identifier(`installation-revision-${Uuid.v7(environment)}`);
        await objects.database.transaction(async (transaction) => {
            await transaction
                .update(stored.table)
                .set({ currentId })
                .where(eq(stored.table.packageId, owner.id));
        });
        await settle();
    };
    const follow = async (person = ADA) => {
        const followed = await objects
            .as(person)
            .client(bridgePackage)
            .source.follow({
                spaceId: scope,
                parent: agenda.reference(scope, parent.id),
                definition: agendaSource.reference,
                collection: { packageId: FILES.package.id, name: "event" },
                address: `https://${HOST}/holidays`,
            });
        await settle();

        return followed;
    };

    // follow the items or letters as Ada
    const connect = async (person: string = ADA, name = "item") => {
        await objects
            .as(person)
            .client(bridgePackage)
            .source.follow({
                spaceId: scope,
                parent: agenda.reference(scope, parent.id),
                definition: agendaSource.reference,
                collection: { packageId: FILES.package.id, name },
                address: "mine",
                loan: LOAN,
            });
        await settle();
    };

    // read the entries and the source
    const read = async () => {
        const client = ada.client(agendaPackage);
        const entries = await client.entry.findMany({ scope });
        const guests = await client.guest.findMany({ scope });
        const [followed] = await ada.client(bridgePackage).source.findMany({ scope });
        const { status, reason } = followed?.conditions["synced"] ?? {};

        return {
            entries: entries
                .toSorted((one, other) => (one.title ?? "").localeCompare(other.title ?? ""))
                .map(({ title, notes }) => [title, notes]),
            guests: guests.map(({ address }) => address).toSorted(),
            synced: [status, reason],
            wait: (present(followed?.dueAt, "the next read") - simulation.clock.now()) / MINUTE,
        };
    };

    // replace the file, and synchronize
    const serve = async (changed: Partial<typeof served>, wait = HOUR) => {
        Object.assign(served, { version: served.version + 1, ...changed });
        await simulation.jump(simulation.clock.now() + wait);
        await settle();
    };

    return {
        running,
        restart,
        settle,
        update,
        simulation,
        objects,
        access,
        served,
        api,
        post,
        chat,
        lost,
        ada,
        scope,
        parent,
        follow,
        connect,
        read,
        serve,
    };
}

/** A paragraph. */
const PARAGRAPH = { node: { type: "paragraph", value: null, depth: 0 } };

/** The notes of an entry. */
const NOTES = [PARAGRAPH, { text: "A holiday." }];

/** The condition of a synchronized source. */
const UP_TO_DATE = { synced: ["true", "Synced"], wait: 60 };

/** The permissions of an app on its own types. */
const OWN = [agenda, entry, guest].flatMap((type) =>
    type.grantable.map((name) => type.policy.permission(name)),
);

/** Act for Ada as an installation with some permissions in the space. */
function actAs(id: string, permissions: readonly Permission[], now: number): AccessContext {
    const ada = principal.user.reference(Scope.universe.id, ADA);

    return AccessContext.of(
        {
            ...Caller.onBehalfOf(ada, principal.installation.reference(SPACE.id, id)),
            grants: [GRANT],
            permissions: permissions.map((each) => ({ permission: each, scope: SPACE.id })),
        },
        now,
    );
}

test("fill an agenda from a file", async () => {
    const { running, follow, read } = await open();
    await using _ = running;
    await follow();
    expect(await read()).toEqual({ entries: [["New Year", NOTES]], guests: [], ...UP_TO_DATE });
});

test("write only changed events", async () => {
    // read three events, one with two guests
    const { running, follow, read, serve, served, ada, scope } = await open();
    await using _ = running;
    const guests = ["ada@example.org", "bob@example.org"];
    served.items = [item("a", "One", { guests }), item("b", "Two"), item("c", "Three")];
    await follow();
    const client = ada.client(agendaPackage);
    const revisions = async () =>
        Object.fromEntries(
            (await client.entry.findMany({ scope })).map(
                ({ title = "", revision }) => [title, revision] as const,
            ),
        );
    const first = await read();
    const before = await revisions();

    // read an unchanged file, and a file with unchanged events
    await serve({ version: 1 });
    await serve({});
    expect(await revisions()).toEqual(before);

    // change, remove and add an event
    await serve({
        items: [
            item("a", "One", { guests: ["bob@example.org", "eve@example.org"] }),
            item("b", "Second", { notes: "**Moved.**" }),
            item("d", "Four"),
        ],
    });
    const second = await read();

    // add the removed event again
    await serve({ items: [item("c", "Three again")] });
    expect({ first, second, third: await read(), reads: served.reads }).toEqual({
        first: {
            entries: [
                ["One", NOTES],
                ["Three", NOTES],
                ["Two", NOTES],
            ],
            guests,
            ...UP_TO_DATE,
        },
        second: {
            entries: [
                ["Four", NOTES],
                ["One", NOTES],
                ["Second", [PARAGRAPH, { text: "Moved.", marks: { bold: true } }]],
            ],
            guests: ["bob@example.org", "eve@example.org"],
            ...UP_TO_DATE,
        },
        third: { entries: [["Three again", NOTES]], guests: [], ...UP_TO_DATE },
        reads: 5,
    });
});

test("remove the missing guests of a whole event", async () => {
    // read two events with guests
    const { running, follow, read, serve, served } = await open();
    await using _ = running;
    const guests = ["ada@example.org", "bob@example.org"];
    const other = item("b", "Two", { guests: ["eve@example.org"] });
    served.items = [item("a", "One", { guests }), other];
    await follow();

    // list one event alone, first as a part and then whole
    const fewer = item("a", "One", { guests: ["bob@example.org"] });
    await serve({ ending: "unknown", items: [fewer] });
    const partial = (await read()).guests;
    await serve({ items: [{ ...fewer, isWhole: true }] });
    const whole = (await read()).guests;
    await serve({ items: [{ ...item("a", "One"), isWhole: true }] });
    expect({ partial, whole, none: (await read()).guests }).toEqual({
        partial: ["ada@example.org", "bob@example.org", "eve@example.org"],
        whole: ["bob@example.org", "eve@example.org"],
        none: ["eve@example.org"],
    });
});

test("list everything once in a new format", async () => {
    // change a file without a new version, which its cursor hides
    const { running, follow, read, serve, served, update } = await open();
    await using _ = running;
    await follow();
    const titles = async () => (await read()).entries.map(([title]) => title);
    const hide = (...names: string[]) => {
        served.items = names.map((name) => item(name.toLowerCase(), name));
    };
    hide("One", "Two");
    await update(FILES.package);
    const same = await titles();

    // read the file again in a new format, then by its cursor
    await update(FILES.package, { event: { format: 2 } });
    const renewed = await titles();
    hide("Three");
    await update(FILES.package, { event: { format: 2 } });
    const hidden = await titles();
    await serve({});
    expect({ same, renewed, hidden, changed: await titles() }).toEqual({
        same: ["New Year"],
        renewed: ["One", "Two"],
        hidden: ["One", "Two"],
        changed: ["Three"],
    });
});

test("list everything for a new type of the app", async () => {
    // follow a file with an app that maps no guests
    const { running, follow, read, served, update } = await open();
    await using _ = running;
    served.items = [item("a", "One", { guests: ["ada@example.org"] })];
    const { inside } = agendaSource.description;
    await update(agenda.package, { agenda: { inside: [nth(inside, 0)] } });
    await follow();
    const before = (await read()).guests;

    // map the guests
    await update(agenda.package, { agenda: { inside } });
    expect([before, (await read()).guests]).toEqual([[], ["ada@example.org"]]);
});

test("list a failed source after an update", async () => {
    // fail for hours
    const { running, follow, read, serve, served, objects, update } = await open();
    await using _ = running;
    await follow();
    await serve({ items: "{" });
    await serve({}, 5 * HOUR);
    const failed = await read();

    // correct the bridge
    served.items = [item("new-year", "New Year")];
    await update(FILES.package);
    expect([failed.synced, failed.wait > 60, await read()]).toEqual([
        ["false", "Invalid"],
        true,
        { entries: [["New Year", NOTES]], guests: [], ...UP_TO_DATE },
    ]);

    // expect a report of each failure
    const captured = worldTelemetry(objects.store.environment).take();
    expect(captured.map(({ message }) => message)).toEqual([
        "source is unavailable: 'Invalid'",
        "source is unavailable: 'Invalid'",
    ]);
});

test("report each problem, and keep the objects", async () => {
    // read a file, then fail in each way
    const { running, simulation, objects, follow, read, serve } = await open();
    await using _ = running;
    await follow();
    const found = [];
    for (const failure of [
        { status: 401 },
        { status: 404 },
        { status: 500 },
        { status: 500 },
        { status: 500 },
        { status: 500 },
        { status: 200, items: "<html>" },
        { status: 200, items: [] },
        { isInstalled: false },
    ]) {
        const { wait } = await read();
        await serve(failure, wait * MINUTE);
        const { synced, wait: next, entries } = await read();
        found.push([...synced, next, entries.length]);
    }

    // expect a report of the bridge's error alone
    const captured = worldTelemetry(objects.store.environment).take();
    expect(captured.map(({ message }) => message)).toEqual(["source is unavailable: 'Invalid'"]);

    // log each failure with its cause
    const logged = simulation.telemetry.logs
        .filter(({ eventName }) => eventName === "destack.source.failed")
        .map(({ attributes }) => [
            attributes["destack.source.problem"],
            attributes["http.response.status_code"],
            attributes["server.address"],
            attributes["error.type"],
        ]);
    const thrown = [HOST, "INTERNAL_SERVER_ERROR"];
    expect(logged).toEqual([
        ["Unauthorized", 401, ...thrown],
        ["Missing", 404, ...thrown],
        ["Unreachable", 500, ...thrown],
        ["Unreachable", 500, ...thrown],
        ["Unreachable", 500, ...thrown],
        ["Unreachable", 500, ...thrown],
        ["Invalid", 200, ...thrown],
        ["Uninstalled", undefined, undefined, "INSTALLATION_NOT_FOUND"],
    ]);

    // repair the file
    const { wait } = await read();
    await serve({ isInstalled: true, items: [item("new-year", "Back")] }, wait * MINUTE);
    expect({ found, after: await read() }).toEqual({
        // expect a new wait for each problem
        found: [
            ["false", "Unauthorized", 15, 1],
            ["false", "Missing", 15, 1],
            ["false", "Unreachable", 15, 1],
            ["false", "Unreachable", 15, 1],
            ["false", "Unreachable", 30, 1],
            ["false", "Unreachable", 60, 1],
            ["false", "Invalid", 15, 1],
            ["false", "Emptied", 15, 1],
            ["false", "Uninstalled", 15, 1],
        ],
        after: { entries: [["Back", NOTES]], guests: [], ...UP_TO_DATE },
    });
});

test("report a file that fails after its headers", async () => {
    // read a file, then break it off and exceed the limit
    const { running, simulation, objects, follow, read, serve } = await open();
    await using _ = running;
    await follow();
    const found = [];
    for (const body of ["torn", "large"] as const) {
        const { wait } = await read();
        await serve({ body }, wait * MINUTE);
        const { synced, entries } = await read();
        found.push([...synced, entries.length]);
    }

    // log the cause of each
    const logged = simulation.telemetry.logs
        .filter(({ eventName }) => eventName === "destack.source.failed")
        .map(({ attributes }) => [
            attributes["destack.source.problem"],
            attributes["http.response.status_code"],
            attributes["error.type"],
        ]);
    const captured = worldTelemetry(objects.store.environment).take();
    expect({ found, logged, captured: captured.map(({ message }) => message) }).toEqual({
        found: [
            ["false", "Unreachable", 1],
            ["false", "Invalid", 1],
        ],
        logged: [
            ["Unreachable", 200, "FILE_UNAVAILABLE"],
            ["Invalid", 200, "FILE_SIZE_INVALID"],
        ],
        captured: ["source is unavailable: 'Invalid'"],
    });
});

test("list again after the isolate of a run ended", async () => {
    // end the isolate once, then for the repeated run too
    const { running, follow, read, serve } = await open();
    await using _ = running;
    await follow();
    const found = [];
    for (const [lost, title] of [
        [1, "First"],
        [2, "Second"],
    ] as const) {
        await serve({ lost, items: [item("new-year", title)] });
        const { synced, entries } = await read();
        found.push([...synced, ...entries.map(([name]) => name)]);
    }
    expect(found).toEqual([
        ["true", "Synced", "First"],
        ["false", "Unreachable", "First"],
    ]);
});

test("ask before deleting most entries", async () => {
    // follow forty events, then lose most of them
    const { running, objects, served, ada, scope, follow, read, serve, settle } = await open();
    await using _ = running;
    const days = Array.from({ length: 40 }, (_each, index) => item(`${index}`, `Day ${index}`));
    served.items = days;
    const { id } = await follow();
    const seen = async () => {
        const { entries, synced } = await read();

        return [entries.length, synced[1]];
    };
    await serve({ items: days.slice(0, 20) });
    const half = await seen();
    await serve({ items: days.slice(0, 9) });
    const most = await seen();

    // accept the deletion once
    await ada.client(bridgePackage).source.prune({ spaceId: scope, id });
    await settle();
    const pruned = await seen();
    const row = await objects.database.snapshot().read(source.table).findFirst({ where: { id } });

    // lose most of a few events
    await serve({ items: days.slice(0, 1) });
    expect({ half, most, pruned, prunedAt: row?.prunedAt, few: await seen() }).toEqual({
        half: [20, "Synced"],
        most: [20, "Emptied"],
        pruned: [9, "Synced"],
        prunedAt: null,
        few: [1, "Synced"],
    });
});

test("refuse an endless listing", async () => {
    // follow a circular listing, then an endless one
    const { running, objects, served, follow, read, serve } = await open();
    await using _ = running;
    await follow();
    served.reads = 0;
    await serve({ ending: "stuck" });
    const stuck = [served.reads, (await read()).synced];

    // start near the last page
    await objects.database.transaction(
        async (transaction) =>
            await transaction.update(source.table).set({
                listing: {
                    cursor: null,
                    startedAt: 0,
                    page: 998,
                    isWhole: true,
                    waiting: null,
                    againAt: null,
                    isExpired: false,
                },
            }),
    );
    served.reads = 0;
    await serve({ ending: "endless" });
    const endless = [served.reads, (await read()).synced];
    const captured = worldTelemetry(objects.store.environment).take();
    expect({ stuck, endless, captured: captured.map(({ message }) => message) }).toEqual({
        stuck: [2, ["false", "Invalid"]],
        endless: [3, ["false", "Invalid"]],
        captured: [
            "listing is invalid: page '2' must lead to another one or be the last",
            "listing is invalid: page '1000' must lead to another one or be the last",
        ],
    });
});

test("keep missing records without deletion reports", async () => {
    // follow three events, then list one
    const { running, objects, served, follow, read, serve } = await open();
    await using _ = running;
    served.items = [item("a", "One"), item("b", "Two"), item("c", "Three")];
    served.ending = "unknown";
    await follow();
    await serve({ items: [item("a", "Changed")] });
    const kept = await read();

    // list a guest without its event
    const guests = ["ada@example.org"];
    await serve({ items: [{ ...item("d", "Four", { guests }), event: "missing" }] });
    const waiting = await read();
    await serve({});
    const refused = await read();
    const captured = worldTelemetry(objects.store.environment).take();
    const titles = ({ entries }: typeof kept) =>
        entries
            .map(([title]) => schema.string().parse(title))
            .toSorted((one, other) => one.localeCompare(other));
    expect({
        kept: [titles(kept), kept.synced],
        waiting: [titles(waiting), waiting.synced],
        refused: [titles(refused), refused.synced],
        captured: captured.map(({ message }) => message),
    }).toEqual({
        waiting: [
            ["Changed", "Three", "Two"],
            ["true", "Synced"],
        ],
        kept: [
            ["Changed", "Three", "Two"],
            ["true", "Synced"],
        ],
        refused: [
            ["Changed", "Three", "Two"],
            ["false", "Invalid"],
        ],
        captured: [
            "record 'd/ada@example.org' is invalid: needs a record that the listing does not have",
        ],
    });
});

test("wait for the parent of a record", async () => {
    // list a guest before its event
    const { running, objects, served, follow, read, serve } = await open();
    await using _ = running;
    const guests = ["ada@example.org"];
    served.items = [{ ...item("b", "Two", { guests }), event: "after" }, item("a", "One")];
    await follow();
    const first = await read();

    // list a guest with a missing event
    await serve({
        items: [
            { ...item("c", "Three", { guests }), event: "missing" },
            item("a", "Changed"),
            item("b", "Two", { guests }),
        ],
    });
    const second = await read();
    const captured = worldTelemetry(objects.store.environment).take();
    const titles = ({ entries }: typeof first) =>
        entries
            .map(([title]) => schema.string().parse(title))
            .toSorted((one, other) => one.localeCompare(other));
    expect({
        first: [titles(first), first.synced],
        second: [titles(second), second.synced],
        captured: captured.map(({ message }) => message),
    }).toEqual({
        first: [
            ["One", "Two"],
            ["true", "Synced"],
        ],
        second: [
            ["Changed", "Two"],
            ["false", "Invalid"],
        ],
        captured: [
            "record 'c/ada@example.org' is invalid: needs a record that the listing does not have",
        ],
    });
});

/** The relation from an entry to its records. */
const NESTED = { with: Object.fromEntries([["records", true]]) };

/** A list of entries with records. */
const Nested = schema.array(
    schema.looseObject({
        /** The records. */
        records: schema.array(schema.looseObject({})).min(1),
    }),
);

test("hide the values of records", async () => {
    // follow a file with a secret, readable by Bob
    const { running, objects, access, served, ada, scope, parent, follow, serve } = await open();
    await using _ = running;
    const bob = principal.user.reference(Scope.universe.id, BOB);
    await access.relate({
        id: Identifier.create("relationship", objects.environment),
        object: agenda.reference(scope, parent.id),
        role: Role.VIEWER.id,
        subject: bob,
        createdAt: 0,
        expiresAt: null,
    });
    served.items = [
        item("a", "One", { guests: ["zinc@example.org"] }),
        { ...item("b", "Two"), values: { title: "Two", notes: "", place: "zinc" } },
    ];
    await follow();

    // follow the records on two devices, then change the secret
    const devices = await Promise.all(
        [ADA, BOB].map(async (user) => {
            const caller = principal.user.reference(Scope.universe.id, user);
            const device = await objects.replicate({ record, entry }, { scope, caller });
            device.record.findMany({}).subscribe();
            device.entry.findMany(NESTED).subscribe();

            return device;
        }),
    );
    await serve({
        items: [{ ...item("b", "Two"), values: { title: "Two", notes: "", place: "zinc two" } }],
    });

    // expect no secret in any answer
    const found = [];
    for (const [index, client] of [ada, objects.as(BOB)].entries()) {
        const listed = await client.client(bridgePackage).record.findMany({ scope });
        const device = present(devices[index], "the device");
        const synced = await device.record.findMany({});

        // read entries with records on both sides
        const { entry: entries } = client.client(agendaPackage);
        const included = await entries.findMany({ scope, ...NESTED });
        const followed = await device.entry.findMany(NESTED);
        const counts = Nested.parse([...included, ...followed]).map(
            ({ records }) => records.length,
        );
        const kept = await device.$database.select().from(record.table);

        // read the refusals as each person
        const sources = await client.client(bridgePackage).source.findMany({ scope });
        found.push([
            listed.length > 0,
            synced.length > 0,
            counts,
            JSON.stringify([listed, synced, kept, included, followed]).includes("zinc"),
            sources.map(({ unreadable }) => unreadable),
        ]);
    }
    expect(found).toEqual([
        [true, true, [1, 1], false, [[]]],
        [true, true, [1, 1], false, [undefined]],
    ]);
});

test("refuse changes to managed fields", async () => {
    const { running, follow, ada, scope, parent } = await open();
    await using _ = running;
    await follow();
    const { entry: entries } = ada.client(agendaPackage);
    const [kept] = await entries.findMany({ scope });
    const target = { spaceId: scope, id: present(kept, "the entry of the file").id };
    const text = [{ text: "Mine" }];
    const place = { spaceId: scope, parent: { id: parent.id } };
    const blocked = [
        "PRECONDITION_FAILED",
        "DECLARATION_BLOCKED",
        "cannot change 'entry': managed by its declaration, so detach it first",
    ];
    expect([
        await refusal(entries.update({ ...target, title: "Mine" })),
        await refusal(entries.replace({ ...target, field: "notes", text, run: "a" })),
        await refusal(entries.delete(target)),
        await refusal(entries.update({ ...target, place: "Home" })),
        await refusal(entries.create({ ...place, title: "Mine", notes: [] })),
    ]).toEqual([blocked, blocked, blocked, "done", "done"]);
});

test("stop without access, and continue for another person", async () => {
    // follow a file as Bob, an editor
    const { running, objects, settle, access, scope, parent, follow, read, serve } = await open();
    await using _ = running;
    const bob = principal.user.reference(Scope.universe.id, BOB);
    const id = Identifier.create("relationship", objects.environment);
    await access.relate({
        id,
        object: agenda.reference(scope, parent.id),
        role: Role.EDITOR.id,
        subject: bob,
        createdAt: 0,
        expiresAt: null,
    });
    const target = { spaceId: scope, id: (await follow(BOB)).id };
    const allowed = await read();

    // remove Bob's access, then change the file
    await objects.database.transaction(
        async (transaction) =>
            await transaction.delete(accessRelationship).where(eq(accessRelationship.id, id)),
    );
    await serve({ items: [item("new-year", "Changed")] });
    const stopped = await read();

    // continue as Ada
    const { source: own } = objects.as(ADA).client(bridgePackage);
    const denied = await refusal(objects.as(BOB).client(bridgePackage).source.connect(target));
    await own.connect(target);
    await settle();
    const [changed] = await own.findMany({ scope });
    const seen = ({ entries, synced }: typeof stopped) => [entries[0]?.[0], synced[1]];
    expect({
        allowed: seen(allowed),
        stopped: seen(stopped),
        denied: denied[0],
        connected: seen(await read()),
        delegator: changed?.delegator.id,
    }).toEqual({
        allowed: ["New Year", "Synced"],
        stopped: ["New Year", "Forbidden"],
        denied: "NOT_FOUND",
        connected: ["Changed", "Synced"],
        delegator: ADA,
    });
});

test("follow again without duplicates", async () => {
    // stop following, then edit two entries
    const { running, settle, objects, follow, read, served, ada, scope } = await open();
    await using _ = running;
    served.items = [item("a", "One"), item("b", "Two"), item("c", "Three"), item("e", "Five")];
    const first = await follow();
    const { source: sources } = ada.client(bridgePackage);
    await sources.unfollow({ spaceId: scope, id: first.id });
    await settle();
    const { entry: entries } = ada.client(agendaPackage);
    const listed = await entries.findMany({ scope });
    const target = (named: string) => ({
        spaceId: scope,
        id: present(
            listed.find(({ title }) => title === named),
            "the entry",
        ).id,
    });
    await entries.update({ ...target("One"), title: "Mine" });
    const text = [{ text: "Mine" }];
    await entries.replace({ ...target("Five"), field: "notes", text, run: "a" });
    const { reads } = served;

    // refuse a reader, then follow again
    const denied = await refusal(follow(BOB));
    Object.assign(served, {
        items: [
            item("a", "One there"),
            item("b", "Two there"),
            item("c", "Three"),
            item("d", "Four"),
            item("e", "Five there", { notes: "Theirs." }),
        ],
        version: 2,
    });
    const second = await follow();
    const { entries: after, synced } = await read();
    const managed = await objects.database.snapshot().read(entry.table).findMany({});
    expect({
        isSame: second.id === first.id,
        reads,
        denied: denied[0],
        titles: after.map(([title]) => title),
        own: managed
            .filter(({ managerName }) => managerName === null)
            .map(({ title }) => title)
            .toSorted(),
        synced,
        records: (await objects.database.snapshot().read(record.table).findMany({})).length,
    }).toEqual({
        isSame: true,
        reads: 1,
        denied: "NOT_FOUND",
        titles: ["Five", "Four", "Mine", "Three", "Two there"],
        own: ["Five", "Mine"],
        synced: ["true", "Synced"],
        records: 5,
    });
});

test("read nothing while suspended", async () => {
    // suspend a source, then change its file
    const { running, objects, served, ada, scope, follow, read, serve, settle } = await open();
    await using _ = running;
    const { id } = await follow();
    const target = { spaceId: scope, id };
    const { source: sources } = ada.client(bridgePackage);
    await sources.suspend(target);
    await serve({ items: [item("new-year", "Changed")] });
    const paused = await read();

    // stop following, then follow again
    await sources.unfollow(target);
    await settle();
    const [left] = await objects.database.snapshot().read(entry.table).findMany({});
    const { reads } = served;
    await follow();
    expect({
        paused: paused.entries.map(([title]) => title),
        manager: left?.managerName,
        reads,
        followed: (await read()).entries.map(([title]) => title),
    }).toEqual({ paused: ["New Year"], manager: null, reads: 1, followed: ["Changed"] });
});

test("stop while the agenda is in the trash", async () => {
    // delete the agenda
    const { running, served, follow, read, serve, ada, scope, parent } = await open();
    await using _ = running;
    await follow();
    const { agenda: agendas } = ada.client(agendaPackage);
    const target = { spaceId: scope, id: parent.id };
    await agendas.delete(target);
    await serve({ items: [item("new-year", "Changed")] });
    const { reads } = served;
    const resting = await read();

    // restore the agenda
    await agendas.restore(target);
    const restored = await read();
    await serve({ version: 2 });
    const titles = ({ entries }: typeof resting) => entries.map(([title]) => title);
    expect({
        reads,
        titles: [resting, restored, await read()].map((each) => titles(each)),
    }).toEqual({ reads: 1, titles: [[], ["New Year"], ["Changed"]] });
});

/** The error of an address. */
const problem = (name: string) => [
    "SERVICE_UNAVAILABLE",
    "SOURCE_UNAVAILABLE",
    `source is unavailable: '${name}'`,
];

test("list installed providers", async () => {
    // list the providers for agendas
    const { running, objects, scope } = await open();
    await using _ = running;
    const { store } = objects;
    const caller = AccessContext.of(Caller.of(SPACE), store.clock.now());
    const { providers } = await store.query(
        caller,
        source.call("providers", { spaceId: scope, definition: agendaSource.reference }),
    );
    expect(
        providers.map(({ account, collections }) => [
            account?.scopes,
            collections.map(({ collection, isPublic }) => [collection.name, isPublic]),
        ]),
    ).toEqual([
        [
            ["items"],
            [
                ["event", true],
                ["item", false],
                ["shared", false],
                ["letter", false],
                ["chat", false],
            ],
        ],
    ]);
});

test("list the accounts of one app only", async () => {
    // lend an account of Ada's to the bridge package for the agenda
    const { running, objects, scope } = await open();
    await using _ = running;
    const { store } = objects;
    const app = (id: string) => principal.installation.reference(scope, id);
    const ada = principal.user.reference(Scope.universe.id, ADA);
    const now = store.clock.now();
    const query = async (caller: Caller) =>
        await store.query(
            AccessContext.of(caller, now),
            source.call("providers", { spaceId: scope, definition: agendaSource.reference }),
        );
    const { id: host } = nth(
        await objects.database
            .snapshot()
            .read(stored.table)
            .findMany({ where: { packageId: bridgePackage.id } }),
        0,
    );
    const borrower = app(host);
    const times = { scope: HOME, createdAt: now, updatedAt: now };
    const parentId = connection.identifier("connection-01996ab0-0000-7000-8000-000000000442");
    const account = Table.completeRow(connection.table, {
        ...times,
        ...connection.table[TABLE].row({ owner: ada }),
        id: parentId,
        definitionPackageId: FILES.package.id,
        definitionVersion: "2026.10.0",
        definitionName: "item",
        name: "ada@example.org",
        spec: {
            resource: API,
            scopes: ["items"],
            protocol: { kind: "key", header: "authorization" },
        },
    });
    const lent = Table.completeRow(loan.table, {
        ...times,
        ...loan.table[TABLE].row({ borrower, installation: app(APP), person: ada }),
        id: loan.identifier(LOAN.id),
        parentId,
        object: app(BRIDGE),
        scopes: ["items"],
        resource: API,
        title: "ada@example.org",
        checkedAt: now,
    });
    await objects.database.transaction(async (transaction) => {
        await transaction.insert(connection.table).values(account);
        await transaction.insert(loan.table).values(lent);
    });

    // list them as each app
    const titles = async (caller: Caller) =>
        (await query(caller)).providers.map(
            ({ loans }) => loans?.map(({ title }) => title) ?? null,
        );
    expect({
        agenda: await titles(Caller.onBehalfOf(ada, app(APP))),
        person: await titles(Caller.of(ada)),
        other: await titles(Caller.onBehalfOf(ada, app(BRIDGE))),
    }).toEqual({
        agenda: [["ada@example.org"]],
        person: [["ada@example.org"]],
        other: [null],
    });
});

test("refuse the account of one app to another", async () => {
    // follow the items for the agenda
    const { running, objects, settle, simulation, api, lost, connect, scope, parent, read } =
        await open();
    await using _ = running;
    const values = { title: "Secret", notes: "" };
    api.set("a", { key: "a", values, version: 1, isLocked: false });
    await connect();
    const { store } = objects;
    const row = nth(await objects.as(ADA).client(bridgePackage).source.findMany({ scope }), 0);

    // ask for the account as another app that acts for the same person
    const ada = principal.user.reference(Scope.universe.id, ADA);
    const act = (id: string) =>
        AccessContext.of(
            Caller.onBehalfOf(ada, principal.installation.reference(scope, id)),
            store.clock.now(),
        );
    const collection = { packageId: FILES.package.id, name: "item" };
    const attempt = async (caller: AccessContext) => {
        const mutate = async (call: Call) =>
            await refusal(
                store.mutate(caller, { id: RequestId.create(store.environment), calls: [call] }),
            );
        const place = { spaceId: scope, parent: agenda.reference(scope, parent.id) };
        const address = { ...place, collection, address: "mine", loan: LOAN };

        return {
            follow: await mutate(
                source.call("follow", { ...address, definition: agendaSource.reference }),
            ),
            connect: await mutate(
                source.call("connect", { spaceId: scope, id: row.id, loan: LOAN }),
            ),
            preview: await refusal(
                store.query(
                    caller,
                    source.call("preview", {
                        ...address,
                        definition: agendaSource.reference,
                        values: {},
                    }),
                ),
            ),
        };
    };
    const allowed = await attempt(act(APP));
    const other = await attempt(act(BRIDGE));

    // read nothing more with a loan for another app
    lost.app = installation.reference(scope, BRIDGE);
    api.set("b", { key: "b", values: { title: "Later", notes: "" }, version: 1, isLocked: false });
    await simulation.jump(store.clock.now() + HOUR);
    await settle();
    const { entries, synced } = await read();
    const denied = problem("Forbidden");
    expect({ allowed, other, entries, synced }).toEqual({
        allowed: { follow: "done", connect: "done", preview: "done" },
        other: { follow: denied, connect: denied, preview: denied },
        entries: [["Secret", []]],
        synced: ["false", "Unauthorized"],
    });
});

test("preview for the own type of an app only", async () => {
    // ask as an app with some permissions
    const { running, objects, scope, parent } = await open();
    await using _ = running;
    const { store } = objects;
    const inside = { parent: agenda.reference(scope, parent.id) };
    const collection = { packageId: FILES.package.id, name: "event" };
    const address = `https://${HOST}/holidays`;
    const attempt = async (
        id: string,
        permissions: readonly Permission[],
        definition = agendaSource.reference,
    ) => {
        const caller = actAs(id, permissions, store.clock.now());
        const ask = async (place: { readonly parent?: ObjectReference }) => {
            const asked = { spaceId: scope, definition, ...place };
            const preview = { ...asked, collection, address, values: {} };
            const answers = [
                await refusal(store.query(caller, source.call("providers", asked))),
                await refusal(store.query(caller, source.call("preview", preview))),
            ];

            return answers.map((each) => (each === "done" ? each : each.slice(0, 2).join(" ")));
        };

        return { inside: await ask(inside), new: await ask({}) };
    };

    // try the app, other apps and fewer permissions
    const read = agenda.policy.permission("read");
    const missing = { packageId: AGENDA_MISSING, name: "agenda" };
    const found = {
        app: await attempt(APP, OWN),
        reader: await attempt(APP, [read]),
        part: await attempt(
            APP,
            OWN.filter(({ type }) => type !== agenda.name),
        ),
        other: await attempt(BRIDGE, OWN),
        absent: await attempt(BRIDGE, OWN, missing),
        shell: await attempt(BRIDGE, [...OWN, installation.permission("read")]),
        mirror: await attempt(BRIDGE, OWN, mirrorSource.reference),
    };
    const done = ["done", "done"];
    const foreign = "SERVICE_UNAVAILABLE SOURCE_UNAVAILABLE";
    const outside = "FORBIDDEN GRANT_DENIED";
    const denied = [foreign, foreign];
    const limited = [outside, outside];
    expect(found).toEqual({
        app: { inside: done, new: done },
        reader: { inside: limited, new: limited },
        part: { inside: limited, new: limited },
        other: { inside: denied, new: denied },
        absent: { inside: denied, new: denied },
        shell: { inside: ["done", foreign], new: ["done", foreign] },
        mirror: { inside: done, new: denied },
    });
});

test("connect, synchronize and stop with the own types of an app", async () => {
    // act as the app without any declared permission
    const { running, objects, settle, served, scope, simulation } = await open();
    await using _ = running;
    served.items = [item("a", "One")];
    const { store } = objects;
    const caller = () => actAs(APP, OWN, store.clock.now());
    const query = async <Result>(call: Call<Result>) => await store.query(caller(), call);
    const mutate = async (call: Call) =>
        await store.mutate(caller(), { id: RequestId.create(store.environment), calls: [call] });

    // look at the address, then create an agenda that follows it
    const definition = agendaSource.reference;
    const place = {
        spaceId: scope,
        collection: { packageId: FILES.package.id, name: "event" },
        address: `https://${HOST}/holidays`,
    };
    const { providers } = await query(source.call("providers", { spaceId: scope, definition }));
    const { records } = await query(source.call("preview", { ...place, definition, values: {} }));
    const id = agenda.identifier("agenda-01996ab0-0000-7000-8000-000000000501");
    await mutate(agenda.call("create", { spaceId: scope, id, name: "Mine" }));
    const parent = agenda.reference(scope, id);
    await mutate(source.call("follow", { ...place, parent, definition }));
    await settle();

    // read what arrived
    const titles = async () =>
        (await query(entry.call("list", { spaceId: scope }))).items.map(({ title }) => title);
    const row = async () => nth((await query(source.call("list", { spaceId: scope }))).items, 0);
    const first = await titles();
    const followed = await row();
    const synced = (await query(record.call("list", { spaceId: scope }))).items.length;

    // update, stop, and connect again
    const target = { spaceId: scope, id: followed.id };
    served.items = [item("a", "Two")];
    served.version += 1;
    await simulation.jump(simulation.clock.now() + HOUR);
    await mutate(source.call("refresh", target));
    await settle();
    const second = await titles();
    await mutate(source.call("unfollow", target));
    await settle();
    const isEnded = (await row()).endedAt !== null;
    await mutate(source.call("connect", target));
    await settle();
    expect({
        providers: providers.map(({ title }) => title),
        records: records.map(({ key }) => key),
        provider: followed.provider?.title,
        synced,
        first,
        second,
        isEnded,
        isConnected: (await row()).endedAt === null,
    }).toEqual({
        providers: ["files"],
        records: ["a"],
        provider: "files",
        synced: 1,
        first: ["One"],
        second: ["Two"],
        isEnded: true,
        isConnected: true,
    });
});

test("preview an address without storing it", async () => {
    // preview a public and a private address
    const { running, objects, access, served, ada, scope, parent } = await open();
    await using _ = running;
    served.items = [item("a", "A title only the file has")];
    const { source: sources } = ada.client(bridgePackage);
    const options = {
        spaceId: scope,
        definition: agendaSource.reference,
        collection: { packageId: FILES.package.id, name: "event" },
        values: {},
    };
    const found = await sources.preview({ ...options, address: `webcal://${HOST}/holidays` });
    const denied = await refusal(sources.preview({ ...options, address: "https://127.0.0.1/" }));
    served.status = 404;
    const missing = await refusal(
        sources.preview({ ...options, address: `https://${HOST}/holidays` }),
    );

    // preview as Bob, with and without access
    served.status = 200;
    const { source: others } = objects.as(BOB).client(bridgePackage);
    const place = { ...options, address: `https://${HOST}/holidays` };
    const own = { ...place, parent: agenda.reference(scope, parent.id) };
    const stranger = [await refusal(others.preview(own)), await refusal(others.preview(place))];
    await access.relate({
        id: Identifier.create("relationship", objects.environment),
        object: agenda.reference(scope, parent.id),
        role: Role.EDITOR.id,
        subject: principal.user.reference(Scope.universe.id, BOB),
        createdAt: 0,
        expiresAt: null,
    });
    const editor = [await refusal(others.preview(own)), await refusal(others.preview(place))];

    // expect no content in the log or the tables
    const log = await objects.database.all(sql`SELECT * FROM "__destack_log"`).catch(String);
    expect({
        stranger: stranger.map(([code]) => code),
        editor: editor.map((each) => (each === "done" ? each : each[0])),
        root: found.root,
        keys: found.records.map(({ key }) => key),
        denied,
        missing,
        sources: (await objects.database.snapshot().read(source.table).findMany({})).length,
        isLogged: JSON.stringify(log).includes("A title only the file has"),
        isRead: Array.isArray(log) && log.length > 0,
        captured: worldTelemetry(objects.store.environment).take().length,
    }).toEqual({
        stranger: ["FORBIDDEN", "NOT_FOUND"],
        editor: ["done", "NOT_FOUND"],
        root: { name: "Holidays" },
        keys: ["a"],
        denied: problem("Unreachable"),
        missing: problem("Missing"),
        sources: 0,
        isLogged: false,
        isRead: true,
        captured: 0,
    });
});

test("synchronize changes in both directions", async () => {
    // follow an open and a locked item
    const { running, connect, settle, simulation, api, lost, ada, scope, parent, read } =
        await open();
    await using _ = running;
    const given = { version: 1, isLocked: false };
    api.set("a", { key: "a", values: { title: "One", notes: "" }, ...given });
    api.set("b", { key: "b", values: { title: "Two", notes: "" }, ...given, isLocked: true });
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const find = async (title: string) =>
        present(
            (await entries.findMany({ scope })).find((each) => each.title === title),
            `the entry '${title}'`,
        );
    const titles = () => [...api.values()].map(({ values }) => values.title).toSorted();
    const spaces = { spaceId: scope };

    // update, create and lose an answer
    const one = await find("One");
    await entries.update({ ...spaces, id: one.id, revision: one.revision, title: "First" });
    await settle();
    lost.answers = 1;
    await entries.create({ ...spaces, parent: { id: parent.id }, title: " Three ", notes: NOTES });
    await settle();
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    const sent = { here: (await read()).entries.map(([title]) => title), there: titles() };

    // refuse a locked item and a loud title
    const two = await find("Two");
    const locked = await Promise.all([
        refusal(entries.update({ ...spaces, id: two.id, revision: two.revision, title: "Second" })),
        refusal(entries.delete({ ...spaces, id: two.id })),
    ]);
    const first = await find("First");
    await entries.update({ ...spaces, id: first.id, revision: first.revision, title: "LOUD" });
    await settle();
    expect({ sent, locked: locked.map(([, code]) => code), there: titles() }).toEqual({
        sent: { here: ["First", "Three", "Two"], there: ["First", "Three", "Two"] },
        locked: ["DECLARATION_BLOCKED", "DECLARATION_BLOCKED"],
        there: ["First", "Three", "Two"],
    });
});

test("record the app and the person as authors", async () => {
    // follow an item
    const { running, connect, settle, simulation, objects, api, ada, scope, parent } = await open();
    await using _ = running;
    const given = { key: "a", isLocked: false };
    api.set("a", { ...given, values: { title: "One", notes: "", topic: "Work" }, version: 1 });
    await connect();
    const { entry: entries, agenda: agendas } = ada.client(agendaPackage);
    const readAuthors = async () => {
        const { createdBy, updatedBy } = nth(await entries.findMany({ scope }), 0);

        return [createdBy?.id, updatedBy?.id];
    };
    const imported = await readAuthors();

    // change the item as the person, then at the provider
    const one = nth(await entries.findMany({ scope }), 0);
    const target = { spaceId: scope, id: one.id, revision: one.revision };
    await entries.update({ ...target, topic: "Home" });
    const changed = await readAuthors();
    await settle();
    const sent = present(api.get("a"), "the item");
    const values = { ...sent.values, topic: "Travel" };
    api.set("a", { ...sent, values, version: sent.version + 1 });
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();

    // expect the app as the author of its changes only, and the person's agenda
    const revisions = await objects.database
        .snapshot()
        .read(history.table)
        .findMany({ where: { parent: { id: one.id } }, orderBy: { startedAt: "asc" } });
    const followed = (await agendas.findMany({ scope })).find(({ id }) => id === parent.id);
    expect({
        imported,
        changed,
        updated: await readAuthors(),
        revisions: revisions.map(({ fields, caller }) => [fields["topic"]?.after, caller.id]),
        agenda: followed?.createdBy?.id,
    }).toEqual({
        imported: [APP, APP],
        changed: [APP, ADA],
        updated: [APP, APP],
        revisions: [
            ["Work", APP],
            ["Home", ADA],
            ["Travel", APP],
        ],
        agenda: ADA,
    });
});

/** Read when an object was created and last changed, and by whom. */
function timesOf(row: {
    readonly createdAt: number;
    readonly updatedAt: number;
    readonly updatedBy: { readonly id: string } | null;
}) {
    return [row.createdAt, row.updatedAt, row.updatedBy?.id];
}

test("record the times of the provider", async () => {
    // import a conversation with a letter of the last month
    const { running, ada, chat, connect, scope, settle, simulation } = await open();
    await using _ = running;
    const start = simulation.clock.now();
    const [first, second] = [start - 900 * HOUR, start - 800 * HOUR];
    const trip = { id: "trip", topic: "Trip", trash: [] };
    chat.chats = [{ ...trip, letters: ["two"], times: { trip: second, two: second } }];
    await connect(ADA, "chat");
    const { conversation: conversations, letter: all } = ada.client(agendaPackage);
    const read = async () => ({
        conversation: (await conversations.findMany({ scope })).map(timesOf),
        letters: Object.fromEntries(
            (await all.findMany({ scope })).map((row) => [row.text, timesOf(row)]),
        ),
    });
    const imported = await read();

    // rename it as the person, then import an earlier letter
    const { id, revision } = nth(await conversations.findMany({ scope }), 0);
    const at = simulation.clock.now();
    await conversations.update({ spaceId: scope, id, revision, topic: "Journey" });
    await settle();
    const renamed = await read();
    const times = { trip: second, one: first, two: second };
    chat.chats = [{ ...trip, topic: "Journey", letters: ["one", "two"], times }];
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();

    // expect the times of the provider, and that of the person's change
    const two = [second, second, APP];
    const changed = [[second, at, ADA]];
    expect({ imported, renamed, later: await read() }).toEqual({
        imported: { conversation: [two], letters: { two } },
        renamed: { conversation: changed, letters: { two } },
        later: { conversation: changed, letters: { one: [first, first, APP], two } },
    });
});

test("delete no items with their agenda", async () => {
    // follow five items
    const { running, connect, settle, simulation, api, lost, ada, scope, parent } = await open();
    await using _ = running;
    for (const key of ["a", "b", "c", "d", "e"]) {
        const values = { title: `Item ${key}`, notes: "" };
        api.set(key, { key, values, version: 1, isLocked: false });
    }
    await connect();
    const { entry: entries, agenda: agendas } = ada.client(agendaPackage);
    const { source: sources } = ada.client(bridgePackage);
    const target = { spaceId: scope, id: parent.id };
    const pass = async () => {
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();
        const [followed] = await sources.findMany({ scope });

        return {
            there: api.size,
            writes: lost.writes,
            synced: followed?.conditions["synced"]?.reason,
        };
    };

    // delete and restore the agenda
    await agendas.delete(target);
    await settle();
    const trashed = await pass();
    await agendas.restore(target);
    await settle();
    const restored = await pass();
    const back = (await entries.findMany({ scope })).length;

    // delete the agenda during a batch
    const two = await entries.findMany({ scope, limit: 2 });
    lost.onWrite = async () => {
        lost.onWrite = undefined;
        await agendas.delete(target);
    };
    for (const { id } of two) {
        await entries.delete({ spaceId: scope, id });
    }
    await settle();
    const during = await pass();

    // restore the agenda, then purge it
    await agendas.restore(target);
    await settle();
    const after = await pass();
    await agendas.delete(target);
    await agendas.purge(target);
    await settle();
    expect({ trashed, restored, back, during, after, purged: await pass() }).toEqual({
        trashed: { there: 5, writes: 0, synced: "Synced" },
        restored: { there: 5, writes: 0, synced: "Synced" },
        back: 5,
        during: { there: 4, writes: 1, synced: "Synced" },
        after: { there: 3, writes: 2, synced: "Synced" },
        purged: { there: 3, writes: 2, synced: undefined },
    });
});

test("send nothing without access or a loan", async () => {
    // follow two items as Bob, an editor
    const { running, connect, settle, simulation, api, lost, ada, scope, objects, access, parent } =
        await open();
    await using _ = running;
    for (const key of ["a", "b"]) {
        const values = { title: `Item ${key}`, notes: "" };
        api.set(key, { key, values, version: 1, isLocked: false });
    }
    const id = Identifier.create("relationship", objects.environment);
    await access.relate({
        id,
        object: agenda.reference(scope, parent.id),
        role: Role.EDITOR.id,
        subject: principal.user.reference(Scope.universe.id, BOB),
        createdAt: 0,
        expiresAt: null,
    });
    await connect(BOB);
    const { entry: entries } = ada.client(agendaPackage);
    const change = async (title: string) => {
        for (const { id: entryId, revision } of await entries.findMany({ scope })) {
            await entries.update({
                spaceId: scope,
                id: entryId,
                revision,
                title: `${title} ${entryId.slice(-1)}`,
            });
        }
        await settle();
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();

        return lost.writes;
    };

    // end the loan during a batch
    lost.onWrite = async () => {
        lost.isTaken = true;
    };
    const taken = await change("Taken");
    lost.onWrite = undefined;
    lost.isTaken = false;
    const lent = await change("Lent");

    // remove Bob's access during a batch
    lost.onWrite = async () => {
        lost.onWrite = undefined;
        await objects.database.transaction(
            async (transaction) =>
                await transaction.delete(accessRelationship).where(eq(accessRelationship.id, id)),
        );
    };
    const denied = await change("Denied");
    const later = await change("Later");
    expect({ taken, lent, denied, later }).toEqual({ taken: 1, lent: 4, denied: 5, later: 5 });
});

test("send changes made during a request", async () => {
    // follow an item, and act during each change
    const { running, connect, settle, simulation, api, lost, ada, scope, parent } = await open();
    await using _ = running;
    const values = { title: "One", notes: "" };
    api.set("a", { key: "a", values, version: 1, isLocked: false });
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const during = async (act: () => Promise<unknown>, meanwhile: () => Promise<unknown>) => {
        lost.onWrite = async () => {
            lost.onWrite = undefined;
            await meanwhile();
        };
        await act();
        await settle();
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();
        const here = (await entries.findMany({ scope })).map(({ title = "" }) => title);

        return [here.toSorted(), [...api.values()].map((each) => each.values.title).toSorted()];
    };
    const { id } = nth(await entries.findMany({ scope }), 0);
    const rename = async (title: string) => {
        const { revision } = present(
            await entries.findFirst({ scope, where: { id } }),
            "the entry",
        );
        await entries.update({ spaceId: scope, id, revision, title });
    };

    // act during an update, a deletion and a creation
    const refused = await during(
        async () => await rename("LOUD"),
        async () => await rename("Quiet"),
    );
    const restored = await during(
        async () => await entries.delete({ spaceId: scope, id }),
        async () => await entries.restore({ spaceId: scope, id }),
    );
    let made = "";
    const deleted = await during(
        async () => {
            const { id: madeId } = await entries.create({
                spaceId: scope,
                parent: { id: parent.id },
                title: "Made",
                notes: [],
            });
            made = madeId;
        },
        async () => await entries.delete({ spaceId: scope, id: entry.identifier(made) }),
    );
    expect({ refused, restored, deleted }).toEqual({
        refused: [["Quiet"], ["Quiet"]],
        restored: [["Quiet"], ["Quiet"]],
        deleted: [["Quiet"], ["Quiet"]],
    });
});

test("keep detached entries, and stop on unfollow", async () => {
    // stop following, edit an item, then follow again
    const { running, connect, settle, simulation, api, lost, ada, scope } = await open();
    await using _ = running;
    for (const key of ["a", "b", "c"]) {
        const values = { title: `Item ${key}`, notes: "" };
        api.set(key, { key, values, version: 1, isLocked: false });
    }
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const { source: sources } = ada.client(bridgePackage);
    const { id: sourceId, loan: lent } = nth(await sources.findMany({ scope }), 0);
    const target = { spaceId: scope, id: sourceId };
    const find = async (title: string) =>
        present(
            (await entries.findMany({ scope })).find((each) => each.title === title),
            title,
        );
    const rename = async (from: string, title: string) => {
        const { id, revision } = await find(from);
        await entries.update({ spaceId: scope, id, revision, title });
    };
    const titles = () => [...api.values()].map(({ values }) => values.title).toSorted();
    await sources.unfollow(target);
    await settle();
    await rename("Item a", "Mine");
    await sources.connect({ ...target, loan: present(lent, "the loan of the source") });
    await settle();

    // edit and delete the detached entry
    await rename("Mine", "Still mine");
    await settle();
    await entries.delete({ spaceId: scope, id: (await find("Still mine")).id });
    await settle();
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    const own = { there: titles(), writes: lost.writes };

    // stop following during a batch
    lost.onWrite = async () => {
        lost.onWrite = undefined;
        await sources.unfollow(target);
    };
    await rename("Item b", "Item b2");
    await rename("Item c", "Item c2");
    await settle();
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    const [ended] = await sources.findMany({ scope });
    expect({
        own,
        writes: lost.writes,
        dueAt: ended?.dueAt,
        isEnded: ended?.endedAt !== null,
    }).toEqual({
        own: { there: ["Item a", "Item b", "Item c"], writes: 0 },
        writes: 1,
        dueAt: null,
        isEnded: true,
    });
});

test("send no change twice after following again", async () => {
    // stop following with a new entry on each side
    const seen: Record<string, unknown> = {};
    for (const way of ["unfollow", "delete"] as const) {
        const { running, connect, settle, simulation, api, ada, scope, parent } = await open();
        await using _ = running;
        const values = { title: "Theirs", notes: "" };
        api.set("a", { key: "a", values, version: 1, isLocked: false });
        await connect();
        const { entry: entries } = ada.client(agendaPackage);
        const { source: sources } = ada.client(bridgePackage);
        const add = async (title: string) =>
            await entries.create({ spaceId: scope, parent: { id: parent.id }, title, notes: [] });
        const pass = async () => {
            await simulation.jump(simulation.clock.now() + HOUR);
            await settle();
        };
        await add("Ours");
        await pass();
        await sources[way]({ spaceId: scope, id: nth(await sources.findMany({ scope }), 0).id });
        await pass();

        // follow again, and edit every entry
        await add("Meanwhile");
        await pass();
        await connect();
        await pass();
        for (const { id, revision, title } of await entries.findMany({ scope })) {
            await entries.update({ spaceId: scope, id, revision, title: `${title} again` });
        }
        await pass();
        await pass();
        seen[way] = [...api.values()].map((each) => each.values.title).toSorted();
    }
    expect(seen).toEqual({
        unfollow: ["Meanwhile again", "Ours again", "Theirs again"],
        delete: ["Ours again", "Theirs again"],
    });
});

/** Store items at the provider. */
function put(api: Map<string, ApiItem>, keys: readonly string[], title = "Item"): void {
    for (const key of keys) {
        const version = (api.get(key)?.version ?? 0) + 1;
        const values = { title: `${title} ${key}`, notes: "" };
        api.set(key, { key, values, version, isLocked: false });
    }
}

/** Fail one commit of a database until disposed. */
function stopAt(
    database: DatabaseConnection,
    at: number,
): Disposable & { readonly isReached: boolean } {
    const commit = database.commit.bind(database);
    const stop = {
        isReached: false,
        [Symbol.dispose]: () => void Reflect.deleteProperty(database, "commit"),
    };
    let left = at;
    database.commit = async (...given) => {
        left -= 1;
        if (left === 0) {
            stop.isReached = true;
            throw new Error("the run stops");
        }

        return await commit(...given);
    };

    return stop;
}

/** Sort titles. */
function sortedTitles(titles: readonly (string | undefined)[]): string[] {
    return titles.map((title) => title ?? "").toSorted((one, other) => one.localeCompare(other));
}

test.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])(
    "recover from a failure at any commit, from commit %i",
    async (from) => {
        // follow five items
        const { running, connect, settle, simulation, api, lost, ada, scope, parent, objects } =
            await open();
        await using _ = running;
        lost.pageSize = 2;
        put(api, ["a", "b", "c", "d", "e"]);
        await connect();
        const { entry: entries } = ada.client(agendaPackage);
        const { source: sources } = ada.client(bridgePackage);
        const pass = async () => {
            await simulation.jump(simulation.clock.now() + HOUR);
            await settle();
        };

        // fail every twelfth commit in turn
        let isStopped = true;
        for (let at = from; isStopped; at += 12) {
            // change both sides, which leaves five items
            const [first, second, third, fourth, fifth] = [...api.values()];
            api.delete(present(second, "the second item").key);
            api.delete(present(fifth, "the fifth item").key);
            put(api, [present(third, "the third item").key, `f${at}`], "New");
            const place = { spaceId: scope, parent: { id: parent.id } };
            await entries.create({ ...place, title: `Ours ${at}`, notes: [] });
            const { title: changed } = present(fourth, "the fourth item").values;
            const { id, revision } = present(
                (await entries.findMany({ scope })).find(({ title }) => title === changed),
                "the item to change",
            );
            await entries.update({ spaceId: scope, id, revision, title: `Ours d${at}` });

            // fail a commit of the pass that brings the changes, then recover
            using stop = stopAt(objects.database, at);
            await pass();
            isStopped = stop.isReached;
            await pass();
            await pass();
            worldTelemetry(objects.store.environment).take();

            // expect the same items on both sides
            const here = (await entries.findMany({ scope })).map(({ title }) => title);
            const there = [...api.values()].map(({ values }) => values.title);
            const [followed] = await sources.findMany({ scope });
            const all = sortedTitles([
                present(first, "the first item").values.title,
                `New ${present(third, "the third item").key}`,
                `New f${at}`,
                `Ours ${at}`,
                `Ours d${at}`,
            ]);
            expect([
                at,
                sortedTitles(here),
                sortedTitles(there),
                followed?.conditions["synced"]?.reason,
            ]).toEqual([at, all, all, "Synced"]);
        }
    },
);

test("keep entries created during a listing", async () => {
    // create an entry between two pages
    const { running, connect, settle, simulation, api, lost, ada, scope, parent } = await open();
    await using _ = running;
    lost.pageSize = 2;
    put(api, ["x", "y", "z"]);
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const place = { spaceId: scope, parent: { id: parent.id } };
    lost.onPage = async (at) => {
        if (at !== "") {
            lost.onPage = undefined;
            put(api, ["w"]);
            await entries.create({ ...place, title: "Ours", notes: [] });
        }
    };
    const counts: (readonly [number, number])[] = [];
    for (let hour = 0; hour < 3; hour += 1) {
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();
        counts.push([(await entries.findMany({ scope })).length, api.size]);
    }
    expect(counts).toEqual([
        [5, 5],
        [5, 5],
        [5, 5],
    ]);
});

test.each(["suspend", "unfollow", "connect", "account", "release", "trash"] as const)(
    "continue a listing after '%s'",
    async (event) => {
        // follow five items, then change both sides
        const { running, served, connect, settle, simulation, api, lost, ada, scope, parent } =
            await open();
        await using _ = running;
        lost.pageSize = 2;
        put(api, ["a", "b", "c", "d", "e"]);
        await connect();
        const { agenda: agendas, entry: entries } = ada.client(agendaPackage);
        const { source: sources } = ada.client(bridgePackage);
        const { id, loan: lent } = nth(await sources.findMany({ scope }), 0);
        const target = { spaceId: scope, id };
        const agendaTarget = { spaceId: scope, id: parent.id };
        const again = async () =>
            await sources.connect({ ...target, loan: present(lent, "the loan of the source") });
        api.delete("a");
        put(api, ["c", "f"], "New");
        const { id: ownId, revision } = present(
            (await entries.findMany({ scope })).find(({ title }) => title === "Item e"),
            "the item to change",
        );
        const interrupt = {
            suspend: async () => await sources.suspend(target),
            unfollow: async () => await sources.unfollow(target),
            connect: again,
            account: async () => void (lost.account = "bob@example.org"),
            release: async () => void (served.isInstalled = false),
            trash: async () => await agendas.delete(agendaTarget),
        }[event];
        const resume = {
            suspend: async () => await sources.resume(target),
            unfollow: again,
            connect: again,
            account: async () => void (lost.account = "ada@example.org"),
            release: async () => {
                served.isInstalled = true;
                lost.isExpired = true;
            },
            trash: async () => await agendas.restore(agendaTarget),
        }[event];

        // interrupt the second page
        lost.onPage = async (at) => {
            if (at !== "") {
                lost.onPage = undefined;
                await interrupt();
            }
        };
        const pass = async () => {
            await simulation.jump(simulation.clock.now() + HOUR);
            await settle();
        };
        await entries.update({ spaceId: scope, id: ownId, revision, title: "Ours e" });
        await pass();
        await pass();
        const meanwhile = lost.writes;

        // resume, then compare both sides
        await resume();
        await settle();
        await pass();
        await pass();
        const [followed] = await sources.findMany({ scope });
        const all = ["Item b", "Item d", "New c", "New f", "Ours e"];

        // expect a detached entry after unfollow
        const own = event === "unfollow" ? ["Item a"] : [];
        expect({
            here: sortedTitles((await entries.findMany({ scope })).map(({ title }) => title)),
            there: sortedTitles([...api.values()].map(({ values }) => values.title)),
            meanwhile,
            synced: followed?.conditions["synced"]?.reason,
            listing: followed?.listing,
        }).toEqual({
            here: [...own, ...all],
            there: all,
            meanwhile: 1,
            synced: "Synced",
            listing: null,
        });
    },
);

test("restart after an expired page", async () => {
    // expire the second page
    const { running, connect, settle, simulation, api, lost, ada, scope } = await open();
    await using _ = running;
    lost.pageSize = 2;
    put(api, ["a", "b", "c"]);
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const { source: sources } = ada.client(bridgePackage);
    api.delete("a");
    const seen: unknown[] = [];
    lost.isExpired = true;
    lost.pages = 0;
    lost.onPage = async () => {
        seen.push((await entries.findMany({ scope })).length);
    };
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    await simulation.jump(simulation.clock.now() + 2000);
    await settle();
    const [followed] = await sources.findMany({ scope });
    expect({
        seen,
        here: (await entries.findMany({ scope })).length,
        synced: followed?.conditions["synced"]?.reason,
    }).toEqual({ seen: [3], here: 2, synced: "Synced" });
});

test("keep a record that one listing missed", async () => {
    // hide one item from the first listing, and delete another
    const { running, connect, settle, simulation, api, lost, ada, scope } = await open();
    await using _ = running;
    lost.pageSize = 2;
    put(api, ["a", "b", "c", "d", "e"]);
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const pass = async () => {
        lost.pages = 0;
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();
        const titles = (await entries.findMany({ scope })).map(({ title }) => title);

        return [sortedTitles(titles), lost.pages];
    };
    api.delete("b");
    lost.missed = { key: "d", listings: 1 };
    const missed = await pass();

    // delete an item between two listings
    let listings = 0;
    lost.onPage = async (at) => {
        listings += at === "" ? 1 : 0;
        if (at === "" && listings === 2) {
            api.delete("a");
        }
    };
    api.delete("c");
    put(api, ["f", "g"]);
    const between = await pass();
    lost.onPage = undefined;
    const later = await pass();
    expect({ missed, between, later }).toEqual({
        missed: [["Item a", "Item c", "Item d", "Item e"], 4],
        between: [["Item a", "Item d", "Item e", "Item f", "Item g"], 5],
        later: [["Item d", "Item e", "Item f", "Item g"], 4],
    });
});

test("refuse a listing that always expires", async () => {
    // expire every page, then all pages but the first
    const { running, connect, settle, simulation, api, lost, ada, scope, objects } = await open();
    await using _ = running;
    lost.pageSize = 2;
    put(api, ["a", "b", "c"]);
    await connect();
    const { source: sources } = ada.client(bridgePackage);
    const pass = async () => {
        lost.pages = 0;
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();
        const [followed] = await sources.findMany({ scope });

        return [lost.pages, followed?.conditions["synced"]?.reason];
    };
    lost.isExpired = "always";
    const every = await pass();
    lost.isExpired = false;
    lost.onPage = async (at) => {
        lost.isExpired = at !== "";
    };
    const second = await pass();
    lost.onPage = undefined;
    lost.isExpired = false;
    const after = await pass();
    const captured = worldTelemetry(objects.store.environment).take();
    expect({ every, second, after, captured: captured.map(({ message }) => message) }).toEqual({
        every: [1, "Invalid"],
        second: [4, "Invalid"],
        after: [2, "Synced"],
        captured: [
            "listing is invalid: page '1' expired 'without a cursor'",
            "listing is invalid: page '2' expired 'again'",
        ],
    });
});

test("refuse one key for two types", async () => {
    // list two types with one key
    const { running, objects, follow, serve, read } = await open();
    await using _ = running;
    await follow();
    const event = item("party", "Party", { guests: ["bob"] });
    await serve({ items: [event] });
    const alone = (await read()).synced;
    await serve({ items: [item("party", "Party"), item("party/bob", "Bob")] });
    const later = (await read()).synced;
    await serve({ items: [event, item("party/bob", "Bob")] });
    const beside = (await read()).synced;
    const captured = worldTelemetry(objects.store.environment).take();
    expect({ alone, later, beside, captured: captured.map(({ message }) => message) }).toEqual({
        alone: ["true", "Synced"],
        later: ["false", "Invalid"],
        beside: ["false", "Invalid"],
        captured: [
            "record 'party/bob' is invalid: a record of another type has its key",
            "listing is invalid: two records have one key",
        ],
    });
});

test.each(["unlisted", "listed"] as const)(
    "keep the entry of an unreadable item whose listing has deleted items as '%s'",
    async (deleted) => {
        // follow three items on two pages
        const { running, connect, settle, simulation, api, lost, ada, scope } = await open();
        await using _ = running;
        lost.pageSize = 2;
        lost.deleted = deleted;
        put(api, ["a", "b", "c"]);
        await connect();
        const { entry: entries } = ada.client(agendaPackage);
        const { record: records, source: sources } = ada.client(bridgePackage);
        const pass = async () => {
            await simulation.jump(simulation.clock.now() + HOUR);
            await settle();
            const [followed] = await sources.findMany({ scope });
            const refused = (await records.findMany({ scope })).find(
                ({ refusedAt }) => refusedAt !== null,
            );

            return {
                here: sortedTitles((await entries.findMany({ scope })).map(({ title }) => title)),
                synced: followed?.conditions["synced"]?.reason,
                unreadable: followed?.unreadable,
                refused: refused?.refusedReason,
                writes: lost.writes,
            };
        };

        // make an item unreadable
        put(api, ["b"], "Riddle");
        const riddle = await pass();

        // edit the entry, then repair the item
        const { id, revision } = present(
            (await entries.findMany({ scope })).find(({ title }) => title === "Item b"),
            "the item that became a riddle",
        );
        await entries.update({ spaceId: scope, id, revision, title: "Ours b" });
        await settle();
        const changed = await pass();
        put(api, ["b"], "Solved");
        const unreadable = [{ key: "b", title: "Riddle b", reason: "Nobody can read it." }];
        const left = { synced: "Synced", unreadable, writes: 0 };
        expect({ riddle, changed, solved: await pass() }).toEqual({
            riddle: { ...left, here: ["Item a", "Item b", "Item c"], refused: undefined },
            changed: {
                ...left,
                here: ["Item a", "Item c", "Ours b"],
                refused: "unreadable",
            },
            solved: {
                here: ["Item a", "Item c", "Solved b"],
                synced: "Synced",
                unreadable: [],
                refused: undefined,
                writes: 0,
            },
        });
    },
);

test("ask before deleting most entries of several pages", async () => {
    // lose eleven of fourteen items
    const { running, connect, settle, simulation, api, lost, ada, scope } = await open();
    await using _ = running;
    lost.pageSize = 3;
    const keys = Array.from({ length: 14 }, (_each, index) => String.fromCharCode(97 + index));
    put(api, keys);
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const { source: sources } = ada.client(bridgePackage);
    const seen = async () => {
        const [followed] = await sources.findMany({ scope });

        return [(await entries.findMany({ scope })).length, followed?.conditions["synced"]?.reason];
    };
    const all = await seen();
    for (const key of keys.slice(0, 11)) {
        api.delete(key);
    }
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    const most = await seen();

    // restore one item, then accept the deletion
    put(api, ["b"]);
    const { id } = nth(await sources.findMany({ scope }), 0);
    await sources.prune({ spaceId: scope, id });
    await settle();
    expect({ all, most, pruned: await seen() }).toEqual({
        all: [14, "Synced"],
        most: [14, "Emptied"],
        pruned: [4, "Synced"],
    });
});

test("wait for a referenced record on a later page", async () => {
    // refer to an item on a later page
    const { running, connect, settle, simulation, api, lost, ada, scope, objects } = await open();
    await using _ = running;
    lost.pageSize = 1;
    put(api, ["a", "b", "c"]);
    const refer = (key: string) => {
        const known = present(api.get("a"), "the first item");
        const values = { ...known.values, follows: EventRecord.key(key) };
        api.set("a", { ...known, values, version: known.version + 1 });
    };
    refer("c");
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const { source: sources } = ada.client(bridgePackage);
    const seen = async () => {
        const [followed] = await sources.findMany({ scope });

        return [(await entries.findMany({ scope })).length, followed?.conditions["synced"]?.reason];
    };
    const later = await seen();
    refer("missing");
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    const captured = worldTelemetry(objects.store.environment).take();
    expect({
        later,
        missing: await seen(),
        captured: captured.map(({ message }) => message),
    }).toEqual({
        later: [3, "Synced"],
        missing: [3, "Invalid"],
        captured: ["record 'a' is invalid: needs a record that the listing does not have"],
    });
});

test("send more changes than one batch", async () => {
    // pause the source with a busy provider
    const { running, connect, settle, simulation, api, lost, ada, scope, parent, objects } =
        await open();
    await using _ = running;
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const { source: sources } = ada.client(bridgePackage);
    const place = { spaceId: scope, parent: { id: parent.id } };
    lost.limited = "writes";
    await entries.create({ ...place, title: "Made 0", notes: [] });
    await settle();

    // create one full batch of entries
    const { store } = objects;
    const calls = Array.from({ length: 100 }, (_each, index) =>
        entry.call("create", { ...place, title: `Made ${index + 1}`, notes: [] }),
    );
    const person = principal.user.reference(Scope.universe.id, ADA);
    const caller = AccessContext.of(Caller.of(person), store.clock.now());
    await store.mutate(caller, { id: RequestId.create(store.environment), calls });
    await settle();

    // send a full batch, then the last one
    lost.limited = "nothing";
    lost.pages = 0;
    const { dueAt } = nth(await sources.findMany({ scope }), 0);
    await simulation.jump(present(dueAt, "the next try"));
    await settle();
    expect({ there: api.size, writes: lost.writes, listings: lost.pages }).toEqual({
        there: 101,
        writes: 101,
        listings: 2,
    });
});

test("pause longer each time while the provider is busy", async () => {
    // refuse every write of two new entries
    const { running, connect, settle, simulation, api, lost, ada, scope, parent } = await open();
    await using _ = running;
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const { source: sources } = ada.client(bridgePackage);
    const place = { spaceId: scope, parent: { id: parent.id } };
    lost.limited = "writes";
    lost.pages = 0;
    await entries.create({ ...place, title: "First", notes: [] });
    await entries.create({ ...place, title: "Second", notes: [] });

    // read how long it waits before each try
    const waits: number[] = [];
    for (let time = 0; time < 5; time += 1) {
        await settle();
        const { dueAt } = nth(await sources.findMany({ scope }), 0);
        waits.push(present(dueAt, "the next try") - simulation.clock.now());
        await simulation.jump(present(dueAt, "the next try"));
    }

    // accept requests again
    lost.limited = "nothing";
    lost.pages = 0;
    while (api.size < 2 && lost.pages < 10) {
        await simulation.jump(simulation.clock.now() + 64_000);
        await settle();
    }
    expect({ waits, there: api.size, writes: lost.writes, listings: lost.pages }).toEqual({
        waits: [1001, 1002, 2004, 4008, 8016],
        there: 2,
        writes: 2,
        listings: 1,
    });
});

test("send only the changed field of a referring entry", async () => {
    // refer to a new entry from an item
    const { running, connect, settle, simulation, api, lost, ada, scope, parent } = await open();
    await using _ = running;
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const place = { spaceId: scope, parent: { id: parent.id } };
    const { id } = await entries.create({ ...place, title: "Ours", notes: [] });
    await settle();
    const [ours] = [...api.keys()];
    const follows = EventRecord.key(present(ours, "the key of ours"));
    const values = { title: "Theirs", notes: "", follows };
    api.set("b", { key: "b", values, version: 1, isLocked: false });
    const pass = async () => {
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();
    };
    await pass();
    lost.writes = 0;

    // edit the item on both sides
    const find = async () =>
        nth(
            (await entries.findMany({ scope })).filter((each) => each.id !== id),
            0,
        );
    const theirs = await find();
    const target = { spaceId: scope, id: theirs.id, revision: theirs.revision };
    const sent: unknown[] = [];
    lost.onWrite = async (body) => void sent.push(body);
    await entries.update({ ...target, title: "Renamed" });
    await settle();
    await pass();
    expect([(await find()).follows?.id === id, api.get("b")?.values, sent]).toEqual([
        true,
        { ...values, title: "Renamed" },
        [{ title: "Renamed" }],
    ]);
});

test("send a new entry before its references", async () => {
    // refer to a new entry and to a foreign entry
    const { running, connect, settle, simulation, api, lost, ada, scope, parent } = await open();
    await using _ = running;
    await connect();
    const { agenda: agendas, entry: entries } = ada.client(agendaPackage);
    const { source: sources } = ada.client(bridgePackage);
    const other = await agendas.create({ spaceId: scope, name: "Other" });
    const place = { spaceId: scope, parent: { id: parent.id } };
    const outside = await entries.create({
        ...place,
        parent: { id: other.id },
        title: "Outside",
        notes: [],
    });
    lost.limited = "writes";
    const make = async (title: string) => await entries.create({ ...place, title, notes: [] });
    const [first, second, third] = [await make("First"), await make("Second"), await make("Third")];
    const follow = async (id: typeof first.id, followed: typeof first.id) => {
        const { revision } = present(
            (await entries.findMany({ scope })).find((each) => each.id === id),
            "an entry that was made",
        );
        await entries.update({ spaceId: scope, id, revision, follows: { id: followed } });
    };
    await follow(first.id, second.id);
    await follow(third.id, outside.id);
    await settle();

    // accept requests again
    lost.limited = "nothing";
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    const [followed] = await sources.findMany({ scope });
    const there = [...api.values()].map(({ key, values }) => ({ key, ...values }));
    const newer = present(
        there.find(({ title }) => title === "Second"),
        "the newer one there",
    );
    expect({
        there: there.map(({ title, follows }) => [title, follows?.key === newer.key]),
        synced: followed?.conditions["synced"]?.reason,
    }).toEqual({
        there: [
            ["Second", false],
            ["First", true],
        ],
        synced: "Synced",
    });
});

test("refuse two entries that refer to each other", async () => {
    // create two entries that refer to each other
    const { running, connect, settle, simulation, api, lost, ada, scope, parent } = await open();
    await using _ = running;
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const { source: sources } = ada.client(bridgePackage);
    lost.limited = "writes";
    const place = { spaceId: scope, parent: { id: parent.id }, notes: [] };
    const first = await entries.create({ ...place, title: "First" });
    const second = await entries.create({ ...place, title: "Second", follows: { id: first.id } });
    await entries.create({ ...place, title: "Third" });
    const { id, revision } = first;
    await entries.update({ spaceId: scope, id, revision, follows: { id: second.id } });
    await settle();

    // accept requests again
    lost.limited = "nothing";
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    const refused = async () =>
        (await ada.client(bridgePackage).record.findMany({ scope }))
            .filter(({ refusedAt }) => refusedAt !== null)
            .map((each) => each.parent.id);
    const titles = () => sortedTitles([...api.values()].map(({ values }) => values.title));
    const stuck = [titles(), (await refused()).length];

    // remove one reference, and edit the other entry
    const row = present(
        (await entries.findMany({ scope })).find((each) => each.id === id),
        "the first one",
    );
    await entries.update({ spaceId: scope, id, revision: row.revision, follows: null });
    await settle();
    const other = present(
        (await entries.findMany({ scope })).find((each) => each.id === second.id),
        "the second one",
    );
    await entries.update({
        spaceId: scope,
        id: other.id,
        revision: other.revision,
        title: "Second again",
    });
    await settle();
    const [followed] = await sources.findMany({ scope });
    expect({
        stuck,
        sent: [titles(), (await refused()).length],
        synced: followed?.conditions["synced"]?.reason,
    }).toEqual({
        stuck: [["Third"], 2],
        sent: [["First", "Second again", "Third"], 0],
        synced: "Synced",
    });
});

test("continue after a purge during a request", async () => {
    // delete an item, and purge its entry during the request
    const { running, connect, settle, simulation, api, lost, ada, scope } = await open();
    await using _ = running;
    for (const key of ["a", "b"]) {
        const values = { title: `Item ${key}`, notes: "" };
        api.set(key, { key, values, version: 1, isLocked: false });
    }
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const { id } = nth(await entries.findMany({ scope }), 0);
    lost.onWrite = async () => {
        lost.onWrite = undefined;
        await entries.purge({ spaceId: scope, id });
    };
    await entries.delete({ spaceId: scope, id });
    await settle();
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    const [followed] = await ada.client(bridgePackage).source.findMany({ scope });
    expect({
        here: (await entries.findMany({ scope })).length,
        there: api.size,
        writes: lost.writes,
        synced: followed?.conditions["synced"]?.reason,
    }).toEqual({ here: 1, there: 1, writes: 1, synced: "Synced" });
});

test("take the later change of a conflict", async () => {
    // edit the title on both sides
    const seen: Record<string, readonly unknown[]> = {};
    const ways = {
        "ours later": { theirs: -1 },
        "theirs later": { theirs: 1 },
        "at once": { theirs: 0 },
        "without a time": { theirs: undefined },
        "ours before a pass": { theirs: 1, isRead: true },
    } as const;
    for (const [way, given] of Object.entries(ways)) {
        const { running, connect, settle, simulation, api, lost, ada, scope } = await open();
        await using _ = running;
        const shared = { key: "a", isLocked: false };
        api.set("a", { ...shared, values: { title: "One", notes: "", topic: "Work" }, version: 1 });
        await connect();
        const { entry: entries } = ada.client(agendaPackage);
        const pass = async () => {
            await simulation.jump(simulation.clock.now() + HOUR);
            await settle();
        };
        lost.limited = "writes";
        const one = nth(await entries.findMany({ scope }), 0);
        const target = { spaceId: scope, id: one.id, revision: one.revision };
        const edited = await entries.update({ ...target, title: "Ours" });
        await settle();

        // write a new value of the provider first
        if ("isRead" in given) {
            const values = { title: "One", notes: "", topic: "Home" };
            api.set("a", { ...shared, values, version: 2 });
            await pass();
        }
        const at = given.theirs === undefined ? {} : { updatedAt: edited.updatedAt + given.theirs };
        const values = { title: "Theirs", notes: "", topic: "Home" };
        api.set("a", { ...shared, values, version: 3, ...at });
        lost.limited = "nothing";
        await pass();
        await pass();
        const { title, topic } = nth(await entries.findMany({ scope }), 0);
        seen[way] = [title, api.get("a")?.values.title, topic];
    }
    expect(seen).toEqual({
        "ours later": ["Ours", "Ours", "Home"],
        "theirs later": ["Theirs", "Theirs", "Home"],
        "at once": ["Theirs", "Theirs", "Home"],
        "without a time": ["Theirs", "Theirs", "Home"],
        "ours before a pass": ["Theirs", "Theirs", "Home"],
    });
});

test("record the lost value of a conflict", async () => {
    // edit the topic on both sides
    const seen: Record<string, unknown> = {};
    for (const [way, offset] of Object.entries({ "ours later": -1, "theirs later": 1 })) {
        const { running, connect, settle, simulation, api, lost, ada, scope, objects } =
            await open();
        await using _ = running;
        const values = { title: "One", notes: "", topic: "Work" };
        api.set("a", { key: "a", values, version: 1, isLocked: false });
        await connect();
        const { entry: entries } = ada.client(agendaPackage);
        const one = nth(await entries.findMany({ scope }), 0);
        lost.limited = "writes";
        const target = { spaceId: scope, id: one.id, revision: one.revision };
        const { updatedAt } = await entries.update({ ...target, topic: "Ours" });
        await settle();
        api.set("a", {
            key: "a",
            values: { ...values, topic: "Theirs" },
            version: 2,
            updatedAt: updatedAt + offset,
            isLocked: false,
        });
        lost.limited = "nothing";
        for (let hour = 0; hour < 2; hour += 1) {
            await simulation.jump(simulation.clock.now() + HOUR);
            await settle();
        }

        // read the revisions of the source
        const revisions = await objects.database
            .snapshot()
            .read(history.table)
            .findMany({ where: { parent: { id: one.id } }, orderBy: { startedAt: "asc" } });
        seen[way] = revisions.map(({ kind, fields, actors }) => [
            kind,
            fields["topic"],
            actors.length,
        ]);
    }
    const shared = [
        ["create", { before: null, after: "Work" }, 1],
        ["update", { before: "Work", after: "Ours" }, 0],
    ];
    expect(seen).toEqual({
        "ours later": [...shared, ["override", { before: "Theirs", after: "Ours" }, 1]],
        "theirs later": [...shared, ["update", { before: "Ours", after: "Theirs" }, 1]],
    });
});

test("send a change after a busy provider", async () => {
    // edit an item while the provider is busy
    const { running, connect, settle, simulation, api, lost, ada, scope } = await open();
    await using _ = running;
    const values = { title: "One", notes: "" };
    api.set("a", { key: "a", values, version: 1, isLocked: false });
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const { source: sources } = ada.client(bridgePackage);
    const { id, revision } = nth(await entries.findMany({ scope }), 0);
    const state = async () => {
        const { conditions, unreadable } = nth(await sources.findMany({ scope }), 0);

        return [api.get("a")?.values.title, conditions["synced"]?.reason, unreadable];
    };
    const states: Record<string, unknown> = {};
    lost.limited = "writes";
    await entries.update({ spaceId: scope, id, revision, title: "Two" });
    await settle();
    states["writes"] = await state();
    for (const limited of ["all", "nothing"] as const) {
        lost.limited = limited;
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();
        states[limited] = await state();
    }
    expect(states).toEqual({
        writes: ["One", "Busy", []],
        all: ["One", "Busy", []],
        nothing: ["Two", "Synced", []],
    });
});

test("accept a new loan of the same account only", async () => {
    // end the loan, then edit two entries
    const { running, connect, settle, simulation, api, lost, ada, scope, parent } = await open();
    await using _ = running;
    const given = { version: 1, isLocked: false };
    api.set("a", { key: "a", values: { title: "One", notes: "" }, ...given });
    api.set("b", { key: "b", values: { title: "Two", notes: "" }, ...given });
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const { source: sources } = ada.client(bridgePackage);
    const { id } = nth(await sources.findMany({ scope }), 0);
    const target = { spaceId: scope, id, loan: LOAN };
    lost.isTaken = true;
    const one = nth(
        (await entries.findMany({ scope })).filter(({ title }) => title === "One"),
        0,
    );
    await entries.update({ spaceId: scope, id: one.id, revision: one.revision, title: "First" });
    await entries.create({ spaceId: scope, parent: { id: parent.id }, title: "Three", notes: [] });
    const read = async () => {
        await settle();
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();
        const { conditions, title } = nth(await sources.findMany({ scope }), 0);
        const here = (await entries.findMany({ scope })).map((each) => each.title ?? "");

        return {
            here: here.toSorted(),
            there: [...api.values()].map(({ values }) => values.title).toSorted(),
            synced: conditions["synced"]?.reason,
            title,
        };
    };
    const gone = await read();

    // lend another account
    const kept = [...api];
    api.clear();
    Object.assign(lost, { isTaken: false, account: "bob@example.org" });
    await sources.connect(target);
    const other = await read();

    // lend the same account again
    for (const [key, each] of kept) {
        api.set(key, each);
    }
    lost.account = "ada@example.org";
    await sources.connect(target);
    const waiting = { here: ["First", "Three", "Two"], title: "ada@example.org" };
    expect({ gone, other, again: await read() }).toEqual({
        gone: { ...waiting, there: ["One", "Two"], synced: "Unauthorized" },
        other: { ...waiting, there: [], synced: "Unauthorized" },
        again: { ...waiting, there: ["First", "Three", "Two"], synced: "Synced" },
    });
});

test("go on with an account that a person connects again", async () => {
    // synchronize an item, then disconnect the account
    const { running, connect, settle, simulation, api, lost, ada, scope } = await open();
    await using _ = running;
    const given = { version: 1, isLocked: false };
    api.set("a", { key: "a", values: { title: "One", notes: "" }, ...given });
    lost.subject = "1";
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const { source: sources } = ada.client(bridgePackage);
    const [before] = await entries.findMany({ scope });
    const { id } = nth(await sources.findMany({ scope }), 0);
    const read = async () => {
        await sources.refresh({ spaceId: scope, id });
        await settle();
        const { conditions, loan: lent } = nth(await sources.findMany({ scope }), 0);

        return {
            entries: (await entries.findMany({ scope })).map((each) => [each.id, each.title]),
            synced: conditions["synced"]?.reason,
            loan: lent?.id,
        };
    };
    lost.isTaken = true;
    const gone = await read();

    // change the item, then connect another account of the same name, and the renamed one again
    api.set("a", {
        key: "a",
        values: { title: "One there", notes: "" },
        version: 2,
        isLocked: false,
    });
    await simulation.jump(simulation.clock.now() + HOUR);
    Object.assign(lost, { isTaken: false, loan: OTHER_LOAN, subject: "2" });
    const other = await read();
    Object.assign(lost, { loan: NEW_LOAN, subject: "1", account: "ada@example.com" });
    const again = await read();
    expect({ gone, other, again }).toEqual({
        gone: { entries: [[before?.id, "One"]], synced: "Unauthorized", loan: LOAN.id },
        other: { entries: [[before?.id, "One"]], synced: "Unauthorized", loan: LOAN.id },
        again: { entries: [[before?.id, "One there"]], synced: "Synced", loan: NEW_LOAN.id },
    });
});

test("give an ended source back its object", async () => {
    // add an account's items as an agenda, then stop following
    const { running, settle, simulation, api, lost, ada, scope } = await open();
    await using _ = running;
    const change = (title: string, version: number) =>
        api.set("a", { key: "a", values: { title, notes: "" }, version, isLocked: false });
    const { agenda: agendas, entry: entries } = ada.client(agendaPackage);
    const { source: sources } = ada.client(bridgePackage);
    const add = async () => {
        const { object } = await sources.add({
            spaceId: scope,
            definition: agendaSource.reference,
            collection: { packageId: FILES.package.id, name: "item" },
            address: "mine",
            loan: lost.loan,
            values: { name: "Mine" },
        });
        await settle();

        return object.id;
    };
    const read = async () => ({
        agendas: sortedTitles((await agendas.findMany({ scope })).map(({ name }) => name)),
        entries: sortedTitles((await entries.findMany({ scope })).map(({ title }) => title)),
    });
    change("One", 1);
    const first = await add();
    const isKnown = (await add()) === first;
    const { id } = nth(await sources.findMany({ scope }), 0);
    await agendas.update({ spaceId: scope, id: agenda.identifier(first), name: "Renamed" });
    await sources.unfollow({ spaceId: scope, id });
    await settle();

    // add it again through a new loan, after a change at the provider
    change("One there", 2);
    lost.loan = NEW_LOAN;
    await simulation.jump(simulation.clock.now() + HOUR);
    const again = await add();
    const back = await read();

    // add another account's items at the same address, then the first again after its agenda is trashed
    Object.assign(lost, { loan: OTHER_LOAN, account: "bob@example.org" });
    const other = await add();
    const both = await read();
    Object.assign(lost, { loan: NEW_LOAN, account: "ada@example.org" });
    await agendas.delete({ spaceId: scope, id: agenda.identifier(first) });
    const after = await add();
    expect({
        isKnown,
        isSame: again === first,
        back,
        both,
        isApart: new Set([first, other, after]).size === 3,
    }).toEqual({
        isKnown: true,
        isSame: true,
        back: { agendas: ["Holidays", "Renamed"], entries: ["One there"] },
        both: {
            agendas: ["Holidays", "Mine", "Renamed"],
            entries: ["One there", "One there"],
        },
        isApart: true,
    });
});

test("keep an account source on an account", async () => {
    // follow an account and a public file
    const { running, connect, follow, ada, scope } = await open();
    await using _ = running;
    await connect();
    const publicSource = await follow();
    const { source: sources } = ada.client(bridgePackage);
    const lent = nth(await sources.findMany({ scope, where: { address: "mine" } }), 0);

    // refuse a change between account and file
    const refusals = [
        await refusal(sources.connect({ spaceId: scope, id: lent.id })),
        await refusal(sources.connect({ spaceId: scope, id: publicSource.id, loan: LOAN })),
    ];
    await sources.connect({ spaceId: scope, id: publicSource.id });
    const { loan: kept } = await sources.connect({ spaceId: scope, id: lent.id, loan: LOAN });
    expect({ refusals: refusals.map(([, , message]) => message), kept }).toEqual({
        refusals: [
            `source '${lent.id}' is invalid: must keep reading with 'an account'`,
            `source '${publicSource.id}' is invalid: must keep reading with 'a public address'`,
        ],
        kept: LOAN,
    });
});

test("poll an open source", async () => {
    // follow an item, then change it at the provider
    const { running, connect, settle, simulation, api, ada, scope, read } = await open();
    await using _ = running;
    const given = { key: "a", isLocked: false };
    api.set("a", { ...given, values: { title: "One", notes: "" }, version: 1 });
    await connect();
    api.set("a", { ...given, values: { title: "Two", notes: "" }, version: 2 });
    const { source: sources } = ada.client(bridgePackage);
    const opened = async () => {
        const [followed] = await sources.findMany({ scope });
        await sources.poll({ spaceId: scope, id: present(followed, "the source").id });
        await settle();

        return (await read()).entries.map(([title]) => title);
    };

    // poll after half a minute
    const early = await opened();
    await simulation.jump(simulation.clock.now() + 30_000);
    await settle();
    const later = (await read()).entries.map(([title]) => title);
    expect([early, later]).toEqual([["One"], ["Two"]]);
});

test("list again after a sign-in", async () => {
    // follow an account without a watch, then end its loan
    const { running, connect, settle, simulation, api, lost, objects, ada, scope, read } =
        await open();
    await using _ = running;
    put(api, ["a"]);
    await connect();
    const { source: sources } = ada.client(bridgePackage);
    const { id } = nth(await sources.findMany({ scope }), 0);
    const watched = lost.reported;
    const end = async () => {
        lost.isTaken = true;
        await sources.refresh({ spaceId: scope, id });
        await settle();
        lost.isTaken = false;

        return (await read()).synced;
    };
    const ended = await end();

    // report the sign-in, as the home of the account does
    const { receiver, token } = present(lost.reported, "the receiver of the reports");
    const { path } = present(PackageMount.parse(new URL(receiver).pathname), "the mount");
    const report = async () => {
        const headers = { "connection-report-id": "1", "connection-report-token": token };
        const request = new Request(`https://bridge.test${path}`, { method: "POST", headers });
        const response = await simulation.wait(objects.server(bridgePackage).fetch(request));
        await response.body?.cancel();
        await settle();

        return response.status;
    };
    const pages = [lost.pages];
    const status = await report();
    const reported = (await read()).synced;
    pages.push(lost.pages);

    // leave a source that works
    await report();
    pages.push(lost.pages);

    // open a view after another sign-in, and poll twice for one try
    const again = await end();
    await sources.poll({ spaceId: scope, id });
    await settle();
    const early = (await read()).synced;
    await simulation.jump(simulation.clock.now() + 20_000);
    await sources.poll({ spaceId: scope, id });
    await simulation.jump(simulation.clock.now() + 10_000);
    await settle();
    const polled = (await read()).synced;
    pages.push(lost.pages);
    const waiting = ["false", "Unauthorized"];
    const synced = ["true", "Synced"];
    expect({
        watched,
        ended,
        status,
        reported,
        again,
        early,
        polled,
        listed: pages.map((count) => count - nth(pages, 0)),
    }).toEqual({
        watched: undefined,
        ended: waiting,
        status: 202,
        reported: synced,
        again: waiting,
        early: waiting,
        polled: synced,
        listed: [0, 1, 1, 2],
    });
});

test("list at once after a refresh during a poll", async () => {
    // follow an item, then change it at the provider
    const { running, connect, settle, simulation, api, objects, ada, scope, read } = await open();
    await using _ = running;
    const given = { key: "a", isLocked: false };
    api.set("a", { ...given, values: { title: "One", notes: "" }, version: 1 });
    await connect();
    api.set("a", { ...given, values: { title: "Two", notes: "" }, version: 2 });
    const { source: sources } = ada.client(bridgePackage);
    const { id } = nth(await sources.findMany({ scope }), 0);

    // refresh and poll in one write, as a refresh between the poll's read and its write
    const { store } = objects;
    const target = source.target({ scope, id });
    const now = simulation.clock.now();
    const calls = [
        source.call("refresh", target),
        source.call("wake", { ...target, cause: "poll" }),
    ];
    const mutation = { id: RequestId.create(store.environment), calls };
    await store.mutate(store.as(source, now), mutation, { scope });
    await settle();

    // expect the change without the half minute that a poll waits
    const titles = (await read()).entries.map(([title]) => title);
    expect({ titles, waited: simulation.clock.now() - now }).toEqual({
        titles: ["Two"],
        waited: 0,
    });
});

test("wait for the calls of a watched provider", async () => {
    // watch an account
    const { running, connect, settle, simulation, api, lost, objects, ada, scope, read } =
        await open();
    await using _ = running;
    lost.isReached = true;
    put(api, ["a"]);
    await connect();
    const { source: sources } = ada.client(bridgePackage);
    const { id } = nth(await sources.findMany({ scope }), 0);
    const started = { pages: lost.pages, wait: (await read()).wait };
    const [first] = [...lost.watches];

    // list once in five minutes for an open view
    await simulation.jump(simulation.clock.now() + HOUR / 2);
    await sources.poll({ spaceId: scope, id });
    await settle();
    await simulation.jump(simulation.clock.now() + MINUTE);
    await sources.poll({ spaceId: scope, id });
    await settle();
    const polled = lost.pages;

    // list again once the provider calls, several calls together
    const wake = async () => {
        const { store } = objects;
        const calls = [source.call("wake", { ...source.target({ scope, id }), cause: "report" })];
        const mutation = { id: RequestId.create(store.environment), calls };
        await store.mutate(store.as(source, simulation.clock.now()), mutation, { scope });
    };
    put(api, ["b"]);
    await wake();
    await wake();
    await settle();
    await wake();
    await settle();
    const called = { pages: lost.pages, entries: (await read()).entries.length };

    // list again after a call during a listing
    lost.onPage = async () => {
        lost.onPage = undefined;
        await wake();
    };
    await simulation.jump(simulation.clock.now() + WATCHED_INTERVAL);
    await settle();
    const during = { pages: lost.pages, wait: (await read()).wait };

    // find a change whose call was lost
    put(api, ["c"]);
    await simulation.jump(simulation.clock.now() + WATCHED_INTERVAL);
    await settle();
    const found = (await read()).entries.length;

    // renew the watch in its last day, and end it with the source
    await simulation.jump(simulation.clock.now() + 6.5 * 24 * HOUR);
    await settle();
    const renewed = [...lost.watches.keys()];
    await sources.unfollow({ spaceId: scope, id });
    await settle();
    expect({ started, first, polled, called, during, found }).toEqual({
        started: { pages: 2, wait: WATCHED_INTERVAL / MINUTE },
        first: [expect.any(String), Watched.parse(first?.[1])],
        polled: 3,
        called: { pages: 5, entries: 2 },
        during: { pages: 7, wait: WATCHED_INTERVAL / MINUTE },
        found: 3,
    });
    expect({ renewed: renewed.length, isOther: renewed[0] !== first?.[0] }).toEqual({
        renewed: 1,
        isOther: true,
    });
    expect([...lost.watches]).toEqual([]);
});

test("list an address without reports", async () => {
    // answer once, then list for days and after a restart
    const { running, connect, settle, simulation, lost, read, restart, update } = await open();
    await using _ = running;
    Object.assign(lost, { isReached: true, refusals: 1, refusal: "unsupported" });
    await connect();
    const first = { ...(await read()), asked: lost.asked };
    await simulation.jump(simulation.clock.now() + 24 * HOUR);
    await settle();
    await restart();
    const { pages } = lost;
    await simulation.jump(simulation.clock.now() + 24 * HOUR);
    await settle();
    const later = { ...(await read()), asked: lost.asked };
    const isListed = lost.pages > pages;

    // watch again after an update
    await update(agenda.package);
    await simulation.jump(simulation.clock.now() + MINUTE);
    await settle();
    const same = { entries: [], guests: [], ...UP_TO_DATE, asked: 1 };
    const logged = simulation.telemetry.logs.filter(({ eventName }) =>
        ["destack.source.unwatched", "destack.source.failed"].includes(eventName ?? ""),
    );
    expect({ first, later, isListed, logged, asked: lost.asked, made: lost.made }).toEqual({
        first: same,
        later: same,
        isListed: true,
        logged: [],
        asked: 2,
        made: 1,
    });
});

test("list a source without a watch", async () => {
    // refuse the first watch, and accept the one a day later
    const { running, connect, settle, simulation, lost, read } = await open();
    await using _ = running;
    lost.isReached = true;
    lost.refusals = 1;
    await connect();
    const refused = await read();
    const logged = simulation.telemetry.logs
        .filter(({ eventName }) => eventName === "destack.source.unwatched")
        .map(({ attributes }) => [
            attributes["destack.source.reason"],
            attributes["http.response.status_code"],
        ]);
    await simulation.jump(simulation.clock.now() + 24 * HOUR);
    await settle();
    expect({ ...refused, logged, watches: lost.watches.size }).toEqual({
        entries: [],
        guests: [],
        ...UP_TO_DATE,
        logged: [["forbidden", 400]],
        watches: 1,
    });
});

test("watch again after an update", async () => {
    // refuse a watch, then accept one after an update
    const { running, connect, lost, read, update } = await open();
    await using _ = running;
    lost.isReached = true;
    lost.refusals = 1;
    await connect();
    const refused = lost.watches.size;
    await update(agenda.package);
    const accepted = [...lost.watches.keys()];

    // leave a watch that works
    await update(agenda.package);
    const { synced } = await read();
    expect({ refused, accepted, left: [...lost.watches.keys()], made: lost.made, synced }).toEqual({
        refused: 0,
        accepted: [expect.any(String)],
        left: accepted,
        made: 1,
        synced: ["true", "Synced"],
    });
});

test("watch the next account", async () => {
    // watch an account, then disconnect it
    const { running, connect, settle, lost, ada, scope, read } = await open();
    await using _ = running;
    lost.isReached = true;
    lost.subject = "1";
    await connect();
    const { source: sources } = ada.client(bridgePackage);
    const { id } = nth(await sources.findMany({ scope }), 0);
    const pass = async () => {
        await sources.refresh({ spaceId: scope, id });
        await settle();

        return {
            reason: (await read()).synced[1],
            made: lost.made,
        };
    };
    lost.isTaken = true;
    const gone = await pass();

    // replace its loan during the first watch
    Object.assign(lost, { isTaken: false, loan: NEW_LOAN });
    const again = await pass();
    lost.loan = OTHER_LOAN;
    const replaced = await pass();

    expect({ gone, again, replaced }).toEqual({
        gone: { reason: "Unauthorized", made: 1 },
        again: { reason: "Synced", made: 2 },
        replaced: { reason: "Synced", made: 3 },
    });
});

test("refuse a report without the token", async () => {
    // watch an account beside another source
    const { running, connect, follow, settle, simulation, objects, lost, ada, scope } =
        await open();
    await using _ = running;
    lost.isReached = true;
    await connect();
    const publicSource = await follow();
    await settle();
    const { source: sources } = ada.client(bridgePackage);
    const { id } = nth(await sources.findMany({ scope, where: { address: "mine" } }), 0);
    const { url, token } = Watched.parse([...lost.watches.values()][0]);

    // send reports to the bridge's mount
    const server = objects.server(bridgePackage);
    const report = async (to: string, sent: string | undefined, method = "POST") => {
        const path = present(PackageMount.parse(new URL(url).pathname), "the mount").path;
        const request = new Request(`https://bridge.test${path.replace(id, to)}`, {
            method,
            headers: { "x-report": "1", ...(sent === undefined ? {} : { "x-token": sent }) },
        });
        const { status } = await simulation.wait(
            server.fetch(request).then(async (response) => {
                await response.arrayBuffer();

                return response;
            }),
        );
        await settle();

        return { status, pages: lost.pages };
    };
    await simulation.jump(simulation.clock.now() + HOUR / 2);
    const { pages } = lost;
    const answers = {
        read: await report(id, token, "GET"),
        unsigned: await report(id, undefined),
        wrong: await report(id, "0".repeat(64)),
        other: await report(publicSource.id, token),
        unknown: await report("source-01996ab0-0000-7000-8000-00000000f000", token),
        signed: await report(id, token),
    };

    // list the reports of a burst
    await simulation.jump(simulation.clock.now() + 20 * WAKE_INTERVAL);
    await settle();
    const calm = lost.pages;
    const burst: number[] = [];
    for (let sent = 0; sent < 40; sent += 1) {
        burst.push((await report(id, token)).pages - calm);
    }
    await simulation.jump(simulation.clock.now() + WAKE_INTERVAL);
    await settle();
    const free = lost.pages - calm;
    await simulation.jump(simulation.clock.now() + WAKE_INTERVAL);
    await settle();
    const quiet = lost.pages - calm;

    // refuse the reports of an ended source
    await sources.unfollow({ spaceId: scope, id });
    await settle();
    expect({
        url,
        ...answers,
        burst,
        free,
        quiet,
        ended: (await report(id, token)).status,
    }).toEqual({
        url: `https://fixture--${scope}.test/${bridgePackage.id}/webhooks/${FILES.package.id}/report/${id}`,
        read: { status: 405, pages },
        unsigned: { status: 401, pages },
        wrong: { status: 401, pages },
        other: { status: 401, pages },
        unknown: { status: 401, pages },
        signed: { status: 202, pages: pages + 1 },
        burst: burst.map((_each, sent) => Math.min(sent + 1, WAKE_BURST)),
        free: WAKE_BURST + 1,
        quiet: WAKE_BURST + 1,
        ended: 404,
    });
});

test("list after each report of a client", async () => {
    // watch an account, whose client reports before the watch is stored
    const { running, connect, settle, simulation, api, lost, objects, ada, scope, read } =
        await open();
    await using _ = running;
    put(api, ["a"]);
    await connect(ADA, "shared");
    const { source: sources } = ada.client(bridgePackage);
    const { id } = nth(await sources.findMany({ scope }), 0);
    const wait = (await read()).wait;
    const watched = [...lost.watches.values()];
    const { receiver, token } = present(lost.reported, "the receiver of the reports");

    // send reports to the bridge's mount
    const server = objects.server(bridgePackage);
    const { path } = present(PackageMount.parse(new URL(receiver).pathname), "the mount");
    const report = async (sent: string, to = path) => {
        const request = new Request(`https://bridge.test${to}`, {
            method: "POST",
            headers: { "connection-report-id": "1", "connection-report-token": sent },
        });
        const response = await simulation.wait(server.fetch(request));
        await response.body?.cancel();

        return response.status;
    };
    const { pages } = lost;
    const refused = [
        await report("0".repeat(64)),
        await report(token, path.replace(LOAN.id, OTHER_LOAN.id)),
    ];

    // list after each of many reports, beyond the burst of a webhook
    const listed: number[] = [];
    for (let sent = 0; sent < WAKE_BURST + 5; sent += 1) {
        put(api, [`b${sent}`]);
        await report(token);
        await settle();
        listed.push(lost.pages - pages);
    }
    const entries = (await read()).entries.length;

    // list once more after reports during a listing
    const before = lost.pages;
    lost.onPage = async () => {
        lost.onPage = undefined;
        await simulation.wait(simulation.clock.sleep(1));
        await report(token);
        await report(token);
    };
    await report(token);
    await settle();
    const during = lost.pages - before;

    // renew the watch each day, and refuse reports once the source ended
    const made = lost.made;
    await simulation.jump(simulation.clock.now() + 25 * HOUR);
    await settle();
    const renewed = lost.made - made;
    await sources.unfollow({ spaceId: scope, id });
    await settle();
    expect({
        path,
        wait,
        watched,
        refused,
        listed,
        entries,
        during,
        renewed,
        ended: await report(token),
    }).toEqual({
        path: `/webhooks/loan/${LOAN.id}`,
        wait: CLIENT_INTERVAL / MINUTE,
        watched: [{ url: TOPIC }],
        refused: [401, 401],
        listed: listed.map((_each, sent) => sent + 1),
        entries: WAKE_BURST + 6,
        during: 2,
        renewed: 1,
        ended: 404,
    });
});

test("list once after an own change", async () => {
    // watch an item
    const { running, connect, settle, simulation, api, lost, objects, ada, scope } = await open();
    await using _ = running;
    put(api, ["a"]);
    await connect(ADA, "shared");
    const { entry: entries } = ada.client(agendaPackage);
    const { id, revision } = nth(await entries.findMany({ scope }), 0);
    const { receiver, token } = present(lost.reported, "the receiver of the reports");
    const { path } = present(PackageMount.parse(new URL(receiver).pathname), "the mount");

    // report each change of the item, as the provider does for every client
    const report = async () => {
        const request = new Request(`https://bridge.test${path}`, {
            method: "POST",
            headers: {
                "connection-report-id": String(lost.writes),
                "connection-report-token": token,
            },
        });
        const response = await simulation.wait(objects.server(bridgePackage).fetch(request));
        await response.body?.cancel();
    };
    const count = () => ({ pages: lost.pages, writes: lost.writes });
    const before = count();

    // send a change, which lists the account once
    await entries.update({ spaceId: scope, id, revision, title: "Mine" });
    await settle();
    const written = count();

    // list once more after the report
    await report();
    await settle();
    const reported = count();

    // wait until just before the next planned listing
    await simulation.jump(simulation.clock.now() + CLIENT_INTERVAL - MINUTE);
    await settle();
    expect({
        title: api.get("a")?.values.title,
        written: [written.pages - before.pages, written.writes - before.writes],
        reported: [reported.pages - written.pages, reported.writes - written.writes],
        later: [lost.pages - reported.pages, lost.writes - reported.writes],
    }).toEqual({ title: "Mine", written: [1, 1], reported: [1, 0], later: [0, 0] });
});

test("list after an internal error of a watch", async () => {
    // connect while the home is broken
    const { running, connect, settle, simulation, api, lost, objects, read } = await open();
    await using _ = running;
    put(api, ["a"]);
    lost.fault = "broken";
    await connect(ADA, "shared");
    const first = await read();
    const captured = worldTelemetry(objects.store.environment).take();

    // watch an hour later
    lost.fault = undefined;
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    expect({
        captured: captured.map(({ message }) => message),
        entries: first.entries.length,
        synced: first.synced,
        made: lost.made,
    }).toEqual({
        captured: ["the home is broken"],
        entries: 1,
        synced: ["true", "Synced"],
        made: 1,
    });
});

test("list as planned without reports of a client", async () => {
    // connect through a client without a webhook
    const { running, connect, settle, simulation, lost, read } = await open();
    await using _ = running;
    lost.target = null;
    await connect(ADA, "shared");
    const without = { made: lost.made, wait: (await read()).wait };

    // ask again a day later, while the home is away and once the home is back
    Object.assign(lost, { target: TOPIC, fault: "away" });
    await simulation.jump(simulation.clock.now() + 24 * HOUR);
    await settle();
    const away = { made: lost.made, synced: (await read()).synced };
    lost.fault = undefined;
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    expect({ without, away, back: lost.made }).toEqual({
        without: { made: 0, wait: 15 },
        away: { made: 0, synced: ["true", "Synced"] },
        back: 1,
    });
});

test("commit one row for a pass without changes", async () => {
    // synchronize a few items, and let the search index them
    const { running, connect, settle, simulation, api, objects } = await open();
    await using _ = running;
    put(api, ["a", "b", "c"]);
    await connect();
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    const { database } = objects;

    // read everything again, and list the changes committed since
    const { sequence: after } = await database.log.position();
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    const { changes, transactions } = await database.log.read({
        after,
        tables: database.state.tables,
        limit: 100,
    });
    expect({
        commits: transactions?.size,
        changed: changes.map(({ table }) => table[TABLE].sqlName),
    }).toEqual({ commits: 1, changed: ["destack__bridge__source"] });
});

test("send corrected and restored entries", async () => {
    // create an entry that fails, one refused, and one more
    const { running, connect, settle, simulation, objects, api, ada, scope, parent } = await open();
    await using _ = running;
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const add = async (title: string) =>
        await entries.create({ spaceId: scope, parent: { id: parent.id }, title, notes: [] });
    const titles = () => [...api.values()].map(({ values }) => values.title).toSorted();
    const loud = await add("LOUD");
    await add("Teapot");
    const plain = await add("Plain");
    await settle();
    await simulation.jump(simulation.clock.now() + HOUR);
    await settle();
    const added = titles();
    const captured = worldTelemetry(objects.store.environment).take();

    const seen = async () =>
        (await ada.client(bridgePackage).record.findMany({ scope }))
            .flatMap(({ parent: object, refusedAt, refusedReason }) =>
                refusedAt === null ? [] : [[object.id === loud.id, refusedReason ?? null]],
            )
            .toSorted(([one], [other]) => Number(one) - Number(other));
    const shown = await seen();

    // edit the refused entry, and delete another
    const target = { spaceId: scope, id: loud.id, revision: loud.revision };
    await entries.update({ ...target, title: "Quiet" });
    await entries.delete({ spaceId: scope, id: plain.id });
    await settle();
    const corrected = titles();

    // restore the deleted entry
    await entries.restore({ spaceId: scope, id: plain.id });
    await settle();
    expect({
        added,
        shown,
        shownAfter: await seen(),
        captured: captured.map(({ message }) => message),
        corrected,
        restored: titles(),
    }).toEqual({
        added: ["Plain"],
        shown: [
            [false, "unknown"],
            [true, "invalid"],
        ],
        shownAfter: [[false, "unknown"]],
        captured: ["source is unavailable: 'Invalid'"],
        corrected: ["Quiet"],
        restored: ["Plain", "Quiet"],
    });
});

/** Open an agenda, and change an entry during a write. */
async function openCrossing() {
    const opened = await open();
    const { ada, api, connect, lost, objects, scope, settle } = opened;
    put(api, ["a"]);
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    const target = { spaceId: scope, id: nth(await entries.findMany({ scope }), 0).id };

    // run a change during the next write
    const cross = (change: () => Promise<unknown>) => {
        lost.onWrite = async () => {
            lost.onWrite = undefined;
            await change();
        };
    };

    // read both sides, and the changes left
    const read = async () => ({
        here: (await entries.findMany({ scope })).length,
        there: api.size,
        unsent: (await objects.database.snapshot().read(record.table).findMany({})).filter(
            ({ changedAt }) => changedAt !== null,
        ).length,
    });

    return { running: opened.running, settle, entries, target, cross, read };
}

test("restore an entry during its deletion", async () => {
    const { running, settle, entries, target, cross, read } = await openCrossing();
    await using _ = running;
    cross(async () => await entries.restore(target));
    await entries.delete(target);
    await settle();
    expect(await read()).toEqual({ here: 1, there: 1, unsent: 0 });
});

test("delete an entry during its restoration", async () => {
    // delete it on both sides first
    const { running, settle, entries, target, cross, read } = await openCrossing();
    await using _ = running;
    await entries.delete(target);
    await settle();
    const deleted = await read();

    // restore it, and delete it again
    cross(async () => await entries.delete(target));
    await entries.restore(target);
    await settle();
    const none = { here: 0, there: 0, unsent: 0 };
    expect({ deleted, again: await read() }).toEqual({ deleted: none, again: none });
});

test("keep every entry through a listing that contradicts itself, or is too large", async () => {
    // list an item, then report it as listed and deleted at once
    const { running, connect, settle, simulation, objects, api, lost, ada, scope } = await open();
    await using _ = running;
    put(api, ["a"]);
    await connect();
    const { source: sources } = ada.client(bridgePackage);
    const { entry: entries } = ada.client(agendaPackage);
    const listAgain = async () => {
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();
        const [row] = await sources.findMany({ scope });

        return {
            entries: (await entries.findMany({ scope })).length,
            reason: row?.conditions["synced"]?.reason,
            unreadable: row?.unreadable?.map(({ title }) => title),
            captured: worldTelemetry(objects.store.environment).take().length,
        };
    };
    const known = present(api.get("a"), "the item");
    api.set("a", { ...known, values: { ...known.values, title: "Torn" } });
    lost.deleted = "listed";
    const torn = await listAgain();

    // answer with more than the server reads
    lost.isHuge = true;
    const huge = await listAgain();
    expect({ torn, huge }).toEqual({
        torn: { entries: 1, reason: "Invalid", unreadable: [], captured: 1 },
        huge: { entries: 1, reason: "Synced", unreadable: ["Every item"], captured: 0 },
    });
});

test("refuse a change outside the paths of the collection", async () => {
    // create an entry that the bridge sends elsewhere, beside one more
    const { running, connect, settle, objects, api, lost, ada, scope, parent } = await open();
    await using _ = running;
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    for (const title of ["Escape", "Plain"]) {
        await entries.create({ spaceId: scope, parent: { id: parent.id }, title, notes: [] });
    }
    await settle();

    // expect one request, and the refusal of the other
    const captured = worldTelemetry(objects.store.environment).take();
    const records = await ada.client(bridgePackage).record.findMany({ scope });
    expect({
        writes: lost.writes,
        there: [...api.values()].map(({ values }) => values.title),
        reasons: records.flatMap(({ refusedReason }) => refusedReason ?? []),
        captured: captured.map(({ message }) => message),
    }).toEqual({
        writes: 1,
        there: ["Plain"],
        reasons: ["unknown"],
        captured: ["source is unavailable: 'Invalid'"],
    });
});

test("refuse a change by its status, however large the answer is", async () => {
    // create an entry that the provider refuses with more than the server reads
    const { running, connect, settle, api, ada, scope, parent } = await open();
    await using _ = running;
    await connect();
    const { entry: entries } = ada.client(agendaPackage);
    await entries.create({
        spaceId: scope,
        parent: { id: parent.id },
        title: "LOUDEST",
        notes: [],
    });
    await settle();
    const records = await ada.client(bridgePackage).record.findMany({ scope });
    const reasons = records.map(({ refusedReason }) => refusedReason ?? null);

    expect({ there: api.size, reasons }).toEqual({ there: 0, reasons: ["invalid"] });
});

test("send new entries once a person may create them at the provider", async () => {
    // follow one item, beside an agenda of the person's own
    const { running, connect, settle, simulation, api, lost, ada, scope, parent } = await open();
    await using _ = running;
    api.set("a", { key: "a", values: { title: "One", notes: "" }, version: 1, isLocked: false });
    await connect();
    const { entry: entries, agenda: agendas } = ada.client(agendaPackage);
    const own = await agendas.create({ spaceId: scope, name: "Own" });
    const add = async (title: string, id: string = parent.id) =>
        await entries.create({ spaceId: scope, parent: { id }, title, notes: [] });
    const mine = await add("Mine", own.id);
    const state = async () => ({
        there: [...api.values()].map(({ values }) => values.title).toSorted(),
        reasons: (await ada.client(bridgePackage).record.findMany({ scope })).flatMap(
            ({ refusedAt, refusedReason }) => (refusedAt === null ? [] : [refusedReason]),
        ),
    });
    const listAgain = async () => {
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();
    };

    // lose the access before a new entry
    lost.isReadonly = true;
    await add("Early");
    await settle();
    const early = await state();

    // list again, then add one entry and move another
    await listAgain();
    await add("Late");
    await entries.move({ spaceId: scope, id: mine.id, parent: { id: parent.id } });
    await settle();
    const readonly = await state();

    // get the access back
    lost.isReadonly = false;
    await listAgain();
    expect({ early, readonly, writable: await state() }).toEqual({
        early: { there: ["One"], reasons: ["readonly"] },
        readonly: { there: ["One"], reasons: ["readonly", "readonly", "readonly"] },
        writable: { there: ["Early", "Late", "Mine", "One"], reasons: [] },
    });
});

/** Sort entries by title and notes. */
function sorted(all: readonly (readonly string[])[]): string[] {
    return all.map((each) => each.join(": ")).toSorted();
}

test("synchronize random changes", async () => {
    // follow five items
    const { running, connect, settle, simulation, api, lost, ada, scope, parent, objects } =
        await open();
    await using _ = running;
    const { random } = simulation.environment("changes");
    const chance = () => new DataView(random.bytes(4).buffer).getUint32(0) / 2 ** 32;
    const pick = <Each>(all: readonly Each[]): Each | undefined =>
        all[Math.floor(chance() * all.length)];
    for (const key of ["a", "b", "c", "d", "e"]) {
        const values = { title: `Item ${key}`, notes: "" };
        api.set(key, { key, values, version: 1, isLocked: false });
    }
    await connect();

    // apply random changes on both sides
    const { entry: entries } = ada.client(agendaPackage);
    const spaces = { spaceId: scope };
    const here = async () =>
        (await entries.findMany({ scope })).filter(({ deletedAt }) => deletedAt === null);
    for (let step = 0; step < 60; step += 1) {
        const own = pick(await here());
        const theirs = pick([...api.values()]);
        const title = `Title ${step}`;
        const change = pick([
            "create",
            "add",
            "add",
            "update",
            "update",
            "edit",
            "edit",
            "delete",
            "restore",
            "drop",
        ]);
        if (change === "create") {
            const notes = [PARAGRAPH, { text: `Notes ${step}.` }];
            await entries.create({ ...spaces, parent: { id: parent.id }, title, notes });
        } else if (change === "update" && own !== undefined) {
            await entries.update({ ...spaces, id: own.id, revision: own.revision, title });
        } else if (change === "delete" && own !== undefined) {
            await entries.delete({ ...spaces, id: own.id });
        } else if (change === "restore") {
            const trashed = pick(await entries.findMany({ scope, phase: "trashed" }));
            if (trashed !== undefined) {
                await entries.restore({ ...spaces, id: trashed.id });
            }
        } else if (change === "add") {
            const values = { title, notes: `Notes ${step}.` };
            api.set(`there-${step}`, { key: `there-${step}`, values, version: 1, isLocked: false });
        } else if (change === "edit" && theirs !== undefined) {
            const { version, values } = theirs;
            const edited = chance() < 0.5 ? { title } : { notes: `Edited ${step}.` };
            api.set(theirs.key, {
                ...theirs,
                version: version + 1,
                values: { ...values, ...edited },
            });
        } else if (change === "drop" && theirs !== undefined && api.size > 2) {
            api.delete(theirs.key);
        }
        lost.answers = chance() < 0.1 ? 1 : 0;
        if (chance() < 0.5) {
            await settle();
        }
        if (chance() < 0.3) {
            await simulation.jump(simulation.clock.now() + HOUR);
            await settle();
        }
    }

    // synchronize without further changes
    lost.answers = 0;
    for (let hour = 0; hour < 3; hour += 1) {
        await simulation.jump(simulation.clock.now() + HOUR);
        await settle();
    }

    // compare both sides, without detached entries
    const records = await objects.database.snapshot().read(record.table).findMany({});
    const followed = (await here()).filter((each) => each.managerObject !== null);
    const written = followed.map(({ title = "", notes }) => [
        title,
        Markdown.stringify(
            present(entry.fields.notes.textSchema, "the text of notes").nest(
                schema.array(TextSpan).parse(notes),
            ),
        ).trim(),
    ]);
    expect({
        here: sorted(written),
        waiting: records.filter(({ changedAt }) => changedAt !== null).length,
    }).toEqual({
        here: sorted(
            [...api.values()].map(({ values }) => [values.title, values.notes.trim()] as const),
        ),
        waiting: 0,
    });
    expect(api.size).toBeGreaterThan(2);
});

/** Open an agenda that follows letters, with a draft. */
async function openLetters() {
    const opened = await open();
    const { ada, scope, parent, objects, simulation, settle, connect, post, running } = opened;
    await connect(ADA, "letter");

    // write a draft
    const { conversation: conversations, letter: all } = ada.client(agendaPackage);
    const { record: records, source: sources } = ada.client(bridgePackage);
    const place = { spaceId: scope, agenda: { id: parent.id } };
    const draft = await all.create({ ...place, text: "Hello" });
    await settle();

    // plan it, or leave it as a draft
    const plan = async (sendAt: number | null) => {
        const { revision } = present(
            (await all.findMany({ scope })).find((each) => each.id === draft.id),
            "the draft",
        );
        await all.edit({ spaceId: scope, id: draft.id, revision, sendAt });
        await settle();
    };
    const wait = async (time: number) => {
        await simulation.jump(simulation.clock.now() + time);
        await settle();
    };

    // run the timers of two minutes
    const look = async () => {
        await simulation.run(simulation.clock.now() + 2 * MINUTE);
        await settle();
    };

    // read both sides
    const read = async () => ({
        here: (await all.findMany({ scope })).map(({ text, state }) => [text, state]),
        conversations: (await conversations.findMany({ scope })).length,
        there: post.letters.map(({ text }) => text),
        drafts: post.made,
        refused: (await records.findMany({ scope })).flatMap(
            ({ refusedReason }) => refusedReason ?? [],
        ),
    });

    return {
        running,
        simulation,
        objects,
        ada,
        scope,
        place,
        post,
        conversations,
        all,
        records,
        sources,
        draft,
        plan,
        wait,
        look,
        read,
    };
}

/** One letter on both sides. */
const SENT = {
    here: [["Hello", "sent"]],
    conversations: 1,
    there: ["Hello"],
    drafts: 1,
    refused: [],
};

/** A letter that did not leave, in no conversation. */
const UNSENT = { ...SENT, here: [["Hello", "draft"]], conversations: 0, there: [] };

test("send a planned letter at its time", async () => {
    // plan a draft in ten seconds
    const { running, simulation, plan, wait, read } = await openLetters();
    await using _ = running;
    await wait(HOUR);
    const early = await read();
    await plan(simulation.clock.now() + 10_000);
    await wait(9_000);
    const planned = await read();
    await wait(1_000);

    // send it once
    const sent = await read();
    await wait(HOUR);
    const waiting = { ...UNSENT, drafts: 0 };
    expect({ early, planned, sent, later: await read() }).toEqual({
        early: waiting,
        planned: waiting,
        sent: SENT,
        later: SENT,
    });
});

test("send a letter into a conversation", async () => {
    // reply in the conversation of a letter that came
    const { running, simulation, scope, conversations, all, place, wait, post } =
        await openLetters();
    await using _ = running;
    post.letters.push({ id: "a", text: "Hi", conversation: "trip", key: null });
    await wait(HOUR);
    const { id } = nth(await conversations.findMany({ scope }), 0);
    const sendAt = simulation.clock.now();
    await all.create({ ...place, parent: { id }, text: "Noon", sendAt });
    await wait(1);

    const found = (await all.findMany({ scope })).find(({ text }) => text === "Noon");
    expect([
        post.letters.map((each) => [each.text, each.conversation]),
        found?.state,
        found?.parent?.id,
        (await conversations.findMany({ scope })).length,
    ]).toEqual([
        [
            ["Hi", "trip"],
            ["Noon", "trip"],
        ],
        "sent",
        id,
        1,
    ]);
});

test("read the page and the files of a letter once", async () => {
    // read a letter with a page twice
    const { running, scope, all, records, objects, wait, post } = await openLetters();
    await using _ = running;
    const page = "<p>Hi</p>";
    post.letters.push({ id: "a", text: "Hi", conversation: "trip", key: null, page });
    await wait(HOUR);
    const found = present(
        (await all.findMany({ scope })).find(({ text }) => text === "Hi"),
        "the letter",
    );
    const content = present(found.page, "the page");
    const bytes = await Array.fromAsync(ObjectFile.read(content, objects.store.blobs));
    await wait(HOUR);

    // open a file as two people at once, then again
    const row = present(
        (await records.findMany({ scope })).find(({ parent }) => parent.id === found.id),
        "the record",
    );
    const target = { spaceId: scope, id: row.id };
    const both = await Promise.all([
        records.load({ ...target, file: "map" }),
        records.load({ ...target, file: "map" }),
    ]);
    const again = await records.load({ ...target, file: "map" });
    const files = await objects.store.database.snapshot().read(file.table).findMany({});

    expect({
        page: [content.name, content.type, new TextDecoder().decode(bytes[0])],
        revision: (await all.findMany({ scope })).find(({ id }) => id === found.id)?.revision,
        ids: [...both, again].map((each) => each.file.id),
        files: files.map(({ id, name, parent, content: { size } }) => [id, name, parent.id, size]),
        read: post.files,
        gone: (await refusal(records.load({ ...target, file: "gone" }))).slice(0, 3),
        huge: (await refusal(records.load({ ...target, file: "huge" }))).slice(1, 3),
    }).toEqual({
        page: ["index.html", "text/html", page],
        revision: found.revision,
        ids: Array.from({ length: 3 }, () => again.file.id),
        files: [[again.file.id, "map", found.id, 5]],
        read: 1,
        gone: ["SERVICE_UNAVAILABLE", "SOURCE_UNAVAILABLE", "source is unavailable: 'Missing'"],
        huge: ["FILE_SIZE_INVALID", "file 'huge' is invalid: larger than 50000000 bytes"],
    });
});

test("load a file without a change of its letter", async () => {
    // read a letter with a page, and list the letter again
    const { running, simulation, scope, all, records, objects, wait, post, ada } =
        await openLetters();
    await using _ = running;
    const { database } = objects.store;
    const page = "<p>Hi</p>";
    post.letters.push({ id: "a", text: "Hi", conversation: "trip", key: null, page });

    // read the letter, the history and the packs that no log locks
    const read = async () => ({
        letter: (await all.findMany({ scope })).find(({ text }) => text === "Hi"),
        history: (
            await database.snapshot().read(objectPackage.objects.revision.table).findMany({})
        ).filter(({ parent }) => parent.type === "letter"),
        packs: (await database.snapshot().read(blobPackTable).findMany({})).filter(
            ({ until }) => until <= simulation.clock.now(),
        ),
    });
    await wait(HOUR);
    const before = await read();
    await wait(HOUR);
    const listed = await read();

    // open a file of the letter
    const found = present(before.letter, "the letter");
    const row = present(
        (await records.findMany({ scope })).find(({ parent }) => parent.id === found.id),
        "the record",
    );
    const target = { spaceId: scope, id: row.id, file: "map" };
    const first = await records.load(target);
    const loaded = await read();

    // delete the file, and open the file again
    const { file: files } = ada.client(objectPackage);
    const { id } = first.file;
    await files.delete({ scope, parent: row.parent, id });
    const again = await records.load(target);
    const rows = await database.snapshot().read(file.table).findMany({});

    expect({
        listed,
        loaded: { letter: loaded.letter, history: loaded.history },
        again: again.file.id,
        files: rows.map((each) => [each.id, each.name]),
    }).toEqual({
        listed: before,
        loaded: { letter: before.letter, history: before.history },
        again: id,
        files: [[id, "map"]],
    });
});

test("stop a file that does not come in time", async () => {
    // open a file that stops in the middle
    const { running, simulation, scope, all, records, wait, post } = await openLetters();
    await using _ = running;
    post.letters.push({ id: "a", text: "Hi", conversation: "trip", key: null });
    await wait(HOUR);
    const found = (await all.findMany({ scope })).find(({ text }) => text === "Hi");
    const row = present(
        (await records.findMany({ scope })).find(({ parent }) => parent.id === found?.id),
        "the record",
    );
    const target = { spaceId: scope, id: row.id, file: "map" };
    post.isStalled = true;
    const stopped = refusal(records.load(target));
    await simulation.run(simulation.clock.now() + MINUTE);
    const error = await stopped;

    // open the file again once the provider answers
    post.isStalled = false;
    const loaded = await records.load(target);

    expect({ error: error.slice(0, 3), read: post.files, type: loaded.file.type }).toEqual({
        error: [
            "SERVICE_UNAVAILABLE",
            "SOURCE_UNAVAILABLE",
            "source is unavailable: 'Unreachable'",
        ],
        read: 2,
        type: "file",
    });
});

test("send a letter with its files", async () => {
    // add two files to a draft, one longer than a line of base64
    const { running, simulation, objects, scope, all, records, draft, plan, wait, post } =
        await openLetters();
    await using _ = running;
    const { store } = objects;
    const add = async (id: Identifier<"letter">, name: string, bytes: Uint8Array<ArrayBuffer>) => {
        const content = await ObjectFile.write(
            new Blob([bytes]).stream(),
            { name, type: "text/plain" },
            store,
        );
        const parent = agendaPackage.objects.letter.reference(scope, id);
        await objects.as(ADA).client(objectPackage).file.create({ scope, parent, content, name });
    };
    await add(draft.id, "roses.txt", new TextEncoder().encode("roses"));
    await simulation.sleep(1);
    await add(draft.id, "zeros.txt", new Uint8Array(60));
    await plan(simulation.clock.now() + 1);
    await wait(MINUTE);
    const sent = post.uploads;

    // send another with more than the limit
    const { id } = await all.create({ spaceId: scope, agenda: draft.agenda, text: "Large" });
    await add(id, "large.txt", new Uint8Array(201));
    const { revision } = present(
        (await all.findMany({ scope })).find((each) => each.id === id),
        "the letter",
    );
    await all.edit({ spaceId: scope, id, revision, sendAt: simulation.clock.now() + 1 });
    await wait(MINUTE);
    const refused = (await records.findMany({ scope })).flatMap(({ parent, refusedReason }) =>
        parent.id === id ? [refusedReason] : [],
    );

    expect({ sent, refused, uploads: post.uploads.length }).toEqual({
        sent: [
            "roses.txt text/plain 5\ncm9zZXM=",
            `zeros.txt text/plain 60\n${"A".repeat(76)}\r\nAAAA`,
        ],
        refused: ["size"],
        uploads: 2,
    });
});

test("send a letter with those it includes", async () => {
    // receive a letter with a page and a picture
    const { running, simulation, scope, all, records, place, wait, post } = await openLetters();
    await using _ = running;
    const page = '<img src="cid:map">';
    const plan = { key: "plan", name: "plan.png", type: "image/png", size: 5 };
    const pictures = [{ ...plan, key: "map", name: "map.png", contentId: "@map" }, plan];
    post.letters.push({ id: "a", text: "Hi", conversation: "trip", key: null, page, pictures });
    await wait(HOUR);
    const read = async (text: string) =>
        present(
            (await all.findMany({ scope })).find((each) => each.text === text),
            "the letter",
        );
    const send = async (text: string, answers: Identifier<"letter">, isQuoted = true) => {
        const sendAt = simulation.clock.now() + 1;
        await all.create({ ...place, text, answers: { id: answers }, isQuoted, sendAt });
        await wait(MINUTE);
    };

    // include the letter without the picture, then with the picture
    const { id } = await read("Hi");
    await send("Early", id);
    const row = present(
        (await records.findMany({ scope })).find(({ parent }) => parent.id === id),
        "the record",
    );
    await records.load({ spaceId: scope, id: row.id, file: "map" });
    await send("One", id);

    // include the answer, then an answer without the letter
    await send("Two", (await read("One")).id);
    await send("Three", (await read("Two")).id, false);
    await send("Four", (await read("Three")).id);

    // include more than the limit
    await send("Long", (await all.create({ ...place, text: "a".repeat(1000) })).id);

    // send a letter after the purge of the included one
    const target = { spaceId: scope, id: (await all.create({ ...place, text: "Gone" })).id };
    const lost = await all.create({
        ...place,
        text: "Lost",
        answers: { id: target.id },
        isQuoted: true,
    });
    await all.delete(target);
    await all.purge(target);
    const { revision } = await read("Lost");
    const sendAt = simulation.clock.now() + 1;
    await all.edit({ spaceId: scope, id: lost.id, revision, sendAt });
    await wait(MINUTE);

    // read what came and what did not leave
    const refused = new Map(
        (await records.findMany({ scope })).map((each) => [each.parent.id, each.refusedReason]),
    );
    const hi = { text: "Hi", state: "sent", page, pictures };
    const one = { text: "One", state: "sent", pictures: [] };
    const three = { ...one, text: "Three" };
    expect({
        sent: post.letters.map((each) => [each.text, each.included]),
        uploads: post.uploads,
        early: refused.get((await read("Early")).id),
        long: refused.get((await read("Long")).id),
        lost: refused.get((await read("Lost")).id),
    }).toEqual({
        sent: [
            ["Hi", undefined],
            ["One", [hi]],
            ["Two", [one, hi]],
            ["Three", undefined],
            ["Four", [three]],
        ],
        uploads: Array.from({ length: 2 }, () => "map text/plain 5@map\ncm9wZXM="),
        early: "reference",
        long: "included",
        lost: "reference",
    });
});

test("leave the text and the files of a sent letter", async () => {
    // send a letter that the provider returns with a page and a picture
    const { running, simulation, scope, all, plan, wait, post } = await openLetters();
    await using _ = running;
    const picture = { key: "map", name: "map.png", type: "image/png", size: 5, contentId: "@map" };
    post.onSend = async () => {
        for (const [id, draft] of post.drafts) {
            post.drafts.set(id, { ...draft, page: "<p>Hello</p>", pictures: [picture] });
        }
        await Promise.resolve();
    };
    await plan(simulation.clock.now() + 1);
    await wait(MINUTE);
    const read = async () =>
        (await all.findMany({ scope, orderBy: { text: "asc" } })).map(
            ({ text, state, page, pictures }) => [text, state, page?.name ?? null, pictures],
        );
    const sent = await read();

    // receive one that another space sent
    const [own] = post.letters;
    post.letters.push({ ...present(own, "the letter"), id: "other", text: "Other", key: "other" });
    await wait(HOUR);

    expect([sent, await read(), post.letters.map(({ page }) => page)]).toEqual([
        [["Hello", "sent", null, []]],
        [
            ["Hello", "sent", null, []],
            ["Other", "sent", "index.html", [picture]],
        ],
        ["<p>Hello</p>", "<p>Hello</p>"],
    ]);
});

test("cancel and plan a letter again", async () => {
    // cancel it before its time
    const { running, simulation, plan, wait, read } = await openLetters();
    await using _ = running;
    await plan(simulation.clock.now() + 10_000);
    await plan(null);
    await wait(HOUR);
    const cancelled = await read();

    // plan it twice, the second time later
    await plan(simulation.clock.now() + 10_000);
    await plan(simulation.clock.now() + 20_000);
    await wait(10_000);
    const early = await read();
    await wait(10_000);
    expect([cancelled.there, early.there, await read()]).toEqual([[], [], SENT]);
});

test("stop a letter before its time only", async () => {
    // read the status of the creation
    const { running, simulation, scope, records, plan, wait, read } = await openLetters();
    await using _ = running;
    const own = async () => {
        const rows = await records.findMany({ scope });

        return present(
            rows.find(({ type }) => type.name === "letter"),
            "the record",
        );
    };
    const status = async () => new Creation(await own()).status(simulation.clock.now());

    // stop the creation a second before the planned time
    await plan(simulation.clock.now() + 10_000);
    await wait(9_000);
    const planned = await status();
    await records.cancel({ spaceId: scope, id: (await own()).id });
    await plan(null);
    await wait(HOUR);
    const stopped = [await status(), await read()];

    // send the letter, and refuse to stop
    await plan(simulation.clock.now());
    const late = await refusal(records.cancel({ spaceId: scope, id: (await own()).id }));
    expect({ planned, stopped, sent: [await status(), await read()], late: late[1] }).toEqual({
        planned: "planned",
        stopped: ["done", { ...UNSENT, drafts: 0 }],
        sent: ["done", SENT],
        late: "RECORD_BLOCKED",
    });
});

test("stop a letter by its deletion", async () => {
    // delete the letter before the planned time, and restore before and after
    const results = [];
    for (const time of [1000, 2 * MINUTE]) {
        const { running, simulation, scope, draft, all, plan, wait, read } = await openLetters();
        await using _ = running;
        await plan(simulation.clock.now() + MINUTE);
        await all.delete({ spaceId: scope, id: draft.id });
        await wait(time);
        await all.restore({ spaceId: scope, id: draft.id });
        await wait(MINUTE);
        results.push(await read());
    }

    expect(results).toEqual([SENT, { ...UNSENT, drafts: 0, refused: ["stopped"] }]);
});

test("restore a letter deleted too late", async () => {
    // delete the letter and change the text while the provider sends
    const { running, simulation, scope, post, draft, all, plan, wait, read } = await openLetters();
    await using _ = running;
    post.onSend = async () => {
        const { revision } = nth(await all.findMany({ scope }), 0);
        await all.edit({ spaceId: scope, id: draft.id, revision, text: "Bye" });
        await all.delete({ spaceId: scope, id: draft.id });
    };
    await plan(simulation.clock.now());
    await wait(HOUR);
    expect(await read()).toEqual(SENT);
});

test("send a reply of a deleted conversation", async () => {
    // delete the conversation while the provider sends the reply
    const { running, simulation, scope, conversations, all, place, wait, post } =
        await openLetters();
    await using _ = running;
    post.letters.push({ id: "a", text: "Hi", conversation: "trip", key: null });
    await wait(HOUR);
    const { id } = nth(await conversations.findMany({ scope }), 0);
    await conversations.detach({ spaceId: scope, id });
    const { id: first } = present(
        (await all.findMany({ scope })).find(({ text }) => text === "Hi"),
        "the letter that came",
    );
    await all.detach({ spaceId: scope, id: first });
    post.onSend = async () => {
        await conversations.delete({ spaceId: scope, id });
    };
    const sendAt = simulation.clock.now();
    await all.create({ ...place, parent: { id }, text: "Noon", sendAt });
    await wait(1);
    const left = (await all.findMany({ scope })).length;

    // restore the letter with the reply
    await conversations.restore({ spaceId: scope, id });
    await wait(HOUR);
    const found = (await all.findMany({ scope })).map(({ text, state }) => `${text}: ${state}`);
    expect({ left, found: found.toSorted(), there: post.letters.length }).toEqual({
        left: 1,
        found: ["Hello: draft", "Hi: sent", "Noon: sent"],
        there: 2,
    });
});

test("refuse a planned letter once the source ends", async () => {
    // end the source before the time, then connect it again
    const { running, simulation, scope, sources, plan, wait, read } = await openLetters();
    await using _ = running;
    await plan(simulation.clock.now() + 10_000);
    const [target] = await sources.findMany({ scope });
    const { id, loan: lent } = present(target, "the source");
    await sources.unfollow({ spaceId: scope, id });
    await wait(10_000);
    const ended = await read();
    await sources.connect({ spaceId: scope, id, loan: present(lent, "the loan of the source") });
    await wait(HOUR);
    const left = {
        ...UNSENT,
        drafts: 0,
        refused: ["disconnected"],
    };

    expect({ ended, connected: await read() }).toEqual({ ended: left, connected: left });
});

test("refuse a letter after five minutes", async () => {
    // lose the provider before the time
    const { running, simulation, post, plan, wait, read } = await openLetters();
    await using _ = running;
    await plan(simulation.clock.now() + 10_000);
    post.isDown = true;
    await simulation.run(simulation.clock.now() + 5 * MINUTE);
    const waiting = await read();
    await simulation.run(simulation.clock.now() + MINUTE);
    const refused = await read();

    // reach it again after an hour
    await wait(HOUR);
    post.isDown = false;
    await wait(HOUR);
    const unsent = { ...UNSENT, drafts: 0 };
    expect({ waiting, refused, later: await read() }).toEqual({
        waiting: unsent,
        refused: { ...unsent, refused: ["unconfirmed"] },
        later: { ...unsent, refused: ["unconfirmed"] },
    });
});

test("refuse a late letter without access", async () => {
    // end the grant of the space to the app before the time
    const { running, simulation, plan, wait, read, objects, scope } = await openLetters();
    await using _ = running;
    await plan(simulation.clock.now() + 10_000);
    await objects.database.transaction(
        async (transaction) =>
            await transaction.delete(accessGrant).where(eq(accessGrant.delegatorId, scope)),
    );
    await wait(10_000);
    await wait(6 * MINUTE);
    expect(await read()).toEqual({
        ...UNSENT,
        drafts: 0,
        refused: ["unconfirmed"],
    });
});

test("find a letter after a lost answer", async () => {
    // lose the answer after the letter is sent
    const { running, simulation, post, plan, wait, read } = await openLetters();
    await using _ = running;
    post.answers = 1;
    await plan(simulation.clock.now());
    await wait(HOUR);
    expect(await read()).toEqual(SENT);
});

test("check an unconfirmed letter, then send it again", async () => {
    // lose the draft at the provider
    const { running, simulation, scope, post, records, plan, wait, look, read } =
        await openLetters();
    await using _ = running;
    post.drops = 1;
    await plan(simulation.clock.now());
    const lost = await read();
    const target = async () => {
        const found = (await records.findMany({ scope })).find((each) => each.refusedAt !== null);

        return { spaceId: scope, id: present(found, "the refused record").id };
    };

    // check it again without a second draft
    await look();
    const unconfirmed = await read();
    await records.retry(await target());
    await wait(1);
    const checked = await read();

    // send it again, and refuse a second press
    const again = await target();
    await records.restart(again);
    const refused = await refusal(records.restart(again));
    await wait(1);
    const missing = {
        ...UNSENT,
        refused: ["unconfirmed"],
    };
    expect({ lost, unconfirmed, checked, sent: await read(), refused: refused[1] }).toEqual({
        lost: { ...missing, refused: [] },
        unconfirmed: missing,
        checked: missing,
        sent: { ...SENT, drafts: 2 },
        refused: "RECORD_INVALID",
    });
});

test("skip a restored letter", async () => {
    // delete a sent letter at the provider
    const { running, simulation, scope, post, all, draft, plan, wait, read } = await openLetters();
    await using _ = running;
    await plan(simulation.clock.now());
    post.letters.push({ id: "b", text: "Hi", conversation: "new-1", key: null });
    await wait(HOUR);
    post.letters.shift();
    await wait(HOUR);
    const deleted = await read();

    // restore it here
    await all.restore({ spaceId: scope, id: draft.id });
    await wait(HOUR);
    const { here, there, drafts } = await read();
    expect({
        deleted: deleted.here,
        here: sorted(here.map((each) => each.map(String))),
        there,
        drafts,
    }).toEqual({
        deleted: [["Hi", "sent"]],
        here: ["Hello: sent", "Hi: sent"],
        there: ["Hi"],
        drafts: 1,
    });
});

test("edit an unconfirmed letter without sending it", async () => {
    // lose the answer and the key of a sent letter
    const { running, simulation, scope, post, all, draft, plan, wait, look, read } =
        await openLetters();
    await using _ = running;
    post.drops = 1;
    await plan(simulation.clock.now());
    await look();

    // change the text, then delete and restore it
    const { revision } = present(
        (await all.findMany({ scope })).find(({ id }) => id === draft.id),
        "the letter",
    );
    await all.edit({ spaceId: scope, id: draft.id, revision, text: "Hello again" });
    await wait(1);
    const edited = await read();
    await all.delete({ spaceId: scope, id: draft.id });
    await wait(1);
    await all.restore({ spaceId: scope, id: draft.id });
    await wait(HOUR);
    const unsent = { ...UNSENT, here: [["Hello again", "draft"]] };
    expect({ edited, restored: await read() }).toEqual({
        edited: { ...unsent, refused: ["unconfirmed"] },
        restored: { ...unsent, refused: ["unconfirmed"] },
    });
});

/** Send a planned letter, then write the rows of an earlier backup back. */
async function restoreLetters(isKeyed: boolean) {
    // copy the rows of a planned letter
    const opened = await openLetters();
    const { simulation, scope, objects, post, sources, plan, wait, read } = opened;
    await plan(simulation.clock.now() + MINUTE);
    const tables = [record.table, letter.table, conversation.table, source.table];
    const copies = await Promise.all(
        tables.map(async (table) => ({
            table,
            rows: await objects.database.select().from(table),
        })),
    );

    // send the letter, then write the copied rows back an hour later
    await wait(MINUTE);
    await wait(HOUR);
    const sent = await read();
    await objects.database.transaction(async (transaction) => {
        // delete the inner rows first, and insert the inner rows last
        for (const { table } of copies) {
            await transaction.delete(table).where(sql`true`);
        }
        for (const { table, rows } of copies.toReversed()) {
            await (rows.length === 0 ? undefined : transaction.insert(table).values(rows));
        }
    });

    // list the record with the key, or without
    post.letters = post.letters.map((each) => ({ ...each, ...(isKeyed ? {} : { key: null }) }));
    const { id } = nth(await sources.findMany({ scope }), 0);
    await wait(HOUR);
    await sources.refresh({ spaceId: scope, id });
    await wait(HOUR);

    return { ...opened, sent };
}

test("find a letter of an earlier backup", async () => {
    // list the letter, whose pictures the provider leaves out
    const { running, scope, all, sources, sent, read } = await restoreLetters(true);
    await using _ = running;
    const [found] = await all.findMany({ scope });
    const [followed] = await sources.findMany({ scope });

    expect({
        sent,
        read: await read(),
        values: [found?.text, found?.state, found?.page, found?.pictures],
        synced: followed?.conditions["synced"]?.reason,
    }).toEqual({
        sent: SENT,
        read: SENT,
        values: ["Hello", "sent", null, []],
        synced: "Synced",
    });
});

test("skip a letter without its key", async () => {
    // check the letter that the backup still plans
    const { running, scope, records, sent, wait, read } = await restoreLetters(false);
    await using _ = running;
    const refused = (await records.findMany({ scope })).find(({ refusedAt }) => refusedAt !== null);
    await records.retry({ spaceId: scope, id: present(refused, "the refused record").id });
    await wait(HOUR);

    // expect the letter once at the provider
    const { here, there, drafts, refused: reasons } = await read();
    expect({
        sent,
        here: sorted(here.map((each) => each.map(String))),
        there,
        drafts,
        reasons,
    }).toEqual({
        sent: SENT,
        here: ["Hello: draft", "Hello: sent"],
        there: ["Hello"],
        drafts: 1,
        reasons: ["unconfirmed"],
    });
});

/** Open an agenda with a conversation of two letters, whose provider has a trash. */
async function openChat() {
    const { ada, chat, connect, running, scope, settle, simulation } = await open();
    const other = { id: "other", topic: "Other", letters: ["three"], trash: [] };
    chat.chats = [{ id: "trip", topic: "Trip", letters: ["one", "two"], trash: [] }, other];
    await connect(ADA, "chat");

    // change it, and list again
    const { conversation: conversations, letter: all } = ada.client(agendaPackage);
    const { record: records } = ada.client(bridgePackage);
    const { source: sources } = ada.client(bridgePackage);
    const trip = (await conversations.findMany({ scope })).find(({ topic }) => topic === "Trip");
    const target = { spaceId: scope, id: present(trip, "the conversation").id };
    const remove = async () => {
        await conversations.delete(target);
        await settle();
    };
    const restore = async () => {
        await conversations.restore(target);
        await settle();
    };
    const pass = async (duration: number) => {
        await simulation.jump(simulation.clock.now() + duration);
        await settle();
    };
    const list = async () => await pass(HOUR);
    const trash = async () =>
        (await conversations.findMany({ scope, deleted: "only" })).map(({ topic }) => topic);

    // change it at the provider
    const serve = (...given: readonly ApiChat[]) => {
        chat.chats = [...given, other];
    };

    // read both sides and the new changes
    const read = async () => ({
        here: [
            (await conversations.findMany({ scope }))
                .map(({ topic }) => topic)
                .filter((topic) => topic !== other.topic),
            (await all.findMany({ scope }))
                .map(({ text }) => text)
                .filter((text) => text !== "three")
                .toSorted(),
        ],
        there: chat.chats
            .filter(({ id }) => id !== other.id)
            .map(({ topic, letters: listed }) => [topic, listed]),
        changes: chat.changes.splice(0),
        refused: (await records.findMany({ scope })).flatMap(
            ({ refusedReason }) => refusedReason ?? [],
        ),
    });

    const reason = async () =>
        nth(await sources.findMany({ scope }), 0).conditions["synced"]?.reason;

    return {
        running,
        chat,
        scope,
        conversations,
        connect,
        sources,
        all,
        target,
        trash,
        reason,
        serve,
        settle,
        remove,
        restore,
        pass,
        list,
        read,
    };
}

/** A conversation on both sides. */
const THERE = {
    here: [["Trip"], ["one", "two"]],
    there: [["Trip", ["one", "two"]]],
    changes: [],
    refused: [],
};

/** A conversation in both trashes. */
const TRASHED = { here: [[], []], there: [["", []]], changes: [], refused: [] };

test.each(["before", "after"] as const)("restore a conversation %s a listing", async (order) => {
    // delete it, and list its letters as deleted
    const { running, remove, restore, list, read } = await openChat();
    await using _ = running;
    await remove();
    const removed = await read();
    if (order === "after") {
        await list();
    }
    const listed = await read();

    // restore it with its letters
    await restore();
    const restored = await read();
    await list();
    await list();
    expect({ removed, listed, restored, later: await read() }).toEqual({
        removed: { ...TRASHED, changes: ["trash trip"] },
        listed: TRASHED,
        restored: { ...THERE, changes: ["restore trip", "Trip trip"] },
        later: THERE,
    });
});

test("restore a conversation from the trash of the provider", async () => {
    // delete it at the provider, and restore it here
    const { running, serve, remove, restore, list, read } = await openChat();
    await using _ = running;
    serve({ id: "trip", topic: "", letters: [], trash: ["one", "two"] });
    await list();
    const listed = await read();
    await restore();
    await list();
    const restored = await read();

    // delete it here, and restore it at the provider
    await remove();
    await list();
    await read();
    serve({ id: "trip", topic: "Trip", letters: ["one", "two"], trash: [] });
    await list();
    expect({ listed, restored, there: await read() }).toEqual({
        listed: TRASHED,
        restored: { ...THERE, changes: ["restore trip", "Trip trip"] },
        there: THERE,
    });
});

test("restore a conversation after a failure of the provider", async () => {
    // lose the provider before both changes
    const { running, chat, remove, restore, list, read } = await openChat();
    await using _ = running;
    chat.isDown = true;
    await remove();
    const waiting = await read();
    chat.isDown = false;
    await list();
    const removed = await read();

    // lose the answer to the restoration
    chat.answers = 1;
    await restore();
    await list();
    await list();
    expect({ waiting, removed, restored: await read() }).toEqual({
        waiting: { ...THERE, here: [[], []] },
        removed: { ...TRASHED, changes: ["trash trip"] },
        restored: { ...THERE, changes: ["restore trip", "Trip trip"] },
    });
});

test("restore a conversation that the provider no longer has", async () => {
    // delete it forever at the provider
    const { running, serve, remove, restore, list, read } = await openChat();
    await using _ = running;
    await remove();
    await read();
    serve();
    await restore();
    await list();
    expect(await read()).toEqual({
        ...THERE,
        there: [],
        changes: ["restore trip"],
        refused: ["unknown"],
    });
});

test("delete the last conversation of the provider", async () => {
    // list nothing after its deletion, then restore it
    const { running, chat, remove, restore, list, read, reason } = await openChat();
    await using _ = running;
    chat.chats = chat.chats.filter(({ id }) => id === "trip");
    await list();
    await remove();
    await list();
    const removed = [await reason(), await read()];
    await restore();
    await list();
    expect({ removed, restored: [await reason(), await read()] }).toEqual({
        removed: ["Synced", { ...TRASHED, changes: ["trash trip"] }],
        restored: ["Synced", { ...THERE, changes: ["restore trip", "Trip trip"] }],
    });

    // stop once the provider is empty
    chat.chats = [];
    await list();
    expect([await reason(), (await read()).here]).toEqual(["Emptied", THERE.here]);
});

/** A time after the end of the trash period. */
const LATER = 31 * 24 * HOUR;

test("send a deletion after the purge of its conversation", async () => {
    // delete it while the provider is down, until the trash is purged
    const { running, chat, trash, remove, pass, list, read } = await openChat();
    await using _ = running;
    chat.isDown = true;
    await remove();
    await pass(LATER);
    const left = await trash();

    // send it, and list again
    chat.isDown = false;
    await pass(24 * HOUR);
    await list();
    expect({ left, later: await read() }).toEqual({
        left: [],
        later: { ...TRASHED, changes: ["trash trip"] },
    });
});

test("follow a source again with an unsent deletion", async () => {
    // end the source before the deletion is sent, then connect it again
    const { running, chat, connect, sources, scope, trash, remove, list, read } = await openChat();
    await using _ = running;
    chat.isDown = true;
    await remove();
    const [followed] = await sources.findMany({ scope });
    await sources.unfollow({ spaceId: scope, id: present(followed, "the source").id });
    await list();
    chat.isDown = false;
    await connect(ADA, "chat");
    await list();
    await list();
    expect({ trash: await trash(), ...(await read()) }).toEqual({
        ...THERE,
        trash: ["Trip"],
        here: [[], []],
    });
});

test("rename a conversation deleted at the provider", async () => {
    // delete it at the provider between the listing and the change
    const { running, chat, conversations, target, settle, serve, list, read } = await openChat();
    await using _ = running;
    chat.onChange = () => serve({ id: "trip", topic: "", letters: [], trash: ["one", "two"] });
    await conversations.update({ ...target, topic: "Journey" });
    await settle();
    const renamed = await read();
    await list();
    const deleted = { ...TRASHED, there: [["Journey", []]] };
    expect({ renamed, later: await read() }).toEqual({
        renamed: { ...deleted, changes: ["Journey trip"] },
        later: deleted,
    });
});

test("restore a conversation without letters at the provider", async () => {
    // lose its letters in the trash of the provider
    const { running, serve, remove, restore, list, read } = await openChat();
    await using _ = running;
    await remove();
    await read();
    serve({ id: "trip", topic: "", letters: [], trash: [] });
    await restore();
    const restored = await read();
    await list();
    expect({ restored, later: await read() }).toEqual({
        restored: { ...TRASHED, changes: ["restore trip"] },
        later: TRASHED,
    });
});

test("delete and restore one letter", async () => {
    // delete it alone, and restore it
    const { running, scope, all, list, read } = await openChat();
    await using _ = running;
    const one = present(
        (await all.findMany({ scope })).find(({ text }) => text === "one"),
        "the letter",
    );
    await all.delete({ spaceId: scope, id: one.id });
    await list();
    const removed = await read();
    await all.restore({ spaceId: scope, id: one.id });
    await list();
    expect({ removed, restored: await read() }).toEqual({
        removed: {
            ...THERE,
            here: [["Trip"], ["two"]],
            there: [["Trip", ["two"]]],
            changes: ["trash one"],
        },
        restored: { ...THERE, changes: ["restore one"] },
    });
});
