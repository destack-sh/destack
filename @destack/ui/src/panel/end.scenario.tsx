import { defineScenario } from "@destack/scenario";
import { Icon } from "../icon/index.ts";
import { PanelMenuEnd } from "./end.tsx";
import { PanelContent, PanelMenu, PanelMenuButton, PanelMenuItem } from "./panel.tsx";

/** Center a dot and a number on one line. */
export const panelMenuEndBadges = defineScenario({
    of: PanelMenuEnd,
    name: "badges",
    render: () => (
        <PanelContent>
            <PanelMenu>
                <PanelMenuItem>
                    <PanelMenuButton>
                        <Icon icon="file-text" />
                        Launch
                        <PanelMenuEnd presences={[]} badge={{ count: 0, isUrgent: false }} />
                    </PanelMenuButton>
                </PanelMenuItem>
                <PanelMenuItem>
                    <PanelMenuButton>
                        <Icon icon="file-text" />
                        Groceries
                        <PanelMenuEnd presences={[]} badge={{ count: 1, isUrgent: false }} />
                    </PanelMenuButton>
                </PanelMenuItem>
                <PanelMenuItem>
                    <PanelMenuButton>
                        <Icon icon="file-text" />
                        Rent
                        <PanelMenuEnd presences={[]} badge={{ count: 3, isUrgent: true }} />
                    </PanelMenuButton>
                </PanelMenuItem>
                <PanelMenuItem>
                    <PanelMenuButton>
                        <Icon icon="file-text" />
                        Ideas
                        <PanelMenuEnd presences={[]} badge={undefined} count={12} />
                    </PanelMenuButton>
                </PanelMenuItem>
            </PanelMenu>
        </PanelContent>
    ),
});
