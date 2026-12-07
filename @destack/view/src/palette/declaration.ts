import type { ActionDescription } from "@destack/object";
import type { DeclarationReference } from "@destack/package/declare";

/** An action calling a method that a package declares, as its build describes it. */
export interface ActionDeclaration extends DeclarationReference {
    /** The action's description. */
    readonly description: ActionDescription;
}
