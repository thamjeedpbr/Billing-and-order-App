"use client";
import { useRef, useState, type DragEvent } from "react";

/**
 * Drag-to-reorder for the lane's stops (Quikpair uses vuedraggable; this is the same behaviour on the browser's own
 * drag events, so it costs no dependency).
 *
 * Only the handle starts a drag — the rows carry links and buttons, and making the whole row draggable would make
 * those impossible to use, on a touch screen most of all. Rows are moved as the pointer passes them, so the list
 * always shows the order that will be saved rather than only settling on drop.
 */
export function useDragOrder<T>(items: T[], apply: (next: T[]) => void, keyOf: (item: T) => string | number) {
  const [dragging, setDragging] = useState<string | number | null>(null);
  const [over, setOver] = useState<string | number | null>(null);
  // Held in a ref as well: the drag handlers fire faster than state settles.
  const from = useRef<number | null>(null);

  const move = (a: number, b: number) => {
    if (a === b || a < 0 || b < 0 || a >= items.length || b >= items.length) return;
    const next = [...items];
    const [row] = next.splice(a, 1);
    next.splice(b, 0, row!);
    apply(next);
  };

  return {
    dragging,
    over,
    /** Spread onto the drag handle. */
    handleProps: (index: number) => ({
      draggable: true,
      onDragStart: (e: DragEvent) => {
        from.current = index;
        setDragging(keyOf(items[index]!));
        e.dataTransfer.effectAllowed = "move";
        // Firefox will not start a drag without data on the transfer.
        e.dataTransfer.setData("text/plain", String(index));
      },
      onDragEnd: () => { from.current = null; setDragging(null); setOver(null); },
      style: { cursor: "grab" as const },
      title: "Drag to reorder",
    }),
    /** Spread onto the row. */
    rowProps: (index: number) => ({
      onDragOver: (e: DragEvent) => {
        if (from.current == null) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(keyOf(items[index]!));
        if (from.current !== index) { move(from.current, index); from.current = index; }
      },
      onDrop: (e: DragEvent) => { e.preventDefault(); from.current = null; setDragging(null); setOver(null); },
      onDragLeave: () => setOver(null),
    }),
    /** Keyboard equivalent, so reordering is not mouse-only. */
    moveBy: (index: number, by: number) => move(index, index + by),
  };
}

/** The six-dot grip every drag handle uses. */
export function GripIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4" aria-hidden>
      <path d="M7 4a1 1 0 100 2 1 1 0 000-2zM7 9a1 1 0 100 2 1 1 0 000-2zM7 14a1 1 0 100 2 1 1 0 000-2zM13 4a1 1 0 100 2 1 1 0 000-2zM13 9a1 1 0 100 2 1 1 0 000-2zM13 14a1 1 0 100 2 1 1 0 000-2z" />
    </svg>
  );
}
