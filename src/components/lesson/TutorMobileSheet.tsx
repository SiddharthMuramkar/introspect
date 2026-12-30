import { useRef, type ReactNode, type Ref } from 'react';
import { trapDialogTabKey } from '@/components/assessments/runner-sync';
import { SOURCE_CARD_ID } from './SourceCard';

export function TutorMobileSheet({
  sheetRef,
  onClose,
  children,
}: {
  sheetRef: Ref<HTMLDialogElement>;
  onClose: () => void;
  children: ReactNode;
}) {
  const pressedBackdrop = useRef(false);

  return (
    <dialog
      ref={sheetRef}
      aria-label="Tutor"
      data-testid="tutor-sheet"
      className="lesson-tutor-sheet glass-chrome"
      onCancel={(event) => {
        event.preventDefault();
        const card = event.currentTarget.querySelector<HTMLElement>(`#${SOURCE_CARD_ID}:popover-open`);
        if (card) {
          card.hidePopover();
        } else {
          onClose();
        }
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const card = event.currentTarget.querySelector<HTMLElement>(`#${SOURCE_CARD_ID}:popover-open`);
        const focusScope = card ?? (event.currentTarget.firstElementChild as HTMLElement | null);
        trapDialogTabKey(event.nativeEvent, focusScope);
      }}
      onPointerDown={(event) => {
        pressedBackdrop.current =
          event.target === event.currentTarget &&
          event.clientY < event.currentTarget.getBoundingClientRect().top;
      }}
      onPointerCancel={() => {
        pressedBackdrop.current = false;
      }}
      onClick={(event) => {
        const downOnBackdrop = pressedBackdrop.current;
        pressedBackdrop.current = false;
        if (
          downOnBackdrop &&
          event.target === event.currentTarget &&
          event.clientY < event.currentTarget.getBoundingClientRect().top
        ) {
          onClose();
        }
      }}
    >
      {children}
    </dialog>
  );
}
