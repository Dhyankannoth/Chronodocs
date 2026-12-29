import NavigationAndHero from "../sections/navigation-and-hero/App";
import "../sections/navigation-and-hero/style.css";
import { FeaturesSection } from "../sections/features/FeaturesSection";

export function LandingPage() {
  return (
    <div className="bg-black text-white">
      <div className="navigation-and-hero-root">
        <NavigationAndHero />
      </div>
      <FeaturesSection />
    </div>
  );
}
