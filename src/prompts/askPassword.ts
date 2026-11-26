import {promptInput} from "@wocker/prompts";


export const askPassword = async (message: string, options: {minLength?: number} = {}): Promise<string> => {
    const password = await promptInput({
        message,
        type: "password",
        required: true,
        ...options.minLength ? {minLength: options.minLength} : {}
    });

    const confirmPassword = await promptInput({
        message: `Confirm ${message.charAt(0).toLowerCase()}${message.slice(1)}`,
        type: "password"
    });

    if(password !== confirmPassword) {
        throw new Error("Password didn't match");
    }

    return password;
};
