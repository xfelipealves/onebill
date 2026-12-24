import { CheckCircleIcon, CircleIcon, CircleNotchIcon, type Icon, MinusCircleIcon, ProhibitIcon, WarningIcon } from "@phosphor-icons/react";
import type { Tone } from "./words.ts";

/** Every state has its own shape, so it can be read without colour. */
const ICON: Record<Tone, { icon: Icon; weight: "bold" | "fill" }> = {
  good: { icon: CircleIcon, weight: "bold" },
  wait: { icon: WarningIcon, weight: "fill" },
  held: { icon: ProhibitIcon, weight: "bold" },
  busy: { icon: CircleNotchIcon, weight: "bold" },
  done: { icon: CheckCircleIcon, weight: "fill" },
  shut: { icon: MinusCircleIcon, weight: "bold" },
};

export function StateIcon({ tone }: { tone: Tone }) {
  const { icon: Shape, weight } = ICON[tone];
  return <Shape aria-hidden weight={weight} className={`state state-${tone}`} />;
}
