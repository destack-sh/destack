import { media } from "@destack/style/media.stylex";
import { color, font, weight } from "@destack/theme/tokens.stylex";
import * as style from "@destack/style";
import { Button } from "@destack/ui/button";
import { Icon } from "@destack/ui/icon";
import { Mark } from "@destack/ui/mark";

import { t } from "@destack/locale";
import { useLocale } from "@destack/view";
import { Start } from "../install/start";
import { lattice } from "./lattice.stylex";
import { measure } from "./measure.stylex";
import { LanguagePicker } from "./language";
import { LookMenu } from "./look";
import { type Destination, discord, github, home } from "./navigation";
import { typography } from "./type";

/** Render the bar over every page: the mark home and the community, then the settings and start. */
export function TopBar() {
    const locale = useLocale();

    return (
        <header {...style.attrs(styles.root)}>
            <div {...style.attrs(lattice.span, styles.bar)}>
                <div {...style.attrs(styles.content)}>
                    {/* the mark and the wordmark home, then the community */}
                    <div {...style.attrs(styles.tools)}>
                        <a
                            href={home.href}
                            aria-label={locale().render(t.context("label")`Destack home`)}
                            {...style.attrs(styles.home)}
                        >
                            <Mark xstyle={styles.mark} />
                            <span {...style.attrs(typography.control, styles.wordmark)}>
                                destack
                            </span>
                        </a>
                        <SocialLink destination={github} />
                        <SocialLink destination={discord} />
                    </div>

                    {/* the language, the theme and the ways to start */}
                    <div {...style.attrs(styles.tools)}>
                        <LanguagePicker />
                        <LookMenu />
                        <span {...style.attrs(styles.start)}>
                            <Start />
                        </span>
                    </div>
                </div>
            </div>
        </header>
    );
}

/** Draw a place off the site as an icon button. */
function SocialLink(properties: { destination: Destination }) {
    return (
        <a
            href={properties.destination.href}
            aria-label={properties.destination.label}
            title={properties.destination.label}
            rel="external noopener noreferrer"
            target="_blank"
            {...style.attrs(Button.styles({ variant: "ghost", isIconOnly: true }), styles.social)}
        >
            <Icon icon={properties.destination.icon} xstyle={styles.tool} />
        </a>
    );
}

/** The top bar styles. */
const styles = style.create({
    root: {
        color: color.foreground,
        paddingBlock: measure.gap,
        position: "relative",
        width: "100%",
        zIndex: 10,
    },
    bar: {
        fontFamily: font.text,
        height: measure.bar,
    },
    content: {
        alignItems: "center",
        display: "flex",
        gridColumn: "1 / -1",
        justifyContent: "space-between",
        minWidth: 0,
        paddingInline: { default: measure.inset, [media.maxMd]: "0.5rem" },
    },
    home: {
        alignItems: "center",
        columnGap: "0.5rem",
        display: "flex",
        marginInlineEnd: { default: "0.75rem", [media.maxMd]: "0.25rem" },
        textDecorationLine: "none",
    },
    wordmark: {
        color: color.foreground,
        fontWeight: weight.semibold,
    },
    mark: {
        blockSize: "1.5rem",
        inlineSize: "1.5rem",
    },
    tools: {
        alignItems: "center",
        columnGap: "0.25rem",
        display: "flex",
    },
    start: { marginInlineStart: "0.5rem" },
    social: { color: color.foreground },
    tool: {
        height: "20px",
        width: "20px",
    },
});
