/**
 * Line icons for the customer-facing screens (queue display, kitchen display). Inline SVG so they render the same
 * on any TV / tablet browser (emoji fonts differ by device) and take `currentColor` from the surrounding text.
 */
type P = { className?: string };
const base = { fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, viewBox: "0 0 24 24", "aria-hidden": true };

/** Cooking pot with steam — "being prepared". */
export const PotIcon = ({ className }: P) => (
  <svg {...base} className={className}><path d="M3 11h18" /><path d="M5 11v6a3 3 0 0 0 3 3h8a3 3 0 0 0 3-3v-6" /><path d="M2 11h1M21 11h1" /><path d="M9 7c0-1 1-1.5 1-2.5S9 3 9 3M13 7c0-1 1-1.5 1-2.5S13 3 13 3M17 7c0-1 1-1.5 1-2.5S17 3 17 3" /></svg>
);
/** Shopping bag with a tick — "ready, collect". */
export const BagCheckIcon = ({ className }: P) => (
  <svg {...base} className={className}><path d="M5 8h14l-1 12H6L5 8Z" /><path d="M9 8V6a3 3 0 0 1 6 0v2" /><path d="m9 14 2 2 4-4" /></svg>
);
export const CheckIcon = ({ className }: P) => (
  <svg {...base} className={className} strokeWidth={3}><path d="m5 12 5 5L20 7" /></svg>
);
/** Hourglass — "please wait". */
export const HourglassIcon = ({ className }: P) => (
  <svg {...base} className={className}><path d="M6 3h12M6 21h12" /><path d="M7 3c0 5 5 6 5 9s-5 4-5 9M17 3c0 5-5 6-5 9s5 4 5 9" /></svg>
);
/** Paper ticket with a number — "your token". */
export const TicketIcon = ({ className }: P) => (
  <svg {...base} className={className}><path d="M4 5h16v4a3 3 0 0 0 0 6v4H4v-4a3 3 0 0 0 0-6V5Z" /><path d="M10 9.5 11.5 8v8" /></svg>
);
/** Open hand — "collect at the counter". */
export const HandIcon = ({ className }: P) => (
  <svg {...base} className={className}><path d="M18 11V6a2 2 0 0 0-4 0v5M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8" /><path d="M18 8a2 2 0 0 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.3l-3.6-3.6a2 2 0 0 1 2.8-2.8L6 14" /></svg>
);
export const ArrowRightIcon = ({ className }: P) => (
  <svg {...base} className={className}><path d="M5 12h14M13 6l6 6-6 6" /></svg>
);
/** Knife — "cutting". */
export const KnifeIcon = ({ className }: P) => (
  <svg {...base} className={className}><path d="M3 21 14.5 9.5" /><path d="M14.5 9.5 20 4a2 2 0 0 1 0 3l-7.5 7.5-3-3" /></svg>
);
/** Scale — "weighed". */
export const ScaleIcon = ({ className }: P) => (
  <svg {...base} className={className}><path d="M12 3v18M7 21h10M5 7h14" /><path d="m5 7-3 6a3 3 0 0 0 6 0L5 7ZM19 7l-3 6a3 3 0 0 0 6 0l-3-6Z" /></svg>
);
/** Bell — "new order". */
export const BellIcon = ({ className }: P) => (
  <svg {...base} className={className}><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
);
export const XIcon = ({ className }: P) => (
  <svg {...base} className={className} strokeWidth={3}><path d="M6 6l12 12M18 6 6 18" /></svg>
);
/** Clock — waiting time. */
export const ClockIcon = ({ className }: P) => (
  <svg {...base} className={className}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
);

export const UserIcon = ({ className }: P) => (
  <svg {...base} className={className}><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg>
);
export const PhoneIcon = ({ className }: P) => (
  <svg {...base} className={className}><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2Z" /></svg>
);

/** Order-type pictogram: dine-in (plate), takeaway (bag), delivery (scooter). */
export function OrderTypeIcon({ type, className }: { type: string | null | undefined; className?: string }) {
  if (type === "dine_in") return <svg {...base} className={className}><circle cx="12" cy="12" r="6" /><path d="M2 4v6M4 4v16M2 10h4M22 4c-1.5 0-2 2-2 5s1 3 2 3v8" /></svg>;
  if (type === "delivery") return <svg {...base} className={className}><circle cx="6" cy="17" r="3" /><circle cx="18" cy="17" r="3" /><path d="M9 17h6M14 7h3l3 7M3 14h7l2-4" /></svg>;
  return <svg {...base} className={className}><path d="M5 8h14l-1 12H6L5 8Z" /><path d="M9 8V6a3 3 0 0 1 6 0v2" /></svg>;
}
