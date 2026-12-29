import type { JsonCondition } from "@destack/db";
import type { Localization } from "@destack/locale";
import { type JsonObject, JsonValue, present, schema } from "@destack/schema";
import { ObjectReference, ObjectTypeReference, Subject } from "@destack/sync";
import { Flag } from "../flag/flag.ts";
import type { ObjectType } from "../object/object.ts";
import { Property, property } from "../property/property.ts";
import type { RelationGraph } from "../query/query.ts";
import type { ReadMoment } from "../replica/replica.ts";
import { customizable } from "../trait/customizable.ts";
import { ObjectAppearance } from "./appearance.ts";
import { ValueType } from "./value.ts";

/** The address of an account alone, such as `@ada`, with its handle. */
const HANDLE = /^@([^/]+)$/u;

/** Where the objects that rows refer to are read. */
export interface FormatSource {
    /** The relations between the served types. */
    readonly relations: RelationGraph;
    /** The language titles render in. */
    readonly localization: Localization;
    /** The time zone days start in. */
    readonly timeZone: string;
    /** List a type's objects that meet a condition. */
    readonly list: (type: ObjectType, where: JsonCondition) => Promise<readonly JsonObject[]>;
    /** Read the address of a person, an account or a space, such as `@ada`, absent for others. */
    readonly address: (subject: Subject) => Promise<string | undefined>;
}

/** Writes objects in the words people use, as flags take them: titles, handles and Markdown. */
export class ObjectFormat {
    /** Where the referenced objects are read. */
    readonly source: FormatSource;

    /** Write objects from a source. */
    constructor(source: FormatSource) {
        this.source = source;
    }

    /** The served types whose objects can be listed. */
    get #listed(): readonly ObjectType[] {
        return this.source.relations.objects.filter(({ methods }) =>
            Object.values(methods).some(({ kind }) => kind === "list"),
        );
    }

    /** List the rich text fields people see on a type. */
    static texts(type: ObjectType): string[] {
        return Object.entries(type.fields).flatMap(([name, field]) =>
            field.textSchema === undefined || field.isHidden ? [] : [name],
        );
    }

    /** Write what identifies a row: the identifier people use and its title. */
    heading(type: ObjectType, row: JsonObject): JsonObject {
        const title = ObjectAppearance.titled(type, row, this.source.localization);

        return {
            id: ObjectAppearance.word(type, row),
            ...(title === undefined ? {} : { title }),
        };
    }

    /** Write rows with their titles and the named fields given a value, now or at a moment. */
    async format(
        type: ObjectType,
        rows: readonly JsonObject[],
        names: readonly string[] = type.properties,
        at?: ReadMoment,
    ): Promise<JsonObject[]> {
        // read what people attached and added to the rows
        const [attached, added] = await Promise.all([
            this.attached(type, rows, at),
            this.#added(type, rows),
        ]);
        const written = (word: WordOf) =>
            rows.map((row) => this.#row(type, row, names, attached, added, word));

        // collect every subject the rows refer to, then write them by their words
        const subjects = new Map<string, Subject>();
        written((subject) => {
            subjects.set(Subject.key(subject), subject);

            return { title: subject.id, mention: subject.id };
        });
        const words = await this.#words([...subjects.values()]);

        return written(
            (subject) => words.get(subject.id) ?? { title: subject.id, mention: subject.id },
        );
    }

    /** Write one row, each value by its type. */
    #row(
        type: ObjectType,
        row: JsonObject,
        names: readonly string[],
        attached: readonly Attached[],
        added: Readonly<Record<string, Added>>,
        word: WordOf,
    ): JsonObject {
        // write the named fields, and the properties people added by their names
        const { relations } = this.source;
        const heading = type.presentation.title;
        const fields = names
            .filter((name) => name !== heading && name !== "id")
            .flatMap((name) =>
                this.#entry(name, relations.valueType(type, name), type.value(row, name), word),
            );
        const properties = Object.entries(added).flatMap(([path, { name, valueType }]) =>
            this.#entry(name, valueType, type.value(row, path), word),
        );

        // write the objects each labeled attachment points to under their plural
        const lists = attached.flatMap(({ name, byParent }) => {
            const subjects = byParent.get(schema.string().parse(row["id"])) ?? [];

            return subjects.length === 0
                ? []
                : [[name, subjects.map((subject) => word(subject).title)] as const];
        });

        return {
            ...this.heading(type, row),
            ...Object.fromEntries(fields),
            ...(properties.length === 0 ? {} : { properties: Object.fromEntries(properties) }),
            ...Object.fromEntries(lists),
        };
    }

    /** Write a value under its name, none for an absent or empty one. */
    #entry(
        name: string,
        type: ValueType,
        value: JsonValue | undefined,
        word: WordOf,
    ): (readonly [string, JsonValue])[] {
        // leave out an absent value
        if (value === undefined || value === null) {
            return [];
        }

        // write it, leaving out an empty text, list or structure
        const written = this.#value(name, type, value, word);
        const isEmpty =
            written === "" ||
            (typeof written === "object" && written !== null && Object.keys(written).length === 0);

        return isEmpty ? [] : [[name, written]];
    }

    /** Write a value by its type: a structure by member, others as a flag writes them. */
    #value(name: string, type: ValueType, value: JsonValue, word: WordOf): JsonValue {
        // write a structure's kind and members
        if ((type.kind === "struct" || type.kind === "variant") && JsonValue.isObject(value)) {
            const { kind, members } = ValueType.structure(type, value);
            const entries = members.flatMap(({ input, value: member }) =>
                this.#entry(input.name, input.type, member, word),
            );
            const tag =
                type.kind === "variant" && kind !== undefined ? [[type.tag, kind.value]] : [];

            return JsonValue.of(Object.fromEntries([...tag, ...entries]));
        }
        // write a person, an object, a rich text, a time and a duration as the flag does
        else if (
            type.kind === "person" ||
            type.kind === "object" ||
            type.kind === "time" ||
            type.kind === "duration" ||
            (type.kind === "text" && type.form === "spans")
        ) {
            const flag = new Flag({
                name,
                path: [name],
                type,
                label: undefined,
                isNullable: true,
                isRequired: false,
            });

            return flag.format(value, {
                me: undefined,
                timeZone: this.source.timeZone,
                word: (subject, taken) =>
                    taken === "mention" ? word(subject).mention : word(subject).title,
            });
        }

        // write a numbered choice by its title, as its number says nothing
        else if (type.kind === "choice" && typeof value === "number") {
            const title = type.choices.find((choice) => choice.value === value)?.title;

            return title === undefined ? value : this.source.localization.render(title);
        }

        return value;
    }

    /** Read the words of each subject: its address, else its number or title. */
    async #words(subjects: readonly Subject[]): Promise<ReadonlyMap<string, Word>> {
        // address people, accounts and spaces
        const { localization, list, address } = this.source;
        const addressed = await Promise.all(
            subjects.map(async (subject) => {
                const found = await address(subject);
                const mention = HANDLE.exec(found ?? "")?.[1] ?? subject.id;

                return {
                    subject,
                    word: found === undefined ? undefined : { title: found, mention },
                };
            }),
        );

        // read the others by type, those whose type lists its objects
        const others = addressed.filter(({ word }) => word === undefined);
        const groups = Map.groupBy(others, ({ subject }) => ObjectTypeReference.key(subject));
        const read = await Promise.all(
            [...groups.values()].map(async (group) => {
                const type = this.#listed.find((each) =>
                    group.some(({ subject }) => each.is(subject)),
                );
                const rows =
                    type === undefined
                        ? []
                        : await list(type, { id: { in: group.map(({ subject }) => subject.id) } });

                // write each by its number, else by its title
                return rows.map((row) => {
                    // read its title and what mentions it
                    const { id } = schema.looseObject({ id: schema.string() }).parse(row);
                    const known = present(type, "the type of a read object");
                    const mention = ObjectAppearance.identifier(known, row);
                    const title =
                        typeof row["number"] === "number"
                            ? mention
                            : (ObjectAppearance.titled(known, row, localization) ?? mention);

                    return [id, { title, mention }] as const;
                });
            }),
        );
        const byId = new Map(read.flat());

        return new Map(
            addressed.flatMap(({ subject, word = byId.get(subject.id) }) =>
                word === undefined ? [] : [[subject.id, word]],
            ),
        );
    }

    /** Read what the labeled attachments of rows point to, such as tasks' tags. */
    async attached(
        type: ObjectType,
        rows: readonly JsonObject[],
        at?: ReadMoment,
    ): Promise<Attached[]> {
        // leave them out of a past moment, which a revert does not bring back
        if (at !== undefined) {
            return [];
        }

        // read the attachments of the listed types
        const ids = rows.map((row) => schema.string().parse(row["id"]));
        const read = type.attachedReferences.filter(({ attachment }) =>
            this.#listed.some((each) => each.same(attachment.object)),
        );

        return await Promise.all(
            read.map(async ({ attachment, field, target }) => {
                const found = await this.source.list(attachment.object, {
                    parent: { id: { in: ids } },
                });
                const byParent = Map.groupBy(
                    found,
                    (row) => ObjectReference.parse(row["parent"]).id,
                );

                return {
                    attachment: attachment.object.plural,
                    name: target.plural,
                    byParent: new Map(
                        [...byParent].map(([id, each]) => [
                            id,
                            each.map((row) => Subject.parse(attachment.object.value(row, field))),
                        ]),
                    ),
                };
            }),
        );
    }

    /** Read the properties people added to a type, by path, where a row has a value. */
    async #added(
        type: ObjectType,
        rows: readonly JsonObject[],
    ): Promise<Readonly<Record<string, Added>>> {
        // skip the read for a type or rows without them
        const hasValues =
            type.has(customizable) &&
            rows.some((row) => Object.keys(row["properties"] ?? {}).length > 0);
        if (!hasValues) {
            return {};
        }

        // read them, each by the name people gave it
        const { localization, list } = this.source;
        const found = await list(property, { of: type.typeReference });
        const fields = Property.read(found);

        return Object.fromEntries(
            Object.entries(fields).map(([path, { label, valueType }]) => [
                path,
                { name: label === undefined ? path : localization.render(label), valueType },
            ]),
        );
    }
}

/** What one labeled attachment points to. */
export interface Attached {
    /** The plural of the attached type, such as `taggings`, which its label is read by. */
    readonly attachment: string;
    /** The plural of the type pointed to, such as `tags`. */
    readonly name: string;
    /** The objects pointed to, by the identifier of the row they are attached to. */
    readonly byParent: ReadonlyMap<string, readonly Subject[]>;
}

/** A property people added to a type. */
interface Added {
    /** The name people gave it. */
    readonly name: string;
    /** What its values are. */
    readonly valueType: ValueType;
}

/** How an object reads where another refers to it. */
interface Word {
    /** Its number, title or address, else its identifier. */
    readonly title: string;
    /** What finds it after an at sign in Markdown: a handle, its number or its identifier. */
    readonly mention: string;
}

/** Read the words of an object. */
type WordOf = (subject: Subject) => Word;
