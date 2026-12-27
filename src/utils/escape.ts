export const shellQuote = (value: string): string => {
    return `'${value.replace(/'/g, "'\\''")}'`;
};

export const escapePgpass = (value: string): string => {
    return value.replace(/\\/g, "\\\\").replace(/:/g, "\\:");
};
