import { useEffect } from "react";

/** Full-size product image viewer. Escape / backdrop / ✕ all close it. */
export default function Lightbox({
  src, title, onClose,
}: { src: string; title: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

  return (
    <div className="lightbox-backdrop" onMouseDown={(e) => {
      if (e.target === e.currentTarget) onClose();
    }}>
      <div className="lightbox" role="dialog" aria-modal="true" aria-label={`${title} image`}>
        <div className="lightbox-head">
          <strong>{title}</strong>
          <button className="btn small" onClick={onClose} aria-label="Close image">✕</button>
        </div>
        <img src={src} alt={title} />
      </div>
    </div>
  );
}
