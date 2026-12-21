import { present } from "@destack/schema";
import { permission, subjectSet, union, type AccessExpression } from "@destack/access";

import type { Attachment } from "../object/object.ts";
import type { TraitBehavior } from "./trait.ts";
import { installedPackage, STANDARD_VERBS } from "@destack/access";

/** The standard verbs, which an attachment never derives. */
const STANDARD: ReadonlySet<string> = new Set(STANDARD_VERBS);

/** Objects taking attachments of other types. */
export const attachments: TraitBehavior<readonly Attachment[]> = {
    key: "attachments",
    storages: ["durable"],
    options: (definition) =>
        definition.attachments === undefined || definition.attachments.length === 0
            ? undefined
            : definition.attachments,
    columns: () => ({}),
    constraints: () => [],
    // ask what each attachment's parts need of the host's package
    capabilities: (options) =>
        options
            .flatMap((attachment) => [attachment, ...attachment.with])
            .flatMap((attachment) => attachment.object.capabilities()),
    table: (options, object) => {
        // select durable attachments nested under this type
        const hosted = { parentPackageId: object.packageId, parentType: object.name };
        const durable = options.filter(
            (attachment) =>
                attachment.object.storage === "durable" && attachment.object.isAttachment,
        );

        // delete attachments with their host
        return {
            dependents: durable.map((attachment) => {
                // delete or restrict attachments with their host, which has no trash for them
                const deletion = present(
                    attachment.object.parent,
                    "an attachment's nesting",
                ).delete;
                if (deletion === "trash") {
                    throw new TypeError(`attachments of ${object.name} cannot move to the trash`);
                }

                return {
                    from: () => attachment.object.table,
                    key: "parentId",
                    where: hosted,
                    onDelete: deletion,
                };
            }),
        };
    },
    policy: (options, object, permissions) => {
        // derive each nested attachment's add permission
        const nested = options.filter((attachment) => attachment.object.isAttachment);
        const attaching: Record<string, AccessExpression> = {};
        for (const attachment of nested) {
            const add = present(attachment.object.parent, "an attachment's nesting").add;
            const plural = attachment.object.plural;
            // refuse a permission the host lacks
            if (!permissions.includes(attachment.by)) {
                throw new TypeError(
                    `object ${object.name} attaches '${plural}' by permission '${attachment.by}', which it does not declare`,
                );
            }
            // require the host's add permission to be the attaching one
            else if (permissions.includes(add)) {
                if (attachment.by !== add) {
                    throw new TypeError(
                        `object ${object.name} declares permission '${add}', so it must attach '${plural}' by '${add}'`,
                    );
                }
            }
            // refuse deriving a standard verb
            else if (STANDARD.has(add)) {
                throw new TypeError(
                    `object ${object.name} must declare permission '${add}' to take '${plural}'`,
                );
            }
            // refuse a second attachment deriving the same permission
            else if (Object.hasOwn(attaching, add)) {
                throw new TypeError(
                    `object ${object.name} already derives permission '${add}', which attaching '${plural}' also derives`,
                );
            }
            // derive the add permission: the attaching one, or the attachment package's installations
            else {
                const { packageId } = attachment.object.policy.definition;
                attaching[add] = union(
                    permission(attachment.by),
                    subjectSet(installedPackage, packageId, "installation", "row"),
                );
            }
        }

        // join each attachment type's open parent relation, granting the package sets it derives
        const isGranting = Object.values(attaching).length > 0;

        return {
            permissions: attaching,
            sets: isGranting ? [installedPackage] : [],
            contributes: nested.map((attachment) => ({
                policy: attachment.object.policy,
                relation: "parent",
            })),
        };
    },
    methods: () => ({}),
};
