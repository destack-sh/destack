import type { Simulation } from "@destack/environment/simulation";
import { Failure } from "@destack/error";

/** Ask for a code, waiting as long as each refusal says before asking again. */
export async function requestCode<Sent>(
    ask: () => Promise<Sent>,
    world: Pick<Simulation, "sleep">,
): Promise<Sent> {
    try {
        return await ask();
    } catch (error) {
        // pass on any refusal but the limit of an email's codes
        const { reason, retryAfter } = Failure.of(error);
        if (reason !== "CODE_RATE_EXHAUSTED" || retryAfter === undefined) {
            throw error;
        }

        // ask again once the email gets another code
        await world.sleep(retryAfter);

        return await requestCode(ask, world);
    }
}
