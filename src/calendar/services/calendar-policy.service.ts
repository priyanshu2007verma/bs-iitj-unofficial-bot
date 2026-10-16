import type { ParsedCalendarEvent, ClassifiedCalendarEvent } from '../types.js';
import type { EventType } from '../../scheduling/types.js';

export class CalendarPolicyService {
  /**
   * Resolves the canonical subject code (BDA, LANA, ATA, FSP) from categories or summary.
   */
  public resolveSubjectCode(event: ParsedCalendarEvent): string | null {
    const combined = `${event.categories.join(' ')} ${event.summary}`.toUpperCase();

    if (
      combined.includes('LINEAR ALGEBRA') ||
      combined.includes('NUMERICAL ANALYSIS') ||
      /\bLANA\b/.test(combined)
    ) {
      return 'LANA';
    }

    if (
      combined.includes('BASICS OF DATA ANALYTICS') ||
      combined.includes('DATA ANALYTICS') ||
      /\bBDA\b/.test(combined)
    ) {
      return 'BDA';
    }

    if (
      combined.includes('ALGORITHMIC THINKING') ||
      /\bATA\b/.test(combined)
    ) {
      return 'ATA';
    }

    if (
      combined.includes('FOUNDATIONS OF STATISTICS') ||
      combined.includes('STATISTICS AND PROBABILITY') ||
      combined.includes('FULL STACK') ||
      /\bFSP\b/.test(combined)
    ) {
      return 'FSP';
    }

    return null;
  }

  /**
   * Classifies an event based on its summary, categories, and duration.
   * Maps to appropriate EventType, lead times, and announcement eligibility.
   */
  public classifyEvent(event: ParsedCalendarEvent): ClassifiedCalendarEvent {
    const summaryUpper = event.summary.toUpperCase();
    const subjectCode = this.resolveSubjectCode(event);

    let eventType: EventType = 'other';
    let leadTimeMinutes: number[] = [1440, 60];
    let isOpeningMarker = false;
    let isClosingDeadline = false;
    let isStudyMarker = false;

    // 1. Study completion milestones ("should be completed")
    if (summaryUpper.includes('SHOULD BE COMPLETED')) {
      eventType = 'other';
      leadTimeMinutes = []; // No high priority reminders
      isStudyMarker = true;
      return {
        parsed: event,
        subjectCode,
        eventType,
        leadTimeMinutes,
        isOpeningMarker,
        isClosingDeadline,
        isStudyMarker,
      };
    }

    // 2. Feedback and informational markers (no automatic announcements by default)
    if (
      summaryUpper.includes('FEEDBACK') ||
      summaryUpper.includes('SURVEY') ||
      summaryUpper.includes('COURSE EVALUATION')
    ) {
      eventType = 'other';
      leadTimeMinutes = [];
      isStudyMarker = true;
      isOpeningMarker = false; // Suppress automatic announcement for feedback openings
      isClosingDeadline = false;
      return {
        parsed: event,
        subjectCode,
        eventType,
        leadTimeMinutes,
        isOpeningMarker,
        isClosingDeadline,
        isStudyMarker,
      };
    }

    // 3. Opening events ("opens")
    if (summaryUpper.includes('OPENS')) {
      isOpeningMarker = true;
      if (summaryUpper.includes('TEST') || summaryUpper.includes('EXAM')) {
        eventType = 'exam';
      } else if (summaryUpper.includes('QUIZ')) {
        eventType = 'quiz';
      } else if (summaryUpper.includes('ASSIGNMENT') || summaryUpper.includes('ACTIVITY')) {
        eventType = 'assignment_deadline';
      } else {
        eventType = 'other';
      }
      leadTimeMinutes = []; // Openings are notified via immediate announcement, not reminder lead-times
      return {
        parsed: event,
        subjectCode,
        eventType,
        leadTimeMinutes,
        isOpeningMarker,
        isClosingDeadline,
        isStudyMarker,
      };
    }

    // 4. Closing deadlines ("closes", "is due", "deadline") - 12h and 2h before closing
    if (
      summaryUpper.includes('CLOSES') ||
      summaryUpper.includes('IS DUE') ||
      summaryUpper.includes('DEADLINE')
    ) {
      isClosingDeadline = true;
      if (summaryUpper.includes('TEST') || summaryUpper.includes('EXAM')) {
        eventType = 'exam';
        leadTimeMinutes = [1440, 60]; // 24h and 1h for exams
      } else if (summaryUpper.includes('QUIZ')) {
        eventType = 'quiz';
        leadTimeMinutes = [720, 120]; // 12h and 2h before closing
      } else if (summaryUpper.includes('ASSIGNMENT') || summaryUpper.includes('ACTIVITY')) {
        eventType = 'assignment_deadline';
        leadTimeMinutes = [720, 120]; // 12h and 2h before closing
      } else {
        eventType = 'assignment_deadline';
        leadTimeMinutes = [720, 120]; // 12h and 2h before closing
      }
      return {
        parsed: event,
        subjectCode,
        eventType,
        leadTimeMinutes,
        isOpeningMarker,
        isClosingDeadline,
        isStudyMarker,
      };
    }

    // 5. Practical Sessions - 24h and 1h before start
    if (summaryUpper.includes('PRACTICAL') || summaryUpper.includes('LAB')) {
      eventType = 'practical';
      leadTimeMinutes = [1440, 60]; // 24h and 1h before session
      return {
        parsed: event,
        subjectCode,
        eventType,
        leadTimeMinutes,
        isOpeningMarker,
        isClosingDeadline,
        isStudyMarker,
      };
    }

    // 6. Doubt Clearing / Live Discussion / Tutorial Sessions - 24h and 60m before start
    if (
      summaryUpper.includes('DOUBT CLEARING') ||
      summaryUpper.includes('DOUBT') ||
      summaryUpper.includes('TUTORIAL') ||
      summaryUpper.includes('OPEN DISCUSSION')
    ) {
      eventType = 'tutorial';
      leadTimeMinutes = [1440, 60]; // 24h and 60m before session
      return {
        parsed: event,
        subjectCode,
        eventType,
        leadTimeMinutes,
        isOpeningMarker,
        isClosingDeadline,
        isStudyMarker,
      };
    }

    // 7. General Lectures or Classes - 24h and 1h before start
    if (summaryUpper.includes('LECTURE') || summaryUpper.includes('CLASS')) {
      eventType = 'lecture';
      leadTimeMinutes = [1440, 60]; // 24h and 1h before session
      return {
        parsed: event,
        subjectCode,
        eventType,
        leadTimeMinutes,
        isOpeningMarker,
        isClosingDeadline,
        isStudyMarker,
      };
    }

    // Fallback default - 24h and 1h before session
    return {
      parsed: event,
      subjectCode,
      eventType: 'other',
      leadTimeMinutes: [1440, 60],
      isOpeningMarker: false,
      isClosingDeadline: false,
      isStudyMarker: false,
    };
  }

  /**
   * Returns approved notification lead time policy by EventType.
   */
  public getDefaultLeadTimes(eventType: EventType): number[] {
    return getPolicyLeadTimes(eventType);
  }
}

export function getPolicyLeadTimes(eventType: EventType): number[] {
  switch (eventType) {
    case 'lecture':
    case 'practical':
    case 'tutorial':
    case 'exam':
    case 'project_presentation':
      return [1440, 60];
    case 'assignment_deadline':
    case 'quiz':
      return [720, 120];
    case 'other':
    default:
      return [];
  }
}
