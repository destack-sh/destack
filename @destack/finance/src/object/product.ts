import { resource, through, union } from "@destack/access";
import { account, space } from "@destack/account/object";
import { type SelectRecord } from "@destack/db";
import { argument, plural, SOURCE_LOCALIZATION, t } from "@destack/locale";
import { archivable, defineObject, field } from "@destack/object";

/** A good or service a seller offers. */
export const product = defineObject(
    {
        name: "product",
        plural: "products",
        title: t`${plural(argument("count"), { one: "Product", other: "Products" })}`,
        scope: space,
        owner: "account",
        fields: {
            /** The account the row belongs to. */
            account: field.reference(account).relate("account"),
            /** The name buyers see, rendered with the declaring package's catalogs. */
            name: field.message(),
            /** What buyers get, rendered with the declaring package's catalogs. */
            description: field.message(),
            /** Whether accounts without a subscription get its grants, valid without prices. */
            isDefault: field.boolean().default(false),
            /** A default product's usage per member a month, in credit minor units. */
            includedUsage: field.integer().optional(),
            /** Whether usage past the included usage blocks, or bills up to the spending limit. */
            overage: field.enum(["capped", "billed"]).default("billed"),
            /** The payment provider's identifier of the product, mirrored at its first sale. */
            providerId: field.string().optional(),
        },
        constraints: {
            default: { kind: "index", on: ["account"], unique: true, where: { isDefault: true } },
            includedUsage: { kind: "check", condition: { includedUsage: { gte: 0 } } },
        },
        access: {
            permissions: {
                read: union(
                    through("account", "read"),
                    resource({ "archived-at": { isNull: true } }),
                ),
                sell: through("account", "manage"),
                provide: through("account", "sell"),
            },
        },
        traits: [archivable({ by: "sell" })],
    },
    (method) => ({
        create: method.create({
            permission: "sell",
            fields: ["account", "name", "description", "isDefault", "includedUsage", "overage"],
        }),
        /** Record the provider's identifier of the product. */
        record: method.update({
            permission: "provide",
            visibility: "package",
            fields: ["providerId"],
        }),
        update: method.update({
            permission: "sell",
            fields: ["name", "description", "isDefault", "includedUsage", "overage"],
        }),
    }),
);
/** A persisted product. */
export type Product = SelectRecord<typeof product.table>;

/** Products as providers without translations show them. */
export const Product = {
    /** Render a product's name and description in the source language. */
    render(row: Pick<Product, "name" | "description">): { name: string; description: string } {
        return {
            name: SOURCE_LOCALIZATION.render(row.name),
            description: SOURCE_LOCALIZATION.render(row.description),
        };
    },
};
