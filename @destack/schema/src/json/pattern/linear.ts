import { RE2JS } from "re2js";

/** The most compiled RE2 patterns cached in memory across schemas. */
const COMPILED_LIMIT = 1024;

/** Compiled RE2 patterns shared across identical schema regexes. */
const COMPILED = new Map<string, RE2JS>();

/** A pattern a JSON schema declares, matched in time linear in its input, as RE2 matches. */
export class Pattern extends RegExp {
    /** The pattern compiled for RE2's linear-time matching. */
    readonly #linear: RE2JS;

    /** Compile a pattern for RE2, refusing the lookarounds and backreferences RE2 lacks. */
    constructor(pattern: string) {
        super(pattern, "u");
        this.#linear = Pattern.#compile(pattern);
    }

    /** Refuse a pattern RE2 cannot match in linear time. */
    static require(pattern: string): void {
        Pattern.#compile(pattern);
    }

    /** Compile a pattern for RE2's linear-time matching, refusing what RE2 lacks. */
    static #compile(pattern: string): RE2JS {
        // reuse the compiled matcher for identical patterns
        const cached = COMPILED.get(pattern);
        if (cached !== undefined) {
            return cached;
        }
        try {
            const compiled = RE2JS.compile(pattern);
            if (COMPILED.size >= COMPILED_LIMIT) {
                COMPILED.clear();
            }
            COMPILED.set(pattern, compiled);

            return compiled;
        } catch (error) {
            throw new TypeError(`json schema pattern '${pattern}' is not declarable`, {
                cause: error,
            });
        }
    }

    /** Find the pattern in a text, in time linear in the text. */
    override test(text: string): boolean {
        return this.#linear.matcher(text).find();
    }

    /** Refuse matching by position, which only `test` needs. */
    override exec(): never {
        throw new TypeError("a linear pattern supports only test");
    }
}
