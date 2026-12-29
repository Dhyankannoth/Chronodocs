import { useEffect, useRef, useState } from "react";
import { CardDeal, type DealCard } from "../../components/ui/card-deal";
import { SplitText } from "../../components/ui/split-text";

interface FeatureItem {
  title: string;
  description: string;
}

const HEADLINE_LINES = [
  "Built for Living Docs.",
  "Synced to Every Commit.",
  "Reviewed, Never Overwritten.",
  "Searchable From Day One.",
];

const ENTER_DELAY_MS = 28;
const ENTER_DURATION_S = 0.65;
const HOLD_MS = 2400;
const EXIT_DELAY_MS = 16;
const EXIT_DURATION_S = 0.42;

function CyclingSplitHeadline() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [lineIndex, setLineIndex] = useState(0);
  const [phase, setPhase] = useState<"enter" | "exit">("enter");
  const [isVisible, setIsVisible] = useState(true);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      ([entry]) => {
        setIsVisible(entry.isIntersecting);
      },
      { rootMargin: "80px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!isVisible) return;
    const line = HEADLINE_LINES[lineIndex];
    const timer = window.setTimeout(
      () => {
        if (phase === "enter") {
          setPhase("exit");
        } else {
          setLineIndex((prev) => (prev + 1) % HEADLINE_LINES.length);
          setPhase("enter");
        }
      },
      phase === "enter"
        ? line.length * ENTER_DELAY_MS + ENTER_DURATION_S * 1000 + HOLD_MS
        : line.length * EXIT_DELAY_MS + EXIT_DURATION_S * 1000 + 80,
    );
    return () => window.clearTimeout(timer);
  }, [isVisible, lineIndex, phase]);

  return (
    <div
      ref={wrapRef}
      className="pointer-events-none absolute inset-0 flex items-center justify-center px-6 pb-[6svh] text-center"
    >
      <div
        className="will-change-[transform,opacity]"
        style={{
          opacity: "clamp(0, 1 - (var(--p) - 0.06) / 0.13, 1)",
          transform:
            "translate3d(0, calc(clamp(0, (var(--p) - 0.06) / 0.13, 1) * -28svh), 0) scale(calc(1 - clamp(0, (var(--p) - 0.06) / 0.13, 1) * 0.08))",
        }}
      >
        <SplitText
          key={`${lineIndex}-${phase}`}
          tag="h2"
          text={HEADLINE_LINES[lineIndex]}
          phase={phase}
          delay={phase === "exit" ? EXIT_DELAY_MS : ENTER_DELAY_MS}
          duration={phase === "exit" ? EXIT_DURATION_S : ENTER_DURATION_S}
          className="text-[clamp(2.25rem,5.5vw,4rem)] leading-[1.08] font-medium tracking-[-0.04em] text-balance text-white"
        />
      </div>
    </div>
  );
}

const FEATURES: FeatureItem[] = [
  {
    title: "Auto Docs",
    description: "Generate full docs straight from your repo.",
  },
  {
    title: "Stay in Sync",
    description: "Review suggested doc updates on every push.",
  },
  {
    title: "Instant Search",
    description: "Find any answer across your docs fast.",
  },
  {
    title: "Team Control",
    description: "Restore past versions and manage who edits.",
  },
];

const FEATURE_CARDS: DealCard[] = FEATURES.map((feature) => ({
  label: `${feature.title}: ${feature.description}`,
  content: (
    <div className="h-full w-full rounded-[16px] border border-black/[0.08] bg-[var(--deal-bg,#ffffff)] text-[var(--deal-ink,#0a0a0b)] [container-type:size]">
      <div className="flex h-full flex-col justify-between p-[6cqw]">
        <h3 className="text-[7.5cqw] leading-[1.05] font-medium tracking-[-0.03em]">
          {feature.title}
        </h3>
        <p className="max-w-[68%] text-[3.8cqw] leading-[1.35] text-[var(--deal-mute,#525866)]">
          {feature.description}
        </p>
      </div>
    </div>
  ),
}));

export function FeaturesSection() {
  return (
    <div id="features" aria-label="Features" className="relative bg-black text-white">
      <CardDeal
        cards={FEATURE_CARDS}
        columns={2}
        aspect={0.62}
        radius={16}
        length={2.8}
        start={0.22}
        tint="#0d273d"
        tintInk="#ffffff"
        shade="#000c17"
        curl={85}
        showGlow={false}
        headroom={0.16}
        footroom={0.12}
        className="bg-black text-white"
      >
        {/* Pure black base canvas matching the hero */}
        <div className="pointer-events-none absolute inset-0 bg-black" />

        {/* Architectural vertical hairlines matching the hero's structural grid */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-6 right-6 flex justify-between min-[801px]:left-8 min-[801px]:right-8 min-[1101px]:left-16 min-[1101px]:right-16"
          style={{
            maskImage:
              "linear-gradient(transparent, black 18%, black 82%, transparent)",
            WebkitMaskImage:
              "linear-gradient(transparent, black 18%, black 82%, transparent)",
          }}
        >
          <i className="w-px bg-white/[0.125]" />
          <i className="hidden w-px bg-white/[0.125] min-[801px]:block" />
          <i className="w-px bg-white/[0.125]" />
          <i className="hidden w-px bg-white/[0.125] min-[801px]:block" />
          <i className="w-px bg-white/[0.125]" />
        </div>

        {/* Seamless black top and bottom edge vignette */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[16svh] bg-[linear-gradient(180deg,#000000_0%,transparent_100%)]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-[18svh] bg-[linear-gradient(0deg,#000000_0%,transparent_100%)]"
        />

        {/* Cycling SplitText intro headline that lifts and fades as the deal begins */}
        <CyclingSplitHeadline />
      </CardDeal>
    </div>
  );
}
