'use client';

import { useClockLocked, useCurrentTime, useTimeOffset } from '@/hooks/usePolicyRegistry';
import { useAdvanceTime } from '@/hooks/useTimeControls';
import { SECONDS_PER_DAY } from '@/config/constants';
import { useState } from 'react';

export function TimeControls() {
  const { data: currentTime } = useCurrentTime();
  const { data: timeOffset } = useTimeOffset();
  const { data: clockLocked } = useClockLocked();
  const { advanceTime, isPending } = useAdvanceTime();
  const [customDays, setCustomDays] = useState('');

  const currentDate = currentTime
    ? new Date(Number(currentTime) * 1000).toLocaleString()
    : '--';

  const offsetDays = timeOffset
    ? Math.floor(Number(timeOffset) / SECONDS_PER_DAY)
    : 0;

  const handleAdvance = (days: number) => {
    advanceTime(BigInt(days * SECONDS_PER_DAY));
  };

  const handleCustomAdvance = () => {
    const days = parseInt(customDays);
    if (days > 0) {
      advanceTime(BigInt(days * SECONDS_PER_DAY));
      setCustomDays('');
    }
  };

  // After lockRealTime() the clock is the block clock for good and advanceTime reverts,
  // so offering the buttons would only produce failed transactions.
  if (clockLocked === true) {
    return (
      <div className="p-6 glass">
        <h3 className="mb-1 text-sm font-semibold text-gray-900">Time Controls</h3>
        <p className="mb-4 text-xs text-gray-500">
          Real time is locked. Premium earning, fee accrual and policy expiry run on the block
          clock, and nobody, the owner included, can move it.
        </p>
        <div className="p-3 glass-tile">
          <div className="flex items-center justify-between">
            <span className="text-xs text-gray-500">Protocol time</span>
            <span className="font-mono-num text-sm font-medium text-gray-900">{currentDate}</span>
          </div>
          <div className="mt-1 flex items-center justify-between">
            <span className="text-xs text-gray-500">Clock</span>
            <span className="text-xs font-medium text-emerald-700">Locked to real time</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 glass">
      <h3 className="mb-1 text-sm font-semibold text-gray-900">
        Time Controls
      </h3>
      <p className="mb-4 text-xs text-gray-500">
        Advance virtual time to simulate premium accrual and policy expiry.
      </p>

      {/* Current time display */}
      <div className="mb-4 p-3 glass-tile">
        <div className="flex items-center justify-between">
          <span className="text-xs text-gray-500">Virtual Time</span>
          <span className="font-mono-num text-sm font-medium text-gray-900">
            {currentDate}
          </span>
        </div>
        <div className="mt-1 flex items-center justify-between">
          <span className="text-xs text-gray-500">Time Offset</span>
          <span className="font-mono-num text-xs text-gray-600">
            +{offsetDays} days
          </span>
        </div>
      </div>

      {/* Quick buttons */}
      <div className="mb-3 grid grid-cols-3 gap-2">
        <button
          type="button"
          onClick={() => handleAdvance(1)}
          disabled={isPending}
          className="text-xs glass-btn glass-btn-secondary glass-btn-sm"
        >
          +1 Day
        </button>
        <button
          type="button"
          onClick={() => handleAdvance(7)}
          disabled={isPending}
          className="text-xs glass-btn glass-btn-secondary glass-btn-sm"
        >
          +7 Days
        </button>
        <button
          type="button"
          onClick={() => handleAdvance(30)}
          disabled={isPending}
          className="text-xs glass-btn glass-btn-secondary glass-btn-sm"
        >
          +30 Days
        </button>
      </div>

      {/* Custom input */}
      <div className="flex gap-2">
        <input
          type="number"
          placeholder="Custom days"
          value={customDays}
          onChange={(e) => setCustomDays(e.target.value)}
          className="flex-1 rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-900 placeholder:text-gray-300 focus:border-gray-400 focus:outline-none"
        />
        <button
          type="button"
          onClick={handleCustomAdvance}
          disabled={isPending || !customDays || parseInt(customDays) <= 0}
          className="text-sm glass-btn glass-btn-primary"
        >
          {isPending ? '...' : 'Advance'}
        </button>
      </div>
    </div>
  );
}
