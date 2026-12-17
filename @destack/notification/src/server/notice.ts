import { principal } from "@destack/access";
import { user } from "@destack/account/object";
import { type Row, Table, TABLE } from "@destack/db";
import { argument, type Localization, SOURCE_LOCALIZATION, t } from "@destack/locale";
import {
    Chunk,
    type MethodCallOf,
    ObjectAppearance,
    ObjectError,
    type ObjectType,
    type ResultOf,
    revision,
    textChunk,
} from "@destack/object";
import { Mention } from "@destack/object/markdown";
import { STARTING_RETRY_MILLISECONDS } from "@destack/object/server";
import { type JsonObject, present, schema } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import { notice, type Position } from "../object/notice.ts";
import { subscription } from "../object/subscription.ts";
import type { NotificationServer } from "./server.ts";

/** The longest passage a notice shows: at most 840 bytes of a 2048-byte payload. */
const PASSAGE_LENGTH = 280;

/** The title of an untitled nested object, such as "Comment on Launch plan". */
const HOSTED_TITLE = t`${argument("type")} on ${argument("host")}`;

/** Implement notices. */
export function implementNotice(server: NotificationServer): typeof notice {
    return notice.implement({
        methods: {
            notify: (call) => notify(call, server),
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
                // notify of each revision
                reads: [{ table: revision.table, fields: ["endedAt", "fields"] }],
                by: ["revisionId"],
                for: { table: revision.table, column: "id" },
                reconcile: async (reconciliation) => {
                    // skip a missing revision
                    const key = schema.identifier("revision").safeParse(reconciliation.key);
                    const view = reconciliation.database.snapshot();
                    const session = key.success
                        ? await view.read(revision.table).findFirst({ where: { id: key.data } })
                        : undefined;
                    if (!key.success || session === undefined) {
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
                        after = result.after;
                    } while (after !== undefined);
                },
            },
        ],
    });
}

/** Notify each rule of a revision from a position on. */
async function notify(
    call: MethodCallOf<typeof notice, "notify">,
    server: NotificationServer,
): Promise<ResultOf<typeof notice, "notify">> {
    // read the revision, none once purged
    const session = await call.read(revision.table).findFirst({
        where: { id: call.input.revisionId },
    });
    if (session === undefined) {
        return {};
    }

    // read its type
    const source = { ...session.parent, scope: call.scope };
    const type = call.objects.find((object) => object.policy.is(source));

    // ask a caller to wait for a starting store
    if (type === undefined) {
        throw ObjectError.of(
            "SERVER_UNAVAILABLE",
            `server '${source.packageId}' is unavailable: the store does not serve its ${source.type} yet`,
            { retryAfter: STARTING_RETRY_MILLISECONDS },
        );
    }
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

    // read the rules, the revision and its notices
    const { after } = call.input;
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

    // read the host of an untitled nested object
    const record = type.table[TABLE].encode(row);
    const isUntitled =
        type.parent !== undefined &&
        ObjectAppearance.titled(type, record, SOURCE_LOCALIZATION) === undefined;
    const host = isUntitled ? await readHost(call, type, row) : undefined;

    // render the title and the lines
    const title = (locale: Localization) => {
        const own = ObjectAppearance.title(type, record, locale);

        return host === undefined
            ? own
            : locale.render(HOSTED_TITLE, {
                  type: own,
                  host: ObjectAppearance.title(host.type, host.record, locale),
              });
    };
    const lines = type.lines(session);

    // render the start of the text
    const field = session.texts[0];
    const chunks =
        field === undefined
            ? []
            : await call.read(textChunk).findMany({ where: { parent: session.parent, field } });
    const spans = field === undefined ? [] : (Chunk.text(type, chunks)[field] ?? []);
    const labels = await Promise.all(
        spans.map(async (span) => {
            // write text as is
            const subject = "node" in span ? Mention.of(span.node) : undefined;
            if ("text" in span) {
                return span.text;
            }
            // write a mention of a person as their profile's title
            else if (subject !== undefined && principal.user.is(subject)) {
                const profile = present(
                    await call.read(user).findFirst({ where: { id: user.identifier(subject.id) } }),
                    `the profile of '${subject.id}'`,
                );

                return `@${ObjectAppearance.title(user, profile, SOURCE_LOCALIZATION)}`;
            }
            // write anything else as its identifier
            else {
                return subject === undefined ? "" : `@${subject.id}`;
            }
        }),
    );
    const passage = labels.join("").slice(0, PASSAGE_LENGTH);

    // subscribe the author
    const author = Subject.object(session.caller);
    if (after === undefined) {
        const reason = session.kind === "create" ? "author" : "participating";
        await call.mutate(call.caller, [
            subscription.call("findOrCreate", {
                ...subscription.in(call.scope),
                parent: session.parent,
                owner: author,
                reason,
            }),
        ]);
    }

    // notify each rule from the position on
    for (const rule of rules.slice(start)) {
        // withdraw notices of a rule that no longer holds
        const notified = current.filter((each) => rule.is(each));
        const { audience } = rule.description.on;
        if (!rule.holds(session, fields)) {
            for (const each of notified) {
                told.delete(Subject.key(each.recipient));
            }
            if (notified.length > 0) {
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
        const readable = await Promise.all(
            others.map((entry) => call.permits(entry.owner, type.permission("read"), source)),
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
        const body = (locale: Localization) =>
            text === "" ? lines.map((line) => locale.render(line.message)).join(", ") : text;
        const groups = Map.groupBy(recipients, (entry) => `${entry.reason}:${entry.thread}`);
        for (const entries of groups.values()) {
            const { reason, thread } = present(entries[0], "a group's first person");
            const input = {
                parent: source,
                recipients: entries.map((entry) => entry.owner),
                reason,
                change,
                revisionId: session.id,
                thread,
                body,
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
                const held = call.objects.find((object) => object.policy.is(holder));

                return (
                    held !== undefined &&
                    (await call.permits(author, held.permission("read"), holder))
                );
            }),
        );

        // subscribe the named people and withdraw stale notices
        const kept = new Set(recipients.map((entry) => Subject.key(entry.owner)));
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
                    }),
                ),
            ...(rule.isNamed
                ? recipients.map(({ owner, reason }) =>
                      subscription.call("findOrCreate", {
                          ...subscription.in(call.scope),
                          parent: session.parent,
                          owner: Subject.object(owner),
                          reason,
                      }),
                  )
                : []),
            ...(position === undefined && batch.after === undefined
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

/** Read the type and record of a nested object's host. */
async function readHost(
    call: MethodCallOf<typeof notice, "notify">,
    type: ObjectType,
    row: Row,
): Promise<{ readonly type: ObjectType; readonly record: JsonObject }> {
    // read the parent reference from the row's record
    const { parent: reference } = Table.record(type.table, row);
    const parent = ObjectReference.parse(Object.assign({ scope: call.scope }, reference));

    // read the host's type, then its row
    const host = present(
        call.objects.find((object) => object.policy.is(parent)),
        `the type of host '${parent.type}'`,
    );
    const hosted = present(
        await call.read(host.table).findFirst({ where: { id: parent.id } }),
        `the host '${parent.id}'`,
    );

    return { type: host, record: host.table[TABLE].encode(hosted) };
}
