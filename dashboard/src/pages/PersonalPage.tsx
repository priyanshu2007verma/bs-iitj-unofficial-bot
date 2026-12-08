import { useCallback, useEffect, useState } from 'react';
import { Calendar, Check, Coins, Copy, Gamepad2, KeyRound, Lock, Unlock } from 'lucide-react';
import type { MySummaryData, ToastItem } from '../types';

export function PersonalPage({
  onToast,
}: {
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [summary, setSummary] = useState<MySummaryData | null>(null);
  const [cipherText, setCipherText] = useState('');
  const [cipherKey, setCipherKey] = useState('');
  const [cipherOut, setCipherOut] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch('/api/me/summary', { credentials: 'include' });
    if (res.ok) setSummary((await res.json()) as MySummaryData);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleBankAction = async (action: 'daily' | 'work') => {
    const res = await fetch('/api/me/bank', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    const data = (await res.json()) as {
      success?: boolean;
      claimedAmount?: string;
      remainingSeconds?: number;
    };
    if (data.success) {
      onToast({
        type: 'success',
        title: action === 'daily' ? 'Daily reward claimed' : 'Work shift completed',
        description: `+B$ ${data.claimedAmount}`,
      });
      void load();
    } else {
      onToast({
        type: 'info',
        title: 'Cooldown active',
        description: `${Math.ceil((data.remainingSeconds ?? 0) / 60)}m remaining`,
      });
    }
  };

  const handleCipher = async (action: 'encode' | 'decode') => {
    const res = await fetch('/api/me/cipher', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, text: cipherText, key: cipherKey || undefined }),
    });
    const data = (await res.json()) as { output?: string; error?: string };
    if (res.ok) {
      setCipherOut(data.output ?? '');
    } else {
      onToast({ type: 'error', title: 'Cipher error', description: data.error });
    }
  };

  const wallet = Number(summary?.walletBalance ?? 0);
  const tierProgress = Math.min(100, Math.round((wallet / 5000) * 100));

  return (
    <div className="space-y-6">
      {/* Bucks Vault & Arcade KPIs */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 obsidian-card rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#A1A1AA]">Chancellor Shiba Vault</span>
            <Coins className="h-4 w-4 text-amber-400" />
          </div>
          <div className="text-3xl font-bold text-[#F4F4F5] tabular-nums">
            B$ {wallet.toLocaleString()}
          </div>
          <div className="space-y-1.5">
            <div className="flex justify-between text-[11px] text-[#71717A] tabular-nums">
              <span>Vault Tier Progress</span>
              <span>{tierProgress}% of 5,000 B$</span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-white/[0.06] overflow-hidden">
              <div
                className="h-full rounded-full bg-indigo-500 transition-all"
                style={{ width: `${tierProgress}%` }}
              />
            </div>
          </div>
          <div className="flex gap-2.5 pt-1">
            <button
              onClick={() => void handleBankAction('daily')}
              className="flex-1 rounded-lg bg-[#6366F1] hover:bg-[#5254E0] py-2 text-xs font-semibold text-white transition"
            >
              Claim Daily
            </button>
            <button
              onClick={() => void handleBankAction('work')}
              className="flex-1 rounded-lg bg-[#18181C] border border-white/[0.1] hover:border-white/[0.2] py-2 text-xs font-semibold text-white transition"
            >
              Work Shift
            </button>
          </div>
        </div>

        <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="obsidian-card rounded-xl p-5 space-y-2">
            <div className="flex items-center justify-between text-xs text-[#A1A1AA]">
              <span>Arcade Record</span>
              <Gamepad2 className="h-4 w-4 text-indigo-400" />
            </div>
            <div className="text-2xl font-bold text-[#F4F4F5] tabular-nums">
              {summary ? `${summary.gameStats.gamesWon} / ${summary.gameStats.gamesPlayed}` : '—'}
            </div>
            <div className="text-[11px] text-[#71717A] tabular-nums">
              Streak: {summary?.gameStats.currentStreak ?? 0} (Best{' '}
              {summary?.gameStats.bestStreak ?? 0})
            </div>
          </div>

          <div className="obsidian-card rounded-xl p-5 space-y-2">
            <div className="flex items-center justify-between text-xs text-[#A1A1AA]">
              <span>Upcoming Schedule</span>
              <Calendar className="h-4 w-4 text-emerald-400" />
            </div>
            <div className="text-2xl font-bold text-[#F4F4F5] tabular-nums">
              {summary?.upcomingSchedule.length ?? 0}
            </div>
            <div className="text-[11px] text-[#71717A]">Classes &amp; tests (next 7 days)</div>
          </div>
        </div>
      </div>

      {/* SB1 Cipher Studio */}
      <div className="obsidian-card rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-white/[0.07] pb-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-[#F4F4F5]">SB1 Cipher Studio</h2>
          </div>
          <span className="text-[11px] text-[#71717A]">Staff / VIP / Inner Circle</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <input
            value={cipherText}
            onChange={(e) => setCipherText(e.target.value)}
            placeholder="Plaintext or SB1:... payload"
            className="obsidian-input md:col-span-2 rounded-lg px-3 py-2 text-xs font-mono"
          />
          <input
            value={cipherKey}
            onChange={(e) => setCipherKey(e.target.value)}
            placeholder="Optional secret key"
            className="obsidian-input rounded-lg px-3 py-2 text-xs font-mono"
          />
        </div>

        <div className="flex gap-2.5">
          <button
            onClick={() => void handleCipher('encode')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#6366F1] hover:bg-[#5254E0] px-4 py-2 text-xs font-semibold text-white transition"
          >
            <Lock className="h-3.5 w-3.5" />
            Encode
          </button>
          <button
            onClick={() => void handleCipher('decode')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181C] border border-white/[0.1] hover:border-white/[0.2] px-4 py-2 text-xs font-semibold text-white transition"
          >
            <Unlock className="h-3.5 w-3.5" />
            Decode
          </button>
        </div>

        {cipherOut !== null && (
          <div className="flex items-center justify-between gap-3 rounded-lg bg-[#09090B] border border-white/[0.08] px-3.5 py-2.5">
            <code className="text-xs text-[#E4E4E7] break-all">{cipherOut}</code>
            <button
              onClick={() => {
                void navigator.clipboard.writeText(cipherOut);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
              className="text-[#71717A] hover:text-white shrink-0"
              aria-label="Copy cipher output"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
