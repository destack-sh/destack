import { defineHandler } from "../declare/handler.ts";
import { refuseInput } from "../error/error.ts";
import { link } from "./link.ts";

/** Link an object to an address. */
export default defineHandler(link, {
    unlink: {
        // keep a mention or an embed, which the object's text owns
        handle: (call, next) => {
            const { kind } = call.target;
            if (kind === "mention" || kind === "embed") {
                throw refuseInput({ kind }, [
                    { path: ["kind"], message: "a kind people add, not one from text" },
                ]);
            }

            return next(call);
        },
    },
});
