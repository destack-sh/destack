/** An example or scenario a page shows, by its name and its kind. */
export interface IndexEntry {
    /** The name, as `<shown>.<member>`. */
    readonly name: string;
    /** Whether it is an example or a scenario. */
    readonly kind: "example" | "scenario";
}
