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
    let timer: number;
    let side = pinky ? -1 : 1;

    function scheduleTurn() {
      timer = window.setTimeout(turn, 1500 + Math.random() * 2500);
    }

    function turn() {
      if (Math.random() < 0.12) {
        pupils.style.transform = Math.random() < 0.5 ? "translateY(-2px)" : "translateY(1px)";
        timer = window.setTimeout(turnSideways, 500 + Math.random() * 400);
      } else {
        turnSideways();
      }
    }

    function turnSideways() {
      side = -side;
      pupils.style.transform = `translateX(${side}px)`;
      scheduleTurn();
    }

    function reset() {
      clearTimeout(timer);
      glance?.cancel();
      pupils.style.removeProperty("transform");
      side = pinky ? -1 : 1;
      if (motion.matches) scheduleTurn();
    }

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

    reset();
    motion.addEventListener("change", reset);
    window.addEventListener("click", lookAt, true);
    return () => {
      clearTimeout(timer);
      motion.removeEventListener("change", reset);
      window.removeEventListener("click", lookAt, true);
      glance?.cancel();
    };
  }, [pinky]);

  return (
    <svg aria-hidden className="mascot" width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges">
      <use href={pinky ? "/pinky.svg#face" : "/inky.svg#face"} />
      <path transform={pinky ? "translate(-1)" : "translate(1)"} fill="#2121de" d="M4 6h2v2H4z M10 6h2v2h-2z" ref={eyes} />
    </svg>
  );
}
