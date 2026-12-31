import { t } from "@destack/locale";
import type { Action } from "@destack/object";
import { type JsonObject, present } from "@destack/schema";
import {
    createMemo,
    createSignal,
    For,
    type JSX,
    Show,
    useAction,
    useActions,
    useLocale,
    useSelection,
} from "@destack/view";
import { ActionButton, ActionChoiceButtons, downloadItem } from "../action/index.ts";
import { FrameHeader } from "../frame/index.ts";
import { HeaderIcon, HeaderTitle } from "../header/index.ts";
import { Icon } from "../icon/index.ts";
import {
    Inspector,
    InspectorActionField,
    InspectorActions,
    InspectorFieldGroup,
    InspectorInputField,
} from "../inspector/index.ts";
import { PanelSection } from "../panel/index.ts";
import {
    alignShapes,
    clearStart,
    cropPicture,
    distributeShapes,
    exportShapes,
    openPicture,
    OUTLINES,
    replacePicture,
    resetPictureSize,
    setStart,
    snapToGrid,
    styleAlign,
    styleColor,
    styleDash,
    styleFill,
    styleFont,
    styleStroke,
    styleText,
    swapShapeSides,
    TOOLS,
    uncropPictures,
    useTool,
} from "./action.ts";
import { CANVAS_TOOLS, CanvasOutline } from "./state.ts";

/** Render the buttons lining up and spreading out several selected shapes. */
export function CanvasAlignActions(): JSX.Element {
    return (
        <InspectorActions>
            <ActionChoiceButtons action={alignShapes} />
            <ActionChoiceButtons action={distributeShapes} />
        </InspectorActions>
    );
}

/** Render the buttons that change the selected pictures. */
export function CanvasPictureActions(): JSX.Element {
    return (
        <InspectorActions>
            <ActionButton action={cropPicture} variant="ghost" size="sm" isIconOnly />
            <ActionButton action={uncropPictures} variant="ghost" size="sm" isIconOnly />
            <ActionButton action={resetPictureSize} variant="ghost" size="sm" isIconOnly />
            <ActionButton action={replacePicture} variant="ghost" size="sm" isIconOnly />
            <ActionButton action={openPicture} variant="ghost" size="sm" isIconOnly />
            <ActionButton action={downloadItem} variant="ghost" size="sm" isIconOnly />
        </InspectorActions>
    );
}

/** Render the button swapping the width and height of the selected shapes. */
export function CanvasSwapAction(): JSX.Element {
    return <ActionButton action={swapShapeSides} variant="secondary" size="sm" isIconOnly />;
}

/** Render the button that snaps shapes to the grid while they move. */
export function CanvasSnapAction(): JSX.Element {
    return <ActionButton action={snapToGrid} variant="ghost" size="sm" isIconOnly />;
}

/** Render how a person sets where the canvas opens, while they may. */
export function CanvasStartSection(): JSX.Element {
    const own = useAction(() => ({ action: setStart, isFollowed: false }));

    return (
        <Show when={own.isEnabled()}>
            <PanelSection label={t.context("label")`start view`} icon="scan" add={null}>
                <InspectorActions>
                    <ActionButton action={setStart} icon="scan" variant="ghost" size="sm" />
                    <ActionButton action={clearStart} variant="ghost" size="sm" isIconOnly />
                </InspectorActions>
            </PanelSection>
        </Show>
    );
}

/** Render how a person saves the canvas as a file: its format, and whether its backdrop shows. */
export function CanvasExportSection(): JSX.Element {
    // keep the choices for the next export
    const action: Action = exportShapes;
    const own = useAction(() => ({ action, isFollowed: false }));
    const [values, setValues] = createSignal<JsonObject>({ format: "png", background: true });

    return (
        <Show when={own.isEnabled()}>
            <PanelSection label={t.context("label")`export`} icon="download" add={null}>
                <InspectorFieldGroup>
                    <For each={action.inputs}>
                        {(input) => (
                            <InspectorInputField
                                input={input}
                                values={[values()[input.name] ?? null]}
                                onValueChange={(value) =>
                                    setValues((before) => ({ ...before, [input.name]: value }))
                                }
                            />
                        )}
                    </For>
                    <ActionButton
                        action={action}
                        given={values()}
                        variant="secondary"
                        size="sm"
                        isIconOnly
                    />
                </InspectorFieldGroup>
            </PanelSection>
        </Show>
    );
}

/** Render the inspector of the tool in hand while it draws the next shape, else its children. */
export function CanvasToolInspector(properties: {
    /** The inspector of what is selected, or of the canvas. */
    readonly children: JSX.Element;
}): JSX.Element {
    // show the tool where nothing is selected and it draws in a color
    const selection = useSelection();
    const colored = useAction(() => ({ action: styleColor, isFollowed: false }));
    const isShown = createMemo(() => selection.items().length === 0 && colored.isEnabled());

    return (
        <Show when={isShown()} fallback={properties.children}>
            <ToolHeader />
            <Inspector>
                <ToolLook />
            </Inspector>
        </Show>
    );
}

/** Render the icon and the title of the tool in hand, a box by its outline. */
function ToolHeader(): JSX.Element {
    // read the tool that the canvas tells
    const locale = useLocale();
    const actions = useActions();
    const valueOf = (name: string) => {
        const input = present(
            useTool.inputs.find((each) => each.name === name),
            `the input '${name}' of a tool`,
        );

        return actions.current(useTool, input, null)?.[0];
    };
    const shown = createMemo(() => {
        const tool = CANVAS_TOOLS.find((each) => each === valueOf("tool"));
        const outline = CanvasOutline.options.find((each) => each === valueOf("outline"));

        return tool === "box" && outline !== undefined ? OUTLINES[outline] : tool && TOOLS[tool];
    });

    return (
        <FrameHeader>
            <Show when={shown()}>
                {(tool) => (
                    <>
                        <HeaderIcon>
                            <Icon icon={tool().icon} />
                        </HeaderIcon>
                        <HeaderTitle>{locale().render(tool().title)}</HeaderTitle>
                    </>
                )}
            </Show>
        </FrameHeader>
    );
}

/** Render each part of the look that the tool draws, in the sections of a shape. */
function ToolLook(): JSX.Element {
    // read which parts the tool draws
    const filled = useAction(() => ({ action: styleFill, isFollowed: false }));
    const stroked = useAction(() => ({ action: styleStroke, isFollowed: false }));
    const lettered = useAction(() => ({ action: styleFont, isFollowed: false }));
    const aligned = useAction(() => ({ action: styleAlign, isFollowed: false }));

    return (
        <div>
            {/* Color, with the line of a shape that has one */}
            <PanelSection
                label={stroked.isEnabled() ? t.context("label")`stroke` : t.context("label")`color`}
                icon="pencil"
                add={null}
            >
                <InspectorFieldGroup>
                    <InspectorActionField action={styleColor} />
                    <InspectorActionField action={styleStroke} />
                    <InspectorActionField action={styleDash} />
                </InspectorFieldGroup>
            </PanelSection>

            {/* Fill */}
            <Show when={filled.isEnabled()}>
                <PanelSection label={t.context("label")`fill`} icon="paint-bucket" add={null}>
                    <InspectorFieldGroup>
                        <InspectorActionField action={styleFill} />
                    </InspectorFieldGroup>
                </PanelSection>
            </Show>

            {/* Text */}
            <Show when={lettered.isEnabled()}>
                <PanelSection label={t.context("label")`text`} icon="type" add={null}>
                    <InspectorFieldGroup>
                        <InspectorActionField action={styleFont} />
                        <InspectorActionField action={styleText} />
                    </InspectorFieldGroup>
                    <Show when={aligned.isEnabled()}>
                        <InspectorFieldGroup>
                            <InspectorActionField action={styleAlign} />
                        </InspectorFieldGroup>
                    </Show>
                </PanelSection>
            </Show>
        </div>
    );
}
