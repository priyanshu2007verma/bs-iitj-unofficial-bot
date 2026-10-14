import type { ParsedCalendarEvent } from '../types.js';

export interface ParseIcsResult {
  events: ParsedCalendarEvent[];
  errors: Array<{ uid?: string; summary?: string; error: string }>;
}

export class IcsParserService {
  /**
   * Unfolds RFC 5545 lines.
   * Any line beginning with space or tab is a continuation of the previous line.
   */
  public unfoldLines(raw: string): string[] {
    const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const unfolded = normalized.replace(/\n[ \t]/g, '');
    return unfolded
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0);
  }

  /**
   * Unescapes RFC 5545 special text sequences (\n, \N, \,, \;, \\).
   */
  public unescapeText(text: string): string {
    return text
      .replace(/\\n/gi, '\n')
      .replace(/\\,/g, ',')
      .replace(/\\;/g, ';')
      .replace(/\\\\/g, '\\');
  }

  /**
   * Parses a single property line into its name, parameter map, and unescaped value.
   * Example: "DTSTART;VALUE=DATE:20261002" -> { name: "DTSTART", params: { VALUE: "DATE" }, value: "20261002" }
   */
  public parseProperty(line: string): {
    name: string;
    params: Record<string, string>;
    value: string;
  } {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) {
      return { name: line.toUpperCase(), params: {}, value: '' };
    }

    const propPart = line.slice(0, colonIdx);
    const value = line.slice(colonIdx + 1);

    const parts = propPart.split(';');
    const name = parts[0]?.toUpperCase().trim() ?? '';
    const params: Record<string, string> = {};

    for (let i = 1; i < parts.length; i++) {
      const paramStr = parts[i];
      if (!paramStr) continue;
      const eqIdx = paramStr.indexOf('=');
      if (eqIdx !== -1) {
        const pKey = paramStr.slice(0, eqIdx).toUpperCase().trim();
        const pVal = paramStr.slice(eqIdx + 1).replace(/^"|"$/g, '').trim();
        params[pKey] = pVal;
      }
    }

    return { name, params, value };
  }

  /**
   * Parses RFC 5545 date-time or date string into a JavaScript Date.
   * Formats supported:
   * - 20261002T043000Z (UTC)
   * - 20261002T043000 (with TZID or fallback to Asia/Kolkata +05:30)
   * - 20261002 (DATE value)
   */
  public parseDateTime(value: string, params: Record<string, string> = {}): { date: Date; isAllDay: boolean } {
    const trimmed = value.trim();

    // 1. DATE-only format: YYYYMMDD (8 digits)
    if (/^\d{8}$/.test(trimmed)) {
      const year = parseInt(trimmed.slice(0, 4), 10);
      const month = parseInt(trimmed.slice(4, 6), 10) - 1;
      const day = parseInt(trimmed.slice(6, 8), 10);

      // Interpreted at 00:00:00 IST (+05:30)
      const istUtcOffsetMs = 5.5 * 60 * 60 * 1000;
      const utcMs = Date.UTC(year, month, day, 0, 0, 0) - istUtcOffsetMs;
      return { date: new Date(utcMs), isAllDay: true };
    }

    // 2. UTC Date-Time: YYYYMMDDTHHMMSSZ
    if (/^\d{8}T\d{6}Z$/.test(trimmed)) {
      const year = parseInt(trimmed.slice(0, 4), 10);
      const month = parseInt(trimmed.slice(4, 6), 10) - 1;
      const day = parseInt(trimmed.slice(6, 8), 10);
      const hour = parseInt(trimmed.slice(9, 11), 10);
      const minute = parseInt(trimmed.slice(11, 13), 10);
      const second = parseInt(trimmed.slice(13, 15), 10);

      return { date: new Date(Date.UTC(year, month, day, hour, minute, second)), isAllDay: false };
    }

    // 3. Local Date-Time with optional TZID: YYYYMMDDTHHMMSS
    if (/^\d{8}T\d{6}$/.test(trimmed)) {
      const year = parseInt(trimmed.slice(0, 4), 10);
      const month = parseInt(trimmed.slice(4, 6), 10) - 1;
      const day = parseInt(trimmed.slice(6, 8), 10);
      const hour = parseInt(trimmed.slice(9, 11), 10);
      const minute = parseInt(trimmed.slice(11, 13), 10);
      const second = parseInt(trimmed.slice(13, 15), 10);

      const tzid = params['TZID']?.toLowerCase();
      // Default to Asia/Kolkata (+05:30) unless UTC is explicitly specified
      let offsetHours = 5.5;
      if (tzid && (tzid.includes('utc') || tzid.includes('gmt'))) {
        offsetHours = 0;
      }

      const utcMs = Date.UTC(year, month, day, hour, minute, second) - offsetHours * 60 * 60 * 1000;
      return { date: new Date(utcMs), isAllDay: false };
    }

    throw new Error(`Unsupported or invalid iCalendar date-time format: "${value}"`);
  }

  /**
   * Safely extracts meeting/registration URL from description or location.
   */
  public extractMeetingDetails(description: string, locationProp?: string | null): {
    meetUrl: string | null;
    location: string | null;
  } {
    let meetUrl: string | null = null;
    let location: string | null = locationProp ? locationProp.trim() : null;

    // Look for Zoom registration URL or standard join URL
    const zoomRegex = /(https:\/\/[a-zA-Z0-9.-]*zoom\.us\/(?:j\/\d+|meeting\/register\/[a-zA-Z0-9_.-]+)[^\s\])]*)/i;
    const gmeetRegex = /(https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3})/i;
    const teamsRegex = /(https:\/\/teams\.microsoft\.com\/l\/meetup-join\/[^\s\])]+)/i;

    const zoomMatch = description.match(zoomRegex);
    if (zoomMatch?.[1]) {
      meetUrl = zoomMatch[1].trim();
    } else {
      const gmeetMatch = description.match(gmeetRegex);
      if (gmeetMatch?.[1]) {
        meetUrl = gmeetMatch[1].trim();
      } else {
        const teamsMatch = description.match(teamsRegex);
        if (teamsMatch?.[1]) {
          meetUrl = teamsMatch[1].trim();
        }
      }
    }

    if (meetUrl && (!location || location.toLowerCase() === 'online')) {
      if (meetUrl.includes('zoom.us')) {
        location = 'Zoom Meeting';
      } else if (meetUrl.includes('meet.google.com')) {
        location = 'Google Meet';
      } else if (meetUrl.includes('teams.microsoft.com')) {
        location = 'Microsoft Teams';
      } else {
        location = 'Online Meeting';
      }
    }

    return { meetUrl, location };
  }

  /**
   * Redacts sensitive credentials (e.g. Passcode, passwords, auth tokens)
   * from strings before logging or staff embed display.
   */
  public redactCredentials(text: string): string {
    return text
      .replace(/(passcode[:\s=]+)([^\s,;]+)/gi, '$1[REDACTED]')
      .replace(/(password[:\s=]+)([^\s,;]+)/gi, '$1[REDACTED]')
      .replace(/([?&]pwd=)([^&\s]+)/gi, '$1[REDACTED]')
      .replace(/(authtoken=)([a-zA-Z0-9_-]+)/gi, '$1[REDACTED]')
      .replace(/(token=)([a-zA-Z0-9_-]+)/gi, '$1[REDACTED]');
  }

  /**
   * Parses an RFC 5545 iCalendar string and returns structured VEVENT records.
   * Throws an error if the payload is not a valid VCALENDAR.
   */
  public parseIcs(content: string): ParseIcsResult {
    if (!content || typeof content !== 'string') {
      throw new Error('Invalid iCalendar payload: Content must be a non-empty string.');
    }

    const lines = this.unfoldLines(content);
    if (lines.length === 0) {
      throw new Error('Invalid iCalendar payload: No lines found.');
    }

    // Must declare VCALENDAR
    const hasVCalendar = lines.some((l) => l.trim().toUpperCase() === 'BEGIN:VCALENDAR');
    if (!hasVCalendar) {
      throw new Error('Invalid iCalendar payload: Missing BEGIN:VCALENDAR marker.');
    }

    const events: ParsedCalendarEvent[] = [];
    const errors: Array<{ uid?: string; summary?: string; error: string }> = [];

    let inEvent = false;
    let currentEventProps: Record<string, { value: string; params: Record<string, string> }> = {};

    for (const line of lines) {
      const upperLine = line.trim().toUpperCase();

      if (upperLine === 'BEGIN:VEVENT') {
        inEvent = true;
        currentEventProps = {};
        continue;
      }

      if (upperLine === 'END:VEVENT') {
        if (!inEvent) continue;
        inEvent = false;

        try {
          const parsed = this.processRawEvent(currentEventProps);
          events.push(parsed);
        } catch (err) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          const rawUid = currentEventProps['UID']?.value;
          const rawSummary = currentEventProps['SUMMARY']?.value;
          errors.push({
            uid: rawUid,
            summary: rawSummary,
            error: errorMsg,
          });
        }
        continue;
      }

      if (inEvent) {
        const { name, params, value } = this.parseProperty(line);
        if (name) {
          currentEventProps[name] = { value, params };
        }
      }
    }

    return { events, errors };
  }

  private processRawEvent(
    props: Record<string, { value: string; params: Record<string, string> }>,
  ): ParsedCalendarEvent {
    // 1. UID is strictly required
    const uidProp = props['UID'];
    if (!uidProp || !uidProp.value.trim()) {
      throw new Error('VEVENT missing required non-empty UID');
    }
    const uid = uidProp.value.trim();

    // 2. Summary
    const summaryProp = props['SUMMARY'];
    const rawSummary = summaryProp ? this.unescapeText(summaryProp.value).trim() : '';
    const summary = rawSummary || 'Untitled Academic Event';

    // 3. Description
    const descProp = props['DESCRIPTION'];
    const description = descProp ? this.unescapeText(descProp.value).trim() : '';

    // 4. Categories
    const catProp = props['CATEGORIES'];
    const categories: string[] = [];
    if (catProp && catProp.value.trim()) {
      const unescapedCat = this.unescapeText(catProp.value);
      for (const c of unescapedCat.split(',')) {
        if (c.trim()) categories.push(c.trim());
      }
    }

    // 5. DTSTART is strictly required
    const dtstartProp = props['DTSTART'];
    if (!dtstartProp || !dtstartProp.value.trim()) {
      throw new Error(`VEVENT "${uid}" missing required DTSTART property`);
    }

    const { date: dtstart, isAllDay } = this.parseDateTime(dtstartProp.value, dtstartProp.params);

    // 6. DTEND
    let dtend: Date;
    const dtendProp = props['DTEND'];
    if (dtendProp && dtendProp.value.trim()) {
      const parsedEnd = this.parseDateTime(dtendProp.value, dtendProp.params);
      dtend = parsedEnd.date;
    } else {
      // Default to dtstart for instantaneous markers, or +1 hour
      dtend = new Date(dtstart.getTime());
    }

    // Ensure dtend >= dtstart
    if (dtend.getTime() < dtstart.getTime()) {
      dtend = new Date(dtstart.getTime());
    }

    // 7. Last Modified / DTSTAMP
    let lastModified: Date | null = null;
    const modProp = props['LAST-MODIFIED'] || props['DTSTAMP'];
    if (modProp && modProp.value.trim()) {
      try {
        lastModified = this.parseDateTime(modProp.value, modProp.params).date;
      } catch {
        lastModified = null;
      }
    }

    // 8. Status
    let status: 'CONFIRMED' | 'CANCELLED' | 'TENTATIVE' = 'CONFIRMED';
    const statusProp = props['STATUS'];
    if (statusProp) {
      const s = statusProp.value.trim().toUpperCase();
      if (s === 'CANCELLED') status = 'CANCELLED';
      else if (s === 'TENTATIVE') status = 'TENTATIVE';
    }

    // Also check if summary explicitly indicates cancellation (e.g. "[CANCELLED]")
    if (/\b(?:cancelled|canceled)\b/i.test(summary)) {
      status = 'CANCELLED';
    }

    // 9. Meeting Details
    const locProp = props['LOCATION'];
    const rawLoc = locProp ? this.unescapeText(locProp.value).trim() : null;
    const { meetUrl, location } = this.extractMeetingDetails(description, rawLoc);

    // 10. Recurrence (RRULE, RECURRENCE-ID, EXDATE)
    const rrule = props['RRULE']?.value?.trim() || null;
    const recurrenceId = props['RECURRENCE-ID']?.value?.trim() || null;
    const exdateProp = props['EXDATE'];
    const exdates: string[] = [];
    if (exdateProp && exdateProp.value.trim()) {
      for (const ed of exdateProp.value.split(',')) {
        if (ed.trim()) exdates.push(ed.trim());
      }
    }

    // For recurring event instances sharing a parent UID, qualify the UID with RECURRENCE-ID
    // so each occurrence has an independent, unique identity in the database
    const effectiveUid = recurrenceId ? `${uid}#${recurrenceId}` : uid;

    return {
      uid: effectiveUid,
      summary,
      rawSummary,
      description,
      categories,
      dtstart,
      dtend,
      lastModified,
      status,
      rrule,
      recurrenceId,
      exdates: exdates.length > 0 ? exdates : undefined,
      location,
      meetUrl,
      isAllDay,
    };
  }
}
