interface ChronodocMarkProps {
  className?: string;
}

export function ChronodocMark({ className = "h-5 w-5" }: ChronodocMarkProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="4"
        y="3"
        width="13"
        height="17"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path
        d="M8 8h5M8 12h5M8 16h3"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="M17 7h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9"
        stroke="#0f766e"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}
