/** The crystal of the favicon in the colour of the surrounding text. */
export function CrystalMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinejoin="round"
      strokeWidth="1.25"
      aria-hidden
      className={className}
    >
      <path d="M6.4 5H17.6L22 9.235L12 21.5L2 9.235Z" fill="currentColor" fillOpacity="0.1" />
      <path d="M2 9.235H22M6.4 5L7 9.235L12 21.5L17 9.235L17.6 5M7 9.235L9.4 5L12 9.235L14.6 5L17 9.235M12 9.235V21.5" />
    </svg>
  )
}
