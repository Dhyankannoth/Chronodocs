"use client";

export interface SplitTextProps {
  text: string;
  phase?: "enter" | "exit";
  splitType?: "chars" | "words";
  delay?: number;
  duration?: number;
  ease?: string;
  className?: string;
  tag?: "h1" | "h2" | "h3" | "p" | "span" | "div";
}

export function SplitText({
  text,
  phase = "enter",
  splitType = "chars",
  delay,
  duration = 0.65,
  ease = "cubic-bezier(0.22, 1, 0.36, 1)",
  className = "",
  tag = "p",
}: SplitTextProps) {
  const Tag = tag;
  const stepMs = delay ?? (phase === "exit" ? 18 : 28);
  const animationName = phase === "exit" ? "split-char-out" : "split-char-in";
  const words = text.split(" ");

  let charCursor = 0;

  return (
    <Tag className={className}>
      <span className="sr-only">{text}</span>
      <span
        aria-hidden="true"
        className="inline-flex flex-wrap items-baseline justify-center gap-x-[0.26em]"
      >
        {splitType === "words"
          ? words.map((word, wordIdx) => (
              <span
                key={`${word}-${wordIdx}`}
                className="inline-block will-change-[transform,opacity]"
                style={{
                  animationName,
                  animationDuration: `${duration}s`,
                  animationTimingFunction: ease,
                  animationDelay: `${wordIdx * stepMs}ms`,
                  animationFillMode: "both",
                }}
              >
                {word}
              </span>
            ))
          : words.map((word, wordIdx) => (
              <span
                key={`${word}-${wordIdx}`}
                className="inline-flex whitespace-nowrap"
              >
                {Array.from(word).map((char, localIdx) => {
                  const index = charCursor++;
                  return (
                    <span
                      key={`${localIdx}-${char}`}
                      className="inline-block will-change-[transform,opacity]"
                      style={{
                        animationName,
                        animationDuration: `${duration}s`,
                        animationTimingFunction: ease,
                        animationDelay: `${index * stepMs}ms`,
                        animationFillMode: "both",
                      }}
                    >
                      {char}
                    </span>
                  );
                })}
              </span>
            ))}
      </span>
    </Tag>
  );
}

export default SplitText;
