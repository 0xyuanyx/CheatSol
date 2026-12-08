import { useEffect, useRef } from "react";

export function CompletionDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  function close() {
    if (document.activeElement === document.body || dialogRef.current?.contains(document.activeElement)) {
      document.getElementById("result")?.focus();
    }
    onClose();
  }

  return <dialog ref={dialogRef} className="completion-dialog" aria-labelledby="completion-title"
    aria-describedby="completion-description" onClose={close}>
    <h2 id="completion-title">Devnet 송금이 완료되었습니다</h2>
    <p id="completion-description">Devnet RPC에서 승인한 수취인과 송금액을 확인했습니다.</p>
    <form method="dialog" className="actions">
      <button type="submit">확인</button>
    </form>
  </dialog>;
}
