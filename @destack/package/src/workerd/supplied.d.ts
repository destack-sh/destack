/** The manifest of the distribution a Worker's deploy ships, supplied to its bundle. */
declare module "destack:distribution" {
    /** The manifest, parsed by its reader. */
    const manifest: unknown;
    export default manifest;
}

/** The exports of a Worker's releases its deploy compiled in, supplied to its bundle. */
declare module "destack:imports" {
    /** The loader of each export, by specifier. */
    const imports: Readonly<Record<string, () => Promise<unknown>>>;
    export default imports;
}
