import { WorkloadPath } from "@destack/package";
import { schema } from "@destack/schema";
import { Answer, ObjectHandlerRequest } from "../handler/record.ts";
import {
    SOCKET_HEADER,
    SOCKET_INSTANCE_HEADER,
    SocketAcceptance,
    SocketDescription,
} from "./socket.ts";
import {
    CLIENT_HEAD_HEADER,
    PARTITION_HEADER,
    ROUTE_HEADER,
    WorkloadReady,
    WorkloadRefusal,
    WorkloadStart,
} from "./start.ts";

/** A side of the workload protocol: the host, or the runner. */
export type WorkloadSide = "host" | "runner";

/** A request of the workload protocol: its sender, its path, its body and its answer. */
export interface WorkloadMethod {
    /** The side that sends it. */
    readonly from: WorkloadSide;
    /** The path it is sent at. */
    readonly path: string;
    /** Its JSON body, null for a body the protocol passes on as it is or for none. */
    readonly body: schema.Schema | null;
    /** Its JSON answer, null for an answer the protocol passes on as it is. */
    readonly answer: schema.Schema | null;
}

/** The requests of the workload protocol, which WORKLOAD_FORMAT covers. */
export const WORKLOAD_METHODS = {
    /** Start the workload: the host offers its format, the runner answers its own or refuses. */
    start: {
        from: "host",
        path: WorkloadPath.start,
        body: WorkloadStart,
        answer: schema.union([WorkloadReady, WorkloadRefusal]),
    },
    /** Drain the workload of the request's secret and forget its start. */
    stop: { from: "host", path: WorkloadPath.stop, body: null, answer: null },
    /** Ring the instance's alarm, with a body the host's runtime defines. */
    alarm: { from: "host", path: WorkloadPath.alarm, body: null, answer: null },

    /** Run one handler of a call. */
    handler: {
        from: "host",
        path: WorkloadPath.handler,
        body: ObjectHandlerRequest,
        answer: Answer,
    },
    /** Render a view as its visitor, with a body the view package defines, answering the page. */
    view: { from: "host", path: WorkloadPath.view, body: schema.json(), answer: null },
    /** Hand a host socket's message or close to its instance, below the path. */
    socket: { from: "host", path: WorkloadPath.socket, body: null, answer: null },

    /** Read a file of the build through the host, below the path. */
    build: { from: "runner", path: WorkloadPath.build, body: null, answer: null },
    /** Call an address through the host as the installation, below the path. */
    egress: { from: "runner", path: WorkloadPath.egress, body: null, answer: null },
} as const satisfies Readonly<Record<string, WorkloadMethod>>;

/** The headers of the workload protocol, which WORKLOAD_FORMAT covers, each with its value. */
export const WORKLOAD_HEADERS = {
    /** The route of a request a machine routed by hostname. */
    route: { header: ROUTE_HEADER, value: schema.string() },
    /** The partition of the installation a call goes to. */
    partition: { header: PARTITION_HEADER, value: schema.string() },
    /** The head of the client's request a front door hands on. */
    clientHead: { header: CLIENT_HEAD_HEADER, value: schema.string() },
    /** A host socket beside its event, or an instance's acceptance of an upgrade. */
    socket: { header: SOCKET_HEADER, value: schema.union([SocketDescription, SocketAcceptance]) },
    /** The instance whose socket a relayed upgrade opens. */
    socketInstance: { header: SOCKET_INSTANCE_HEADER, value: schema.string() },
} as const;
