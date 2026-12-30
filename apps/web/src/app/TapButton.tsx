import { type ButtonHTMLAttributes, useRef } from "react";

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> & { onTap: () => void };

/**
 * A button that also acts on a finger lifting off it. Chrome turns a tap made
 * while the page still coasts after a drag into "stop the fling" and sends no
 * click, so a quick "drag the part, then tap Place" would do nothing. The
 * buttons that follow a drag (placement, selection, phone bar) use this.
 */
export function TapButton({ onTap, ...rest }: Props) {
  const down = useRef(false);
  const tappedAt = useRef(-Infinity);
  return (
    <button
      type="button"
      {...rest}
      onPointerDown={(e) => {
        down.current = e.pointerType !== "mouse";
      }}
      onPointerCancel={() => {
        down.current = false;
      }}
      onPointerUp={(e) => {
        if (!down.current || e.pointerType === "mouse" || rest.disabled) return;
        down.current = false;
        // Touch pointers stay captured by the button: act only if the finger lifted on it.
        const r = e.currentTarget.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
        tappedAt.current = performance.now();
        onTap();
      }}
      onClick={() => {
        // The click that may still follow a tap already handled above.
        if (performance.now() - tappedAt.current < 1000) return;
        onTap();
      }}
    />
  );
}
