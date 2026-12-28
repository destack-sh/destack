import { defineHandler } from "@destack/object";
import { factor } from "./factor.ts";
import { recoveryCode } from "./recovery-code.ts";
import { securityEvent } from "./security-event.ts";

/** Add and delete factors, recording each change for an email to their person. */
export default defineHandler(factor, {
    create: async (call, next) => {
        const { kind, title } = call.input;
        await call.mutate(call.self, [
            securityEvent.call("create", {
                ...securityEvent.in(call.scope),
                kind: `${kind}-added`,
                title,
            }),
        ]);

        return next();
    },
    delete: async (call, next) => {
        // read the person's other factor and their recovery codes
        const { scope, id, kind, title } = call.target;
        const other = await call.read(factor).findFirst({ where: { scope, id: { ne: id } } });
        const codes = await call.read(recoveryCode).findMany({ where: { scope } });

        // delete the recovery codes with the last factor
        const spent = other === undefined ? codes : [];
        await call.mutate(call.self, [
            ...spent.map((row) => recoveryCode.call("delete", recoveryCode.target(row))),
            securityEvent.call("create", {
                ...securityEvent.in(scope),
                kind: `${kind}-removed`,
                title,
            }),
        ]);

        return next();
    },
});
