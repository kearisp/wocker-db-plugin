import {ToolCommand} from "../types/ToolCommand";
import {ToolContainer} from "../types/ToolContainer";
import {ToolIO} from "../types/ToolIO";


/**
 * No TTY: with one Docker sends stdout and stderr as one stream, so messages of the tool would end up in a dump,
 * and turns "\n" into "\r\n".
 */
export const runTool = async (container: ToolContainer, command: ToolCommand, io: ToolIO): Promise<number> => {
    const exec = await container.exec({
        Cmd: command.cmd,
        ...command.env ? {Env: command.env} : {},
        AttachStdin: !!io.stdin,
        AttachStdout: true,
        AttachStderr: true
    });

    const stream = await exec.start({
        hijack: true,
        stdin: !!io.stdin
    });

    await new Promise<void>((resolve, reject) => {
        container.modem.demuxStream(stream, io.stdout, io.stderr);

        stream.on("end", resolve);
        stream.on("error", reject);

        if(io.stdin) {
            io.stdin.on("error", reject);
            io.stdin.pipe(stream);
        }
    });

    const {ExitCode} = await exec.inspect();

    return ExitCode ?? 0;
};
