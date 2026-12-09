// One JSON line per event on stdout (the sponsor's convention). Never key material.

export type LogLine = Record<string, unknown> & { msg?: string };
export type Logger = (line: LogLine) => void;

export const jsonLogger: Logger = (line) => console.log(JSON.stringify({ t: new Date().toISOString(), ...line }, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
