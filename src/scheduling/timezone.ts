/**
 * Timezone utilities strictly enforcing Asia/Kolkata (IST = UTC+05:30).
 * India Standard Time does not observe Daylight Saving Time (DST).
 *
 * Offset: +05:30 = 5 hours 30 minutes = 330 minutes = 19,800,000 milliseconds.
 */

export const IST_OFFSET_MINUTES = 330;
export const IST_OFFSET_MS = IST_OFFSET_MINUTES * 60 * 1000;
export const TIMEZONE_IST = 'Asia/Kolkata';

/**
 * Validates whether a string matches YYYY-MM-DD.
 */
export function isValidDateString(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const parts = dateStr.split('-').map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (year === undefined || month === undefined || day === undefined) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/**
 * Validates whether a string matches HH:MM in 24-hour format.
 */
export function isValidTimeString(timeStr: string): boolean {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(timeStr)) return false;
  return true;
}

/**
 * Parses a date string (YYYY-MM-DD) and time string (HH:MM) interpreted in Asia/Kolkata (IST, UTC+05:30)
 * into an absolute UTC Date object.
 */
export function parseIstDateTime(dateStr: string, timeStr: string): Date {
  if (!isValidDateString(dateStr)) {
    throw new Error(`Invalid date format: "${dateStr}". Expected YYYY-MM-DD.`);
  }
  if (!isValidTimeString(timeStr)) {
    throw new Error(`Invalid time format: "${timeStr}". Expected HH:MM (24-hour).`);
  }

  const dateParts = dateStr.split('-').map(Number);
  const timeParts = timeStr.split(':').map(Number);
  const year = dateParts[0]!;
  const month = dateParts[1]!;
  const day = dateParts[2]!;
  const hour = timeParts[0]!;
  const minute = timeParts[1]!;

  // UTC equivalent time = IST time - 5 hours 30 minutes
  const utcMillis = Date.UTC(year, month - 1, day, hour, minute) - IST_OFFSET_MS;
  return new Date(utcMillis);
}

/**
 * Converts a UTC Date into an object representing its parts in Asia/Kolkata (IST).
 */
export function getIstParts(date: Date): {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  dayOfWeek: number; // 0 = Sunday, 1 = Monday, ..., 6 = Saturday
  hour: number; // 0-23
  minute: number; // 0-59
  dateString: string; // YYYY-MM-DD
  timeString: string; // HH:MM
} {
  const istMillis = date.getTime() + IST_OFFSET_MS;
  const istDate = new Date(istMillis);

  const year = istDate.getUTCFullYear();
  const month = istDate.getUTCMonth() + 1;
  const day = istDate.getUTCDate();
  const dayOfWeek = istDate.getUTCDay();
  const hour = istDate.getUTCHours();
  const minute = istDate.getUTCMinutes();

  const pad = (n: number) => n.toString().padStart(2, '0');
  const dateString = `${year}-${pad(month)}-${pad(day)}`;
  const timeString = `${pad(hour)}:${pad(minute)}`;

  return { year, month, day, dayOfWeek, hour, minute, dateString, timeString };
}

/**
 * Formats a Date object in human-readable Asia/Kolkata (IST) format:
 * e.g., "Monday, 12 Oct 2026, 09:30 AM IST"
 */
export function formatIstDateTime(date: Date): string {
  const parts = getIstParts(date);
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];

  const dayName = days[parts.dayOfWeek];
  const monthName = months[parts.month - 1];
  const hour12 = parts.hour % 12 === 0 ? 12 : parts.hour % 12;
  const ampm = parts.hour >= 12 ? 'PM' : 'AM';
  const pad = (n: number) => n.toString().padStart(2, '0');

  return `${dayName}, ${parts.day} ${monthName} ${parts.year}, ${pad(hour12)}:${pad(parts.minute)} ${ampm} IST`;
}

/**
 * Formats a Date object as just time in IST: "09:30 AM IST"
 */
export function formatIstTime(date: Date): string {
  const parts = getIstParts(date);
  const hour12 = parts.hour % 12 === 0 ? 12 : parts.hour % 12;
  const ampm = parts.hour >= 12 ? 'PM' : 'AM';
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${pad(hour12)}:${pad(parts.minute)} ${ampm} IST`;
}

/**
 * Formats a Date object as YYYY-MM-DD in IST.
 */
export function formatIstDateOnly(date: Date): string {
  return getIstParts(date).dateString;
}

/**
 * Returns current timestamp in UTC Date object.
 */
export function nowUtc(): Date {
  return new Date();
}
