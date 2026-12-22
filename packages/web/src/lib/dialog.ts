import { type SyntheticEvent, useRef } from "react";

/**
 * A native modal dialog that its parent unmounts when it closes. The browser
 * fires "close" only at the next frame, so waiting for it leaves a gap where
 * the dialog is gone from the screen but still open to React, and keys pressed
 * in it are lost. `close` and Esc ("cancel") tell the parent at once instead;
 * "close" stays as the fallback. `onClose` may run twice, so it must only set
 * state.
 */
export function useDialog(onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = () => {
    // Closing first gives the focus back to where it was.
    ref.current?.close();
    onClose();
  };
  const onCancel = (event: SyntheticEvent) => {
    event.preventDefault();
    close();
  };
  return { ref, close, dialogProps: { ref, onCancel, onClose } };
}
