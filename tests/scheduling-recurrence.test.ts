import { describe, it, expect } from 'vitest';
import { projectOccurrences } from '../src/scheduling/recurrence.js';
import { AcademicEvent } from '../src/scheduling/types.js';
import { parseIstDateTime } from '../src/scheduling/timezone.js';

describe('Recurrence Projection Engine', () => {
  const baseEvent: AcademicEvent = {
    id: 'evt-100',
    guild_id: 'guild-123',
    subject_id: 'sub-bda',
    title: 'BDA Weekly Lecture',
    description: 'Weekly Big Data Analytics Lecture',
    event_type: 'lecture',
    is_recurring: true,
    recurrence_rule: {
      frequency: 'weekly',
      daysOfWeek: [1], // Monday
      interval: 1,
      time: '10:00',
      durationMinutes: 60,
    },
    start_time: parseIstDateTime('2026-10-12', '10:00'), // 2026-10-12 is a Monday
    end_time: parseIstDateTime('2026-10-12', '11:00'),
    location: 'L2',
    meet_url: null,
    lead_time_minutes: [1440, 60],
    is_active: true,
    created_by: 'user-admin',
    created_at: new Date(),
    updated_at: new Date(),
  };

  it('projects 4 weekly occurrences over a 28-day window', () => {
    const windowStart = parseIstDateTime('2026-10-12', '00:00');
    const windowEnd = parseIstDateTime('2026-11-08', '23:59'); // 4 weeks

    const occs = projectOccurrences(baseEvent, windowStart, windowEnd);
    expect(occs.length).toBe(4);
    expect(occs[0].occurrence_date).toBe('2026-10-12');
    expect(occs[1].occurrence_date).toBe('2026-10-19');
    expect(occs[2].occurrence_date).toBe('2026-10-26');
    expect(occs[3].occurrence_date).toBe('2026-11-02');
  });

  it('respects untilDate bounding limit in recurrence rule', () => {
    const eventWithUntil: AcademicEvent = {
      ...baseEvent,
      recurrence_rule: {
        ...baseEvent.recurrence_rule!,
        untilDate: '2026-10-20',
      },
    };

    const windowStart = parseIstDateTime('2026-10-12', '00:00');
    const windowEnd = parseIstDateTime('2026-11-08', '23:59');

    const occs = projectOccurrences(eventWithUntil, windowStart, windowEnd);
    expect(occs.length).toBe(2); // Only 12th and 19th
    expect(occs[0].occurrence_date).toBe('2026-10-12');
    expect(occs[1].occurrence_date).toBe('2026-10-19');
  });

  it('projects non-recurring events as a single occurrence if within window', () => {
    const oneOffEvent: AcademicEvent = {
      ...baseEvent,
      is_recurring: false,
      recurrence_rule: null,
      event_type: 'exam',
      start_time: parseIstDateTime('2026-10-25', '14:00'),
      end_time: parseIstDateTime('2026-10-25', '17:00'),
    };

    const windowStart = parseIstDateTime('2026-10-01', '00:00');
    const windowEnd = parseIstDateTime('2026-10-31', '23:59');

    const occs = projectOccurrences(oneOffEvent, windowStart, windowEnd);
    expect(occs.length).toBe(1);
    expect(occs[0].occurrence_date).toBe('2026-10-25');
  });
});
