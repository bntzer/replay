import { useRef, useState } from 'react';
import { UPLOAD_ACCEPT } from '@replay/shared';
import { Button, PlusIcon } from '../ui.tsx';
import { useUploadActions } from './UploadProvider.tsx';

const isIPhone =
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const TIP_KEY = 'replay.uploadTipSeen';

/** Opens the file picker. On an iPhone it first explains, once, how to send photos at full quality. */
export function AddButton() {
  const { add } = useUploadActions();
  const input = useRef<HTMLInputElement>(null);
  const [showTip, setShowTip] = useState(false);

  const choose = () => {
    localStorage.setItem(TIP_KEY, 'yes');
    setShowTip(false);
    input.current?.click();
  };

  return (
    <>
      <Button
        variant="primary"
        className="px-3 sm:px-4"
        onClick={() => (isIPhone && localStorage.getItem(TIP_KEY) !== 'yes' ? setShowTip(true) : choose())}
      >
        <PlusIcon className="size-4" />
        <span className="hidden sm:inline">Add</span>
        <span className="sr-only sm:hidden">Add photos and videos</span>
      </Button>
      <input
        ref={input}
        type="file"
        multiple
        accept={`image/*,video/*,${UPLOAD_ACCEPT}`}
        className="hidden"
        onChange={(event) => {
          if (event.target.files?.length) add(Array.from(event.target.files));
          // So that choosing the same file again still counts as a change.
          event.target.value = '';
        }}
      />
      {showTip && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="upload-tip-title"
          className="fixed inset-0 z-50 flex items-end justify-center bg-ink/60 p-4 sm:items-center"
        >
          <div className="w-full max-w-sm rounded-md border-[1.5px] border-ink bg-page p-5 shadow-hard">
            <h2 id="upload-tip-title" className="font-display text-xl font-bold tracking-wide uppercase">
              One thing before you choose
            </h2>
            <p className="mt-2 text-sm text-pencil">
              An iPhone sends a smaller copy of each photo unless told otherwise. To send the real thing, tap{' '}
              <strong>Options</strong> at the bottom of the photo picker and choose <strong>Current</strong> under Format.
            </p>
            <p className="mt-2 text-sm text-pencil">The moving part of a Live Photo cannot be sent from the phone's browser, only the still.</p>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setShowTip(false)}>
                Cancel
              </Button>
              <Button variant="primary" onClick={choose}>
                Choose photos
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
