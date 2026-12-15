import { useCallback, useEffect, useMemo, useState } from 'react';
import { GraduationCap, Plus, RefreshCw, RotateCcw, Send, Trash2 } from 'lucide-react';
import type { GuildChannelBrief, GuildRoleBrief, ToastItem } from '../types';

interface LearningQuestionDraft {
  prompt: string;
  choices: [string, string, string, string];
  correctIndex: number;
}

interface LearningModuleItem {
  id: number;
  channelId: string;
  title: string;
  description: string;
  videoUrl: string;
  thumbnailUrl: string | null;
  trackTag: string;
  requirementType: 'mandatory' | 'optional';
  targetRoleId: string | null;
  xpReward: number;
  bucksReward: number;
  timeLimitSeconds: number;
  totalAttempts: number;
  passedCount: number;
  failedCount: number;
}

function extractYouTubeIdClient(url: string): string | null {
  try {
    const parsed = new URL(url.trim());
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
    if (host === 'youtu.be') {
      const id = parsed.pathname.split('/').filter(Boolean)[0] ?? '';
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      if (parsed.pathname === '/watch') {
        const v = parsed.searchParams.get('v') ?? '';
        return /^[a-zA-Z0-9_-]{11}$/.test(v) ? v : null;
      }
      const parts = parsed.pathname.split('/').filter(Boolean);
      if ((parts[0] === 'shorts' || parts[0] === 'live') && parts[1]) {
        return /^[a-zA-Z0-9_-]{11}$/.test(parts[1]) ? parts[1] : null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

const EMPTY_QUESTION = (): LearningQuestionDraft => ({
  prompt: '',
  choices: ['', '', '', ''],
  correctIndex: 0,
});

export function LearningPage({
  isControlAdmin,
  onToast,
}: {
  isControlAdmin: boolean;
  onToast: (t: Omit<ToastItem, 'id'>) => void;
}) {
  const [modules, setModules] = useState<LearningModuleItem[]>([]);
  const [channels, setChannels] = useState<GuildChannelBrief[]>([]);
  const [roles, setRoles] = useState<GuildRoleBrief[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [channelId, setChannelId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [videoUrl, setVideoUrl] = useState('');
  const [thumbnailOverride, setThumbnailOverride] = useState('');
  const [trackTag, setTrackTag] = useState('career');
  const [requirementType, setRequirementType] = useState<'mandatory' | 'optional'>('mandatory');
  const [targetRoleId, setTargetRoleId] = useState('');
  const [xpReward, setXpReward] = useState(50);
  const [bucksReward, setBucksReward] = useState(25);
  const [timeLimitSeconds, setTimeLimitSeconds] = useState(60);
  const [questions, setQuestions] = useState<LearningQuestionDraft[]>([
    EMPTY_QUESTION(),
    EMPTY_QUESTION(),
  ]);
  const [thumbFallback, setThumbFallback] = useState(false);

  const [resetModuleId, setResetModuleId] = useState<number>(0);
  const [resetUserId, setResetUserId] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/learning/modules', { credentials: 'include' });
      if (!res.ok) return;
      const data = (await res.json()) as {
        modules: LearningModuleItem[];
        channels: GuildChannelBrief[];
        roles: GuildRoleBrief[];
      };
      setModules(data.modules ?? []);
      setChannels(data.channels ?? []);
      setRoles(data.roles ?? []);
      if (!channelId && data.channels?.[0]) setChannelId(data.channels[0].id);
      if (!resetModuleId && data.modules?.[0]) setResetModuleId(data.modules[0].id);
    } finally {
      setLoading(false);
    }
  }, [channelId, resetModuleId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    setThumbFallback(false);
  }, [videoUrl, thumbnailOverride]);

  const previewThumbUrl = useMemo(() => {
    if (thumbnailOverride.trim() && /^https?:\/\//i.test(thumbnailOverride.trim())) {
      return thumbnailOverride.trim();
    }
    const ytId = extractYouTubeIdClient(videoUrl);
    if (!ytId) return null;
    return thumbFallback
      ? `https://img.youtube.com/vi/${ytId}/hqdefault.jpg`
      : `https://img.youtube.com/vi/${ytId}/maxresdefault.jpg`;
  }, [videoUrl, thumbnailOverride, thumbFallback]);

  const handlePublish = async () => {
    const cleanedQuestions = questions
      .map((q) => ({
        prompt: q.prompt.trim(),
        choices: q.choices.map((c) => c.trim()).filter(Boolean),
        correctIndex: q.correctIndex,
      }))
      .filter((q) => q.prompt.length >= 3 && q.choices.length >= 2);

    if (!channelId || title.trim().length < 3 || !videoUrl.trim() || cleanedQuestions.length === 0) {
      onToast({
        type: 'error',
        title: 'Incomplete Module',
        description: 'Provide channel, title, video URL, and at least 1 valid question.',
      });
      return;
    }

    setBusy(true);
    try {
      const res = await fetch('/api/learning/modules', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId,
          title: title.trim(),
          description: description.trim(),
          videoUrl: videoUrl.trim(),
          thumbnailUrl: thumbnailOverride.trim() || null,
          trackTag: trackTag.trim() || 'general',
          requirementType,
          targetRoleId: targetRoleId || null,
          xpReward: Number(xpReward),
          bucksReward: Number(bucksReward),
          timeLimitSeconds: Number(timeLimitSeconds),
          questions: cleanedQuestions,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        onToast({ type: 'error', title: 'Publish Failed', description: data.error ?? 'Unknown error' });
        return;
      }
      onToast({ type: 'success', title: 'Learning Module Published' });
      setTitle('');
      setDescription('');
      setVideoUrl('');
      setThumbnailOverride('');
      setQuestions([EMPTY_QUESTION(), EMPTY_QUESTION()]);
      await loadData();
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: number) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/learning/modules/${id}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (res.ok) {
        onToast({ type: 'info', title: `Deleted Module #${id}` });
        await loadData();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleResetAttempt = async () => {
    if (!resetModuleId || !/^\d{17,20}$/.test(resetUserId.trim())) {
      onToast({ type: 'error', title: 'Enter a valid Module ID and Discord User ID' });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/learning/reset-attempt', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ moduleId: resetModuleId, userId: resetUserId.trim() }),
      });
      if (res.ok) {
        onToast({ type: 'success', title: 'Attempt Reset' });
        setResetUserId('');
        await loadData();
      }
    } finally {
      setBusy(false);
    }
  };

  if (loading && modules.length === 0) {
    return <div className="text-xs text-[#71717A]">Loading Learning Tracks...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs text-[#A1A1AA]">
          <GraduationCap className="h-4 w-4 text-indigo-400" />
          <span>{modules.length} Published Video Learning Modules</span>
        </div>
        <button
          onClick={() => void loadData()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181C] border border-white/[0.1] px-3 py-1.5 text-xs font-medium text-[#E4E4E7]"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {isControlAdmin && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          <div className="xl:col-span-7 obsidian-card rounded-xl p-5 space-y-4">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
              Publish Video Learning Module
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#A1A1AA] mb-1">Channel</label>
                <select
                  value={channelId}
                  onChange={(e) => setChannelId(e.target.value)}
                  className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
                >
                  {channels.map((c) => (
                    <option key={c.id} value={c.id}>
                      #{c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#A1A1AA] mb-1">Module Title</label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Git & GitHub Essentials"
                  className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#A1A1AA] mb-1">YouTube / Video URL</label>
                <input
                  value={videoUrl}
                  onChange={(e) => setVideoUrl(e.target.value)}
                  placeholder="https://www.youtube.com/watch?v=..."
                  className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs text-[#A1A1AA] mb-1">
                  Thumbnail Override (Optional)
                </label>
                <input
                  value={thumbnailOverride}
                  onChange={(e) => setThumbnailOverride(e.target.value)}
                  placeholder="Auto-detected from YouTube"
                  className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
                />
              </div>
            </div>

            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Short summary shown on the Discord module card..."
              className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
            />

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
              <div>
                <label className="block text-xs text-[#A1A1AA] mb-1">Track Tag</label>
                <input
                  value={trackTag}
                  onChange={(e) => setTrackTag(e.target.value)}
                  className="obsidian-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs text-[#A1A1AA] mb-1">Mode</label>
                <select
                  value={requirementType}
                  onChange={(e) =>
                    setRequirementType(e.target.value as 'mandatory' | 'optional')
                  }
                  className="obsidian-input w-full rounded-lg px-2 py-1.5 text-xs"
                >
                  <option value="mandatory">Mandatory</option>
                  <option value="optional">Optional</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#A1A1AA] mb-1">XP</label>
                <input
                  type="number"
                  min={0}
                  value={xpReward}
                  onChange={(e) => setXpReward(Number(e.target.value))}
                  className="obsidian-input w-full rounded-lg px-2.5 py-1.5 text-xs tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs text-[#A1A1AA] mb-1">Bucks (B$)</label>
                <input
                  type="number"
                  min={0}
                  value={bucksReward}
                  onChange={(e) => setBucksReward(Number(e.target.value))}
                  className="obsidian-input w-full rounded-lg px-2.5 py-1.5 text-xs tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs text-[#A1A1AA] mb-1">Timer (s)</label>
                <input
                  type="number"
                  min={15}
                  max={600}
                  value={timeLimitSeconds}
                  onChange={(e) => setTimeLimitSeconds(Number(e.target.value))}
                  className="obsidian-input w-full rounded-lg px-2.5 py-1.5 text-xs tabular-nums"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs text-[#A1A1AA] mb-1">Target Role (Optional)</label>
              <select
                value={targetRoleId}
                onChange={(e) => setTargetRoleId(e.target.value)}
                className="obsidian-input w-full rounded-lg px-3 py-2 text-xs"
              >
                <option value="">All Members</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    @{r.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Question Editor */}
            <div className="pt-2 border-t border-white/[0.07] space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#E4E4E7]">
                  Verification Questions ({questions.length}/3)
                </span>
                {questions.length < 3 && (
                  <button
                    type="button"
                    onClick={() => setQuestions((prev) => [...prev, EMPTY_QUESTION()])}
                    className="inline-flex items-center gap-1 text-xs text-indigo-400"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add Question
                  </button>
                )}
              </div>

              {questions.map((q, qIdx) => (
                <div
                  key={qIdx}
                  className="rounded-lg bg-[#09090B] border border-white/[0.07] p-3 space-y-2"
                >
                  <div className="flex items-center gap-2">
                    <input
                      value={q.prompt}
                      onChange={(e) =>
                        setQuestions((prev) =>
                          prev.map((item, i) =>
                            i === qIdx ? { ...item, prompt: e.target.value } : item,
                          ),
                        )
                      }
                      placeholder={`Question ${qIdx + 1} prompt...`}
                      className="obsidian-input flex-1 rounded px-2.5 py-1.5 text-xs"
                    />
                    {questions.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setQuestions((prev) => prev.filter((_, i) => i !== qIdx))
                        }
                        className="text-[#71717A] hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {q.choices.map((c, cIdx) => (
                      <input
                        key={cIdx}
                        value={c}
                        onChange={(e) =>
                          setQuestions((prev) =>
                            prev.map((item, i) =>
                              i === qIdx
                                ? {
                                    ...item,
                                    choices: item.choices.map((ch, ci) =>
                                      ci === cIdx ? e.target.value : ch,
                                    ) as [string, string, string, string],
                                  }
                                : item,
                            ),
                          )
                        }
                        placeholder={`Choice ${['A', 'B', 'C', 'D'][cIdx]}`}
                        className="obsidian-input rounded px-2 py-1 text-xs"
                      />
                    ))}
                  </div>
                  <div className="flex items-center gap-2 text-xs text-[#A1A1AA]">
                    <span>Correct Choice:</span>
                    <select
                      value={q.correctIndex}
                      onChange={(e) =>
                        setQuestions((prev) =>
                          prev.map((item, i) =>
                            i === qIdx
                              ? { ...item, correctIndex: Number(e.target.value) }
                              : item,
                          ),
                        )
                      }
                      className="obsidian-input rounded px-2 py-1 text-xs"
                    >
                      <option value={0}>A</option>
                      <option value={1}>B</option>
                      <option value={2}>C</option>
                      <option value={3}>D</option>
                    </select>
                  </div>
                </div>
              ))}
            </div>

            <button
              disabled={busy}
              onClick={() => void handlePublish()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#5865F2] hover:bg-[#4752C4] px-4 py-2 text-xs font-semibold text-white transition"
            >
              <Send className="h-3.5 w-3.5" /> Publish Module Card
            </button>
          </div>

          {/* Right: 16:9 Live Thumbnail Preview & Attempt Reset */}
          <div className="xl:col-span-5 space-y-5">
            <div className="obsidian-card rounded-xl p-5 space-y-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
                16:9 Cover Preview
              </div>
              {previewThumbUrl ? (
                <img
                  src={previewThumbUrl}
                  alt="Video Thumbnail Preview"
                  onError={() => setThumbFallback(true)}
                  className="w-full aspect-video object-cover rounded-lg border border-white/[0.08]"
                />
              ) : (
                <div className="w-full aspect-video rounded-lg border border-dashed border-white/[0.1] flex items-center justify-center text-xs text-[#71717A]">
                  Paste a YouTube link to preview 16:9 cover
                </div>
              )}
              <div className="text-xs text-[#A1A1AA]">
                <span className="font-semibold text-white">{title || 'Untitled Module'}</span> •{' '}
                {xpReward} XP / {bucksReward} B$ • {timeLimitSeconds}s
              </div>
            </div>

            <div className="obsidian-card rounded-xl p-5 space-y-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
                Reset Member Attempt
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={resetModuleId}
                  onChange={(e) => setResetModuleId(Number(e.target.value))}
                  className="obsidian-input rounded-lg px-2.5 py-2 text-xs"
                >
                  {modules.map((m) => (
                    <option key={m.id} value={m.id}>
                      #{m.id} {m.title}
                    </option>
                  ))}
                </select>
                <input
                  value={resetUserId}
                  onChange={(e) => setResetUserId(e.target.value)}
                  placeholder="Discord User ID"
                  className="obsidian-input rounded-lg px-2.5 py-2 text-xs font-mono"
                />
              </div>
              <button
                disabled={busy}
                onClick={() => void handleResetAttempt()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181C] border border-white/[0.1] px-3 py-1.5 text-xs font-medium text-[#E4E4E7]"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Reset One-Time Attempt
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Published Modules List */}
      <div className="obsidian-card rounded-xl p-5 space-y-3">
        <div className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
          Published Learning Modules
        </div>
        {modules.length === 0 ? (
          <p className="text-xs text-[#71717A]">No learning modules published yet.</p>
        ) : (
          <div className="space-y-2">
            {modules.map((m) => (
              <div
                key={m.id}
                className="rounded-lg bg-[#09090B] border border-white/[0.06] p-3 flex items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-white truncate">
                    #{m.id} {m.title} ({m.requirementType})
                  </div>
                  <div className="text-[11px] text-[#71717A] tabular-nums">
                    Track: {m.trackTag} • +{m.xpReward} XP / +{m.bucksReward} B$ • Passed:{' '}
                    {m.passedCount}/{m.totalAttempts}
                  </div>
                </div>
                {isControlAdmin && (
                  <button
                    onClick={() => void handleDelete(m.id)}
                    className="text-[#71717A] hover:text-rose-400 shrink-0"
                    aria-label="Delete module"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
