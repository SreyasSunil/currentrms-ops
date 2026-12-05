import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import CloseButton from "./CloseButton";

/**
 * Full-screen product image viewer. Opens centred at a useful size, zooms on
 * plain wheel scroll or click, supports +/- buttons and Escape to close.
 */
export default function Lightbox({
  src, title, onClose,
}: { src: string; title: string; onClose: () => void }) {
  const [zoom, setZoom] = useState(1);
  const [loaded, setLoaded] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const stableClose = useCallback(() => closeRef.current(), []);
  const clamp = (z: number) => Math.min(5, Math.max(1, Math.round(z * 100) / 100));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") stableClose();
      if (e.key === "+" || e.key === "=") setZoom((z) => clamp(z + 0.25));
      if (e.key === "-") setZoom((z) => clamp(z - 0.25));
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [stableClose]);

  // React's onWheel is passive; attach a native non-passive listener so the
  // page never scrolls behind the viewer while zooming.
  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setZoom((z) => clamp(z + (e.deltaY < 0 ? 0.25 : -0.25)));
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, []);

  // Rendered into document.body: cards use backdrop-filter, which would trap
  // a position:fixed overlay inside the card and push it off-centre.
  return createPortal(
    <div className="lightbox-backdrop" onMouseDown={(e) => {
      if (e.target === e.currentTarget) stableClose();
    }}>
      <div className="lightbox" role="dialog" aria-modal="true" aria-label={`${title} image`}>
        <div className="lightbox-head">
          <strong>{title}</strong>
          <div className="lightbox-tools">
            <button type="button" className="btn icon-btn" aria-label="Zoom out"
              onClick={() => setZoom((z) => clamp(z - 0.25))}>−</button>
            <span className="zoom-level" aria-live="polite">{Math.round(zoom * 100)}%</span>
            <button type="button" className="btn icon-btn" aria-label="Zoom in"
              onClick={() => setZoom((z) => clamp(z + 0.25))}>+</button>
            <button type="button" className="btn icon-btn" aria-label="Reset zoom"
              onClick={() => setZoom(1)}>⤢</button>
            <CloseButton onClick={stableClose} label="Close image" />
          </div>
        </div>
        <div className="lightbox-stage" ref={stageRef}>
          {!loaded && <div className="lightbox-spinner" aria-label="Loading image" />}
          <img src={src} alt={title} className={loaded ? "ready" : ""}
            style={{ transform: `scale(${zoom})` }}
            onClick={() => setZoom((z) => (z >= 2 ? 1 : clamp(z + 0.5)))}
            onLoad={(e) => {
              const img = e.currentTarget;
              const stage = stageRef.current;
              if (stage && img.naturalWidth > 0) {
                const fit = Math.min(
                  (stage.clientWidth * 0.85) / img.naturalWidth,
                  (stage.clientHeight * 0.85) / img.naturalHeight,
                );
                setZoom(clamp(Math.min(3, Math.max(1.5, fit))));
              }
              setLoaded(true);
            }}
            draggable={false} />
        </div>
        <p className="lightbox-hint muted">Scroll or click to zoom · Escape to close</p>
      </div>
    </div>,
    document.fullscreenElement ?? document.body,
  );
}
