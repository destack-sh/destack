import { Contact, type RoleName, principal, Role } from "@destack/access";
import { Row, type SelectRecord, Table, TABLE } from "@destack/db";
import { argument, type Localization, type Message, SOURCE_LOCALIZATION, t } from "@destack/locale";
import {
    Chunk,
    type MethodCall,
    type MethodCallOf,
    ObjectAppearance,
    ObjectError,
    type ObjectServer,
    type ObjectType,
    Property,
    type ResultOf,
    revision,
    type RevisionLine,
    textChunk,
} from "@destack/object";
import { InlineIcon, Mention } from "@destack/object/markdown";
import { type JsonObject, PlainDate, present, schema } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import { notice, type Position } from "../object/notice.ts";
import { reminder } from "../object/reminder.ts";
import { subscription } from "../object/subscription.ts";
import type { NotificationServer } from "./server.ts";
import { tell } from "./state.ts";

/** The longest passage a notice shows: at most 840 bytes of a 2048-byte payload. */
const PASSAGE_LENGTH = 280;

/** What a share's recipient may do, as each predefined role tells them. */
const ROLE_TITLES: { readonly [Name in RoleName]: Message } = {
    Owner: t`You are an owner`,
    Editor: t`You can edit`,
    Commenter: t`You can comment`,
    Viewer: t`You can view`,
};

/** The text of a renamed object: its title before. */
const RENAMED = t`Was “${argument("title")}”`;

/** The text of each change of a field, which its label starts. */
const FIELD_CHANGES = {
    set: t`${argument("field")}: ${argument("after")}`,
    changed: t`${argument("field")}: ${argument("before")} → ${argument("after")}`,
    cleared: t`${argument("field")} removed`,
};

/** Write a changed field as its label and values, any other line as its history does. */
function labeled(line: RevisionLine): RevisionLine {
    return "before" in line && line.kind !== "override"
        ? { ...line, message: { ...FIELD_CHANGES[line.kind], values: line.message.values } }
        : line;
}

/** Serve notices. */
export function noticeServer(server: NotificationServer): ObjectServer<typeof notice> {
    return {
        methods: {
            notify: (call) => notify(call, server),
            tell: (call) => tell(call, server),
            act: async (call) => {
                // answer as the declaration of the release the space installs
                const { packageId, name } = call.target;
                const declared = await server.notification(call, packageId, name);

                return declared.act(call.input.action, call.input.text, call);
            },
        },
        controllers: [
            {
                name: "notify",
                // notify of each change to a revision
                reads: [{ table: revision.table, fields: ["changes"] }],
                by: ["revisionId"],
                for: { table: revision.table, column: "id" },
                keys: "changed",
                reconcile: async (reconciliation) => {
                    // skip a key without a revision
                    const key = schema.identifier("revision").safeParse(reconciliation.key);
                    if (!key.success) {
                        return;
                    }

                    // withdraw the notices of a removed revision
                    const view = reconciliation.database.snapshot();
                    const session = await view
                        .read(revision.table)
                        .findFirst({ where: { id: key.data } });
                    if (session === undefined) {
                        const left = await view
                            .read(notice.table)
                            .findMany({ where: { revisionId: key.data } });
                        if (left.length > 0) {
                            await reconciliation.mutate(
                                left.map((each) => notice.call("withdraw", notice.target(each))),
                            );
                        }

                        return;
                    }

                    // notify until every audience is read
                    const target = { ...notice.in(session.scope), revisionId: key.data };
                    let after: Position | undefined;
                    do {
                        const [result] = await reconciliation.mutate([
                            notice.call("notify", {
                                ...target,
                                ...(after === undefined ? {} : { after }),
                            }),
                        ]);
                        // try again once the author's profile arrived
                        if (result.isWaiting === true) {
                            throw ObjectError.of(
                                "REPLICA_UNAVAILABLE",
                                `the author of '${key.data}' is unavailable: their profile has not replicated yet`,
                            );
                        }
                        after = result.after;
                    } while (after !== undefined);
                },
            },
        ],
    };
}

/** Notify each rule of a revision from a position on. */
async function notify(
    call: MethodCallOf<typeof notice, "notify">,
    server: NotificationServer,
): Promise<ResultOf<typeof notice, "notify">> {
    // skip purged revisions and overrides
    const session = await call.read(revision.table).findFirst({
        where: { id: call.input.revisionId },
    });
    if (session === undefined || session.kind === "override") {
        return {};
    }

    // read its type, waiting for a starting store
    const source = { ...session.parent, scope: call.scope };
    const type = call.requireType(source);
    if (!type.attaches(notice)) {
        throw new TypeError(
            `object ${type.name} is invalid: it has revisions but does not take notices`,
        );
    }

    // read the object, none once it left
    const row = await call.read(type.table).findFirst({ where: { id: source.id } });
    if (row === undefined) {
        return {};
    }

    // subscribe the author, whose profile the space then follows
    const { after } = call.input;
    const author = Subject.object(session.caller);
    if (after === undefined) {
        const reason = session.kind === "create" ? "author" : "participating";
        await call.mutate(call.caller, [
            subscription.call("findOrCreate", {
                ...subscription.in(call.scope),
                parent: session.parent,
                owner: author,
                reason,
                since: session.startedAt,
            }),
        ]);
    }

    // wait for the profile
    const actorTitle = await findTitle(call, author);
    if (actorTitle === undefined) {
        return { isWaiting: true };
    }

    // read the rules, the revision and its notices
    const rules = await server.rules(call, type);
    const start = after === undefined ? 0 : rules.findIndex((rule) => rule.is(after));
    const { fields } = type.upgradeRevision(session);
    const current = await call.read(notice).findMany({
        where: { parent: source, revisionId: session.id },
    });

    // notify each person once
    const told = new Map(
        current.map((each) => [Subject.key(each.recipient), `${each.packageId}:${each.name}`]),
    );

    // read how the object is titled
    const record = type.table[TABLE].encode(row);
    const { host, title } = await readHeading(call, type, row);

    // find the object it is about
    const about = await readHost(call, type, row);

    // render when a reminder's object starts, and the lines
    const date = type.same(reminder) ? PlainDate.nullable().parse(record["date"] ?? null) : null;
    const starting = (locale: Localization) =>
        date === null || host === undefined
            ? undefined
            : host.type.timed?.text(host.values, date, locale, {
                  now: call.now,
                  timeZone: locale.timeZone,
              });
    const properties = Property.fields(await Property.list(type, call));
    const lines = type.lines(session, properties);

    // find the title before, where the revision changed the title alone
    const [only, ...further] = lines;
    const renamed =
        only?.kind === "changed" && further.length === 0 && only.field === type.presentation.title
            ? schema.string().parse(only.before)
            : undefined;

    // render the start of the text
    const field = session.texts[0];
    const passage = field === undefined ? "" : await readPassage(call, type, source, field);

    // read the share lines' subject titles
    const subjects = lines.flatMap((line) => ("subject" in line ? [line.subject] : []));
    const titles = new Map(
        await Promise.all(
            subjects.map(
                async (subject) => [Subject.key(subject), await readTitle(call, subject)] as const,
            ),
        ),
    );
    const titled = (subject: Subject) =>
        present(titles.get(Subject.key(subject)), `the title of '${subject.id}'`);

    // read the predefined role a share grants
    const role = Role.predefined(session.share?.after ?? null);

    // notify each rule from the position on
    for (const rule of rules.slice(start)) {
        // withdraw a stale field rule's notices
        const notified = current.filter((each) => rule.is(each));
        const { audience } = rule.rule;
        if (!rule.holds(session, fields)) {
            for (const each of notified) {
                told.delete(Subject.key(each.recipient));
            }
            if (rule.isField && notified.length > 0) {
                await call.mutate(
                    call.caller,
                    notified.map((each) => notice.call("withdraw", notice.target(each))),
                );
            }
            continue;
        }

        // read the next page of readers
        const position = after !== undefined && rule.is(after) ? after.after : undefined;
        const page = {
            ...(position === undefined ? {} : { after: position }),
            limit: server.batch,
        };
        const batch = await rule.audience(call, source, row, session, page);
        const others = batch.addressees.filter((entry) => !Subject.same(entry.owner, author));

        // check who may read the revision
        const [reading, target] =
            audience.kind === "shared"
                ? [type.permission("read"), source]
                : [revision.permission("read"), revision.reference(call.scope, session.id)];
        const readable = await Promise.all(
            others.map((entry) => call.permits(entry.owner, reading, target)),
        );
        const name = `${rule.reference.packageId}:${rule.name}`;
        const recipients = others.filter(
            (entry, index) =>
                readable[index] === true && (told.get(Subject.key(entry.owner)) ?? name) === name,
        );
        for (const entry of recipients) {
            told.set(Subject.key(entry.owner), name);
        }

        // notify each group of recipients
        const isQuoted = session.kind === "create" || audience.kind === "mentioned";
        const text = isQuoted ? passage : "";
        const change = (locale: Localization) => ({ title: title(locale), text });
        const body = (locale: Localization) => {
            // quote the passage
            if (text !== "") {
                return text;
            }
            // tell a share's recipient their role
            else if (audience.kind === "shared" && role !== undefined) {
                return locale.render(ROLE_TITLES[role.name]);
            }
            // say when the object of a reminder starts, nothing for one that moved since
            else if (date !== null) {
                return starting(locale) ?? "";
            }
            // leave a creation to the headline
            else if (session.kind === "create") {
                return "";
            }
            // tell the title before
            else if (renamed !== undefined) {
                return locale.render(RENAMED, { title: renamed });
            }
            // list the change's lines
            else {
                return lines
                    .map((each) => type.render(labeled(each), properties, locale, titled))
                    .map((written) => locale.capitalize(written))
                    .join(" · ");
            }
        };
        const groups = Map.groupBy(recipients, (entry) => `${entry.reason}:${entry.thread}`);
        for (const entries of groups.values()) {
            const { reason, thread } = present(entries[0], "a group's first person");
            const input = {
                parent: source,
                host: about,
                ...(renamed === undefined ? {} : { kind: "renamed" as const }),
                recipients: entries.map((entry) => entry.owner),
                reason,
                change,
                revisionId: session.id,
                thread,
                body,
                actor: () => Mention.link(author, actorTitle),
            };
            await server.notify(call, rule, input, { occurredAt: session.endedAt, actor: author });
        }

        // subscribe the author to the holders
        const { declared } =
            audience.kind === "subscribers" && position === undefined
                ? await rule.holders(call, source)
                : { declared: [] };
        const joined = await Promise.all(
            declared.map(async (holder) => {
                const held = call.requireType(holder);

                return await call.permits(author, held.permission("read"), holder);
            }),
        );

        // subscribe the named people and withdraw the notices of people no longer addressed
        const kept = new Set(others.map((entry) => Subject.key(entry.owner)));
        const dropped = notified.filter((each) => !kept.has(Subject.key(each.recipient)));
        const calls = [
            ...declared
                .filter((_, index) => joined[index] === true)
                .map((parent) =>
                    subscription.call("findOrCreate", {
                        ...subscription.in(call.scope),
                        parent,
                        owner: author,
                        reason: "participating",
                        since: session.startedAt,
                    }),
                ),
            ...(rule.isSubscribing
                ? recipients.map(({ owner, reason }) =>
                      subscription.call("findOrCreate", {
                          ...subscription.in(call.scope),
                          parent: session.parent,
                          owner: Subject.object(owner),
                          reason,
                          since: session.startedAt,
                      }),
                  )
                : []),
            ...(rule.isField && position === undefined && batch.after === undefined
                ? dropped.map((each) => notice.call("withdraw", notice.target(each)))
                : []),
        ];
        if (calls.length > 0) {
            await call.mutate(call.caller, calls);
        }

        // stop after an unfinished page
        if (batch.after !== undefined) {
            const { packageId } = rule.reference;

            return { after: { packageId, name: rule.name, after: batch.after } };
        }
    }

    return {};
}

/** Read how an object is titled: by itself, else by its parent, as a comment is by its page. */
export async function readHeading(
    call: MethodCall,
    type: ObjectType,
    row: SelectRecord<Table>,
): Promise<{
    readonly host: Awaited<ReturnType<typeof readObject>> | undefined;
    readonly title: (locale: Localization) => string;
}> {
    // read the host of an untitled object under a parent
    const record = type.table[TABLE].encode(row);
    const parent = readAbout(type, row);
    const isHosted =
        parent !== undefined &&
        ObjectAppearance.titled(type, record, SOURCE_LOCALIZATION) === undefined;
    const host = isHosted
        ? await readObject(
              call,
              ObjectReference.parse(Object.assign({ scope: call.scope }, parent)),
          )
        : undefined;

    // title one that has a title itself, else its parent
    const { type: titled, record: shown } = host ?? { type, record };

    return { host, title: (locale) => ObjectAppearance.title(titled, shown, locale) };
}

/** Read an object's type, its stored row and its field values in the space. */
async function readObject(
    call: MethodCall,
    reference: ObjectReference,
): Promise<{
    readonly type: ObjectType;
    readonly record: JsonObject;
    readonly values: JsonObject;
}> {
    // read its type in the space, then its row
    const type = call.requireType(reference);
    const row = present(
        await call.read(type.table).findFirst({ where: { id: reference.id } }),
        `the object '${reference.id}'`,
    );

    return {
        type,
        record: type.table[TABLE].encode(row),
        values: Table.json(type.table, Row.parse(row)),
    };
}

/** Read the start of an object's text, its mentions by their subjects' titles, empty if guarded. */
export async function readPassage(
    call: MethodCall,
    type: ObjectType,
    source: ObjectReference,
    field: string,
): Promise<string> {
    // leave a guarded text to the object, as every recipient gets one passage
    if (type.concealable(type.reading?.name).includes(field)) {
        return "";
    }

    // read the text's spans
    const { scope: _scope, ...parent } = source;
    const chunks = await call.read(textChunk).findMany({ where: { parent, field } });
    const spans = Chunk.text(type, chunks, [])[field] ?? [];
    const labels = await Promise.all(
        spans.map(async (span) => {
            // write text as is
            const subject = "node" in span ? Mention.of(span.node) : undefined;
            const icon = "node" in span ? InlineIcon.of(span.node) : undefined;
            if ("text" in span) {
                return { text: span.text };
            }
            // write an icon as its word
            else if (icon !== undefined) {
                return { text: InlineIcon.word(icon) };
            }
            // write a mention by its subject's title
            else {
                return subject === undefined
                    ? { text: "" }
                    : { text: `@${await readTitle(call, subject)}`, subject };
            }
        }),
    );

    // cut it at the longest passage, leaving out a mention that does not fit
    let length = 0;
    const passage: string[] = [];
    for (const { text, subject } of labels) {
        const left = PASSAGE_LENGTH - length;
        length += text.length;
        if (subject === undefined) {
            passage.push(text.slice(0, Math.max(0, left)));
        } else if (text.length <= left) {
            passage.push(Mention.link(subject, text));
        }
    }

    return passage.join("");
}

/** Read the object a row is about: its parent, else the object its title refers to. */
function readAbout(type: ObjectType, row: SelectRecord<Table>): object | undefined {
    // take the parent of a nested type first
    const record = Table.record(type.table, row);
    const { title } = type.presentation;
    const parent = type.parent === undefined ? undefined : record["parent"];
    const about = parent ?? (title === undefined ? undefined : record[title]);

    return typeof about === "object" && about !== null && "type" in about ? about : undefined;
}

/** Read the nearest object from a row up that is not attached to another. */
export async function readHost(
    call: MethodCall,
    type: ObjectType,
    row: SelectRecord<Table>,
): Promise<ObjectReference> {
    // stop at an object that is no attachment, such as the page of a comment
    const { id } = Table.record(type.table, row);
    const parent = readAbout(type, row);
    if (parent === undefined || (type.parent !== undefined && !type.isAttachment)) {
        return type.reference(call.scope, schema.string().parse(id));
    }

    // go on from the object it is attached to, or stop once that left
    const host = ObjectReference.parse(Object.assign({ scope: call.scope }, parent));
    const outer = call.requireType(host);
    const found = await call.read(outer.table).findFirst({ where: { id: host.id } });

    return found === undefined ? host : await readHost(call, outer, found);
}

/** Read a principal's title, refusing one whose row has yet to arrive. */
export async function readTitle(call: MethodCall, subject: Subject): Promise<string> {
    const title = await findTitle(call, subject);
    if (title === undefined) {
        throw ObjectError.of(
            "REPLICA_UNAVAILABLE",
            `principal '${subject.id}' is unavailable: its row has not replicated yet`,
        );
    }

    return title;
}

/** Read a principal's title from its row, or name one without a row, absent before it arrives. */
async function findTitle(call: MethodCall, subject: Subject): Promise<string | undefined> {
    // name a caller without identity
    if (principal.anonymous.is(subject)) {
        return SOURCE_LOCALIZATION.render(t.context("label")`anonymous`);
    }
    // name every caller of a kind as anyone
    else if (Subject.isWildcard(subject)) {
        return SOURCE_LOCALIZATION.render(t.context("label")`anyone`);
    }
    // name a contact by its address
    else if (principal.contact.is(subject)) {
        return Contact.read(subject.id).address;
    }

    // read its row
    const reference = Subject.object(subject);
    const type = call.requireType(reference);
    const row = await call.read(type.table).findFirst({ where: { id: reference.id } });

    return row === undefined
        ? undefined
        : ObjectAppearance.title(type, type.table[TABLE].encode(row), SOURCE_LOCALIZATION);
}
