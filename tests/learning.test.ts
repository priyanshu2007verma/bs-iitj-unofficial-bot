import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildLearningModuleComponents,
  buildLearningModuleEmbed,
  extractYouTubeVideoId,
  LearningRepository,
  LearningService,
  parseLearningCustomId,
  resolveVideoThumbnail,
  type LearningModule,
} from '../src/learning/index.js';
import type { EconomyRepository } from '../src/economy/repositories/economy.repository.js';

function makeModule(overrides?: Partial<LearningModule>): LearningModule {
  return {
    id: 1,
    guildId: '100',
    channelId: '200',
    messageId: '300',
    title: 'TypeScript Strict Mode Deep Dive',
    description: 'Learn strict null checks and inference.',
    videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    thumbnailUrl: 'https://img.youtube.com/vi/dQw4w9WgXcQ/maxresdefault.jpg',
    trackTag: 'career',
    requirementType: 'mandatory',
    targetRoleId: '400',
    xpReward: 75,
    bucksReward: 40,
    timeLimitSeconds: 60,
    questions: [
      {
        prompt: 'What does strictNullChecks prevent?',
        choices: ['Implicit null/undefined', 'Async functions', 'ESM imports', 'CSS'],
        correctIndex: 0,
      },
      {
        prompt: 'Which flag enables all strict checks?',
        choices: ['--lax', '--strict', '--any', '--loose'],
        correctIndex: 1,
      },
    ],
    createdBy: '999',
    createdAt: new Date(),
    ...overrides,
  };
}

describe('Aesthetic Video Learning & Timed Verification System', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('extracts YouTube IDs across watch, youtu.be, shorts, and live URLs and resolves thumbnails with hqdefault fallback', async () => {
    expect(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(
      'dQw4w9WgXcQ',
    );
    expect(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=12')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('https://youtube.com/shorts/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('https://www.youtube.com/live/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');

    // Explicit override takes precedence
    expect(
      await resolveVideoThumbnail(
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        'https://cdn.example.com/custom.png',
      ),
    ).toBe('https://cdn.example.com/custom.png');

    // maxresdefault succeeds
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true }) as Response),
    );
    expect(await resolveVideoThumbnail('https://youtu.be/dQw4w9WgXcQ')).toBe(
      'https://img.youtube.com/vi/dQw4w9WgXcQ/maxresdefault.jpg',
    );

    // maxresdefault 404 falls back to hqdefault.jpg
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false }) as Response),
    );
    expect(await resolveVideoThumbnail('https://youtu.be/dQw4w9WgXcQ')).toBe(
      'https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    );

    vi.unstubAllGlobals();
  });

  it('renders minimalist studio embed with 16:9 image and action buttons', () => {
    const mod = makeModule();
    const embed = buildLearningModuleEmbed(mod);
    expect(embed.data.author?.name).toBe('MANDATORY · MODULE #01');
    expect(embed.data.title).toBe('TYPESCRIPT STRICT MODE DEEP DIVE');
    expect(embed.data.color).toBe(0xf59e0b);
    expect(embed.data.fields?.map((f) => f.name)).toEqual([
      '▸ TRACK & ACCESS',
      '◉ VERIFICATION',
      '◈ BOUNTY',
    ]);
    expect(embed.data.footer?.text).toBe(
      '◈ 1 ATTEMPT ONLY · COMPLETE VIDEO BEFORE STARTING CHECK',
    );
    expect(embed.data.image?.url).toBe(
      'https://img.youtube.com/vi/dQw4w9WgXcQ/maxresdefault.jpg',
    );

    const optionalEmbed = buildLearningModuleEmbed(makeModule({ requirementType: 'optional' }));
    expect(optionalEmbed.data.color).toBe(0x00e5ff);
    expect(optionalEmbed.data.author?.name).toBe('OPTIONAL TRACK · MODULE #01');

    const row = buildLearningModuleComponents(mod)[0]!.toJSON();
    expect(row.components.map((c) => c.label)).toEqual([
      '▸ Watch Video',
      '◈ Mark Completed',
      '◉ My Progress',
    ]);

    expect(parseLearningCustomId('learn:start:1')).toEqual({ kind: 'start', moduleId: 1 });
    expect(parseLearningCustomId('learn:ans:1:0:2')).toEqual({
      kind: 'ans',
      moduleId: 1,
      qIndex: 0,
      choiceIndex: 2,
    });
    expect(parseLearningCustomId('learn:progress')).toEqual({ kind: 'progress' });
  });

  it('enforces strict one-time attempt lock', async () => {
    const mod = makeModule();
    const fakeRepo = {
      getModuleById: vi.fn().mockResolvedValue(mod),
      startOneTimeAttempt: vi
        .fn()
        .mockResolvedValueOnce({
          created: true,
          attempt: {
            id: 1,
            guildId: '100',
            moduleId: 1,
            userId: '555',
            status: 'in_progress',
            score: 0,
            totalQuestions: 2,
            startedAt: new Date(),
            expiresAt: new Date(Date.now() + 60_000),
            completedAt: null,
            rewardsGranted: false,
          },
        })
        .mockResolvedValueOnce({
          created: false,
          existing: {
            id: 1,
            guildId: '100',
            moduleId: 1,
            userId: '555',
            status: 'passed',
            score: 2,
            totalQuestions: 2,
            startedAt: new Date(),
            expiresAt: new Date(Date.now() + 60_000),
            completedAt: new Date(),
            rewardsGranted: true,
          },
        }),
    } as unknown as LearningRepository;

    const service = new LearningService(fakeRepo);

    const first = await service.startAttemptAndBuildQuestion({
      guildId: '100',
      moduleId: 1,
      userId: '555',
    });
    expect(first.ok).toBe(true);

    const second = await service.startAttemptAndBuildQuestion({
      guildId: '100',
      moduleId: 1,
      userId: '555',
    });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.message).toContain('One-time attempt already used');
    }
  });

  it('rejects expired timer submissions with zero rewards', async () => {
    const mod = makeModule();
    const finalizeMock = vi.fn().mockResolvedValue({
      attempt: {
        id: 1,
        guildId: '100',
        moduleId: 1,
        userId: '555',
        status: 'expired',
        score: 1,
        totalQuestions: 2,
        startedAt: new Date(Date.now() - 120_000),
        expiresAt: new Date(Date.now() - 10_000),
        completedAt: new Date(),
        rewardsGranted: false,
      },
      newlyGrantedRewards: false,
    });

    const fakeRepo = {
      getModuleById: vi.fn().mockResolvedValue(mod),
      getAttempt: vi.fn().mockResolvedValue({
        id: 1,
        guildId: '100',
        moduleId: 1,
        userId: '555',
        status: 'in_progress',
        score: 1,
        totalQuestions: 2,
        startedAt: new Date(Date.now() - 120_000),
        expiresAt: new Date(Date.now() - 10_000),
        completedAt: null,
        rewardsGranted: false,
      }),
      finalizeAttempt: finalizeMock,
    } as unknown as LearningRepository;

    const adminAdjustMock = vi.fn();
    const service = new LearningService(fakeRepo, {
      adminAdjust: adminAdjustMock,
    } as unknown as EconomyRepository);

    const res = await service.submitAnswer({
      guildId: '100',
      moduleId: 1,
      userId: '555',
      qIndex: 1,
      choiceIndex: 1,
    });

    expect(res.completed).toBe(true);
    expect(res.status).toBe('expired');
    expect(res.newlyGrantedRewards).toBe(false);
    expect(adminAdjustMock).not.toHaveBeenCalled();
  });

  it('credits XP + Bucks once on pass and grants zero rewards on fail', async () => {
    const mod = makeModule({ xpReward: 75, bucksReward: 40 });
    const finalizePassMock = vi.fn().mockResolvedValue({
      attempt: {
        id: 1,
        guildId: '100',
        moduleId: 1,
        userId: '555',
        status: 'passed',
        score: 2,
        totalQuestions: 2,
        startedAt: new Date(),
        expiresAt: new Date(Date.now() + 30_000),
        completedAt: new Date(),
        rewardsGranted: true,
      },
      newlyGrantedRewards: true,
    });

    const passRepo = {
      getModuleById: vi.fn().mockResolvedValue(mod),
      getAttempt: vi.fn().mockResolvedValue({
        id: 1,
        guildId: '100',
        moduleId: 1,
        userId: '555',
        status: 'in_progress',
        score: 1,
        totalQuestions: 2,
        startedAt: new Date(),
        expiresAt: new Date(Date.now() + 30_000),
        completedAt: null,
        rewardsGranted: false,
      }),
      finalizeAttempt: finalizePassMock,
    } as unknown as LearningRepository;

    const adminAdjustMock = vi.fn().mockResolvedValue({});
    const passService = new LearningService(passRepo, {
      adminAdjust: adminAdjustMock,
    } as unknown as EconomyRepository);

    const passRes = await passService.submitAnswer({
      guildId: '100',
      moduleId: 1,
      userId: '555',
      qIndex: 1,
      choiceIndex: 1,
    });

    expect(passRes.status).toBe('passed');
    expect(passRes.newlyGrantedRewards).toBe(true);
    expect(finalizePassMock).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'passed', score: 2, xpReward: 75 }),
    );
    expect(adminAdjustMock).toHaveBeenCalledWith(
      '100',
      'SYSTEM_LEARNING',
      '555',
      40n,
      'ADD',
      expect.stringContaining('Module #1'),
    );

    // Failing attempt locks as failed with zero XP and zero Bucks
    const finalizeFailMock = vi.fn().mockResolvedValue({
      attempt: {
        id: 2,
        guildId: '100',
        moduleId: 1,
        userId: '777',
        status: 'failed',
        score: 0,
        totalQuestions: 2,
        startedAt: new Date(),
        expiresAt: new Date(Date.now() + 30_000),
        completedAt: new Date(),
        rewardsGranted: false,
      },
      newlyGrantedRewards: false,
    });

    const failRepo = {
      getModuleById: vi.fn().mockResolvedValue(mod),
      getAttempt: vi.fn().mockResolvedValue({
        id: 2,
        guildId: '100',
        moduleId: 1,
        userId: '777',
        status: 'in_progress',
        score: 0,
        totalQuestions: 2,
        startedAt: new Date(),
        expiresAt: new Date(Date.now() + 30_000),
        completedAt: null,
        rewardsGranted: false,
      }),
      finalizeAttempt: finalizeFailMock,
    } as unknown as LearningRepository;

    const failAdminAdjust = vi.fn();
    const failService = new LearningService(failRepo, {
      adminAdjust: failAdminAdjust,
    } as unknown as EconomyRepository);

    const failRes = await failService.submitAnswer({
      guildId: '100',
      moduleId: 1,
      userId: '777',
      qIndex: 1,
      choiceIndex: 0,
    });

    expect(failRes.status).toBe('failed');
    expect(finalizeFailMock).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed', score: 0, xpReward: 0 }),
    );
    expect(failAdminAdjust).not.toHaveBeenCalled();
  });
});
