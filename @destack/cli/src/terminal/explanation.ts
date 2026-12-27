import type { ExplainedGrant, Explanation, Gate, GrantFailure } from "@destack/access";
import { argument, type Message, t } from "@destack/locale";
import { present } from "@destack/schema";
import { type ObjectReference, Subject } from "@destack/sync";
import { Frame } from "./frame.ts";
import { INDENT, type Terminal } from "./terminal.ts";

/** The words for why a grant does not give the permission. */
const FAILURES: Readonly<Record<GrantFailure, string>> = {
    role: "gives less than this",
    pending: "not accepted yet",
    expired: "expired",
    linkDigest: "needs the link",
    member: "no longer a member of the space",
    private: "only people listed there have access",
    rule: "a rule keeps it from counting",
};

/** The answers about another person or app. */
const ANSWERS = {
    allowed: t`“${argument("who")}” can ${argument("permission")} “${argument("target")}”`,
    refused: t`“${argument("who")}” cannot ${argument("permission")} “${argument("target")}”`,
};

/** The answers about the person who asks. */
const OWN_ANSWERS = {
    allowed: t`You can ${argument("permission")} “${argument("target")}”`,
    refused: t`You cannot ${argument("permission")} “${argument("target")}”`,
};

/** Why nothing gives a permission before any rule, by the gate that refuses it. */
const GATES: Readonly<Record<Gate, Message>> = {
    grant: t`The app may not do this`,
    elevation: t`Confirm in your browser that it is you`,
    suspended: t`This account is suspended`,
    outside: t`This sign-in does not cover it`,
};

/** What gives the permission: a role on the object, or on one above it. */
const GIVEN = {
    own: t`As its ${argument("role")}`,
    above: t`As ${argument("role")} of ${argument("object")}`,
    anyone: t.context("label")`Everyone can`,
    rule: t`By a rule of its app`,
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

    /** Draw whether someone, the caller by default, can do an action, then what decides it. */
    draw(who: string | undefined, action: string, target: string, isVerbose = false): string {
        // write the answer
        const { terminal, explanation } = this;
        const { isAllowed } = explanation;
        const outcome = isAllowed ? "allowed" : "refused";
        const sentence = who === undefined ? OWN_ANSWERS[outcome] : ANSWERS[outcome];
        const named = who === undefined ? {} : { who };
        const values = { ...named, target, permission: action };
        const answer = terminal.line(isAllowed ? "done" : "failed", { ...sentence, values });

        // write what decides it below, or every grant
        const reasons = isVerbose ? this.#grants() : isAllowed ? this.#given() : this.#missing();

        return [answer, ...reasons.map((reason) => `${INDENT}${reason}`)].join("\n");
    }

    /** Write what gives the permission: the nearest grant, else a rule. */
    #given(): string[] {
        // take the grant on the object itself first
        const { terminal, explanation } = this;
        const own = ExplanationList.key(explanation.object);
        const giving = explanation.grants.filter(({ failure }) => failure === undefined);
        const isOwn = ({ object }: ExplainedGrant) => ExplanationList.key(object) === own;
        const grant = giving.find(isOwn) ?? giving[0];
        if (grant === undefined) {
            return [terminal.localization.render(GIVEN.rule)];
        }

        // write it by its role and object
        const role = grant.name.toLowerCase();
        const isDirect = isOwn(grant) || grant.object.id === grant.subject.id;
        const given: Message = isDirect
            ? { ...GIVEN.own, values: { role } }
            : { ...GIVEN.above, values: { role, object: this.label(grant.object) } };
        const message = Subject.isWildcard(grant.subject) ? GIVEN.anyone : given;

        return [terminal.localization.render(message)];
    }

    /** Write why nothing gives the permission: a gate or a lapsed grant, then the roles that do. */
    #missing(): string[] {
        // write the gate, else each grant that would give it
        const { terminal, explanation } = this;
        const { gate, grants, relations, roles } = explanation;
        const lapsed = grants.flatMap(({ name, failure }) =>
            failure === undefined || failure === "role"
                ? []
                : [`${terminal.localization.capitalize(name)}: ${FAILURES[failure]}`],
        );
        const reasons = gate === undefined ? lapsed : [terminal.localization.render(GATES[gate])];

        // write the roles that give it, else the relations of a type without roles
        const ways = (roles.length === 0 ? relations : roles).map((name) => name.toLowerCase());
        const needed =
            ways.length === 0
                ? []
                : [`Needs the role ${terminal.localization.list(ways, { type: "disjunction" })}`];

        return [...new Set([...reasons, ...needed])];
    }

    /** Write every grant once under its guide, and the rule where none of them gives it. */
    #grants(): string[] {
        // write each grant, or the rule
        const { terminal, explanation } = this;
        const { grants, isAllowed, permission } = explanation;
        const isGranted = grants.some(({ failure }) => failure === undefined);
        const texts = [
            ...new Set([
                ...grants.map((grant) => this.text(grant)),
                ...(isAllowed && !isGranted
                    ? [`${terminal.mark("done")} A rule of the ${permission.type}`]
                    : []),
            ]),
        ];

        return texts.map((text, index) => `${Frame.guide([index === texts.length - 1])}${text}`);
    }

    /** Read the label of an object a grant is on. */
    label(object: ObjectReference): string {
        const key = ExplanationList.key(object);

        return present(this.labels.get(key), `the label of ${key}`);
    }

    /** Write a grant: its mark, relation or role, object, who it is given to, and its failure. */
    text({ kind, name, object, subject, failure }: ExplainedGrant): string {
        // mark whether it gives the permission
        const { terminal, explanation } = this;
        const mark = failure === undefined ? terminal.mark("done") : terminal.style("dim", "✕");

        // write the object where it is another one
        const key = ExplanationList.key(object);
        const on =
            key === ExplanationList.key(explanation.object) ? "" : ` on ${this.label(object)}`;
        const word = kind === "role" ? `${name} role` : name;
        const anyone = Subject.isWildcard(subject) ? " · anyone" : "";
        const why = failure === undefined ? "" : `  ${terminal.style("dim", FAILURES[failure])}`;

        return `${mark} ${word}${on}${anyone}${why}`;
    }
}
