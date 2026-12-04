/** Small, consistent line icons for the navigation. No icon library needed. */
const PATHS: Record<string, string[]> = {
  Dashboard: ["M3 3h7v7H3z", "M14 3h7v4h-7z", "M14 10h7v11h-7z", "M3 13h7v8H3z"],
  Sales: ["M3 20h18", "M6 16v-4", "M11 16V8", "M16 16v-6", "M5 9l5-4 4 3 6-5", "M17 3h3v3"],
  Opportunities: ["M6 3h9l5 5v13H6z", "M15 3v5h5", "M9 13h8", "M9 17h6"],
  "Work Orders": ["M4 4h16v16H4z", "M8 12l3 3 5-6"],
  "Upcoming Jobs": ["M4 6h16v14H4z", "M4 10h16", "M8 3v4", "M16 3v4", "M8 14h3"],
  "Product Monitoring": ["M4 7l8-4 8 4v10l-8 4-8-4z", "M4 7l8 4 8-4", "M12 11v10"],
  "Product Groups": ["M4 6h8v5H4z", "M12 6h8v5h-8z", "M4 14h8v5H4z", "M12 14h8v5h-8z"],
  "Monitoring Rules": ["M5 6h14", "M5 12h14", "M5 18h14", "M9 4v4", "M15 10v4", "M8 16v4"],
  Notifications: ["M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9", "M10 21h4"],
  "Synchronization Logs": ["M20 12a8 8 0 1 1-3-6", "M20 4v5h-5", "M12 8v5l3 2"],
  Settings: ["M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6", "M19 12a7 7 0 0 0-.1-1l2-1.5-2-3.5-2.4.9a7 7 0 0 0-1.7-1L14.5 3h-4l-.4 2.9a7 7 0 0 0-1.7 1l-2.4-.9-2 3.5 2 1.5a7 7 0 0 0 0 2l-2 1.5 2 3.5 2.4-.9a7 7 0 0 0 1.7 1l.4 2.9h4l.4-2.9a7 7 0 0 0 1.7-1l2.4.9 2-3.5-2-1.5c.1-.3.1-.7.1-1z"],
  Admin: ["M16 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M9 10a4 4 0 1 0 0-8 4 4 0 0 0 0 8", "M22 20v-2a4 4 0 0 0-3-3.9", "M16 3.1a4 4 0 0 1 0 7.8"],
};

export default function Icon({ name, size = 16 }: { name: string; size?: number }) {
  const paths = PATHS[name] ?? PATHS.Dashboard;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" style={{ flex: "0 0 auto" }}>
      {paths.map((d, i) => <path key={i} d={d} />)}
    </svg>
  );
}
