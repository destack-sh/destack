import * as style from "@destack/style";
import { Icon } from "@destack/ui/icon";
import moon from "@destack/icon/phosphor/moon";
import sun from "@destack/icon/phosphor/sun";
import { Button } from "@destack/ui/button";
import { useActions } from "@destack/view";
import type { LocalAppearance } from "@destack/view/document";
import { appearance } from "@destack/view/setting";

/** Switch between light and dark, following the system until switched, kept for next visit. */
export function AppearanceToggle(properties: { appearance: LocalAppearance }) {
    // read the appearance a switch turns to, and turn to it by the setting's action
    const actions = useActions();
    const target = () => (properties.appearance.resolvedAppearance() === "dark" ? "light" : "dark");

    return (
        <Button
            isIconOnly
            variant="ghost"

            aria-label={`Switch to the ${target()} appearance`}
            onClick={(event) =>
                actions.start(appearance.action, event.currentTarget, { value: target() })
            }
        >
            <Icon icon={target() === "dark" ? moon : sun} xstyle={styles.icon} />
        </Button>
    );
}

/** The toggle icon, at the size of the top bar's other tools. */
const styles = style.create({
    icon: {
        width: "20px",
        height: "20px",
    },
});
