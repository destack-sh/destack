import { type Grammar, Language, Source } from "@destack/code";
import { type TextBlock, TextValue } from "@destack/object";
import { t } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { font, space } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    createEffect,
    createMemo,
    createSignal,
    For,
    type JSX,
    Show,
    useContext,
    useLocale,
} from "@destack/view";
import {
    CodeBlock,
    CodeBlockContent,
    CodeBlockHeader,
    CodeBlockTitle,
} from "../code-block/index.ts";
import { CodeSyntax, CodeTokens } from "../code/index.ts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../select/index.ts";
import { CopyButton } from "../copy-button/index.ts";
import { type TextBlockProperties, TextContext } from "./context.ts";
import { textStyles } from "./flow.tsx";
import { DIAGRAM_LANGUAGE, TextDiagram } from "./diagram.tsx";
import { plainOf } from "./span.tsx";

/** The styles of code blocks. */
const styles = style.create({
    // the language picker, aligned with the code
    language: {
        marginInlineStart: `calc(-1 * ${space[2]})`,
    },
    // editable code, styled as the kit's code blocks
    editedCode: {
        direction: "ltr",
        margin: 0,
        overflowX: "auto",
        paddingBlock: space[3],
        paddingInline: space[3],
        fontFamily: font.code,
        textAlign: "left",
        whiteSpace: "pre",
    },
});

/** Follow a language's grammar, undefined until it loads and for plain text. */
function createGrammar(language: Accessor<Language | undefined>): Accessor<Grammar | undefined> {
    const [grammar, setGrammar] = createSignal<Grammar | undefined>(undefined, {
        ownedWrite: true,
    });
    createEffect(language, (followed) => {
        // show the code plain while its grammar loads
        let isCurrent = true;
        setGrammar(undefined);
        followed?.load().then(
            (loaded) => void (isCurrent && setGrammar(() => loaded)),
            (error: unknown) => globalThis.reportError(error),
        );

        return () => {
            isCurrent = false;
        };
    });

    return grammar;
}

/** Render a code block colored by its language, with a copy button. */
export function TextCodeBlock(properties: TextBlockProperties): JSX.Element {
    // find the language of the block's tag, and its grammar
    const { isStreaming, editing, onValueChange, reveal } = useContext(TextContext);
    const isNew = reveal.isWaiting() || reveal.isFading();
    const locale = useLocale();
    const tag = createMemo(() => TextValue.codeBlock.parse(properties.block.value).language);
    const language = createMemo(() => Language.ofTag(tag() ?? ""));
    const grammar = createGrammar(language);
    const plain = () => locale().render(t.context("option")`Plain text`);
    const title = () => language()?.title ?? tag() ?? plain();

    // offer a tag of no known language as itself
    const isUnknown = () =>
        tag() !== null && tag() !== DIAGRAM_LANGUAGE && language() === undefined;

    return (
        <CodeBlock
            data-framed=""
            xstyle={[
                isNew && textStyles.fading,
                editing.isSelected(properties.block) && textStyles.selected,
            ]}
        >
            <CodeBlockHeader data-decoration="" contenteditable="false">
                {/* Language picker, if the owner handles changes */}
                <Show when={onValueChange()} fallback={<CodeBlockTitle>{title()}</CodeBlockTitle>}>
                    {(handler) => (
                        <Select
                            aria-label={locale().render(t.context("label")`Language`)}
                            size="sm"
                            variant="ghost"
                            xstyle={styles.language}
                            value={language()?.name ?? tag() ?? ""}
                            onValueChange={(value) =>
                                handler()(properties.block, {
                                    language: value === "" ? null : value,
                                })
                            }
                        >
                            <SelectTrigger>
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="">{plain()}</SelectItem>
                                <SelectItem value={DIAGRAM_LANGUAGE}>{DIAGRAM_LANGUAGE}</SelectItem>
                                <Show when={isUnknown()}>
                                    <SelectItem value={tag() ?? ""}>{tag()}</SelectItem>
                                </Show>
                                <For each={Language.all}>
                                    {(each) => (
                                        <SelectItem value={each.name}>{each.title}</SelectItem>
                                    )}
                                </For>
                            </SelectContent>
                        </Select>
                    )}
                </Show>
                <CopyButton
                    value={plainOf(properties.block.spans)}
                    label={locale().render(t.context("action")`Copy code`)}
                    isIconOnly
                    size="sm"
                    disabled={isStreaming()}
                />
            </CodeBlockHeader>
            {/* Code, or its diagram while reading */}
            <Show
                when={editing.isEditing}
                fallback={
                    <Show
                        when={tag() !== DIAGRAM_LANGUAGE}
                        fallback={<TextDiagram code={plainOf(properties.block.spans)} />}
                    >
                        <CodeBlockContent
                            code={plainOf(properties.block.spans)}
                            grammar={grammar()}
                            label={title()}
                        />
                    </Show>
                }
            >
                <TextCode block={properties.block} grammar={grammar()} />
                <Show when={tag() === DIAGRAM_LANGUAGE}>
                    <TextDiagram code={plainOf(properties.block.spans)} />
                </Show>
            </Show>
        </CodeBlock>
    );
}

/** Render editable code, each row colored by a grammar. */
export function TextCode(properties: {
    /** The block. */
    readonly block: TextBlock;
    /** The grammar, undefined for plain text. */
    readonly grammar: Grammar | undefined;
    /** The StyleX styles applied last. */
    readonly xstyle?: style.Styles;
}): JSX.Element {
    // read and color the code
    const { editing } = useContext(TextContext);
    const code = () => plainOf(properties.block.spans);
    const source = createMemo(() => Source.of(code()));
    const syntax = new CodeSyntax(source, () => properties.grammar);
    const lines = () => code().split("\n");

    return (
        <pre
            {...editing.attributes(properties.block)}
            {...style.attrs(text.sm, styles.editedCode, properties.xstyle)}
        >
            <code>
                <For each={lines()}>
                    {(_, index) => (
                        <>
                            <Show when={index() > 0}>{"\n"}</Show>
                            <CodeTokens tokens={[...syntax.tokens(index())]} />
                        </>
                    )}
                </For>
                <Show when={code() === "" || code().endsWith("\n")}>
                    <br />
                </Show>
            </code>
        </pre>
    );
}
