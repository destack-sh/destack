import type { IconDeclaration, IconDescription } from "../declare/index.ts";

/** Describe an icon by its package, name and drawing, so views draw it by reference. */
export function describeIcon(icon: IconDeclaration): IconDescription {
    return { package: icon.package, name: icon.name, drawing: icon.drawing };
}
