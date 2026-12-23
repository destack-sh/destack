import { defineHandler } from "../declare/handler.ts";
import { favorite } from "./favorite.ts";

/** Order favorites. */
export default defineHandler(favorite, {
    create: {
        handle: async (call, next) => {
            // answer an existing star, or star the object
            const { object } = call.input;
            const [existing] = await call.read(call.object).findMany({
                where: {
                    object: {
                        packageId: object.packageId,
                        type: object.type,
                        scope: object.scope,
                        id: object.id,
                    },
                    owner: { id: call.caller.subject.id },
                },
            });

            return existing ?? next(call);
        },
    },
});
