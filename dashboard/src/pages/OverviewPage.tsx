import { Activity, BookOpen, Coins, Gamepad2, Users } from 'lucide-react';
import type { AuditLogEntry, OverviewData } from '../types';

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function OverviewPage({
  overview,
  auditLogs,
  isStaff,
}: {
  overview: OverviewData | null;
  auditLogs: AuditLogEntry[];
  isStaff: boolean;
}) {
  const kpis = [
    {
      label: 'Verified Members',
      value: overview ? overview.memberCount.toLocaleString() : '—',
      sub: overview?.botOnline ? `Uptime ${formatUptime(overview.uptimeSeconds)}` : 'Offline',
      icon: Users,
      accent: 'text-indigo-400',
    },
    {
      label: 'Total B$ Supply',
      value: overview ? `B$ ${Number(overview.totalBucksSupply).toLocaleString()}` : '—',
      sub: `${overview?.activeGames ?? 0} active game(s)`,
      icon: Coins,
      accent: 'text-amber-400',
    },
    {
      label: 'Gateway Latency',
      value: overview ? `${overview.gatewayPingMs} ms` : '—',
      sub: overview?.dbHealthy ? 'PostgreSQL Healthy' : 'DB Degraded',
      icon: Activity,
      accent: overview?.dbHealthy ? 'text-emerald-400' : 'text-rose-400',
    },
    {
      label: 'Pending Reviews',
      value: overview ? String(overview.pendingReviews) : '—',
      sub: 'Academic submissions queue',
      icon: BookOpen,
      accent: 'text-sky-400',
    },
  ];

  return (
    <div className="space-y-6">
      {/* 4 KPI Bento Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {kpis.map((kpi) => {
          const Icon = kpi.icon;
          return (
            <div key={kpi.label} className="obsidian-card rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#A1A1AA]">{kpi.label}</span>
                <Icon className={`h-4 w-4 ${kpi.accent}`} />
              </div>
              <div className="text-2xl font-bold text-[#F4F4F5] tracking-tight tabular-nums">
                {kpi.value}
              </div>
              <div className="text-[11px] text-[#71717A] tabular-nums">{kpi.sub}</div>
            </div>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Liquidity & Arcade Telemetry */}
        <div className="lg:col-span-5 obsidian-card rounded-xl p-5 space-y-5">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[#F4F4F5]">Economy &amp; Arcade Liquidity</h2>
              <p className="text-xs text-[#71717A]">Wallet circulation vs. active match escrow</p>
            </div>
            <Gamepad2 className="h-4 w-4 text-indigo-400" />
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#A1A1AA]">Circulating Wallet Supply</span>
              <span className="font-mono font-semibold text-[#F4F4F5] tabular-nums">
                B$ {overview ? Number(overview.totalBucksSupply).toLocaleString() : '0'}
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-white/[0.06] overflow-hidden flex">
              <div className="h-full bg-indigo-500 w-[85%]" />
              <div className="h-full bg-amber-400 w-[15%]" />
            </div>
            <div className="flex items-center justify-between text-[11px] text-[#71717A]">
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-indigo-500" />
                Member Wallets
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-amber-400" />
                Active Escrow ({overview?.activeGames ?? 0} games)
              </span>
            </div>
          </div>
        </div>

        {/* Recent Staff Audit Feed */}
        <div className="lg:col-span-7 obsidian-card rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[#F4F4F5]">Recent Staff Audit Feed</h2>
              <p className="text-xs text-[#71717A]">Latest configuration and moderation events</p>
            </div>
            <span className="rounded-full bg-[#18181C] border border-white/[0.08] px-2.5 py-0.5 font-mono text-[10px] text-[#A1A1AA] tabular-nums">
              {auditLogs.length} events
            </span>
          </div>

          {!isStaff ? (
            <div className="rounded-lg bg-[#09090B] border border-white/[0.06] p-4 text-xs text-[#71717A]">
              Staff audit timeline is visible to server Moderators, Ops Leads, and Founders.
            </div>
          ) : auditLogs.length === 0 ? (
            <div className="rounded-lg bg-[#09090B] border border-white/[0.06] p-4 text-xs text-[#71717A]">
              No dashboard audit events recorded yet.
            </div>
          ) : (
            <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
              {auditLogs.slice(0, 12).map((log) => (
                <div
                  key={log.id}
                  className="flex items-center justify-between gap-3 rounded-lg bg-[#09090B] border border-white/[0.06] px-3.5 py-2.5 text-xs"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="h-2 w-2 rounded-full bg-indigo-400 shrink-0" />
                    <div className="truncate">
                      <span className="font-medium text-[#F4F4F5]">{log.actorTag}</span>{' '}
                      <span className="text-[#818CF8] font-mono text-[11px]">{log.action}</span>
                      {log.target && (
                        <span className="text-[#71717A]"> on {log.target}</span>
                      )}
                    </div>
                  </div>
                  <span className="text-[11px] text-[#71717A] tabular-nums shrink-0">
                    {new Date(log.createdAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
