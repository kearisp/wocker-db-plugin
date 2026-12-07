import type {Readable, Writable} from "stream";


export type ToolIO = {
    stdin?: Readable;
    stdout: Writable;
    stderr: Writable;
};
