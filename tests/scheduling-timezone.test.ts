import { describe, it, expect } from 'vitest';
import {
  parseIstDateTime,
  getIstParts,
  formatIstDateTime,
  formatIstTime,
  isValidDateString,
  isValidTimeString,
} from '../src/scheduling/timezone.js';

describe('IST Timezone Utilities (Asia/Kolkata UTC+05:30)', () => {
  it('validates date strings accurately', () => {
    expect(isValidDateString('2026-10-15')).toBe(true);
    expect(isValidDateString('2026-02-28')).toBe(true);
    expect(isValidDateString('2026-13-01')).toBe(false);
    expect(isValidDateString('2026-02-31')).toBe(false);
    expect(isValidDateString('invalid')).toBe(false);
  });

  it('validates time strings accurately', () => {
    expect(isValidTimeString('09:30')).toBe(true);
    expect(isValidTimeString('00:00')).toBe(true);
    expect(isValidTimeString('23:59')).toBe(true);
    expect(isValidTimeString('24:00')).toBe(false);
    expect(isValidTimeString('9:30')).toBe(false);
  });

  it('parses date and time in IST to accurate UTC Date', () => {
    // 2026-10-15 at 10:00 IST is 04:30 UTC on same day
    const date = parseIstDateTime('2026-10-15', '10:00');
    expect(date.toISOString()).toBe('2026-10-15T04:30:00.000Z');
  });

  it('handles date boundary crossings across UTC and IST', () => {
    // 2026-10-15 at 02:00 IST is 2026-10-14 at 20:30 UTC
    const date = parseIstDateTime('2026-10-15', '02:00');
    expect(date.toISOString()).toBe('2026-10-14T20:30:00.000Z');

    const parts = getIstParts(date);
    expect(parts.dateString).toBe('2026-10-15');
    expect(parts.timeString).toBe('02:00');
  });

  it('formats Date into readable IST representation', () => {
    const utcDate = new Date('2026-10-15T04:30:00.000Z');
    const formatted = formatIstDateTime(utcDate);
    expect(formatted).toContain('15 Oct 2026');
    expect(formatted).toContain('10:00 AM IST');

    const timeOnly = formatIstTime(utcDate);
    expect(timeOnly).toBe('10:00 AM IST');
  });
});
