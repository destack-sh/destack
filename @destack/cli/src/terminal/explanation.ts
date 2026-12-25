import type { ExplainedGrant, Explanation, GrantFailure } from "@destack/access";
import { present } from "@destack/schema";
import { type ObjectReference, Subject } from "@destack/sync";
import { Frame } from "./frame.ts";
import type { Terminal } from "./terminal.ts";

/** The mark of a grant that gives the permission. */
const ALLOWED = "✓";

/** The mark of a grant that does not. */
const REFUSED = "✗";

/** The indent of the grants under the answer, past the gutter. */
const MARGIN = "     ";

/** The words for why a grant does not give the permission. */
const FAILURES: Readonly<Record<GrantFailure, string>> = {
    role: "the role does not grant it",
    pending: "not accepted yet",
    expired: "expired",
    linkDigest: "needs the link",
    member: "no longer a member of the space",
    limited: "only people listed there have access",
    rule: "a rule keeps it from counting",
};

/** An explained check drawn for a terminal: the answer, then the grants that decide it. */
export class ExplanationList {
    /** The terminal the list draws for. */
    readonly terminal: Terminal;
    /** The explanation to draw. */
    readonly explanation: Explanation;
    /** The label of each object the grants are on, by its key. */
    readonly labels: ReadonlyMap<string, string>;

    /** Draw an explanation for a terminal, labelling each object of its grants. */
    constructor(terminal: Terminal, explanation: Explanation, labels: ReadonlyMap<string, string>) {
        this.terminal = terminal;
        this.explanation = explanation;
        this.labels = labels;
    }

    /** List the objects an explanation's grants are on, besides its target, once each. */
    static objects(explanation: Explanation): ObjectReference[] {
        const objects = new Map(
            explanation.grants.map(({ object }) => [ExplanationList.key(object), object]),
        );
        objects.delete(ExplanationList.key(explanation.object));

        return [...objects.values()];
    }

    /** Key an object by its package, type and id. */
    static key(object: ObjectReference): string {
        return `${object.packageId}/${object.type}/${object.id}`;
    }

    /** Draw the answer on a target a person named, by who asked, then the grants below it. */
    draw(who: string, target: string): string {
        // write the answer, and the gate refusing before any rule
        const { terminal, explanation } = this;
        const { isAllowed, gate, permission, grants } = explanation;
        const lines = [
            terminal.event(
                isAllowed ? "yes" : "no",
                isAllowed ? "done" : "failed",
                `${who} ${isAllowed ? "can" : "cannot"} ${permission.name} ${target}`,
            ),
            ...(gate === undefined ? [] : [terminal.event("gate", "step", gate)]),
        ];

        // draw the caller's grants, each line once, and the rule where none of them gives it
        const isGranted = grants.some(({ failure }) => failure === undefined);
        const texts = [
            ...new Set([
                ...grants.map((grant) => this.text(grant)),
                ...(isAllowed && !isGranted
                    ? [`${terminal.tone("done", ALLOWED)} a rule of the ${permission.type}`]
                    : []),
            ]),
        ];
        lines.push(
            ...texts.map(
                (text, position) =>
                    `${MARGIN}${Frame.guide([position === texts.length - 1])}${text}`,
            ),
        );

        // name what would give it
        const roles = explanation.roles.map((name) => `${name} role`);
        const ways = [...explanation.relations, ...roles];
        if (!isAllowed && ways.length > 0) {
            lines.push(terminal.hint("others", `have it as ${ways.join(", ")}`));
        }

        return lines.join("\n");
    }

    /** Write a grant: its mark, relation or role, object, who it is given to, and its failure. */
    text({ kind, name, object, subject, failure }: ExplainedGrant): string {
        // mark whether it gives the permission
        const { terminal, explanation } = this;
        const mark =
            failure === undefined
                ? terminal.tone("done", ALLOWED)
                : terminal.tone("failed", REFUSED);

        // write the object where it is another one
        const key = ExplanationList.key(object);
        const on =
            key === ExplanationList.key(explanation.object)
                ? ""
                : ` on ${present(this.labels.get(key), `the label of ${key}`)}`;
        const word = kind === "role" ? `${name} role` : name;
        const anyone = Subject.isWildcard(subject) ? " · anyone" : "";
        const why = failure === undefined ? "" : `  ${terminal.style("dim", FAILURES[failure])}`;

        return `${mark} ${word}${on}${anyone}${why}`;
    }
}
