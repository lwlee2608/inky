"use client";

import { useEffect, useRef } from "react";

export function Mascots({ size = 36 }: { size?: number }) {
  return <><Mascot size={size} /><Mascot size={size} pinky /></>;
}

export function Mascot({ size, pinky = false }: { size: number; pinky?: boolean }) {
  const eyes = useRef<SVGPathElement>(null);

  useEffect(() => {
    const pupils = eyes.current!;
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

    function lookAt(event: MouseEvent) {
      if (event.detail === 0) return; // Keyboard activation has no pointer position.
      const { left, top, width, height } = pupils.ownerSVGElement!.getBoundingClientRect();
      if (!width) return;
      const dx = event.clientX - (left + width / 2);
      const dy = event.clientY - (top + height * 6.5 / 16);
      // Only centered pupils fit in the narrow top and bottom rows of each eye.
      const vertical = Math.abs(dy) > Math.abs(dx);
      const x = vertical ? 0 : Math.sign(dx);
      const y = vertical ? 1.5 * Math.sign(dy) - 0.5 : -0.5;
      const pose = { transform: `translate(${x}px, ${y}px)` };
      glance?.cancel();
      glance = pupils.animate([pose, pose], 850);
    }

    scheduleTurn();
    window.addEventListener("click", lookAt, true);
    return () => {
      clearTimeout(timer);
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
