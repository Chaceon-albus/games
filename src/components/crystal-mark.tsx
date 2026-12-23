export const CRYSTAL_OUTLINE = 'M6.4 5H17.6L22 9.234980L12 21.5L2 9.234980Z'
export const CRYSTAL_LINES =
  'M2 9.234980H22M6.4 5L7 9.234980L12 21.5L17 9.234980L17.6 5M7 9.234980L9.4 5L12 9.234980L14.6 5L17 9.234980M12 9.234980V21.5'

/** The crystal of the favicon in the colour of the surrounding text. */
export function CrystalMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={className}
    >
      <path d={CRYSTAL_OUTLINE} fill="currentColor" fillOpacity="0.1" strokeWidth="1.6" />
      <path d={CRYSTAL_LINES} strokeWidth="1.1" />
    </svg>
  )
}
