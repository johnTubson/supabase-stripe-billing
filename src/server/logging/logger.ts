export type LogLevel = 'info' | 'warn' | 'error';

/** Ids, codes and counts only. Payloads, emails and keys never belong in a log line. */
export type LogFields = Readonly<Record<string, string | number | null>>;

export type Logger = (level: LogLevel, event: string, fields?: LogFields) => void;

export const jsonLogger: Logger = (level, event, fields = {}) => {
  console[level](JSON.stringify({ ...fields, level, event, time: new Date().toISOString() }));
};
