import { space } from "@destack/account/object";
import { principal, relation, union, through } from "@destack/access";
import {
    defineAction,
    defineObject,
    field,
    file,
    mergeable,
    selected,
    shareable,
    templated,
    tracked,
    trashable,
} from "@destack/object";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";

/** Cards their owner shares with viewers, who pin, copy, template, trash and merge them. */
export const card = defineObject(
    {
        name: "card",
        plural: "cards",
        title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
        scope: space,
        fields: {
            /** The principal who created the card. */
            owner: field.subject().caller(),
            /** The title. */
            title: field.string(schema.string().min(1)),
            /** The cover. */
            cover: field.file({ accept: ["image/*"] }).optional(),
        },
        access: {
            relations: { viewer: { subjects: [principal.user] } },
            permissions: {
                read: union(relation("owner"), relation("viewer")),
                write: union(relation("owner"), through("scope", "manage")),
                manage: union(relation("owner"), through("scope", "manage")),
            },
        },
        traits: [
            shareable({ by: "manage" }),
            tracked({ by: "read" }),
            templated({ by: "manage" }),
            trashable({ within: { days: 30 }, by: "manage" }),
            mergeable({ by: "manage" }),
        ],
        attachments: [file.attach({ by: "write" })],
    },
    (method) => ({
        create: method.create({ permission: "manage", fields: ["title", "cover"] }),
        update: method.update({ permission: "manage", fields: ["title", "cover"] }),
        pin: method.mutation({ title: t`Pin`, permission: "read", input: schema.object({}) }),
        copy: method.copy({ permission: "manage" }),
    }),
);

/** The cards, whose pins run in the board's sandbox. */
export const cards = card.implement({
    methods: {
        pin: async (call) => call.target,
    },
});

/** Retitle a card Ideas, for cards of another title. */
export const retitle = defineAction({
    name: "card.retitleIdeas",
    title: t`Retitle to Ideas`,
    icon: "pencil",
    input: { cards: selected(cards, { title: { ne: "Ideas" } }) },
    call: (variables) => variables.cards.prepare("update", { title: "Ideas" }),
});

/** Create a card titled Ideas. */
export const ideas = defineAction({
    name: "card.newIdeas",
    title: t`New Ideas Card`,
    icon: "lightbulb",
    call: () => cards.prepare("create", { title: "Ideas" }),
});
