import {Writable} from "stream";


export const discard = (): Writable => {
    return new Writable({write: (_chunk, _encoding, callback) => callback()});
};
