import { JSON_RPC_ERRORS } from "../protocol/protocol.ts";
import type { McpServer } from "../server/server.ts";

/** Line-delimited JSON-RPC stdio transport for local MCP clients (`destack mcp`). */
export class StdioTransport {
    /** The MCP server handling each JSON-RPC message. */
    readonly #server: McpServer;
    /** Write one UTF-8 line to stdout. */
    readonly #write: (line: string) => void | Promise<void>;

    /** Create a stdio transport writing JSON-RPC responses through `write`. */
    constructor(server: McpServer, write: (line: string) => void | Promise<void>) {
        this.#server = server;
        this.#write = write;
    }

    /** Process one newline-delimited input line and write any JSON-RPC response line. */
    async processLine(line: string): Promise<void> {
        // ignore blank lines
        const trimmed = line.trim();
        if (trimmed.length === 0) {
            return;
        }

        // parse JSON and dispatch to the MCP server
        let parsed: unknown;
        try {
            parsed = JSON.parse(trimmed);
        } catch {
            await this.#write(
                `${JSON.stringify({
                    jsonrpc: "2.0",
                    id: null,
                    error: { code: JSON_RPC_ERRORS.parseError, message: "invalid JSON line" },
                })}\n`,
            );

            return;
        }
        const response = await this.#server.handle(parsed);
        if (response !== undefined) {
            await this.#write(`${JSON.stringify(response)}\n`);
        }
    }

    /** Read newline-delimited JSON-RPC messages from a byte stream until EOF or abort. */
    async serve(input: ReadableStream<Uint8Array>, signal?: AbortSignal): Promise<void> {
        await StdioTransport.readLines(input, (line) => this.processLine(line), signal);
    }

    /** Read UTF-8 lines from a byte stream and invoke `onLine` for each line. */
    static async readLines(
        input: ReadableStream<Uint8Array>,
        onLine: (line: string) => void | Promise<void>,
        signal?: AbortSignal,
    ): Promise<void> {
        // decode incoming bytes and dispatch each complete line
        const decoder = new TextDecoder();
        const reader = input.getReader();
        let buffer = "";
        try {
            for (;;) {
                if (signal?.aborted === true) {
                    break;
                }
                const { done, value } = await reader.read();
                if (done) {
                    break;
                }
                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split("\n");
                buffer = lines.pop() ?? "";
                for (const line of lines) {
                    await onLine(line);
                }
            }

            // flush any trailing line without a final newline
            if (buffer.trim().length > 0) {
                await onLine(buffer);
            }
        } finally {
            reader.releaseLock();
        }
    }
}
