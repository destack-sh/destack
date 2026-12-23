import type { Explanation, ExplanationNode, ExplanationStep, TupleFailure } from "@destack/access";
import { present } from "@destack/schema";
import { type ObjectReference, Subject } from "@destack/sync";
import { Frame } from "./frame.ts";
import type { Terminal } from "./terminal.ts";

/** The mark of a branch that allows. */
const ALLOWED = "✓";

/** The mark of a branch that refuses. */
const REFUSED = "✗";

/** The indent of a tree under the answer, past the gutter. */
const MARGIN = "     ";

/** The words a refused tuple shows for why it fails. */
const FAILURES: Readonly<Record<TupleFailure, string>> = {
    subject: "someone else",
    role: "the role does not grant it",
    pending: "not accepted yet",
    expired: "expired",
    linkDigest: "needs the link",
    member: "no longer a member of the space",
    arrow: "the path to it is not active",
};

/** The words a condition shows for what it reads. */
const CONDITIONS = {
    resource: "condition on the object",
    context: "condition on the request",
    member: "a member of the space",
} as const;

/** An explained check drawn for a terminal: the answer, then its tree. */
export class ExplanationTree {
    /** The terminal the tree draws for. */
    readonly terminal: Terminal;
    /** The explanation to draw. */
    readonly explanation: Explanation;
    /** The label of each object the steps sit on, by its key. */
    readonly labels: ReadonlyMap<string, string>;

    /** Draw an explanation for a terminal, labelling each object of its steps. */
    constructor(terminal: Terminal, explanation: Explanation, labels: ReadonlyMap<string, string>) {
        this.terminal = terminal;
        this.explanation = explanation;
        this.labels = labels;
    }

    /** List the objects an explanation's steps sit on, besides its target, once each. */
    static objects(explanation: Explanation): ObjectReference[] {
        // collect the steps of the caller's tuples and of the paths for others
        const steps = [...ExplanationTree.steps(explanation.tree), ...explanation.paths.flat()];
        const objects = new Map(
            steps.map((step) => [ExplanationTree.key(step.object), step.object]),
        );
        objects.delete(ExplanationTree.key(explanation.object));

        return [...objects.values()];
    }

    /** List the steps of a node's tuples. */
    static steps(node: ExplanationNode): ExplanationStep[] {
        switch (node.kind) {
            case "tuple":
                return [...node.steps];
            case "all":
            case "some":
                return node.nodes.flatMap((each) => ExplanationTree.steps(each));
            case "except":
                return [
                    ...ExplanationTree.steps(node.include),
                    ...ExplanationTree.steps(node.exclude),
                ];
            case "condition":
                return [];
        }
    }

    /** Key an object by its package, type and id. */
    static key(object: ObjectReference): string {
        return `${object.packageId}/${object.type}/${object.id}`;
    }

    /** Draw the answer on a target a person named, by who asked, then the tree below it. */
    draw(who: string, target: string): string {
        // write the answer, and the gate refusing before any tree
        const { terminal, explanation } = this;
        const { isAllowed, gate, permission } = explanation;
        const lines = [
            terminal.event(
                isAllowed ? "yes" : "no",
                isAllowed ? "done" : "failed",
                `${who} ${isAllowed ? "can" : "cannot"} ${permission.name} ${target}`,
            ),
            ...(gate === undefined ? [] : [terminal.event("gate", "step", gate)]),
        ];

        // draw the caller's branches, else the ways others have it
        const branches =
            explanation.tree.kind === "some" ? explanation.tree.nodes : [explanation.tree];
        if (branches.length > 0) {
            lines.push(...this.nodes(branches, []));
        } else if (!isAllowed) {
            const roles = explanation.roles.map((name) => `${name} role`);
            const ways = [...this.relations(), ...roles];
            lines.push(terminal.hint("others", `have it as ${ways.join(", ")}`));
        }

        return lines.join("\n");
    }

    /** List the relations on the target that give others the permission, once each. */
    relations(): string[] {
        // take the paths of one relation on the target, past its permissions
        const target = ExplanationTree.key(this.explanation.object);
        const relations = this.explanation.paths.flatMap((path) => {
            const [step, ...rest] = path.filter((each) => each.kind !== "permission");
            const isOwn = step?.kind === "relation" && ExplanationTree.key(step.object) === target;

            return isOwn && rest.length === 0 ? [step.name] : [];
        });

        return [...new Set(relations)];
    }

    /** Draw sibling nodes under the guides of their ancestors, each line once. */
    nodes(nodes: readonly ExplanationNode[], isLast: readonly boolean[]): string[] {
        // write each node's text, without repeats among siblings
        const texts = nodes.map((node) => this.text(node));
        const kept = nodes.filter(
            (_, position) => texts.indexOf(texts[position] ?? "") === position,
        );

        return kept.flatMap((node, position) => {
            // mark the node's line, then draw its children one level deeper
            const guides = [...isLast, position === kept.length - 1];
            const mark = node.isAllowed
                ? this.terminal.tone("done", ALLOWED)
                : this.terminal.tone("failed", REFUSED);
            const line = `${MARGIN}${Frame.guide(guides)}${mark} ${this.text(node)}`;
            const children =
                node.kind === "all" || node.kind === "some"
                    ? node.nodes
                    : node.kind === "except"
                      ? [node.include, node.exclude]
                      : [];

            return [line, ...this.nodes(children, guides)];
        });
    }

    /** Write a node's own text: a tuple's path, who it allows and why it fails, or a set's word. */
    text(node: ExplanationNode): string {
        switch (node.kind) {
            case "tuple": {
                const subject = ExplanationTree.subject(node.subject);
                const failure =
                    node.failure === undefined
                        ? ""
                        : `  ${this.terminal.style("dim", FAILURES[node.failure])}`;

                return `${this.path(node.steps)}${subject}${failure}`;
            }
            case "all":
                return "all of";
            case "some":
                return "any of";
            case "except":
                return "except";
            case "condition":
                return CONDITIONS[node.on];
        }
    }

    /** Write a path as a person reads it, naming the permission a role on the target answers. */
    path(steps: readonly ExplanationStep[]): string {
        // keep relations, roles and arrows, and permissions on other objects
        const target = ExplanationTree.key(this.explanation.object);
        const kept = steps.filter(
            (step) => step.kind !== "permission" || ExplanationTree.key(step.object) !== target,
        );

        // name the target permission a role answers where it differs from the one asked
        const checked = steps.findLast((step) => step.kind === "permission");
        const isRole = steps.at(-1)?.kind === "role";
        const isAsked =
            checked === undefined ||
            ExplanationTree.key(checked.object) !== target ||
            checked.name === this.explanation.permission.name;
        const shown = isRole && !isAsked ? [checked, ...kept] : kept;

        // name each step, and its object when it differs from the target
        return shown
            .map((step) => {
                // write the object beside the step when it is another one
                const key = ExplanationTree.key(step.object);
                const on =
                    key === target
                        ? ""
                        : ` on ${present(this.labels.get(key), `the label of ${key}`)}`;
                const word = step.kind === "role" ? `${step.name} role` : step.name;

                return `${word}${on}`;
            })
            .join(" → ");
    }

    /** Write who a tuple allows when it is anyone, beside its path. */
    static subject(subject: Subject): string {
        return Subject.isWildcard(subject) ? " · anyone" : "";
    }
}
