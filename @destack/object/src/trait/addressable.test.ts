import { through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { expect, test } from "@destack/test";
import { addressable, defineObject, field } from "../index.ts";
import { ObjectTypeEntry } from "../replica/replica.ts";
import { space } from "../test/space.ts";

/** Declare a berth with an address and a constraint on some fields. */
function berth(
    key: string,
    on: readonly ("scope" | "kind" | "value" | "length")[],
    isUnique = true,
) {
    return defineObject(
        {
            name: "berth",
            plural: "berths",
            title: t`${plural(argument("count"), { one: "berth", other: "berths" })}`,
            scope: space,
            fields: {
                kind: field.enum(["email", "phone"]),
                value: field.string(),
                length: field.integer(),
            },
            constraints: {
                email: {
                    kind: "index",
                    on,
                    where: { kind: "email" },
                    ...(isUnique ? { unique: true } : {}),
                },
            },
            access: { permissions: { read: through("scope", "read") } },
            traits: [addressable({ key })],
        },
        (method) => ({ list: method.list() }),
    );
}

/** Read why a berth is refused, "valid" for one that is not. */
function refusalOf(...given: Parameters<typeof berth>): string {
    try {
        berth(...given).requireValid();

        return "valid";
    } catch (error) {
        return String(error);
    }
}

test("require a unique text as an address", () => {
    const wrong = "TypeError: object berth must have the scope and one text in address key 'email'";

    expect({
        text: refusalOf("email", ["scope", "value"]),
        missing: refusalOf("phone", ["scope", "value"]),
        repeated: refusalOf("email", ["scope", "value"], false),
        number: refusalOf("email", ["scope", "length"]),
        several: refusalOf("email", ["scope", "kind", "value"]),
        scopeless: refusalOf("email", ["value"]),
    }).toEqual({
        text: "valid",
        missing: "TypeError: object 'berth' has no unique key 'phone'",
        repeated: "TypeError: object 'berth' has no unique key 'email'",
        number: wrong,
        several: wrong,
        scopeless: wrong,
    });
});

test("read the address key of a type", () => {
    const berths = berth("email", ["scope", "value"]);

    expect([berths.addressKey, space.addressKey]).toEqual([
        { field: "value", where: { kind: "email" } },
        undefined,
    ]);
});

test("list a type with an address", () => {
    // read the entries of a store's catalog
    const berths = berth("email", ["scope", "value"]);
    const listed = [berths, space].map((type) => ObjectTypeEntry.of(type).isAddressable);

    expect(listed).toEqual([true, undefined]);
});
