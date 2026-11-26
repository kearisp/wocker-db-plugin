import {promptConfirm, promptInput} from "@wocker/prompts";


export const askContainerPort = async (defaultPort: number): Promise<number | undefined> => {
    const needPort = await promptConfirm({
        message: "Do you need to expose container port?",
        default: false
    });

    if(!needPort) {
        return undefined;
    }

    return promptInput({
        required: true,
        message: "Container port:",
        type: "number",
        min: 1,
        default: defaultPort
    });
};
