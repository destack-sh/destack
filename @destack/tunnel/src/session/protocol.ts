import { BearerProtocol, REFUSAL_PROTOCOL, type WebSocketUpgrade } from "@destack/environment";
import { Format, type FormatProtocol, schema } from "@destack/schema";

/** The format of a machine's tunnel, offered and selected as a WebSocket subprotocol. */
export const SESSION_FORMAT = new Format("@destack/tunnel", "session", { current: 1, oldest: 1 });

/** The text message a machine probes its tunnel's liveness with. */
export const PING_MESSAGE = "ping";

/** The text message the relay answers a liveness probe with. */
export const PONG_MESSAGE = "pong";

/** The subprotocols a machine opens its tunnel with. */
export const TunnelProtocol = {
    /** List the tunnel formats, the refusal subprotocol and the bearer token a machine offers. */
    offer(token: string): string[] {
        return [...SESSION_FORMAT.protocols, REFUSAL_PROTOCOL, BearerProtocol.write(token)];
    },

    /** Select the tunnel format among an upgrade's offers, refusing one without it. */
    select(upgrade: WebSocketUpgrade): FormatProtocol {
        return SESSION_FORMAT.select(upgrade.protocols);
    },

    /** Read the bearer token an upgrade offers. */
    token(upgrade: WebSocketUpgrade): string | undefined {
        return BearerProtocol.read(upgrade.request.headers);
    },
};

/** The answer to a machine's renewal: its name and when its new token lapses. */
export const Renewal = schema
    .object({
        /** The name the relay routes to the machine, such as `laptop--florian.destack.computer`. */
        name: schema.string().min(1),
        /** When the renewed token lapses, in UTC epoch milliseconds. */
        lapsesAt: schema.number().int(),
    })
    .strip();
/** The answer to a machine's renewal. */
export type Renewal = schema.Infer<typeof Renewal>;
