/** The digest of what decided a replica's rows: the caller's access and the rule of each type. */
export class AccessDigest {
    /** The digest of the caller's access. */
    readonly caller: string;
    /** The digest of each type's rule, by the digest of the type. */
    readonly rules: Readonly<Record<string, string>>;

    /** Record the caller's access and the rules that decided some rows. */
    constructor(caller: string, rules: Readonly<Record<string, string>>) {
        this.caller = caller;
        this.rules = rules;
    }

    /** Read the text a replica recorded. */
    static parse(text: string): AccessDigest {
        const [caller = "", ...marks] = text.split(" ");
        const rules = marks.map((mark): readonly [string, string] => {
            const [type = "", rule = ""] = mark.split(":");

            return [type, rule];
        });

        return new AccessDigest(caller, Object.fromEntries<string>(rules));
    }

    /** Write the text a replica records. */
    toString(): string {
        return [
            this.caller,
            ...Object.entries(this.rules).map(([type, rule]) => `${type}:${rule}`),
        ].join(" ");
    }

    /** Report whether another decides alike, for the same caller by the rules both know. */
    same(other: AccessDigest): boolean {
        return this.caller === other.caller && AccessDigest.agree(this.rules, other.rules);
    }

    /** Report whether two records have the same rule for every type that both know. */
    static agree(
        recorded: Readonly<Record<string, string>>,
        rules: Readonly<Record<string, string>>,
    ): boolean {
        const known = Object.entries(recorded).filter(([type]) => type in rules);

        return known.length > 0 && known.every(([type, rule]) => rules[type] === rule);
    }

    /** Add the rules of further types, as a store starts or installs their packages. */
    extend(rules: Readonly<Record<string, string>>): AccessDigest {
        return new AccessDigest(this.caller, { ...rules, ...this.rules });
    }
}
