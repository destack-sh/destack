/** The names of the browser's caches that the objects of an origin use. */
export const CACHE_NAMES = {
    /** The start of the name of a cache with files, before the time it was created. */
    file: "destack.file",
    /** The cache of the descriptions of stores and types. */
    description: "destack.description",
    /** The cache of the declarations of builds. */
    declaration: "destack:declarations",
} as const;
