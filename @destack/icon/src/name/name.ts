import { DeclarationName, PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { ICON_NAMES } from "../phosphor/names.ts";

/** The name of a Phosphor icon, such as `book-open`. */
export const PhosphorIconName = schema.enum(ICON_NAMES);
/** The name of a Phosphor icon. */
export type PhosphorIconName = schema.Infer<typeof PhosphorIconName>;

/** An icon a package declares, by its package and its name there. */
export const IconReference = schema.object({
    /** The declaring package. */
    package: PackageVersion,
    /** The name in its package, such as `priority-high`. */
    name: DeclarationName,
});
/** An icon a package declares, by its package and its name there. */
export type IconReference = schema.Infer<typeof IconReference>;

/** An icon: a Phosphor icon by its name, such as `book-open`, or a package's own. */
export const IconName = schema.union([PhosphorIconName, IconReference]);
/** An icon: a Phosphor icon by its name, or a package's own. */
export type IconName = schema.Infer<typeof IconName>;
