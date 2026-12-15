const UNITS = [
  { max: 60, size: 1, name: "s" },
  { max: 3600, size: 60, name: "min" },
  { max: 86_400, size: 3600, name: "h" },
  { max: Number.POSITIVE_INFINITY, size: 86_400, name: "d" },
] as const;

/** How long between two times, roughly: `45 s`, `12 min`, `3 h`, `2 d`. */
export function duration(from: string | Date, to: Date): string {
  const seconds = Math.max(0, Math.floor((to.getTime() - new Date(from).getTime()) / 1000));
  const unit = UNITS.find((u) => seconds < u.max) ?? UNITS[3];
  return `${Math.floor(seconds / unit.size)} ${unit.name}`;
}

/** A time before now, relative to it: `just now` under 10 seconds, else `12 min ago`. */
export function ago(time: string | Date, now: Date): string {
  const seconds = (now.getTime() - new Date(time).getTime()) / 1000;
  return seconds < 10 ? "just now" : `${duration(time, now)} ago`;
}
