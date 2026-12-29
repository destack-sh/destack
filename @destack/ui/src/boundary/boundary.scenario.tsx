import { Failure } from "@destack/error";
import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { width } from "@destack/theme/tokens.stylex";
import { Item, ItemActions, ItemContent, ItemTitle } from "../item/index.ts";
import { Stack } from "../stack/index.ts";
import { BoundaryFailure } from "./boundary.tsx";

/** The styles of the scenarios. */
const styles = style.create({
    panel: { width: width.popover },
});

/** A region the space refuses beside one that draws. */
export const boundaryRefusal = defineScenario({
    of: BoundaryFailure,
    name: "refusal",
    render: () => (
        <Stack space="2">
            <BoundaryFailure failure={Failure.http("FORBIDDEN", "refused")} retry={() => {}} />
            <span>Inbox</span>
        </Stack>
    ),
});

/** A failure across a panel, and at the end of a row. */
export const boundaryRoom = defineScenario({
    of: BoundaryFailure,
    name: "room",
    render: () => (
        <Stack space="2" xstyle={styles.panel}>
            {/* Failure without a retry */}
            <BoundaryFailure failure={Failure.http("SERVICE_UNAVAILABLE", "down")} retry={null} />

            {/* Row with a failed end */}
            <Item size="sm">
                <ItemContent>
                    <ItemTitle>Inbox</ItemTitle>
                </ItemContent>
                <ItemActions>
                    <BoundaryFailure
                        failure={Failure.http("INTERNAL_SERVER_ERROR", "broken")}
                        retry={() => {}}
                    />
                </ItemActions>
            </Item>
        </Stack>
    ),
});
