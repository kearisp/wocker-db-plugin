export const shellQuote = (value: string): string => {
    return `'${value.replace(/'/g, "'\\''")}'`;
};

/** A field of a line of a pgpass file: ":" separates the fields and "\" escapes them */
export const escapePgpass = (value: string): string => {
    return value.replace(/\\/g, "\\\\").replace(/:/g, "\\:");
};
