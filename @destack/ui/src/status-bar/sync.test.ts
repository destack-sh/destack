import { expect, test } from "@destack/test";
import { ActionRegistry } from "@destack/view";
import { dismissRefusal } from "./sync.tsx";

/** A refused change's mutation id. */
const REFUSED = "019f7480-0000-7000-8000-000000000001";

test("offer dismiss only with the refusal a row gives", async () => {
    // handle dismissing on the page, as the sync status does
    const actions = new ActionRegistry();
    const dismissed: string[] = [];
    actions.handle(dismissRefusal, { run: ({ values: { id } }) => void dismissed.push(id) });

    // list the page's actions, then run dismiss as a row does
    const listed = actions.actions(null).map(({ name }) => name);
    await actions.run(dismissRefusal, null, { id: REFUSED });

    // expect nothing to dismiss on the page itself, and the row's refusal dismissed
    expect({ listed, dismissed }).toEqual({ listed: [], dismissed: [REFUSED] });
});
