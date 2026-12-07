import {Writable} from "stream";
import {ToolCommand} from "../types/ToolCommand";
import {ToolContainer} from "../types/ToolContainer";
import {runTool} from "./runTool";


export const captureTool = async (container: ToolContainer, command: ToolCommand): Promise<string> => {
    const chunks: Buffer[] = [],
          errors: Buffer[] = [];

    const collect = (target: Buffer[]) => new Writable({
        write: (chunk: Buffer, _encoding, callback) => {
            target.push(chunk);
            callback();
        }
    });

    const code = await runTool(container, command, {
        stdout: collect(chunks),
        stderr: collect(errors)
    });

    if(code !== 0) {
        throw new Error(Buffer.concat(errors).toString().trim() || `${command.cmd[0]} failed with exit code ${code}`);
    }

    return Buffer.concat(chunks).toString();
};
