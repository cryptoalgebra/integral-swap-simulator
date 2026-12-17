const DAY = 86_400;
const HOUR = 3600;
const MINUTE = 60;
const EVENING = 20 * HOUR;
const OPEN = 9 * HOUR + 30 * MINUTE;

const Segment = {
  closed: 0,
  overnight: 1,
  session: 2,
  openSpike: 3,
  openAfterClosure: 4,
  closeRamp: 5,
  extended: 6,
  reopen: 7,
} as const;

type SegmentId = typeof Segment[keyof typeof Segment];
type SegmentQuote = readonly [current: SegmentId, next: SegmentId, blendBps: number];

const goodFridays: Readonly<Record<number, number>> = {
  2026: 403,
  2027: 326,
  2028: 414,
  2029: 330,
  2030: 419,
};

function weekday(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function nthWeekday(year: number, month: number, dayOfWeek: number, occurrence: number): number {
  return 1 + (dayOfWeek + 7 - weekday(year, month, 1)) % 7 + (occurrence - 1) * 7;
}

function observed(year: number, month: number, day: number): number {
  const wd = weekday(year, month, day);
  return wd === 6 ? day - 1 : wd === 0 ? day + 1 : day;
}

function holiday(year: number, month: number, day: number): boolean {
  switch (month) {
    case 1: return day === observed(year, 1, 1) || day === nthWeekday(year, 1, 1, 3);
    case 2: return day === nthWeekday(year, 2, 1, 3);
    case 5: return day === 31 - (weekday(year, 5, 31) + 6) % 7;
    case 6: return day === observed(year, 6, 19);
    case 7: return day === observed(year, 7, 4);
    case 9: return day === nthWeekday(year, 9, 1, 1);
    case 11: return day === nthWeekday(year, 11, 4, 4);
    case 12: return day === observed(year, 12, 25);
    default: return month * 100 + day === goodFridays[year];
  }
}

function earlyClose(year: number, month: number, day: number, wd: number): boolean {
  if (month === 11) return day === nthWeekday(year, 11, 4, 4) + 1;
  if (month === 12) return day === 24 && wd >= 1 && wd <= 5 && observed(year, 12, 25) !== 24;
  return month === 7 && day === 3 && wd >= 1 && wd <= 5 && observed(year, 7, 4) !== 3;
}

function tradingDay(localDate: Date): boolean {
  const wd = localDate.getUTCDay();
  return wd !== 0 && wd !== 6 && !holiday(localDate.getUTCFullYear(), localDate.getUTCMonth() + 1, localDate.getUTCDate());
}

function shortDay(localDate: Date): boolean {
  return earlyClose(localDate.getUTCFullYear(), localDate.getUTCMonth() + 1, localDate.getUTCDate(), localDate.getUTCDay());
}

function fixed(id: SegmentId): SegmentQuote {
  return [id, id, 0];
}

function blend(current: SegmentId, next: SegmentId, elapsed: number, duration: number): SegmentQuote {
  if (elapsed >= duration) return fixed(next);
  const steppedSeconds = Math.floor(elapsed / MINUTE) * MINUTE;
  return [current, next, Math.floor(steppedSeconds * 10_000 / duration)];
}

/** NyseFeeSource on Base, including the contract's holiday and minute-step rules. */
export function nyseFeeSegment(timestamp: number): SegmentQuote {
  const utcYear = new Date(timestamp * 1000).getUTCFullYear();
  const dstStart = Date.UTC(utcYear, 2, nthWeekday(utcYear, 3, 0, 2), 7) / 1000;
  const dstEnd = Date.UTC(utcYear, 10, nthWeekday(utcYear, 11, 0, 1), 6) / 1000;
  const dst = utcYear >= 2026 && timestamp >= dstStart && timestamp < dstEnd;
  const localTime = timestamp - (dst ? 4 : 5) * HOUR;
  const sec = localTime % DAY;
  const date = new Date(localTime * 1000);
  const trading = tradingDay(date);
  const early = trading && shortDay(date);

  if (sec >= EVENING) {
    if (!tradingDay(new Date((localTime + DAY) * 1000))) return fixed(Segment.closed);
    if (trading && !early) return fixed(Segment.overnight);
    return blend(Segment.reopen, Segment.overnight, sec - EVENING, HOUR);
  }
  if (!trading) return fixed(Segment.closed);
  if (sec < 4 * HOUR) return fixed(Segment.overnight);
  if (sec < OPEN) return fixed(Segment.extended);

  const close = (early ? 13 : 16) * HOUR;
  if (sec >= close) return fixed(sec < (early ? 17 * HOUR : EVENING) ? Segment.extended : Segment.closed);
  if (sec - OPEN < HOUR) {
    const yesterday = new Date((localTime - DAY) * 1000);
    const spike = !tradingDay(yesterday) || shortDay(yesterday) ? Segment.openAfterClosure : Segment.openSpike;
    return blend(spike, Segment.session, sec - OPEN, HOUR);
  }
  const ramp = 30 * MINUTE;
  return sec >= close - ramp ? blend(Segment.session, Segment.closeRamp, sec - (close - ramp), ramp) : fixed(Segment.session);
}
