// A canvas the shared thumbnail renderer (render/thumbs.ts) keeps turning: library cards and the inspector.

import { useEffect, useRef } from "react";

import type { LibraryMeshEntry } from "../render/meshes.ts";
import { thumbs } from "../render/thumbs.ts";

export function Turntable({ entry, width, height, always = false, draggable = false, label }: { entry: LibraryMeshEntry | undefined; width: number; height: number; always?: boolean; draggable?: boolean; label?: string }) {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const c = ref.current;
        if (!c || !entry) return;
        return thumbs.register(c, entry, { always });
    }, [entry, always]);
    const drag = useRef<number | null>(null);
    const handlers = draggable
        ? {
              onPointerDown: (e: React.PointerEvent<HTMLCanvasElement>) => {
                  drag.current = e.clientX;
                  e.currentTarget.setPointerCapture(e.pointerId);
              },
              onPointerMove: (e: React.PointerEvent<HTMLCanvasElement>) => {
                  if (drag.current === null || !ref.current) return;
                  thumbs.nudge(ref.current, (e.clientX - drag.current) * 0.012);
                  drag.current = e.clientX;
              },
              onPointerUp: () => (drag.current = null),
          }
        : {};
    return <canvas ref={ref} width={width} height={height} role="img" aria-label={label ?? entry?.name ?? ""} {...handlers} />;
}

/** Hover speeds a card's turntable up. */
export const hoverCard = (el: HTMLElement, on: boolean): void => {
    const c = el.querySelector("canvas");
    if (c) thumbs.setHover(c, on);
};
