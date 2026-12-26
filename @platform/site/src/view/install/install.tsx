import { media } from "@destack/style/media.stylex";
import { color, font, stroke, swatch } from "@destack/theme/tokens.stylex";
import * as style from "@destack/style";
import { createSignal, type JSX, Show } from "@destack/view";
import { writeClipboard } from "@destack/view/primitives/clipboard";
import { Timeout } from "@destack/view/primitives/timer";

import { installCommand } from "../content/site";
import { press } from "../layout/press";
import { type Download, type System, systems } from "./catalog";
import { createDownloads } from "./download";
import { Icon } from "@destack/ui/icon";
import { typeScale } from "../layout/type.stylex";
import { typography } from "../layout/type";
import { brand } from "../brand";
import { surfaces } from "@destack/theme/surface.stylex";

/** How long a field tells what came of a press, long enough to read it. */
const TOLD_MILLISECONDS = 3000;

/** What a field says under each icon of its key, its text at rest. */
const OUTCOMES = {
    copy: undefined,
    check: "Copied",
    "triangle-exclamation-point": "Not copied",
} as const;

/** The detected system and published build the download field shows. */
type Desktop = Pick<ReturnType<typeof createDownloads>, "system" | "selected">;

/** A way to install: its name, and its field drawn as the one control that installs. */
type Way = { name: () => string; field: () => JSX.Element };

/** Draw a field's key: the icon at its end that says what pressing the field does. */
function Key(properties: { children: JSX.Element }) {
    return (
        <span aria-hidden="true" {...style.attrs(styles.key)}>
            {properties.children}
        </span>
    );
}

/** Download the published build for this machine, or say why none fits. */
function DownloadField(properties: { system: System | undefined; download: Download | undefined }) {
    // explain a missing build: none for this system yet, or none for phones and tablets
    const missing = () =>
        properties.system === undefined
            ? `Destack Desktop runs on ${systems}`
            : `No ${properties.system} build yet`;

    return (
        <Show
            when={properties.download}
            fallback={
                <span
                    aria-disabled="true"
                    title={missing()}
                    {...style.attrs(press.key, styles.field, styles.unavailable)}
                >
                    <Product />
                    <span {...style.attrs(typography.control, styles.soon)}>
                        {properties.system === undefined ? "Desktop" : "Soon"}
                    </span>
                </span>
            }
        >
            {(download) => (
                <a
                    href={download().url}
                    aria-label={`Download ${download().file} for ${download().label}`}
                    title={`Destack ${download().version} for ${download().label}`}
                    {...style.attrs(press.key, styles.field)}
                >
                    <span {...style.attrs(styles.text)}>
                        <img alt="" src={brand.iconRounded} {...style.attrs(styles.icon)} />
                        {download().file}
                        <span {...style.attrs(styles.meta)}> · {megabytesOf(download().size)}</span>
                    </span>
                    <Key>
                        <Icon icon="download" size={16} />
                    </Key>
                </a>
            )}
        </Show>
    );
}

/** Write a download's length in whole megabytes, as macOS counts them. */
function megabytesOf(bytes: number): string {
    return `${Math.round(bytes / 1_000_000)} MB`;
}

/** Draw the desktop app's icon and name. */
function Product() {
    return (
        <span {...style.attrs(typography.control, styles.product)}>
            <img alt="" src={brand.iconRounded} {...style.attrs(styles.icon)} />
            Destack Desktop
        </span>
    );
}

/** Copy a text from the whole field, and show on its key for a moment what came of it. */
function CopyField(properties: { name: string; text: string; children: JSX.Element }) {
    // copy the text and show for a moment whether the browser copied or refused it
    const [icon, setIcon] = createSignal<keyof typeof OUTCOMES>("copy", { ownedWrite: true });
    const timeout = new Timeout();
    const tell = (next: keyof typeof OUTCOMES): void => {
        setIcon(next);
        timeout.set(() => setIcon("copy"), TOLD_MILLISECONDS);
    };
    const copy = (): void => {
        void writeClipboard(properties.text).then(
            () => tell("check"),
            () => tell("triangle-exclamation-point"),
        );
    };

    return (
        <button
            type="button"
            aria-label={`Copy ${properties.name}`}
            title={OUTCOMES[icon()] ?? properties.text}
            onClick={copy}
            {...style.attrs(press.key, styles.field)}
        >
            {properties.children}
            <Key>
                <Icon icon={icon()} size={16} />
            </Key>
        </button>
    );
}

/** Offer the agent prompt as one field that copies itself. */
function AgentField(properties: { prompt: string }) {
    return (
        <CopyField name="prompt" text={properties.prompt}>
            <span {...style.attrs(styles.text)}>
                <span {...style.attrs(styles.prompt)}>&gt; </span>
                {properties.prompt}
            </span>
        </CopyField>
    );
}

/** Offer the install command as one field that copies itself. */
function TerminalField() {
    return (
        <CopyField name="command" text={installCommand}>
            <code {...style.attrs(styles.text)}>
                <span {...style.attrs(styles.prompt)}>$ </span>
                {installCommand}
            </code>
        </CopyField>
    );
}

/** Build the three ways to install, the agent prompt listing the tools you picked. */
function waysOf(prompt: string, desktop: Desktop): readonly Way[] {
    return [
        {
            name: () => "ask your agent",
            field: () => <AgentField prompt={prompt} />,
        },
        {
            name: () => {
                const system = desktop.system();

                return system === undefined ? "download desktop" : `download for ${system}`;
            },
            field: () => <DownloadField system={desktop.system()} download={desktop.selected()} />,
        },
        {
            name: () => "install via terminal",
            field: () => <TerminalField />,
        },
    ];
}

/** Show the three ways to install stacked, for the menu every page opens from its top bar. */
export function InstallList(properties: { prompt: string; xstyle?: style.Styles }) {
    // detect this machine's system and its published build once for the download field
    const desktop = createDownloads();

    return (
        <ul {...style.attrs(styles.list, properties.xstyle)}>
            {waysOf(properties.prompt, desktop).map((way) => (
                <li {...style.attrs(styles.item)}>
                    <span {...style.attrs(typography.label, styles.title)}>{way.name()}</span>
                    {way.field()}
                </li>
            ))}
        </ul>
    );
}

/** The install styles. */
const styles = style.create({
    title: {
        alignItems: "baseline",
        color: `color-mix(in srgb, ${color.foreground} 55%, transparent)`,
        display: "flex",
    },
    field: {
        alignItems: "center",
        backgroundColor: {
            default: surfaces.ground,
            ":hover": { default: null, [media.hover]: color.muted },
        },
        borderColor: `color-mix(in srgb, ${color.foreground} 16%, transparent)`,
        borderStyle: "solid",
        borderWidth: stroke.border,
        boxSizing: "border-box",
        color: "inherit",
        cursor: "pointer",
        display: "flex",
        font: "inherit",
        gap: "0.75rem",
        height: "3rem",
        minWidth: 0,
        paddingInlineStart: "1rem",
        paddingInlineEnd: "0.375rem",
        textAlign: "start",
        textDecorationLine: "none",
        width: "100%",
    },
    list: {
        display: "grid",
        listStyle: "none",
        margin: 0,
        padding: 0,
        rowGap: "1rem",
        maxWidth: "100%",
        width: "min(26rem, calc(100vw - 2rem))",
    },
    item: {
        display: "grid",
        gap: "0.5rem",
    },
    unavailable: {
        backgroundColor: "transparent",
        boxShadow: "none",
        borderStyle: "dashed",
        cursor: "default",
        transform: "none",
    },
    soon: {
        paddingInline: "0.625rem",
    },
    product: {
        alignItems: "center",
        display: "flex",
        flexGrow: 1,
        gap: "0.625rem",
        minWidth: 0,
        whiteSpace: "nowrap",
    },
    icon: {
        display: "inline-block",
        flexShrink: 0,
        height: "1.25rem",
        marginInlineEnd: "0.5rem",
        verticalAlign: "-0.3125rem",
        width: "1.25rem",
    },
    meta: {
        color: `color-mix(in srgb, ${color.foreground} 55%, transparent)`,
    },
    text: {
        flexGrow: 1,
        fontFamily: font.code,
        fontSize: typeScale.small,
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    prompt: {
        color: swatch.accentSolid,
    },
    key: {
        alignItems: "center",
        borderRadius: "6px",
        display: "inline-flex",
        flexShrink: 0,
        height: "2.25rem",
        justifyContent: "center",
        width: "2.25rem",
    },
});
