export function formatSettingsDate(value: string | Date, locale?: string): string {
  return new Intl.DateTimeFormat(locale, {
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(value instanceof Date ? value : new Date(value));
}

export function formatSettingsRelativeTime(
  value: string | Date,
  now = new Date(),
  locale?: string,
): string {
  const date = value instanceof Date ? value : new Date(value);
  const deltaSeconds = Math.round((date.getTime() - now.getTime()) / 1_000);
  const units: readonly [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 31_536_000],
    ["month", 2_592_000],
    ["week", 604_800],
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
    ["second", 1],
  ];
  const [unit, secondsPerUnit] = units.find(([, size]) => Math.abs(deltaSeconds) >= size) ?? units.at(-1)!;
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
    Math.round(deltaSeconds / secondsPerUnit),
    unit,
  );
}
