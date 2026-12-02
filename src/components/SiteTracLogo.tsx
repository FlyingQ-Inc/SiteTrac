import React from 'react';

interface SiteTracLogoProps {
  className?: string;
}

/**
 * SiteTrac brand mark — Geometric Site Pin + Survey Crosshair + precision S-track route.
 */
export const SiteTracLogo: React.FC<SiteTracLogoProps> = ({ className = 'h-9 w-9' }) => (
  <svg
    viewBox="0 0 64 64"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="st-ui-bg" x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#23252c" />
        <stop offset="100%" stopColor="#131418" />
      </linearGradient>
      <linearGradient id="st-ui-pin-fill" x1="32" y1="12" x2="32" y2="53" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#2dd4bf" stopOpacity="0.28" />
        <stop offset="100%" stopColor="#0d9488" stopOpacity="0.08" />
      </linearGradient>
      <linearGradient id="st-ui-pin-stroke" x1="18" y1="14" x2="46" y2="52" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#5eead4" />
        <stop offset="100%" stopColor="#14b8a6" />
      </linearGradient>
      <linearGradient id="st-ui-track" x1="36" y1="21" x2="27" y2="39" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#fbbf24" />
        <stop offset="55%" stopColor="#f59e0b" />
        <stop offset="100%" stopColor="#5eead4" />
      </linearGradient>
    </defs>

    <rect width="64" height="64" rx="15" fill="url(#st-ui-bg)" />
    <rect
      x="2.5"
      y="2.5"
      width="59"
      height="59"
      rx="12.5"
      stroke="#2dd4bf"
      strokeOpacity="0.24"
      strokeWidth="1.5"
    />

    <circle
      cx="32"
      cy="30"
      r="21.5"
      stroke="#9ca3af"
      strokeOpacity="0.18"
      strokeWidth="1"
      strokeDasharray="3 3"
    />
    <line x1="32" y1="6.5" x2="32" y2="10.5" stroke="#2dd4bf" strokeOpacity="0.55" strokeWidth="1.5" strokeLinecap="round" />
    <line x1="32" y1="54.5" x2="32" y2="57.5" stroke="#2dd4bf" strokeOpacity="0.45" strokeWidth="1.5" strokeLinecap="round" />
    <line x1="7.5" y1="30" x2="11.5" y2="30" stroke="#2dd4bf" strokeOpacity="0.55" strokeWidth="1.5" strokeLinecap="round" />
    <line x1="52.5" y1="30" x2="56.5" y2="30" stroke="#2dd4bf" strokeOpacity="0.55" strokeWidth="1.5" strokeLinecap="round" />

    <path
      d="M32 13C23.163 13 16 20.059 16 28.766C16 39.2 28.25 49.45 31.1 51.72C31.63 52.14 32.37 52.14 32.9 51.72C35.75 49.45 48 39.2 48 28.766C48 20.059 40.837 13 32 13Z"
      fill="url(#st-ui-pin-fill)"
      stroke="url(#st-ui-pin-stroke)"
      strokeWidth="2.5"
      strokeLinejoin="round"
    />

    <path
      d="M36.5 22.2C32 21.6 27.2 23.2 27.2 26.2C27.2 29.2 36.8 29.4 36.8 32.6C36.8 35.8 32 37.3 27.5 36.6"
      stroke="url(#st-ui-track)"
      strokeWidth="2.75"
      strokeLinecap="round"
      fill="none"
    />

    <circle cx="37.2" cy="22.3" r="3.4" fill="#f59e0b" fillOpacity="0.28" />
    <circle cx="37.2" cy="22.3" r="2.1" fill="#fbbf24" />
    <circle cx="27.2" cy="36.5" r="2.1" fill="#5eead4" />
  </svg>
);
