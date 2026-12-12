export const WIB_TIME_ZONE = "Asia/Jakarta";
const HOUR_MS = 60 * 60 * 1000;

export type RollingHours = 24 | 48 | 72;
export type ObservationWindow =
  | { mode: "calendar"; from: string; to: string }
  | { mode: "rolling"; hours: RollingHours; endMs: number };

const dateInputFormat = new Intl.DateTimeFormat("en", {
  timeZone: WIB_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit"
});
const dayFormat = new Intl.DateTimeFormat("id-ID", {
  timeZone: WIB_TIME_ZONE, day: "2-digit", month: "short", year: "numeric"
});
const timeFormats = {
  short: new Intl.DateTimeFormat("id-ID", {
    timeZone: WIB_TIME_ZONE, dateStyle: "medium", timeStyle: "short", hourCycle: "h23"
  }),
  medium: new Intl.DateTimeFormat("id-ID", {
    timeZone: WIB_TIME_ZONE, dateStyle: "medium", timeStyle: "medium", hourCycle: "h23"
  })
};

export function observationWindowBounds(range: ObservationWindow) {
  if (range.mode === "rolling") {
    return {
      observedFrom: new Date(range.endMs - range.hours * HOUR_MS).toISOString(),
      observedTo: new Date(range.endMs).toISOString()
    };
  }
  return {
    observedFrom: range.from ? `${range.from}T00:00:00+07:00` : "",
    observedTo: range.to ? `${range.to}T23:59:59.999999+07:00` : ""
  };
}

export function recentCalendarDays(days: number, now = Date.now()) {
  return {
    from: wibCalendarDate(new Date(now - (days - 1) * 24 * HOUR_MS).toISOString()),
    to: wibCalendarDate(new Date(now).toISOString())
  };
}

export function observationTimeMs(value: string) {
  // Older API responses and mocks omit the zone on UTC observations.
  return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`);
}

export function wibCalendarDate(value?: string | null) {
  if (!value) return "";
  const date = observationTimeMs(value);
  if (!Number.isFinite(date)) return "";
  const parts = dateInputFormat.formatToParts(date);
  return ["year", "month", "day"].map((type) => parts.find((part) => part.type === type)?.value).join("-");
}

export function formatWibTimestamp(value?: string | null, precision: "short" | "medium" = "short") {
  if (!value) return "—";
  const date = observationTimeMs(value);
  return Number.isFinite(date) ? `${timeFormats[precision].format(date)} WIB` : "—";
}

export function formatWibDay(value: string) {
  return dayFormat.format(observationTimeMs(`${value}T00:00:00+07:00`));
}
