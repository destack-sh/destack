import { none, principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { nth, present, type JsonObject } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import type { ActionContext } from "../declare/index.ts";
import { field } from "../field/index.ts";
import { ObjectTypePool } from "../index.ts";
import { space } from "../test/space.ts";
import { ObjectDescription } from "./description.ts";
import { defineObject } from "./index.ts";
import { Preset } from "./preset.ts";

/** A person at noon. */
const PERSON: ActionContext = {
    subject: principal.user.reference(
        Scope.universe.id,
        "user-019f7480-0000-7000-8000-000000000002",
    ),
    scope: "device-1",
    installation: undefined,
    moment: { now: 1_767_268_800_000, timeZone: "UTC" },
};

/** A card whose frames take a size by name. */
const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: {
            title: field.string().labeled(t`title`),
            form: field.variant({
                frame: {
                    title: t`Frame`,
                    members: {
                        width: field.number().labeled(t`width`),
                        height: field.number().labeled(t`height`),
                    },
                },
                note: { title: t`Note`, members: { width: field.number().labeled(t`width`) } },
            }),
        },
        presets: {
            size: {
                label: t`size`,
                icon: "frame",
                choices: {
                    phone: {
                        title: t`Phone`,
                        values: { form: { kind: "frame", width: 390, height: 844 } },
                    },
                    square: {
                        title: t`Square`,
                        values: { form: { kind: "frame", width: 1080, height: 1080 } },
                    },
                },
            },
        },
        access: { permissions: { write: none(), create: none() } },
    },
    (method) => ({ edit: method.update() }),
);

/** A frame of a size. */
function frame(width: number, height: number): JsonObject {
    return { id: "card-1", title: "Plan", form: { kind: "frame", width, height } };
}

test("set only the fields of the picked choice", () => {
    // bind the action's template to a choice
    const setter = card.setter("size");
    const call = present(setter.call, "the call of the size's action");
    const bound = call.template.bind({
        values: { size: "phone" },
        rows: new Map(),
        context: PERSON,
    });

    expect({ name: setter.name, icon: setter.icon, method: call.method, bound }).toEqual({
        name: "card.setSize",
        icon: "frame",
        method: "edit",
        bound: { form: { kind: "frame", width: 390, height: 844 } },
    });
});

test("read the choice an object's values match", () => {
    expect([
        card.value(frame(390, 844), "size"),
        card.value(frame(844, 390), "size"),
        card.value({ id: "card-2", form: { kind: "note", width: 390 } }, "size"),
    ]).toEqual(["phone", undefined, undefined]);
});

test("offer one action on frames alone", () => {
    // list the actions setting the size of a frame, and of a note
    const note = { id: "card-2", title: "Idea", form: { kind: "note", width: 200 } };
    const settable = [frame(1, 1), note].map((row) => card.isSettable("size", [row]));

    expect({
        settable,
        setters: card.setters().map(({ name }) => name),
    }).toEqual({
        settable: [true, false],
        setters: ["card.setTitle", "card.setSize"],
    });
});

test("roundtrip presets", () => {
    const declared = nth(ObjectTypePool.of([space]).declare([ObjectDescription.of(card)]), 0);

    expect(declared.presets.get("size")?.definition).toEqual(card.presets.get("size")?.definition);
});

test("refuse choices of different fields or kinds", () => {
    // give one choice another kind than the other
    const choices = {
        phone: { title: t`Phone`, values: { form: { kind: "frame", width: 390 } } },
        note: { title: t`Note`, values: { form: { kind: "note", width: 200 } } },
    };

    expect(() => new Preset("size", { label: t`size`, choices })).toThrow(
        new TypeError("preset 'size' is invalid: every choice must set the same fields and kinds"),
    );
});
