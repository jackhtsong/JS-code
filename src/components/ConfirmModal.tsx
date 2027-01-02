import React, { useEffect, useRef } from 'react';

interface ConfirmModalProps {
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Start on Cancel, so a stray Enter does not confirm something that loses work. */
  focusCancel?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

// In-app replacement for window.confirm. Mount it only while the question is open.
export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  title,
  message,
  confirmLabel,
  cancelLabel = 'Cancel',
  focusCancel = false,
  onConfirm,
  onCancel,
}) => {
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    // Capture phase, so no key reaches a shortcut, terminal, or panel behind the modal.
    const onKeyDown = (e: KeyboardEvent) => {
      e.stopPropagation();
      const buttons = [...cardRef.current!.querySelectorAll('button')];
      const focused = buttons.findIndex((b) => b === document.activeElement);
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancelRef.current();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        const step = e.shiftKey ? -1 : 1;
        const next = focused < 0 ? 0 : (focused + step + buttons.length) % buttons.length;
        buttons[next].focus();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <div
        ref={cardRef}
        className="modal-card confirm-modal"
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        aria-describedby={message ? 'confirm-modal-message' : undefined}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h3 className="modal-title">{title}</h3>
        {message && (
          <p id="confirm-modal-message" className="modal-message">
            {message}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" className="secondary-btn" autoFocus={focusCancel} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button type="button" className="primary-btn" autoFocus={!focusCancel} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
