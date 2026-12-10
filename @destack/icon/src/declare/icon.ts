import { DeclarationName, defineKind, ModuleMetadata, PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { IconDrawing } from "../icon/icon.ts";
import type { IconReference } from "../name/name.ts";

/** An icon a package declares as manifests describe it: its package, name and drawing. */
export const IconDescription = schema.object({
    /** The declaring package. */
    package: PackageVersion,
    /** The name in its package, such as `priority-high`. */
    name: DeclarationName,
    /** The SVG body on the 24 grid. */
    drawing: IconDrawing,
});
/** An icon a package declares as manifests describe it. */
export type IconDescription = schema.Infer<typeof IconDescription>;

/** The icon declaration kind, which defineIcon defines. */
export const ICON_KIND = defineKind({ name: "icon", description: IconDescription });

/** An icon a package declares, shown by reference. */
export class IconDeclaration implements IconReference {
    /** The declaring package. */
    readonly package: PackageVersion;
    /** The name in its package, such as `priority-high`. */
    readonly name: IconReference["name"];
    /** The SVG body, behind a getter so the declaration reads as its reference. */
    readonly #drawing: IconDrawing;

    /** Declare an icon of a package. */
    constructor(owner: PackageVersion, name: IconReference["name"], drawing: IconDrawing) {
        this.package = owner;
        this.name = name;
        this.#drawing = drawing;
    }

    /** The SVG body on the 24 grid. */
    get drawing(): IconDrawing {
        return this.#drawing;
    }
}

/** Declare an icon: its name and its SVG body. */
export function defineIcon(
    definition: { readonly name: string; readonly drawing: IconDrawing },
    module?: ModuleMetadata,
): IconDeclaration {
    // stamp the declaring package on the validated name and drawing
    const owner = ModuleMetadata.require(module, "defineIcon").package;

    return new IconDeclaration(
        owner,
        DeclarationName.parse(definition.name),
        IconDrawing.parse(definition.drawing),
    );
}
