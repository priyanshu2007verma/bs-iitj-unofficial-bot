import { useEffect, useState } from 'react';
import { Gamepad2, Trophy } from 'lucide-react';
import type { LeaderboardData } from '../types';

export function LeaderboardPage() {
  const [data, setData] = useState<LeaderboardData | null>(null);

  useEffect(() => {
    void (async () => {
      const res = await fetch('/api/economy/leaderboard', { credentials: 'include' });
      if (res.ok) setData((await res.json()) as LeaderboardData);
    })();
  }, []);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <div className="lg:col-span-7 obsidian-card rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2 border-b border-white/[0.07] pb-3">
          <Trophy className="h-4 w-4 text-amber-400" />
          <h2 className="text-sm font-semibold text-[#F4F4F5]">Chancellor Shiba Bucks Rankings</h2>
        </div>

        <div className="space-y-2">
          {(data?.leaderboard ?? []).map((entry) => (
            <div
              key={entry.userId}
              className="flex items-center justify-between rounded-lg bg-[#09090B] border border-white/[0.06] px-3.5 py-2.5 text-xs"
            >
              <div className="flex items-center gap-3">
                <span className="font-mono text-[#71717A] w-6 tabular-nums">#{entry.rank}</span>
                <span className="font-medium text-[#F4F4F5]">{entry.displayName}</span>
              </div>
              <span className="font-mono font-semibold text-amber-400 tabular-nums">
                B$ {Number(entry.walletBalance).toLocaleString()}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="lg:col-span-5 obsidian-card rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2 border-b border-white/[0.07] pb-3">
          <Gamepad2 className="h-4 w-4 text-indigo-400" />
          <h2 className="text-sm font-semibold text-[#F4F4F5]">Recent Arcade Matches</h2>
        </div>

        <div className="space-y-2">
          {(data?.recentGames ?? []).length === 0 ? (
            <p className="text-xs text-[#71717A]">No completed matches yet.</p>
          ) : (
            (data?.recentGames ?? []).map((g) => (
              <div
                key={g.id}
                className="rounded-lg bg-[#09090B] border border-white/[0.06] px-3.5 py-2.5 text-xs space-y-1"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono uppercase text-[11px] font-semibold text-indigo-300">
                    {g.gameType}
                  </span>
                  <span className="font-mono text-[11px] text-[#71717A] tabular-nums">
                    {Number(g.betAmount) > 0 ? `Pot B$${Number(g.betAmount) * 2}` : 'Friendly'}
                  </span>
                </div>
                <div className="text-[11px] text-[#A1A1AA]">
                  {g.winnerName ? `Winner: ${g.winnerName}` : `Status: ${g.status}`}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
