"use client";

import { useEffect, useRef } from "react";

export function Mascots({ size = 36 }: { size?: number }) {
  return <><Mascot size={size} /><Mascot size={size} pinky /></>;
}

export function Mascot({ size, pinky = false }: { size: number; pinky?: boolean }) {
  const eyes = useRef<SVGPathElement>(null);

  useEffect(() => {
    const pupils = eyes.current!;
    const motion = matchMedia("(prefers-reduced-motion: no-preference)");
    let glance: Animation | undefined;

    function lookAt(event: MouseEvent) {
      if (!motion.matches) return;
      const { left, top, width, height } = pupils.ownerSVGElement!.getBoundingClientRect();
      if (!width) return;
      const dx = event.clientX - (left + width / 2);
      const dy = event.clientY - (top + height * 6.5 / 16);
      // A 2×2 pupil can move 1 unit sideways and 1.5 vertically in a 4×5 eye.
      const distance = Math.hypot(dx, dy) || 1;
      const x = dx / distance;
      const y = 1.5 * dy / distance - 0.5;
      const pose = { transform: `translate(${x}px, ${y}px)` };
      glance?.cancel();
      glance = pupils.animate([pose, pose], 850);
    }

    window.addEventListener("click", lookAt, true);
    return () => {
      window.removeEventListener("click", lookAt, true);
      glance?.cancel();
    };
  }, []);

  return (
    <svg aria-hidden className="mascot" width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges">
      <use href={pinky ? "/pinky.svg#face" : "/inky.svg#face"} />
      <path className={pinky ? "pinky" : "inky"} fill="#2121de" d="M4 6h2v2H4z M10 6h2v2h-2z" ref={eyes} />
    </svg>
  );
}
