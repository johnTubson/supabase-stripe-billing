const DATE = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });
const TIME = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium', timeZone: 'UTC' });

/** In UTC, so the server and every visitor agree. */
export const formatDate = (date: Date): string => DATE.format(date);
export const formatTime = (date: Date): string => TIME.format(date);
