/** The transitions of SQLite's statement completion state machine. */
const TRANSITIONS: readonly (readonly number[])[] = [
    [1, 0, 2, 3, 4, 2, 2, 2],
    [1, 1, 2, 3, 4, 2, 2, 2],
    [1, 2, 2, 2, 2, 2, 2, 2],
    [1, 3, 3, 2, 4, 2, 2, 2],
    [1, 4, 2, 2, 2, 4, 5, 2],
    [6, 5, 5, 5, 5, 5, 5, 5],
    [6, 6, 5, 5, 5, 5, 5, 7],
    [1, 7, 5, 5, 5, 5, 5, 5],
];

/** The state after a complete statement's closing semicolon. */
const START = 1;

/** The token columns of the transitions. */
const TOKEN = {
    semicolon: 0,
    whitespace: 1,
    other: 2,
    explain: 3,
    create: 4,
    temp: 5,
    trigger: 6,
    end: 7,
} as const;

/** The keywords the state machine tells apart. */
const KEYWORDS: Readonly<Record<string, number>> = {
    explain: TOKEN.explain,
    create: TOKEN.create,
    temp: TOKEN.temp,
    temporary: TOKEN.temp,
    trigger: TOKEN.trigger,
    end: TOKEN.end,
};

/** The longest keyword the state machine tells apart. */
const KEYWORD_LENGTH = 9;

/** The characters of a word: letters, digits, underscores and dollar signs. */
const WORD: ReadonlySet<string> = new Set(
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_$",
);

/** The whitespace characters. */
const SPACE: ReadonlySet<string> = new Set(" \t\n\v\f\r");

/** Scripts of several SQLite statements. */
export const SqliteScript = {
    /** Split a script into complete SQLite statements with whole trigger bodies. */
    statements(script: string): string[] {
        // run the state machine and cut completed statements
        const statements: string[] = [];
        let state = 0;
        let start = 0;
        for (let index = 0; index < script.length;) {
            // skip whitespace and comments
            const skippedEnd = skipped(script, index);
            if (skippedEnd > index) {
                index = skippedEnd;
            }
            // read the next token, closing a statement at the semicolon completing it
            else {
                const read = next(script, index);
                state = transition(state, read.token);
                if (read.token === TOKEN.semicolon && state === START) {
                    statements.push(script.slice(start, read.end).trim());
                    start = read.end;
                }
                index = read.end;
            }
        }

        // add a last statement without its closing semicolon
        const rest = script.slice(start).trim();
        if (rest.length > 0 && state !== 0 && state !== START) {
            statements.push(rest);
        }

        return statements;
    },
};

/** Read the index past the whitespace and comments at an index. */
function skipped(script: string, index: number): number {
    // skip a run of whitespace
    const character = script.charAt(index);
    if (SPACE.has(character)) {
        let end = index + 1;
        while (end < script.length && SPACE.has(script.charAt(end))) {
            end += 1;
        }

        return end;
    }
    // skip a line comment to its line end
    else if (character === "-" && script[index + 1] === "-") {
        const end = script.indexOf("\n", index);

        return end === -1 ? script.length : end + 1;
    }
    // skip a block comment to its close
    else if (character === "/" && script[index + 1] === "*") {
        const end = script.indexOf("*/", index + 2);

        return end === -1 ? script.length : end + 2;
    }

    return index;
}

/** Read the token at an index and the index after it. */
function next(script: string, index: number): { readonly token: number; readonly end: number } {
    const character = script.charAt(index);

    // read a semicolon
    if (character === ";") {
        return { token: TOKEN.semicolon, end: index + 1 };
    }
    // read a quoted string or identifier
    else if (character === "'" || character === '"' || character === "`" || character === "[") {
        const close = character === "[" ? "]" : character;
        const end = script.indexOf(close, index + 1);

        return { token: TOKEN.other, end: end === -1 ? script.length : end + 1 };
    }
    // read a word and match a keyword's
    else if (WORD.has(character)) {
        let end = index + 1;
        while (end < script.length && WORD.has(script.charAt(end))) {
            end += 1;
        }
        const keyword =
            end - index > KEYWORD_LENGTH
                ? undefined
                : KEYWORDS[script.slice(index, end).toLowerCase()];

        return { token: keyword ?? TOKEN.other, end };
    }

    return { token: TOKEN.other, end: index + 1 };
}

/** Read the state a token moves the statement machine to, from the transition table. */
function transition(state: number, token: number): number {
    const target = TRANSITIONS[state]?.[token];
    if (target === undefined) {
        throw new RangeError(
            `the statement machine has no transition from '${state}' on '${token}'`,
        );
    }

    return target;
}
