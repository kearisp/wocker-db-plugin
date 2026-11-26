import {NAME_PATTERN} from "../env";


export const validateName = (name?: string): true | string => {
    if(!name) {
        return "Instance name is required";
    }

    // The name ends up in the container name, the volume name and the data directory path.
    if(!NAME_PATTERN.test(name)) {
        return `Instance name "${name}" is invalid: use letters, digits, "_", "." and "-", and don't start with "-" or use only dots`;
    }

    return true;
};
