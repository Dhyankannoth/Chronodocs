interface ChronodocMarkProps {
  className?: string;
  alt?: string;
}

export function ChronodocMark({
  className = "h-6 w-auto",
  alt = "ChronoDocs",
}: ChronodocMarkProps) {
  return (
    <img
      src="/assets/logos/chronodocs_logo.png"
      alt={alt}
      className={className}
    />
  );
}
