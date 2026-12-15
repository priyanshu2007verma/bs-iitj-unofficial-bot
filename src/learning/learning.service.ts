import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  type TextBasedChannel,
} from 'discord.js';
import { EconomyRepository } from '../economy/repositories/economy.repository.js';
import { logger } from '../shared/logger.js';
import { LearningRepository } from './learning.repository.js';
import {
  parseLearningCustomId,
  type LearningModule,
  type LearningModuleAttempt,
  type LearningQuestion,
} from './types.js';

const CHOICE_LETTERS = ['A', 'B', 'C', 'D'] as const;

export function extractYouTubeVideoId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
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

export async function resolveVideoThumbnail(
  videoUrl: string,
  explicitThumbnailUrl?: string | null,
): Promise<string | null> {
  if (explicitThumbnailUrl && /^https?:\/\//i.test(explicitThumbnailUrl.trim())) {
    return explicitThumbnailUrl.trim();
  }

  const videoId = extractYouTubeVideoId(videoUrl);
  if (!videoId) return null;

  const maxResUrl = `https://img.youtube.com/vi/${videoId}/maxresdefault.jpg`;
  const hqUrl = `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`;

  try {
    const res = await fetch(maxResUrl, {
      method: 'HEAD',
      signal: AbortSignal.timeout(2500),
    });
    if (res.ok) return maxResUrl;
  } catch {
    // Fall back to hqdefault.jpg
  }

  return hqUrl;
}

export function buildLearningModuleEmbed(mod: LearningModule): EmbedBuilder {
  const isMandatory = mod.requirementType === 'mandatory';
  const requirementLabel = isMandatory ? 'Mandatory' : 'Optional Track';
  const brief =
    mod.description?.trim() ||
    'Watch the full session below, then pass the one-time timed check to claim your bounty.';
  const accessValue = mod.targetRoleId ? `<@&${mod.targetRoleId}>` : 'All Members';

  const embed = new EmbedBuilder()
    .setAuthor({
      name: `${requirementLabel.toUpperCase()} · MODULE #${String(mod.id).padStart(2, '0')}`,
    })
    .setTitle(mod.title.slice(0, 220).toUpperCase())
    .setURL(mod.videoUrl)
    .setColor(isMandatory ? 0xf59e0b : 0x00e5ff)
    .setDescription(`> ${brief}`)
    .addFields(
      {
        name: '▸ TRACK & ACCESS',
        value: `\`${mod.trackTag.toUpperCase()}\`\n${accessValue}`,
        inline: true,
      },
      {
        name: '◉ VERIFICATION',
        value: `\`${mod.timeLimitSeconds}s · ${mod.questions.length} Qs\`\nSingle Attempt`,
        inline: true,
      },
      {
        name: '◈ BOUNTY',
        value: `\`+${mod.xpReward} XP · +${mod.bucksReward} B$\`\nInstant Credit`,
        inline: true,
      },
    )
    .setFooter({
      text: '◈ 1 ATTEMPT ONLY · COMPLETE VIDEO BEFORE STARTING CHECK',
    })
    .setTimestamp(mod.createdAt);

  if (mod.thumbnailUrl && /^https?:\/\//i.test(mod.thumbnailUrl)) {
    embed.setImage(mod.thumbnailUrl);
  }

  return embed;
}

export function buildLearningModuleComponents(
  mod: LearningModule,
): ActionRowBuilder<ButtonBuilder>[] {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setLabel('▸ Watch Video')
        .setStyle(ButtonStyle.Link)
        .setURL(mod.videoUrl),
      new ButtonBuilder()
        .setCustomId(`learn:start:${mod.id}`)
        .setLabel('◈ Mark Completed')
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId('learn:progress')
        .setLabel('◉ My Progress')
        .setStyle(ButtonStyle.Secondary),
    ),
  ];
}

export function buildQuizQuestionMessage(params: {
  module: LearningModule;
  attempt: LearningModuleAttempt;
  qIndex: number;
}): { embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] } {
  const { module: mod, attempt, qIndex } = params;
  const question: LearningQuestion = mod.questions[qIndex]!;
  const expiresEpoch = Math.floor(attempt.expiresAt.getTime() / 1000);

  const choiceLines = question.choices
    .map((c, idx) => `**${CHOICE_LETTERS[idx] ?? idx + 1}.** ${c}`)
    .join('\n');

  const embed = new EmbedBuilder()
    .setTitle(`◈ ${mod.title.slice(0, 180)}  •  Question ${qIndex + 1}/${mod.questions.length}`)
    .setColor(0x00e5ff)
    .setDescription(`**${question.prompt}**\n\n${choiceLines}`)
    .addFields(
      { name: '◉ Deadline', value: `<t:${expiresEpoch}:R>`, inline: true },
      { name: '▸ Current Score', value: `${attempt.score} / ${qIndex}`, inline: true },
    )
    .setFooter({ text: 'One-time timed verification — do not let the timer expire' });

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    question.choices.slice(0, 4).map((_, idx) =>
      new ButtonBuilder()
        .setCustomId(`learn:ans:${mod.id}:${qIndex}:${idx}`)
        .setLabel(CHOICE_LETTERS[idx] ?? String(idx + 1))
        .setStyle(ButtonStyle.Secondary),
    ),
  );

  return { embeds: [embed], components: [row] };
}

export class LearningService {
  private readonly repo: LearningRepository;
  private readonly economyRepo: EconomyRepository;

  constructor(
    repo: LearningRepository = new LearningRepository(),
    economyRepo: EconomyRepository = new EconomyRepository(),
  ) {
    this.repo = repo;
    this.economyRepo = economyRepo;
  }

  async publishModule(input: {
    guildId: string;
    guildName?: string;
    channelId: string;
    title: string;
    description: string;
    videoUrl: string;
    thumbnailUrl?: string | null;
    trackTag: string;
    requirementType: 'mandatory' | 'optional';
    targetRoleId?: string | null;
    xpReward: number;
    bucksReward: number;
    timeLimitSeconds: number;
    questions: LearningQuestion[];
    createdBy: string;
  }): Promise<LearningModule> {
    const resolvedThumbnail = await resolveVideoThumbnail(input.videoUrl, input.thumbnailUrl);
    return this.repo.createModule(
      {
        guildId: input.guildId,
        channelId: input.channelId,
        title: input.title,
        description: input.description,
        videoUrl: input.videoUrl,
        thumbnailUrl: resolvedThumbnail,
        trackTag: input.trackTag,
        requirementType: input.requirementType,
        targetRoleId: input.targetRoleId ?? null,
        xpReward: input.xpReward,
        bucksReward: input.bucksReward,
        timeLimitSeconds: input.timeLimitSeconds,
        questions: input.questions,
        createdBy: input.createdBy,
      },
      input.guildName,
    );
  }

  async postModuleToChannel(
    channel: TextBasedChannel,
    mod: LearningModule,
  ): Promise<string | null> {
    if (!('send' in channel) || typeof channel.send !== 'function') return null;
    const msg = await channel.send({
      embeds: [buildLearningModuleEmbed(mod)],
      components: buildLearningModuleComponents(mod),
    });
    await this.repo.attachMessageId(mod.id, msg.id);
    return msg.id;
  }

  async startAttemptAndBuildQuestion(params: {
    guildId: string;
    moduleId: number;
    userId: string;
  }): Promise<
    | { ok: true; module: LearningModule; attempt: LearningModuleAttempt }
    | { ok: false; message: string }
  > {
    const mod = await this.repo.getModuleById(params.guildId, params.moduleId);
    if (!mod) {
      return { ok: false, message: '■ This learning module no longer exists.' };
    }
    if (mod.questions.length === 0) {
      return { ok: false, message: '■ This learning module has no verification questions.' };
    }

    const started = await this.repo.startOneTimeAttempt({
      guildId: params.guildId,
      moduleId: mod.id,
      userId: params.userId,
      timeLimitSeconds: mod.timeLimitSeconds,
      totalQuestions: mod.questions.length,
    });

    if (!started.created) {
      const ex = started.existing;
      return {
        ok: false,
        message: `■ One-time attempt already used for **${mod.title}** (status: \`${ex.status.toUpperCase()}\`, score: ${ex.score}/${ex.totalQuestions}).`,
      };
    }

    return { ok: true, module: mod, attempt: started.attempt };
  }

  async submitAnswer(params: {
    guildId: string;
    moduleId: number;
    userId: string;
    qIndex: number;
    choiceIndex: number;
    now?: Date;
  }): Promise<{
    completed: boolean;
    status: 'in_progress' | 'passed' | 'failed' | 'expired';
    module: LearningModule;
    attempt: LearningModuleAttempt;
    newlyGrantedRewards: boolean;
  }> {
    const mod = await this.repo.getModuleById(params.guildId, params.moduleId);
    if (!mod) {
      throw new Error('Learning module not found.');
    }

    const attempt = await this.repo.getAttempt(params.guildId, params.moduleId, params.userId);
    if (!attempt) {
      throw new Error('No active learning attempt found.');
    }
    if (attempt.status !== 'in_progress') {
      return {
        completed: true,
        status: attempt.status,
        module: mod,
        attempt,
        newlyGrantedRewards: false,
      };
    }

    const nowMs = (params.now ?? new Date()).getTime();
    if (nowMs > attempt.expiresAt.getTime()) {
      const expired = await this.repo.finalizeAttempt({
        guildId: params.guildId,
        moduleId: mod.id,
        userId: params.userId,
        status: 'expired',
        score: attempt.score,
        xpReward: 0,
      });
      return {
        completed: true,
        status: 'expired',
        module: mod,
        attempt: expired.attempt,
        newlyGrantedRewards: false,
      };
    }

    const question = mod.questions[params.qIndex];
    if (!question) {
      throw new Error('Invalid question index.');
    }

    const isCorrect = params.choiceIndex === question.correctIndex;
    const nextScore = attempt.score + (isCorrect ? 1 : 0);

    if (params.qIndex + 1 < mod.questions.length) {
      const updatedAttempt = await this.repo.updateAttemptScore(
        params.guildId,
        mod.id,
        params.userId,
        nextScore,
      );
      return {
        completed: false,
        status: 'in_progress',
        module: mod,
        attempt: updatedAttempt,
        newlyGrantedRewards: false,
      };
    }

    const passThreshold = Math.ceil(mod.questions.length * 0.66);
    const passed = nextScore >= passThreshold;
    const finalized = await this.repo.finalizeAttempt({
      guildId: params.guildId,
      moduleId: mod.id,
      userId: params.userId,
      status: passed ? 'passed' : 'failed',
      score: nextScore,
      xpReward: passed ? mod.xpReward : 0,
    });

    if (finalized.newlyGrantedRewards && mod.bucksReward > 0) {
      try {
        await this.economyRepo.adminAdjust(
          params.guildId,
          'SYSTEM_LEARNING',
          params.userId,
          BigInt(mod.bucksReward),
          'ADD',
          `Video Learning Module #${mod.id} verified`,
        );
      } catch (err) {
        logger.warn('[LEARNING] Failed to credit Bucks reward', {
          guildId: params.guildId,
          userId: params.userId,
          moduleId: mod.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      completed: true,
      status: passed ? 'passed' : 'failed',
      module: mod,
      attempt: finalized.attempt,
      newlyGrantedRewards: finalized.newlyGrantedRewards,
    };
  }

  async handleButtonInteraction(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.guild || !interaction.guildId) return;
    const parsed = parseLearningCustomId(interaction.customId);
    if (!parsed) return;

    if (parsed.kind === 'progress') {
      const progress = await this.repo.getUserProgress(interaction.guildId, interaction.user.id);
      const passedCount = progress.attempts.filter((a) => a.status === 'passed').length;
      const mandatoryIds = new Set(
        progress.modules.filter((m) => m.requirementType === 'mandatory').map((m) => m.id),
      );
      const passedMandatory = progress.attempts.filter(
        (a) => a.status === 'passed' && mandatoryIds.has(a.moduleId),
      ).length;

      const embed = new EmbedBuilder()
        .setTitle(`◈ Learning Progress  •  ${interaction.user.username}`)
        .setColor(0x5865f2)
        .addFields(
          { name: '◈ Total Learning XP', value: `**${progress.totalXp} XP**`, inline: true },
          {
            name: '▸ Modules Passed',
            value: `${passedCount} / ${progress.modules.length}`,
            inline: true,
          },
          {
            name: '◉ Mandatory Completed',
            value: `${passedMandatory} / ${mandatoryIds.size}`,
            inline: true,
          },
        );

      await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
      return;
    }

    if (parsed.kind === 'start') {
      const started = await this.startAttemptAndBuildQuestion({
        guildId: interaction.guildId,
        moduleId: parsed.moduleId,
        userId: interaction.user.id,
      });
      if (!started.ok) {
        await interaction.reply({ content: started.message, flags: MessageFlags.Ephemeral });
        return;
      }

      const payload = buildQuizQuestionMessage({
        module: started.module,
        attempt: started.attempt,
        qIndex: 0,
      });
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
      return;
    }

    if (parsed.kind === 'ans') {
      const result = await this.submitAnswer({
        guildId: interaction.guildId,
        moduleId: parsed.moduleId,
        userId: interaction.user.id,
        qIndex: parsed.qIndex,
        choiceIndex: parsed.choiceIndex,
      });

      if (!result.completed) {
        const nextPayload = buildQuizQuestionMessage({
          module: result.module,
          attempt: result.attempt,
          qIndex: parsed.qIndex + 1,
        });
        await interaction.update(nextPayload);
        return;
      }

      if (result.status === 'expired') {
        await interaction.update({
          embeds: [
            new EmbedBuilder()
              .setTitle(`■ Verification Expired  •  ${result.module.title.slice(0, 180)}`)
              .setColor(0xf43f5e)
              .setDescription(
                `Your ${result.module.timeLimitSeconds}s timer expired. This one-time attempt is now locked with **0 XP** and **0 B$**.`,
              ),
          ],
          components: [],
        });
        return;
      }

      if (result.status === 'passed') {
        await interaction.update({
          embeds: [
            new EmbedBuilder()
              .setTitle(`◈ Verified  •  ${result.module.title.slice(0, 180)}`)
              .setColor(0x10b981)
              .setDescription(
                `Score: **${result.attempt.score} / ${result.attempt.totalQuestions}**\n` +
                  `Credited **+${result.module.xpReward} XP** and **+${result.module.bucksReward} B$**.`,
              ),
          ],
          components: [],
        });
        return;
      }

      await interaction.update({
        embeds: [
          new EmbedBuilder()
            .setTitle(`■ Verification Failed  •  ${result.module.title.slice(0, 180)}`)
            .setColor(0xf43f5e)
            .setDescription(
              `Score: **${result.attempt.score} / ${result.attempt.totalQuestions}**\n` +
                'Minimum passing score not met. This one-time attempt is locked with **0 XP** and **0 B$**.',
            ),
        ],
        components: [],
      });
    }
  }
}
