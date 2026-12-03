import { t } from "@destack/locale";
import type { Choice } from "@destack/object";
import { Button } from "../button/index.ts";
import plusIcon from "@destack/icon/phosphor/plus";
import arrowElbowUpLeftIcon from "@destack/icon/phosphor/arrow-elbow-up-left";
import { defineScenario } from "@destack/scenario";
import { createSignal, For, Show, useEnvironment } from "@destack/view";
import { Dropzone, DropzoneOverlay, DropzoneTrigger } from "../dropzone/index.ts";
import { FileItem, FileItemGroup } from "../file-item/index.ts";
import { Icon } from "../icon/index.ts";
import { Stack } from "../stack/index.ts";
import {
    Composer,
    ComposerAddon,
    ComposerFooter,
    ComposerFrame,
    ComposerHeader,
    ComposerInput,
    ComposerSubmit,
} from "./composer.tsx";
import { ComposerMention } from "./mention.tsx";
import { Quote, QuoteContent, QuoteDismiss, QuoteIcon } from "../quote/index.ts";
import { viewInteraction } from "@destack/view/scenario";

/** The package of the subjects the examples mention. */
const EXAMPLE_PACKAGE = "package-01996ab0-0000-7000-8000-000000000009";

/** The people and the page a team's message mentions, each valued by its subject. */
const MENTIONABLE: readonly Choice[] = [
    {
        value: { packageId: EXAMPLE_PACKAGE, type: "person", scope: "team", id: "ada" },
        title: "Ada Lovelace",
        description: "ada@example.com",
    },
    {
        value: { packageId: EXAMPLE_PACKAGE, type: "person", scope: "team", id: "grace" },
        title: "Grace Hopper",
        description: "grace@example.com",
    },
    {
        value: { packageId: EXAMPLE_PACKAGE, type: "page", scope: "team", id: "launch" },
        title: "Launch plan",
        icon: { icon: "file-text" },
        color: "orange",
    },
];

/** How long the assistant of the examples answers, in milliseconds. */
const ANSWER = 4_000;

/** A question for an assistant, which a press stops answering. */
export const composerAssistant = defineScenario({
    of: Composer,
    name: "assistant",
    description: t`A question for an assistant, which a press stops answering.`,
    layout: "padded",
    render: (properties) => {
        // answer for a while
        const { clock } = useEnvironment();
        const [words, setWords] = createSignal("");
        const [timer, setTimer] = createSignal<number | undefined>(undefined);

        return (
            <Composer
                {...properties}
                busy={timer() !== undefined}
                onSubmit={() => {
                    setWords("");
                    setTimer(clock.setTimeout(() => setTimer(undefined), ANSWER));
                }}
                onStop={() => {
                    clock.clearTimeout(timer());
                    setTimer(undefined);
                }}
            >
                <ComposerFrame>
                    <ComposerInput
                        placeholder="Ask anything"
                        value={words()}
                        onInput={(event) => setWords(event.currentTarget.value)}
                    />
                    <ComposerFooter>
                        <ComposerSubmit disabled={timer() === undefined && words().trim() === ""} />
                    </ComposerFooter>
                </ComposerFrame>
            </Composer>
        );
    },
});

/** An answer to a message, with files dropped on it. */
export const composerReply = defineScenario({
    of: Composer,
    name: "reply",
    description: t`An answer to a message, which takes files dropped on it or chosen.`,
    layout: "padded",
    render: (properties) => {
        const [files, setFiles] = createSignal<readonly File[]>([
            new File([new Uint8Array(48_120)], "quotes.pdf", { type: "application/pdf" }),
        ]);
        const [isQuoted, setQuoted] = createSignal(true);

        return (
            <Dropzone
                variant="plain"
                multiple
                onFiles={(added) => setFiles((current) => [...current, ...added])}
            >
                <Composer {...properties} onSubmit={() => setFiles([])}>
                    <ComposerFrame>
                        <ComposerHeader>
                            <Show when={isQuoted()}>
                                <Quote>
                                    <QuoteIcon>
                                        <Icon icon={arrowElbowUpLeftIcon} />
                                    </QuoteIcon>
                                    <QuoteContent>
                                        <strong>Grace Hopper</strong>
                                        <div>
                                            Can you send me the quotes again? The client asked twice
                                            today.
                                        </div>
                                    </QuoteContent>
                                    <QuoteDismiss onClick={() => setQuoted(false)} />
                                </Quote>
                            </Show>
                            <Show when={files().length > 0}>
                                <FileItemGroup aria-label="Files">
                                    <For each={files()}>
                                        {(file) => (
                                            <FileItem
                                                file={file}
                                                source={file}
                                                onRemove={() =>
                                                    setFiles((all) =>
                                                        all.filter((each) => each !== file),
                                                    )
                                                }
                                            />
                                        )}
                                    </For>
                                </FileItemGroup>
                            </Show>
                        </ComposerHeader>
                        <ComposerInput placeholder="Write to Grace" />
                        <ComposerFooter>
                            <DropzoneTrigger
                                render={(attributes) => (
                                    <Button
                                        isIconOnly
                                        variant="ghost"

                                        shape="round"
                                        {...attributes}
                                        aria-label="Add files"
                                    >
                                        <Icon icon={plusIcon} />
                                    </Button>
                                )}
                            />
                            <ComposerSubmit />
                        </ComposerFooter>
                    </ComposerFrame>
                </Composer>
                <DropzoneOverlay />
            </Dropzone>
        );
    },
});

/** A composer that is off, and one that waits for the command key. */
export const composerDisabled = defineScenario({
    of: Composer,
    name: "disabled",
    description: t`A composer that takes nothing, and one that sends by the command key with Enter.`,
    layout: "padded",
    render: (properties) => (
        <Stack space="4">
            <Composer {...properties}>
                <ComposerFrame>
                    <ComposerInput placeholder="This channel is archived" />
                    <ComposerFooter>
                        <ComposerSubmit />
                    </ComposerFooter>
                </ComposerFrame>
            </Composer>
            <Composer submitMode="ctrlEnter" onSubmit={() => {}}>
                <ComposerFrame>
                    <ComposerInput placeholder="Comment" />
                    <ComposerFooter>
                        <ComposerSubmit />
                    </ComposerFooter>
                </ComposerFrame>
            </Composer>
        </Stack>
    ),
    when: [
        {
            set: {
                disabled: true,
            },
        },
    ],
});

/** A question for an assistant in its frame. */
export const composerFrameQuestion = defineScenario({
    of: ComposerFrame,
    name: "question",
    description: t`A question for an assistant in its frame, with its send button below.`,
    layout: "padded",
    render: (properties) => (
        <Composer onSubmit={() => {}}>
            <ComposerFrame {...properties}>
                <ComposerInput placeholder="Ask anything" />
                <ComposerFooter>
                    <ComposerSubmit />
                </ComposerFooter>
            </ComposerFrame>
        </Composer>
    ),
});

/** One row with a button to add files beside the text. */
export const composerAddonFiles = defineScenario({
    of: ComposerAddon,
    name: "files",
    description: t`One row with a button to add files beside the text.`,
    layout: "padded",
    render: (properties) => (
        <Composer onSubmit={() => {}}>
            <ComposerFrame>
                <ComposerAddon {...properties}>
                    <Button isIconOnly variant="ghost" shape="round" aria-label="Add files">
                        <Icon icon={plusIcon} />
                    </Button>
                </ComposerAddon>
                <ComposerInput placeholder="Ask anything" />
            </ComposerFrame>
        </Composer>
    ),
    when: [
        {
            set: {
                align: "inline-start",
            },
        },
    ],
});

/** A message to a team, whose @ finds people and pages to mention. */
export const composerMention = defineScenario({
    of: Composer,
    name: "mention",
    description: t`A message to a team, whose @ finds people and pages to mention.`,
    layout: "padded",
    render: (properties) => {
        // find the choices whose title starts a word with the search
        const [words, setWords] = createSignal("");
        const [search, setSearch] = createSignal("");
        const found = () =>
            MENTIONABLE.filter((choice) =>
                choice.title
                    .toLowerCase()
                    .split(" ")
                    .some((word) => word.startsWith(search().toLowerCase())),
            );

        return (
            <Composer {...properties} onSubmit={() => setWords("")}>
                <ComposerFrame>
                    <ComposerInput
                        placeholder="Message the team, @ to mention"
                        value={words()}
                        onInput={(event) => setWords(event.currentTarget.value)}
                    />
                    <ComposerMention choices={found()} onSearch={setSearch} />
                    <ComposerFooter>
                        <ComposerSubmit disabled={words().trim() === ""} />
                    </ComposerFooter>
                </ComposerFrame>
            </Composer>
        );
    },
});

/** Take back what a reply answers and the file it brings. */
export const composerTakeBack = defineScenario({
    of: Composer,
    interaction: viewInteraction,
    name: "takeBack",
    description: t`Take back what a reply answers and the file it brings.`,
    from: composerReply,
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Remove quote" },
            then: [{ count: { css: "[data-slot=quote]" }, is: 0 }],
        },
        {
            click: { css: "[data-slot=file-item-remove]" },
            then: [{ count: { css: "[data-slot=file-item]" }, is: 0 }],
        },
    ],
});
