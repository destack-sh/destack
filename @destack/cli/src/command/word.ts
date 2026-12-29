/** The characters that every shell reads as they are. */
const PLAIN = /^[\w@%+=:,./-]+$/u;

/** Write a value as one word of a command line that a person pastes, quoted where needed. */
export function shellWord(value: string): string {
    return PLAIN.test(value) ? value : `'${value.replaceAll("'", String.raw`'\''`)}'`;
}
