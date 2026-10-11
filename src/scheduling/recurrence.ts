import { AcademicEvent } from './types.js';
import { getIstParts, parseIstDateTime, isValidDateString } from './timezone.js';

export interface ProjectedOccurrence {
  occurrence_date: string; // YYYY-MM-DD
  start_time: Date;
  end_time: Date;
}

/**
 * Calculates candidate occurrence slots for a recurring academic event
 * within a bounding date range [startDate, endDate], respecting recurrence_rule.
 *
 * @param event AcademicEvent to project
 * @param windowStartDate Starting bound for generation (Date)
 * @param windowEndDate Ending bound for generation (Date)
 */
export function projectOccurrences(
  event: AcademicEvent,
  windowStartDate: Date,
  windowEndDate: Date,
): ProjectedOccurrence[] {
  if (!event.is_recurring || !event.recurrence_rule) {
    // Non-recurring event: single occurrence matching start_time and end_time
    const istParts = getIstParts(event.start_time);
    const occDate = istParts.dateString;
    if (event.start_time >= windowStartDate && event.start_time <= windowEndDate) {
      return [
        {
          occurrence_date: occDate,
          start_time: event.start_time,
          end_time: event.end_time,
        },
      ];
    }
    return [];
  }

  const rule = event.recurrence_rule;
  const results: ProjectedOccurrence[] = [];

  // Recurrence boundaries in IST
  const eventStartParts = getIstParts(event.start_time);

  // If recurrence has an untilDate, clamp the window end date
  let effectiveWindowEnd = windowEndDate;
  if (rule.untilDate && isValidDateString(rule.untilDate)) {
    const untilUtc = parseIstDateTime(rule.untilDate, '23:59');
    if (untilUtc < effectiveWindowEnd) {
      effectiveWindowEnd = untilUtc;
    }
  }

  // Iterate day by day from windowStartDate to effectiveWindowEnd in IST
  // Find current IST calendar date for windowStartDate
  const startParts = getIstParts(windowStartDate);
  const currentIstDayDate = new Date(
    Date.UTC(startParts.year, startParts.month - 1, startParts.day),
  );
  const endParts = getIstParts(effectiveWindowEnd);
  const endIstDayDate = new Date(Date.UTC(endParts.year, endParts.month - 1, endParts.day));

  // Determine recurrence start date reference for biweekly calculation if applicable
  const baseEventDate = new Date(
    Date.UTC(eventStartParts.year, eventStartParts.month - 1, eventStartParts.day),
  );

  const curr = new Date(currentIstDayDate);
  while (curr <= endIstDayDate) {
    const year = curr.getUTCFullYear();
    const month = curr.getUTCMonth() + 1;
    const day = curr.getUTCDate();
    const dayOfWeek = curr.getUTCDay(); // 0 = Sunday, 1 = Monday, ...

    const pad = (n: number) => n.toString().padStart(2, '0');
    const dateStr = `${year}-${pad(month)}-${pad(day)}`;

    // Check if this day of week is matched by the rule
    if (rule.daysOfWeek.includes(dayOfWeek)) {
      // Check interval for biweekly
      let match = true;
      if (rule.frequency === 'biweekly') {
        const diffDays = Math.round(
          (curr.getTime() - baseEventDate.getTime()) / (1000 * 60 * 60 * 24),
        );
        const diffWeeks = Math.floor(diffDays / 7);
        if (diffWeeks % 2 !== 0) {
          match = false;
        }
      }

      if (match) {
        // Construct start_time and end_time
        const occStartTime = parseIstDateTime(dateStr, rule.time);
        const occEndTime = new Date(occStartTime.getTime() + rule.durationMinutes * 60 * 1000);

        // Ensure it doesn't precede the original event start_time
        if (
          occStartTime >= event.start_time &&
          occStartTime >= windowStartDate &&
          occStartTime <= effectiveWindowEnd
        ) {
          results.push({
            occurrence_date: dateStr,
            start_time: occStartTime,
            end_time: occEndTime,
          });
        }
      }
    }

    // Advance 1 calendar day
    curr.setUTCDate(curr.getUTCDate() + 1);
  }

  return results;
}
