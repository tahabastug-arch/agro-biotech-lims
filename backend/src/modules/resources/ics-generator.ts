import { AppError } from '../../security/errors.js';
import type { RecurrenceRule } from './resources.types.js';

export const MAX_RECURRING_OCCURRENCES = 52;

export interface ExpandedRecurrenceSlot {
  date: string; // YYYY-MM-DD
  startsAt: string; // ISO-8601 UTC
  endsAt: string; // ISO-8601 UTC
}

export interface IcsEventInput {
  uid: string;
  startsAt: string;
  endsAt: string;
  summary: string;
  description?: string | null;
  location?: string | null;
  status?: 'CONFIRMED' | 'TENTATIVE' | 'CANCELLED';
  categories?: string[];
  organizerName?: string | null;
  createdAt?: string | null;
}

function parseDateParts(dateStr: string): { year: number; month: number; day: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) {
    throw new AppError(400, 'INVALID_DATE', 'Tarih YYYY-AA-GG formatında olmalıdır.');
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new AppError(400, 'INVALID_DATE', `Geçersiz takvim tarihi: ${dateStr}`);
  }
  return { year, month, day };
}

function parseTimeParts(timeStr: string): { hours: number; minutes: number; seconds: number } {
  const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(timeStr.trim());
  if (!m) {
    throw new AppError(400, 'INVALID_TIME', 'Saat SS:DD veya SS:DD:sn formatında olmalıdır.');
  }
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  const seconds = m[3] ? Number(m[3]) : 0;
  if (hours > 23 || minutes > 59 || seconds > 59) {
    throw new AppError(400, 'INVALID_TIME', `Geçersiz saat değeri: ${timeStr}`);
  }
  return { hours, minutes, seconds };
}

function formatDateYmd(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function daysInUtcMonth(year: number, monthIndex0: number): number {
  return new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
}

function buildUtcIsoForLocalDateTime(
  year: number,
  month: number,
  day: number,
  time: { hours: number; minutes: number; seconds: number },
  timezoneOffsetMinutes: number
): string {
  // timezoneOffsetMinutes: minutes EAST of UTC (e.g. +180 for Europe/Istanbul UTC+3, 0 for UTC)
  const utcMs =
    Date.UTC(year, month - 1, day, time.hours, time.minutes, time.seconds) -
    timezoneOffsetMinutes * 60_000;
  return new Date(utcMs).toISOString();
}

/**
 * Pure TypeScript recurrence expander for daily, weekly, biweekly, and monthly series.
 * Enforces a hard safety cap of MAX_RECURRING_OCCURRENCES (52).
 */
export function expandRecurrenceSlots(params: {
  recurrenceRule: RecurrenceRule;
  intervalValue?: number | undefined;
  daysOfWeek?: number[] | null | undefined;
  seriesStartDate: string;
  seriesEndDate?: string | null | undefined;
  occurrenceCount?: number | null | undefined;
  startTimeLocal: string;
  endTimeLocal: string;
  timezoneOffsetMinutes?: number | undefined;
}): ExpandedRecurrenceSlot[] {
  const intervalValue = params.intervalValue ?? 1;
  if (!Number.isInteger(intervalValue) || intervalValue < 1 || intervalValue > 12) {
    throw new AppError(400, 'INVALID_RECURRENCE_INTERVAL', 'Tekrar aralığı 1 ile 12 arasında olmalıdır.');
  }

  const startDate = parseDateParts(params.seriesStartDate);
  const startUtc = new Date(Date.UTC(startDate.year, startDate.month - 1, startDate.day));
  const endUtc = params.seriesEndDate
    ? (() => {
        const endDate = parseDateParts(params.seriesEndDate);
        return new Date(Date.UTC(endDate.year, endDate.month - 1, endDate.day));
      })()
    : null;

  if (endUtc && endUtc.getTime() < startUtc.getTime()) {
    throw new AppError(
      400,
      'INVALID_RECURRENCE_RANGE',
      'Seri bitiş tarihi başlangıç tarihinden önce olamaz.'
    );
  }

  if (
    params.occurrenceCount !== undefined &&
    params.occurrenceCount !== null &&
    (!Number.isInteger(params.occurrenceCount) ||
      params.occurrenceCount < 1 ||
      params.occurrenceCount > MAX_RECURRING_OCCURRENCES)
  ) {
    throw new AppError(
      400,
      'INVALID_OCCURRENCE_COUNT',
      `Tekrar sayısı 1 ile ${MAX_RECURRING_OCCURRENCES} arasında olmalıdır.`
    );
  }

  const startTime = parseTimeParts(params.startTimeLocal);
  const endTime = parseTimeParts(params.endTimeLocal);
  const startSeconds = startTime.hours * 3600 + startTime.minutes * 60 + startTime.seconds;
  const endSeconds = endTime.hours * 3600 + endTime.minutes * 60 + endTime.seconds;
  if (endSeconds <= startSeconds) {
    throw new AppError(
      400,
      'INVALID_RESERVATION_RANGE',
      'Bitiş saati başlangıç saatinden sonra olmalıdır.'
    );
  }

  const tzOffset = params.timezoneOffsetMinutes ?? 0;
  if (!Number.isFinite(tzOffset) || tzOffset < -720 || tzOffset > 840) {
    throw new AppError(400, 'INVALID_TIMEZONE_OFFSET', 'Geçersiz zaman dilimi sapması.');
  }

  const maxCount = params.occurrenceCount
    ? Math.min(params.occurrenceCount, MAX_RECURRING_OCCURRENCES)
    : endUtc
      ? MAX_RECURRING_OCCURRENCES
      : 4;

  const dates: Date[] = [];

  if (params.recurrenceRule === 'daily') {
    let cursor = new Date(startUtc.getTime());
    while (dates.length < maxCount) {
      if (endUtc && cursor.getTime() > endUtc.getTime()) break;
      dates.push(new Date(cursor.getTime()));
      cursor = new Date(cursor.getTime() + intervalValue * 86_400_000);
    }
  } else if (params.recurrenceRule === 'weekly' || params.recurrenceRule === 'biweekly') {
    const weekStep = params.recurrenceRule === 'biweekly' ? intervalValue * 2 : intervalValue;
    const requestedDays =
      params.daysOfWeek && params.daysOfWeek.length > 0
        ? Array.from(new Set(params.daysOfWeek))
            .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
            .sort((a, b) => a - b)
        : [startUtc.getUTCDay()];

    if (requestedDays.length === 0) {
      throw new AppError(400, 'INVALID_DAYS_OF_WEEK', 'En az bir geçerli haftanın günü (0-6) seçilmelidir.');
    }

    // Find Sunday (day 0) of the start week
    const weekStartMs = startUtc.getTime() - startUtc.getUTCDay() * 86_400_000;
    let weekOffset = 0;
    const maxWeekScan = MAX_RECURRING_OCCURRENCES * weekStep + 4;

    while (dates.length < maxCount && weekOffset <= maxWeekScan) {
      let exceededEnd = false;
      for (const dow of requestedDays) {
        const candidate = new Date(weekStartMs + (weekOffset * 7 + dow) * 86_400_000);
        if (candidate.getTime() < startUtc.getTime()) {
          continue;
        }
        if (endUtc && candidate.getTime() > endUtc.getTime()) {
          exceededEnd = true;
          break;
        }
        dates.push(candidate);
        if (dates.length >= maxCount) break;
      }
      if (exceededEnd) break;
      weekOffset += weekStep;
    }
  } else if (params.recurrenceRule === 'monthly') {
    let step = 0;
    while (dates.length < maxCount) {
      const totalMonths = startDate.year * 12 + (startDate.month - 1) + step * intervalValue;
      const targetYear = Math.floor(totalMonths / 12);
      const targetMonth0 = totalMonths % 12;
      const clampedDay = Math.min(startDate.day, daysInUtcMonth(targetYear, targetMonth0));
      const candidate = new Date(Date.UTC(targetYear, targetMonth0, clampedDay));
      if (endUtc && candidate.getTime() > endUtc.getTime()) break;
      dates.push(candidate);
      step += 1;
    }
  }

  if (dates.length === 0) {
    throw new AppError(
      400,
      'EMPTY_RECURRENCE_SERIES',
      'Seçilen tekrarlama kuralı ve tarih aralığı için oluşturulabilecek dilim bulunamadı.'
    );
  }

  return dates.map((d) => ({
    date: formatDateYmd(d),
    startsAt: buildUtcIsoForLocalDateTime(
      d.getUTCFullYear(),
      d.getUTCMonth() + 1,
      d.getUTCDate(),
      startTime,
      tzOffset
    ),
    endsAt: buildUtcIsoForLocalDateTime(
      d.getUTCFullYear(),
      d.getUTCMonth() + 1,
      d.getUTCDate(),
      endTime,
      tzOffset
    ),
  }));
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function formatIcsUtcTimestamp(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) {
    throw new AppError(400, 'INVALID_ICS_TIMESTAMP', `Geçersiz zaman damgası: ${String(isoOrDate)}`);
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    String(d.getUTCFullYear()).padStart(4, '0') +
    pad(d.getUTCMonth() + 1) +
    pad(d.getUTCDate()) +
    'T' +
    pad(d.getUTCHours()) +
    pad(d.getUTCMinutes()) +
    pad(d.getUTCSeconds()) +
    'Z'
  );
}

/**
 * RFC 5545 Section 3.1 content line folding: max 75 UTF-8 octets per line,
 * folded with CRLF + single space without splitting multi-byte UTF-8 characters.
 */
function foldIcsLine(line: string): string {
  const maxBytes = 75;
  if (Buffer.byteLength(line, 'utf8') <= maxBytes) {
    return line;
  }

  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;
  let limit = maxBytes;

  for (const ch of line) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (currentBytes + chBytes > limit && current.length > 0) {
      chunks.push(current);
      current = ` ${ch}`;
      currentBytes = 1 + chBytes;
      limit = maxBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks.join('\r\n');
}

/**
 * Pure TypeScript RFC 5545 iCalendar (.ics) generator with UTF-8 folding and CRLF endings.
 */
export function generateIcsCalendar(params: {
  calendarName: string;
  events: IcsEventInput[];
  generatedAt?: Date;
}): string {
  const nowStamp = formatIcsUtcTimestamp(params.generatedAt ?? new Date());
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Agro-Biotech LIMS//Resource & Equipment Scheduler//TR',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    foldIcsLine(`X-WR-CALNAME:${escapeIcsText(params.calendarName)}`),
  ];

  for (const ev of params.events) {
    lines.push('BEGIN:VEVENT');
    lines.push(foldIcsLine(`UID:${ev.uid}@agro-biotech-lims`));
    lines.push(`DTSTAMP:${ev.createdAt ? formatIcsUtcTimestamp(ev.createdAt) : nowStamp}`);
    lines.push(`DTSTART:${formatIcsUtcTimestamp(ev.startsAt)}`);
    lines.push(`DTEND:${formatIcsUtcTimestamp(ev.endsAt)}`);
    lines.push(foldIcsLine(`SUMMARY:${escapeIcsText(ev.summary)}`));
    if (ev.description) {
      lines.push(foldIcsLine(`DESCRIPTION:${escapeIcsText(ev.description)}`));
    }
    if (ev.location) {
      lines.push(foldIcsLine(`LOCATION:${escapeIcsText(ev.location)}`));
    }
    if (ev.status) {
      lines.push(`STATUS:${ev.status}`);
    }
    if (ev.categories && ev.categories.length > 0) {
      lines.push(
        foldIcsLine(`CATEGORIES:${ev.categories.map((c) => escapeIcsText(c)).join(',')}`)
      );
    }
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
}
