import { argument, Localization, type Message, plural, t } from "@destack/locale";
import { expect, expectTypeOf, test } from "@destack/test";
import { schema } from "@destack/schema";
import { defineNotification } from "../declare/index.ts";
import { describeNotification, notificationVocabulary } from "./index.ts";
import { type Action, defineAction } from "@destack/object";
import {
    type NotificationDefinition,
    NotificationDescription,
    NotificationRule,
    type NotificationRuleDefinition,
} from "../notification/index.ts";
import {
    approve,
    document,
    NOTES,
    reply,
    review,
    replyButton,
    replyField,
    shelf,
} from "../test/notes.ts";
import { notice } from "../object/index.ts";

test("describe declared notifications", () => {
    // describe the review notification
    const { content, summary } = review.description;
    expect(describeNotification(review)).toEqual({
        name: "review",
        title: review.description.title,
        description: review.description.description,
        icon: "eye",
        interruption: "timeSensitive",
        package: NOTES,
        content,
        summary,
        actions: [
            {
                name: "document.approve",
                title: approve.title,
                call: {
                    ...document.typeReference,
                    method: "approve",
                    input: {},
                    target: "documents",
                    inputs: [
                        {
                            kind: "object",
                            name: "documents",
                            label: document.title,
                            presence: "required",
                            source: "selected",
                            types: [document.typeReference],
                        },
                    ],
                },
            },
            {
                name: "document.reply",
                title: reply.title,
                text: { placeholder: replyField, button: replyButton },
                call: {
                    ...document.typeReference,
                    method: "answer",
                    input: { text: { placeholder: "text" } },
                    target: "documents",
                    inputs: [
                        {
                            kind: "object",
                            name: "documents",
                            label: document.title,
                            presence: "required",
                            source: "selected",
                            types: [document.typeReference],
                        },
                        { kind: "text", form: "plain", name: "text", presence: "required" },
                    ],
                },
            },
        ],
        on: {
            object: document.typeReference,
            when: { field: "reviewer" },
            audience: { kind: "field", field: "reviewer", reason: "assigned" },
        },
    });

    // fix the notification's name in stored notices with its rule
    expect(notificationVocabulary(review)).toEqual({
        review: { on: describeNotification(review).on },
    });
});

test("refuse invalid declarations", () => {
    // accept camel case names, and refuse kebab case names and an action the open view handles
    const zoom = defineAction({ name: "zoom", title: t`Zoom`, icon: "circle" }, { package: NOTES });
    expect([
        declare("reviewRequested", approve)().name,
        issues(declare("review-requested", approve)),
    ]).toEqual(["reviewRequested", [["invalid_format", ["name"]]]]);
    expect(declare("review", zoom)).toThrow(
        new TypeError("action 'zoom' of 'review' does not call a method"),
    );
});

test("refuse a state without notices", () => {
    expect(declareShelf).toThrow(
        new TypeError("state of 'shelfOpen' is invalid: 'shelf' takes no notices"),
    );
});

test("refuse rules over other packages' types, untracked types and missing fields", () => {
    const edited: NotificationRuleDefinition = { object: document, when: "update", audience };
    const created: NotificationRuleDefinition = { object: notice, when: "create", audience };
    const moved: NotificationRuleDefinition = {
        object: document,
        when: { field: "folder" },
        audience,
    };
    expect(() => NotificationRule.describe("documentEdited", edited, [notice.package.id])).toThrow(
        new TypeError("rule of 'documentEdited' follows 'document' of another package"),
    );
    expect(() => NotificationRule.describe("noticeCreated", created, [notice.package.id])).toThrow(
        new TypeError("rule of 'noticeCreated' follows 'notice', which is not tracked"),
    );
    expect(() => NotificationRule.describe("documentMoved", moved, [document.package.id])).toThrow(
        new TypeError("rule of 'documentMoved' names field 'folder', which 'document' lacks"),
    );
});

test("read the texts of a reply as earlier releases wrote them", () => {
    // describe the review with its field's texts as plain words
    const text = { placeholder: "Reply", button: "Send" };
    const { actions } = review.description;
    const earlier = {
        ...review.description,
        actions: actions.map((each) => (each.text === undefined ? each : { ...each, text })),
    };

    // read the same description, and write the words as they are in any language
    const read = NotificationDescription.parse(earlier);
    const locale = Localization.of("de", [], { timeZone: "UTC" });
    const words = read.actions.flatMap((action) =>
        action.text === undefined ? [] : [locale.render(action.text.placeholder)],
    );
    expect([read, words]).toEqual([earlier, ["Reply"]]);
});

test("type declaration content", () => {
    // pass the actor to the sentence, the count to the summary
    expectTypeOf<NotificationDefinition["content"]["title"]>().toEqualTypeOf<Message<"actor">>();
    expectTypeOf<NotificationDefinition["summary"]>().toEqualTypeOf<Message<"count">>();
});

/** The audience of the declarations these tests refuse. */
const audience = { kind: "subscribers", level: "all", via: [] } as const;

/** The metadata of a review notification under a name. */
function base(name: string) {
    return {
        name,
        title: t`Reviews`,
        description: t`A review waits for you.`,
        icon: "bell" as const,
        interruption: "active" as const,
        content: { title: t`Review requested` },
        summary: t`${plural(argument("count"), { one: "# review", other: "# reviews" })}`,
    };
}

/** Declare a review notification under a name with one action, deferred until called. */
function declare(name: string, action: Action) {
    return () =>
        defineNotification(
            {
                ...base(name),
                actions: [{ action }],
                on: { object: document, when: { field: "reviewer" }, audience },
            },
            { package: NOTES },
        );
}

/** Read the issues refusing a declaration, by code and path. */
function issues(build: () => unknown) {
    try {
        build();
    } catch (error) {
        // read a schema refusal, and rethrow anything else
        if (error instanceof schema.Error) {
            return error.issues.map((issue) => [issue.code, issue.path]);
        }
        throw error;
    }

    return [];
}

/** Declare a state of shelves, whose changes are silent. */
function declareShelf() {
    return defineNotification(
        { ...base("shelfOpen"), while: { object: shelf, audience: { kind: "creator" } } },
        { package: NOTES },
    );
}
