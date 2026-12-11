export function Logo({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <rect width="32" height="32" rx="8" className="fill-indigo-600" />
      <path d="M10 8h8l5 5v11a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2Z" fill="white" opacity=".95" />
      <path d="M18 8v4a1 1 0 0 0 1 1h4" fill="none" stroke="#c7d2fe" strokeWidth="1.5" />
      <path d="M11.5 17h9M11.5 20.5h6" stroke="#4f46e5" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
