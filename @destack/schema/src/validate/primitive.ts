import * as z from "zod";

// disable Zod's dynamic code generation so schemas share interpreted validators
z.config({ jitless: true });

/** Canonical immutable bare primitive schemas, reused when callers pass no options. */
const PRIMITIVES = {
    string: z.string(),
    number: z.number(),
    boolean: z.boolean(),
    bigint: z.bigint(),
    int: z.int(),
    never: z.never(),
    null: z.null(),
    unknown: z.unknown(),
    void: z.void(),
    date: z.date(),
    uuid: z.uuid(),
    uuidv4: z.uuidv4(),
    uuidv7: z.uuidv7(),
};

/** Cached nullable wrappers keyed by their immutable inner schema. */
const NULLABLE = new WeakMap<z.core.$ZodType, z.ZodNullable>();

/** Cached exact-optional wrappers keyed by their immutable inner schema. */
const EXACT_OPTIONAL = new WeakMap<z.core.$ZodType, z.ZodExactOptional>();

/** Cached array schemas keyed by their immutable element schema. */
const ARRAY = new WeakMap<z.core.$ZodType, z.ZodArray>();

/** The most cached single-value literal schemas, keeping module-level caches bounded. */
const LITERAL_CAPACITY = 512;

/** The most cached minimum bounds per canonical primitive schema. */
const BOUND_CAPACITY = 64;

/** Cached single-value literal schemas keyed by their primitive value. */
const LITERAL = new Map<string | number | boolean, z.ZodLiteral>();

/** Reuse cached nullable and exact-optional wrappers on a canonical immutable schema. */
function cacheWrappers<Inner extends z.ZodType>(target: Inner): Inner {
    // route method calls to the canonical WeakMap caches
    return Object.assign(target, {
        exactOptional: () => exactOptional(target),
        nullable: () => nullable(target),
    });
}

/** Reuse bare minimum-bound clones on a canonical immutable schema. */
function memoizeBound<Inner extends z.ZodType, Params>(
    raw: (value: number, parameters?: Params) => Inner,
): (value: number, parameters?: Params) => Inner {
    // cache clones without custom error parameters by their numeric bound
    const cachedByBound = new Map<number, Inner>();

    return (minimum: number, parameters?: Params) => {
        if (parameters !== undefined) {
            return raw(minimum, parameters);
        }
        let cached = cachedByBound.get(minimum);
        if (cached === undefined) {
            cached = cacheWrappers(raw(minimum));
            if (cachedByBound.size < BOUND_CAPACITY) {
                cachedByBound.set(minimum, cached);
            }
        }

        return cached;
    };
}

// reuse cached wrappers and bare minimum checks on canonical primitive singletons
for (const primitive of Object.values(PRIMITIVES)) {
    cacheWrappers(primitive);
}
PRIMITIVES.string.min = memoizeBound(PRIMITIVES.string.min.bind(PRIMITIVES.string));
PRIMITIVES.int.min = memoizeBound(PRIMITIVES.int.min.bind(PRIMITIVES.int));
PRIMITIVES.number.min = memoizeBound(PRIMITIVES.number.min.bind(PRIMITIVES.number));

/** Define a string schema, reusing the canonical singleton when no options are given. */
export function string(parameters?: Parameters<typeof z.string>[0]): z.ZodString {
    return parameters === undefined ? PRIMITIVES.string : z.string(parameters);
}

/** Define a number schema, reusing the canonical singleton when no options are given. */
export const number: typeof z.number = (parameters) =>
    parameters === undefined ? PRIMITIVES.number : z.number(parameters);

/** Define a boolean schema, reusing the canonical singleton when no options are given. */
export const boolean: typeof z.boolean = (parameters) =>
    parameters === undefined ? PRIMITIVES.boolean : z.boolean(parameters);

/** Define a bigint schema, reusing the canonical singleton when no options are given. */
export const bigint: typeof z.bigint = (parameters) =>
    parameters === undefined ? PRIMITIVES.bigint : z.bigint(parameters);

/** Define a safe integer schema, reusing the canonical singleton when no options are given. */
export const int: typeof z.int = (parameters) =>
    parameters === undefined ? PRIMITIVES.int : z.int(parameters);

/** Define a never schema, reusing the canonical singleton when no options are given. */
export const never: typeof z.never = (parameters) =>
    parameters === undefined ? PRIMITIVES.never : z.never(parameters);

/** Define a null schema, reusing the canonical singleton when no options are given. */
const nullSchema: typeof z.null = (parameters) =>
    parameters === undefined ? PRIMITIVES.null : z.null(parameters);

export { nullSchema as null };

/** Define an unknown schema, reusing the canonical singleton. */
export const unknown: typeof z.unknown = () => PRIMITIVES.unknown;

/** Define a void schema, reusing the canonical singleton when no options are given. */
const voidSchema: typeof z.void = (parameters) =>
    parameters === undefined ? PRIMITIVES.void : z.void(parameters);

export { voidSchema as void };

/** Define a Date schema, reusing the canonical singleton when no options are given. */
export const date: typeof z.date = (parameters) =>
    parameters === undefined ? PRIMITIVES.date : z.date(parameters);

/** Define a UUID schema, reusing the canonical singleton when no options are given. */
export const uuid: typeof z.uuid = (parameters) =>
    parameters === undefined ? PRIMITIVES.uuid : z.uuid(parameters);

/** Define a UUIDv4 schema, reusing the canonical singleton when no options are given. */
export const uuidv4: typeof z.uuidv4 = (parameters) =>
    parameters === undefined ? PRIMITIVES.uuidv4 : z.uuidv4(parameters);

/** Define a UUIDv7 schema, reusing the canonical singleton when no options are given. */
export const uuidv7: typeof z.uuidv7 = (parameters) =>
    parameters === undefined ? PRIMITIVES.uuidv7 : z.uuidv7(parameters);

/** Define a strict object schema sharing the canonical `never` catchall. */
export function object<Shape extends z.core.$ZodLooseShape>(
    shape: Shape,
    parameters?: Parameters<typeof z.strictObject>[1],
): z.ZodObject<Shape, z.core.$strict> {
    if (parameters !== undefined) {
        return z.strictObject(shape, parameters);
    }

    // reuse the canonical `never` catchall instead of allocating one per object schema
    const created: unknown = new z.ZodObject({
        type: "object",
        shape,
        catchall: PRIMITIVES.never,
    });

    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- ZodObject constructor matches z.strictObject
    return cacheWrappers(created as z.ZodObject<Shape, z.core.$strict>);
}

/** Wrap a schema to accept null, reusing one wrapper per inner schema. */
export function nullable<Inner extends z.core.$ZodType>(inner: Inner): z.ZodNullable<Inner> {
    // reuse the wrapper built for this inner schema
    let wrapped = NULLABLE.get(inner);
    if (wrapped === undefined) {
        wrapped = z.nullable(inner);
        NULLABLE.set(inner, wrapped);
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- WeakMap stores z.ZodNullable<Inner> per Inner
    return wrapped as z.ZodNullable<Inner>;
}

/** Wrap a schema to accept an omitted property, reusing one wrapper per inner schema. */
export function exactOptional<Inner extends z.core.$ZodType>(
    inner: Inner,
): z.ZodExactOptional<Inner> {
    // reuse the wrapper built for this inner schema
    let wrapped = EXACT_OPTIONAL.get(inner);
    if (wrapped === undefined) {
        wrapped = z.exactOptional(inner);
        EXACT_OPTIONAL.set(inner, wrapped);
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- WeakMap stores z.ZodExactOptional<Inner> per Inner
    return wrapped as z.ZodExactOptional<Inner>;
}

/** Define an array schema, reusing one wrapper per element schema when no options are given. */
export function array<Element extends z.core.$ZodType>(
    element: Element,
    parameters?: Parameters<typeof z.array>[1],
): z.ZodArray<Element> {
    if (parameters !== undefined) {
        return z.array(element, parameters);
    }

    // reuse the array schema built for this element schema
    let wrapped = ARRAY.get(element);
    if (wrapped === undefined) {
        wrapped = cacheWrappers(z.array(element));
        ARRAY.set(element, wrapped);
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- WeakMap stores z.ZodArray<Element> per Element
    return wrapped as z.ZodArray<Element>;
}

/** Define a literal schema, reusing one schema per primitive value when no options are given. */
export function literal<const Value extends z.util.Literal>(
    value: Value | readonly Value[],
    parameters?: Parameters<typeof z.literal>[1],
): z.ZodLiteral<Value> {
    if (
        parameters === undefined &&
        (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    ) {
        // reuse the literal schema built for this primitive value
        let cached = LITERAL.get(value);
        if (cached === undefined) {
            cached = cacheWrappers(z.literal(value));
            if (LITERAL.size < LITERAL_CAPACITY) {
                LITERAL.set(value, cached);
            }
        }

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- Map stores z.ZodLiteral<Value> per primitive Value
        return cached as z.ZodLiteral<Value>;
    }

    // forward arrays and parameterized literals directly to zod
    if (Array.isArray(value)) {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- Array.isArray narrows readonly Value[] to any[]
        return z.literal(value as readonly Value[], parameters);
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- non-array branch holds a single Value
    return z.literal(value as Value, parameters);
}
