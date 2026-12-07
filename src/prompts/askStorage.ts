import {promptSelect} from "@wocker/prompts";
import {StorageType} from "../types/StorageType";


export const askStorage = async (): Promise<StorageType> => {
    return promptSelect<StorageType>({
        message: "Storage:",
        options: [StorageType.VOLUME, StorageType.FILESYSTEM]
    });
};
