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
        Your company record is private. Sign a message with your cedant wallet to view it. The signature costs no gas.
      </p>
      <button
        type="button"
        onClick={onUnlock}
        disabled={signing}
        className="rounded-full bg-[#1B3A6B] px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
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
