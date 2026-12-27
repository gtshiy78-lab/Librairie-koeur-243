/**
 * Official visual mark for Librairie Kœur inspired by the reference identity:
 * an open royal-blue book topped with a golden crown.
 */
export function BrandMark({ className = 'h-7 w-7' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 48 44"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {/* Golden crown above the open book */}
      <path
        d="M16 14.5L13.5 6.5L20 10.5L24 3.5L28 10.5L34.5 6.5L32 14.5H16Z"
        fill="#EAB308"
        stroke="#CA8A04"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      <circle cx="13.5" cy="5.5" r="1.4" fill="#EAB308" />
      <circle cx="24" cy="2.6" r="1.6" fill="#EAB308" />
      <circle cx="34.5" cy="5.5" r="1.4" fill="#EAB308" />

      {/* Open book — left & right royal blue wings */}
      <path
        d="M23.5 21.5C19 18.2 12.2 16.8 5.5 17.5V35.5C12.2 34.8 19 36.2 23.5 39.8V21.5Z"
        fill="#1E40AF"
      />
      <path
        d="M24.5 21.5C29 18.2 35.8 16.8 42.5 17.5V35.5C35.8 34.8 29 36.2 24.5 39.8V21.5Z"
        fill="#0B1E78"
      />
      {/* Crisp white inner pages */}
      <path
        d="M23.5 22.8C19.6 19.9 13.6 18.7 7.8 19.3V33.6C13.6 33 19.6 34.2 23.5 37.3V22.8Z"
        fill="#FFFFFF"
      />
      <path
        d="M24.5 22.8C28.4 19.9 34.4 18.7 40.2 19.3V33.6C34.4 33 28.4 34.2 24.5 37.3V22.8Z"
        fill="#EFF4FF"
      />
      {/* Subtle spine accent */}
      <path
        d="M24 21.5V39.8"
        stroke="#0B1E78"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      {/* Indigo bottom ribbon curve */}
      <path
        d="M4 37.5C11.5 36.2 18.8 37.6 24 41.2C29.2 37.6 36.5 36.2 44 37.5"
        stroke="#3B1D8E"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function FlagCdfIcon({ className = 'h-4 w-6 rounded-[2px]' }: { className?: string }) {
  return (
    <svg viewBox="0 0 36 24" className={className} aria-hidden="true">
      <rect width="36" height="24" fill="#007FFF" />
      <path d="M0 19.5L31 0H36V4.5L5 24H0V19.5Z" fill="#F7D618" />
      <path d="M0 21L33 0H36V3L3 24H0V21Z" fill="#CE1021" />
      <path
        d="M6.8 3.2L7.7 5.9H10.5L8.2 7.5L9.1 10.2L6.8 8.6L4.5 10.2L5.4 7.5L3.1 5.9H5.9L6.8 3.2Z"
        fill="#F7D618"
      />
    </svg>
  );
}

export function FlagUsdIcon({ className = 'h-4 w-6 rounded-[2px]' }: { className?: string }) {
  return (
    <svg viewBox="0 0 36 24" className={className} aria-hidden="true">
      <rect width="36" height="24" fill="#FFFFFF" />
      <rect y="0" width="36" height="2.4" fill="#B22234" />
      <rect y="4.8" width="36" height="2.4" fill="#B22234" />
      <rect y="9.6" width="36" height="2.4" fill="#B22234" />
      <rect y="14.4" width="36" height="2.4" fill="#B22234" />
      <rect y="19.2" width="36" height="2.4" fill="#B22234" />
      <rect width="15.5" height="12.6" fill="#3C3B6E" />
      <g fill="#FFFFFF">
        <circle cx="3" cy="2.6" r="0.8" />
        <circle cx="7.7" cy="2.6" r="0.8" />
        <circle cx="12.4" cy="2.6" r="0.8" />
        <circle cx="5.3" cy="6.2" r="0.8" />
        <circle cx="10.1" cy="6.2" r="0.8" />
        <circle cx="3" cy="9.8" r="0.8" />
        <circle cx="7.7" cy="9.8" r="0.8" />
        <circle cx="12.4" cy="9.8" r="0.8" />
      </g>
    </svg>
  );
}
