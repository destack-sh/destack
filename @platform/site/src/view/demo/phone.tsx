import { t } from "@destack/locale";
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";
import { color, radius, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { Icon } from "@destack/ui/icon";
import { createSignal, useLocale } from "@destack/view";
import { browserStyles } from "../home/figure/browser";
import { useDemo } from "./demo";
import type { Task } from "./object";
import { TaskList } from "./tasks";

/** Draw a phone on your tasks, which follow the browser beside unless the phone is offline. */
export function Phone() {
    // write the time as the phone's clock shows it
    const demo = useDemo();
    const locale = useLocale();
    const time = () =>
        locale().date(demo().story.now, {
            hour: "numeric",
            minute: "2-digit",
            timeZone: demo().story.zone,
        });

    // keep the tasks as they were while offline
    const [kept, setKept] = createSignal<readonly Task[] | undefined>(undefined);
    const isOnline = () => kept() === undefined;
    const tasks = () => kept() ?? demo().space.tasks.all();

    return (
        <div data-component="Phone" {...style.attrs(styles.phone)}>
            <div data-component="SitePage" {...style.attrs(browserStyles.viewport, styles.screen)}>
                <div {...style.attrs(styles.app)}>
                    {/* Clock and signal */}
                    <div {...style.attrs(text.xs, styles.status)}>
                        <span>{time()}</span>
                        <button
                            type="button"
                            data-note="signal"
                            aria-pressed={isOnline() ? "true" : "false"}
                            onClick={() => setKept(isOnline() ? tasks() : undefined)}
                            {...style.attrs(text.xs, state.focus, styles.signal)}
                        >
                            <Icon icon={isOnline() ? "wifi" : "wifi-off"} size={14} />
                            {locale().render(
                                isOnline()
                                    ? t.context("label")`online`
                                    : t.context("label")`offline`,
                            )}
                        </button>
                    </div>

                    {/* Tasks */}
                    <span {...style.attrs(text.lg, styles.title)}>
                        {locale().render(t.context("title")`All tasks`)}
                    </span>
                    <TaskList tasks={tasks()} />

                    {/* Bar */}
                    <div {...style.attrs(styles.bar)}>
                        <Icon icon="layout-grid" />
                        <Icon icon="search" />
                        <Icon icon="house" />
                        <Icon icon="settings" />
                    </div>
                </div>
            </div>
        </div>
    );
}

/** The styles of the phone. */
const styles = style.create({
    phone: {
        backgroundColor: color.foreground,
        blockSize: "100%",
        borderRadius: "2.5rem",
        boxSizing: "border-box",
        display: "grid",
        inlineSize: "min(100%, 19rem)",
        justifySelf: "center",
        minBlockSize: 0,
        minInlineSize: 0,
        padding: "0.5rem",
    },
    screen: {
        backgroundColor: color.background,
        borderRadius: "2rem",
        color: color.foreground,
        gridRow: "1",
    },
    app: {
        blockSize: "100%",
        display: "grid",
        gridTemplateRows: "auto auto minmax(0, 1fr) auto",
    },
    status: {
        alignItems: "center",
        display: "flex",
        fontWeight: weight.medium,
        justifyContent: "space-between",
        paddingBlockStart: space[3],
        paddingInline: space[6],
    },
    signal: {
        alignItems: "center",
        backgroundColor: "transparent",
        borderRadius: radius.full,
        borderWidth: 0,
        color: "inherit",
        cursor: "pointer",
        display: "inline-flex",
        fontWeight: "inherit",
        gap: space[1],
        padding: 0,
    },
    title: {
        fontWeight: weight.semibold,
        paddingBlockStart: space[4],
        paddingInline: space[4],
    },
    bar: {
        borderBlockStartColor: color.border,
        borderBlockStartStyle: "solid",
        borderBlockStartWidth: stroke.border,
        color: color.mutedForeground,
        display: "flex",
        justifyContent: "space-around",
        paddingBlock: space[3],
    },
});
