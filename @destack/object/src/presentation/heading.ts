import { Contact, principal } from "@destack/access";
import { Row, type SelectRecord, Table, TABLE } from "@destack/db";
import { type Localization, SOURCE_LOCALIZATION, t } from "@destack/locale";
import { type JsonObject, schema } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import { ObjectError } from "../error/error.ts";
import type { MethodCall } from "../method/call.ts";
import type { ObjectType } from "../object/object.ts";
import { ObjectAppearance } from "./appearance.ts";

/** An object as its space stores it. */
export interface StoredObject {
    /** The object's type in the space. */
    readonly type: ObjectType;
    /** Its row. */
    readonly row: SelectRecord<Table>;
    /** Its row in JSON. */
    readonly record: JsonObject;
    /** Its field values, each reference as one value. */
    readonly values: JsonObject;
}

/** How an object is titled for people, read in its space. */
export const ObjectHeading = {
    /** Read how an object is titled: by itself, else by its parent, as a comment is by its page. */
    async of(
        call: MethodCall,
        type: ObjectType,
        row: SelectRecord<Table>,
    ): Promise<{
        readonly host: StoredObject | undefined;
        readonly title: (locale: Localization) => string;
    }> {
        // read the host of an untitled object under a parent
        const record = type.table[TABLE].encode(row);
        const parent = readAbout(type, row);
        const isHosted =
            parent !== undefined &&
            ObjectAppearance.titled(type, record, SOURCE_LOCALIZATION) === undefined;
        const host = isHosted
            ? await ObjectHeading.read(
                  call,
                  ObjectReference.parse(Object.assign({ scope: call.scope }, parent)),
              )
            : undefined;

        // title one that has a title itself, else its parent
        const { type: titled, record: shown } = host ?? { type, record };

        return { host, title: (locale) => ObjectAppearance.title(titled, shown, locale) };
    },

    /** Read an object's type, its stored row and its field values in the space. */
    async read(call: MethodCall, reference: ObjectReference): Promise<StoredObject> {
        // read its type in the space, then its row
        const type = call.requireType(reference);
        const row = await call.read(type.table).findFirst({ where: { id: reference.id } });
        if (row === undefined) {
            throw ObjectError.of("OBJECT_NOT_FOUND", `${type.name} '${reference.id}' not found`);
        }

        return {
            type,
            row,
            record: type.table[TABLE].encode(row),
            values: Table.json(type.table, Row.parse(row)),
        };
    },

    /** Read the nearest object from a row up that is not attached to another. */
    async host(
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

        return found === undefined ? host : await ObjectHeading.host(call, outer, found);
    },

    /** Read a principal's title, refusing one whose row has yet to arrive. */
    async principal(call: MethodCall, subject: Subject): Promise<string> {
        const title = await ObjectHeading.findPrincipal(call, subject);
        if (title === undefined) {
            throw ObjectError.of(
                "REPLICA_UNAVAILABLE",
                `principal '${subject.id}' is unavailable: its row has not replicated yet`,
            );
        }

        return title;
    },

    /** Read a principal's title, absent before its row arrives. */
    async findPrincipal(call: MethodCall, subject: Subject): Promise<string | undefined> {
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
    },
};

/** Read the object a row is about: its parent, else the object its title refers to. */
function readAbout(type: ObjectType, row: SelectRecord<Table>): object | undefined {
    // take the parent of a nested type first
    const record = Table.record(type.table, row);
    const { title } = type.presentation;
    const parent = type.parent === undefined ? undefined : record["parent"];
    const about = parent ?? (title === undefined ? undefined : record[title]);

    return typeof about === "object" && about !== null && "type" in about ? about : undefined;
}
