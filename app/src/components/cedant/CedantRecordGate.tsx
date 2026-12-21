'use client';

/** Asks for the signature that opens a cedant's own record, and says why. */
export function CedantRecordGate({
  message,
  signing,
  onUnlock,
}: {
  message: string | null;
  signing: boolean;
  onUnlock: () => void;
}) {
  return (
    <div className="card-institutional flex flex-col items-start gap-3 p-5 text-sm">
      <p className="text-gray-700">
        Your company record is private. Sign a message with the company&apos;s wallet to view it. The signature costs no gas.
      </p>
      <button
        type="button"
        onClick={onUnlock}
        disabled={signing}
        className="text-sm glass-btn glass-btn-primary"
      >
        {signing ? 'Check your wallet…' : 'Sign to view your record'}
      </button>
      {message && (
        <p role="alert" className="text-red-700">
          {message}
        </p>
      )}
    </div>
  );
}
