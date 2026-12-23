import { intersection, principal, through } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { Now } from "@destack/db";
import { present, schema, Timing, TimeZone } from "@destack/schema";
import { ObjectReference, ObjectTypeReference } from "@destack/sync";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { presentable } from "../trait/index.ts";
import { TEMPLATE, TEMPLATE_TITLE_LENGTH } from "../trait/templated.ts";

/** A saved object people create copies of, such as a bug report with its checklist. */
export const template = defineObject(
    {
        name: TEMPLATE,
        plural: "templates",
        title: t`${plural(argument("count"), { one: "template", other: "templates" })}`,
        scope: [principal.space],
        fields: {
            /** What people pick the template by. */
            title: field
                .string(schema.string().min(1).max(TEMPLATE_TITLE_LENGTH))
                .labeled(t.context("label")`title`),
            /** The type of the objects it creates. */
            of: field.type().immutable().hidden(),
            /** The object each use copies, which belongs to the template. */
            root: field.reference().immutable().hidden(),
            /** The fields each use computes, as an input with variables. */
            values: field.json(schema.record(schema.string(), schema.json())),
            /** Whether creations of its type copy it unless they pick another. */
            isDefault: field.boolean().default(false).hidden(),
            /** When the template creates objects by itself, never when absent. */
            timing: field
                .json(Timing)
                .optional()
                .labeled(t.context("label")`schedule`, "repeat"),
            /** When the template next creates an object. */
            nextAt: field
                .time()
                .optional()
                .labeled(t.context("label")`next`, "calendar-clock"),
        },
        constraints: {
            default: {
                kind: "index",
                on: ["scope", "of"],
                unique: true,
                where: { isDefault: true },
            },
        },
        access: {
            permissions: {
                read: through("root", "read"),
                write: intersection(through("scope", "write"), through("root", "read")),
            },
        },
        traits: [presentable({ icon: true })],
    },
    (method) => ({
        create: method.create({
            visibility: "installation",
            fields: ["title", "root", "values"],
        }),
        update: method.update({ fields: ["title", "values"] }),
        delete: method.delete(),
        setDefault: method
            .mutation({
                title: t.context("action")`Use as default`,
                icon: "star",
                permission: "write",
                isPredicted: false,
            })
            .handle(async (call) => {
                // clear the default of its type, then make the template its default
                const current = await call.read(template.table).findFirst({
                    where: { scope: call.scope, of: call.target.of, isDefault: true },
                });
                if (current !== undefined && current.id !== call.target.id) {
                    await call.at(current).update({ isDefault: false });
                }

                return await call.update({ isDefault: true });
            }),
        repeat: method
            .mutation({
                title: t.context("action")`Repeat`,
                icon: "repeat",
                permission: "write",
                isPredicted: false,
                input: { timing: field.json(Timing).optional() },
            })
            .handle(async (call) => {
                // check the timing, then take its next occurrence, stopping without one
                const timing = call.input.timing ?? null;
                if (timing !== null) {
                    Timing.require(timing);
                }
                const nextAt =
                    timing === null ? null : (Timing.following(timing, call.now) ?? null);

                return await call.update({ timing, nextAt });
            }),
        use: method
            .mutation({
                title: t.context("action")`Use`,
                permission: "write",
                visibility: "package",
                isPredicted: false,
            })
            .handle(async (call) => {
                // read the template's type and root
                const { id, scope, of, root, values, timing } = call.target;
                const type = present(
                    call.type(ObjectTypeReference.parse(of)),
                    `the type of template '${id}'`,
                );
                const copied = present(
                    await call.read(type).findFirst({
                        where: { id: ObjectReference.parse(root).id },
                        ...type.lifecycle.everyPhase,
                    }),
                    `the root of template '${id}'`,
                );

                // create from it, giving the root's created values the template leaves alone
                const given = Object.fromEntries(
                    type.created.flatMap((name) =>
                        name === "id" || Object.hasOwn(values, name) ? [] : [[name, copied[name]]],
                    ),
                );

                // start a timed object at this occurrence, as long as its root
                const timeZone =
                    timing !== null && "timezone" in timing ? timing.timezone : TimeZone.utc;
                const moment = { now: call.now, timeZone };
                const placed = type.timed?.move(copied, call.now, moment) ?? {};
                await call.mutate(call.self, [
                    type.call("create", {
                        ...given,
                        ...placed,
                        ...type.in(scope),
                        template: template.reference(scope, id),
                    }),
                ]);

                // move on to the following occurrence, none once it ends
                const nextAt =
                    timing === null ? null : (Timing.following(timing, call.now) ?? null);

                return await call.update({ nextAt });
            }),
        clearDefault: method
            .mutation({
                title: t.context("action")`Stop using as default`,
                icon: "star-off",
                permission: "write",
                isPredicted: false,
            })
            .handle(async (call) => await call.update({ isDefault: false })),
    }),
).implement({
    // use each due template, as its timing gives
    controllers: [
        { name: "use", when: { nextAt: { lte: new Now() } }, by: ["scope"], call: "use" },
    ],
    methods: {
        create: async (context, next) => {
            // take the type from the root, which the template creates objects of
            const { packageId, type } = context.input.root;

            return await next(
                context.with({ input: { ...context.input, of: { packageId, type } } }),
            );
        },
    },
});
