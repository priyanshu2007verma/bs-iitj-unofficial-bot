import {
  ChannelType,
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type TextBasedChannel,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { GuildConfigRepository } from '../database/repositories/guild-config.repository.js';
import { isManagementOrAbove, isStaffOrNightMod } from '../shared/permissions.js';
import {
  LearningRepository,
  LearningService,
  type LearningQuestion,
} from '../learning/index.js';

export const learnDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('learn')
  .setDescription('Aesthetic video learning modules with one-time timed verification & rewards')
  .addSubcommand((sub) =>
    sub
      .setName('publish')
      .setDescription('Publish a video learning module with a timed verification check')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Target channel for the module card')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('title').setDescription('Module title').setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('video_url').setDescription('YouTube or video URL').setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('question_1').setDescription('Verification question 1').setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('q1_choices')
          .setDescription('Comma-separated choices (e.g. Option A, Option B, Option C, Option D)')
          .setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('q1_correct')
          .setDescription('Correct choice number for Q1 (1-4)')
          .setMinValue(1)
          .setMaxValue(4)
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt.setName('description').setDescription('Short module summary').setRequired(false),
      )
      .addStringOption((opt) =>
        opt.setName('thumbnail_url').setDescription('Optional explicit 16:9 thumbnail URL').setRequired(false),
      )
      .addStringOption((opt) =>
        opt.setName('track_tag').setDescription('Track tag (e.g. career, python, math)').setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('requirement')
          .setDescription('Mandatory or optional module')
          .addChoices(
            { name: 'Optional', value: 'optional' },
            { name: 'Mandatory', value: 'mandatory' },
          )
          .setRequired(false),
      )
      .addRoleOption((opt) =>
        opt.setName('target_role').setDescription('Optional target role').setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt.setName('xp_reward').setDescription('XP reward on pass (default 50)').setMinValue(0).setMaxValue(5000).setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt.setName('bucks_reward').setDescription('Bucks reward on pass (default 25)').setMinValue(0).setMaxValue(5000).setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('time_limit')
          .setDescription('Quiz timer in seconds (15-600, default 60)')
          .setMinValue(15)
          .setMaxValue(600)
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt.setName('question_2').setDescription('Optional verification question 2').setRequired(false),
      )
      .addStringOption((opt) =>
        opt.setName('q2_choices').setDescription('Comma-separated choices for Q2').setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('q2_correct')
          .setDescription('Correct choice number for Q2 (1-4)')
          .setMinValue(1)
          .setMaxValue(4)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('progress')
      .setDescription('View learning XP and completed module progress')
      .addUserOption((opt) =>
        opt.setName('member').setDescription('Member to inspect (defaults to you)').setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('reset-attempt')
      .setDescription('Reset a member’s one-time attempt for a module (Staff only)')
      .addIntegerOption((opt) =>
        opt.setName('module_id').setDescription('Learning module ID').setMinValue(1).setRequired(true),
      )
      .addUserOption((opt) =>
        opt.setName('member').setDescription('Member to reset').setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName('list').setDescription('List all published video learning modules'),
  );

export const handleLearn: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guild || !interaction.guildId) {
    await interaction.reply({
      content: '`/learn` can only be used inside a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const sub = interaction.options.getSubcommand(true);
  const repo = new LearningRepository();
  const service = new LearningService(repo);
  const guildConfig = await new GuildConfigRepository()
    .getGuildConfig(interaction.guildId)
    .catch(() => null);

  if (sub === 'publish') {
    if (!isManagementOrAbove(interaction, guildConfig)) {
      await interaction.editReply('✕ Only Founder or Ops Lead can publish learning modules.');
      return;
    }

    const channel = interaction.options.getChannel('channel', true);
    const title = interaction.options.getString('title', true);
    const videoUrl = interaction.options.getString('video_url', true);
    const description = interaction.options.getString('description') ?? '';
    const thumbnailUrl = interaction.options.getString('thumbnail_url');
    const trackTag = interaction.options.getString('track_tag') ?? 'general';
    const requirementType =
      (interaction.options.getString('requirement') as 'mandatory' | 'optional' | null) ??
      'optional';
    const targetRole = interaction.options.getRole('target_role');
    const xpReward = interaction.options.getInteger('xp_reward') ?? 50;
    const bucksReward = interaction.options.getInteger('bucks_reward') ?? 25;
    const timeLimitSeconds = interaction.options.getInteger('time_limit') ?? 60;

    const q1Prompt = interaction.options.getString('question_1', true);
    const q1Choices = interaction.options
      .getString('q1_choices', true)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 4);
    const q1Correct = interaction.options.getInteger('q1_correct', true) - 1;

    if (q1Choices.length < 2 || q1Correct >= q1Choices.length) {
      await interaction.editReply(
        '✕ `q1_choices` must have 2–4 comma-separated options and `q1_correct` must match one.',
      );
      return;
    }

    const questions: LearningQuestion[] = [
      { prompt: q1Prompt, choices: q1Choices, correctIndex: q1Correct },
    ];

    const q2Prompt = interaction.options.getString('question_2');
    const q2ChoicesRaw = interaction.options.getString('q2_choices');
    const q2CorrectRaw = interaction.options.getInteger('q2_correct');
    if (q2Prompt && q2ChoicesRaw && q2CorrectRaw) {
      const q2Choices = q2ChoicesRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 4);
      const q2Correct = q2CorrectRaw - 1;
      if (q2Choices.length >= 2 && q2Correct < q2Choices.length) {
        questions.push({ prompt: q2Prompt, choices: q2Choices, correctIndex: q2Correct });
      }
    }

    const mod = await service.publishModule({
      guildId: interaction.guildId,
      guildName: interaction.guild.name,
      channelId: channel.id,
      title,
      description,
      videoUrl,
      thumbnailUrl,
      trackTag,
      requirementType,
      targetRoleId: targetRole?.id ?? null,
      xpReward,
      bucksReward,
      timeLimitSeconds,
      questions,
      createdBy: interaction.user.id,
    });

    const fetchedChannel = await interaction.guild.channels.fetch(channel.id).catch(() => null);
    if (fetchedChannel && 'send' in fetchedChannel) {
      await service.postModuleToChannel(
        fetchedChannel as unknown as TextBasedChannel,
        mod,
      );
    }

    await interaction.editReply(
      `◈ Published Learning Module **#${mod.id}** (**${mod.title}**) in <#${channel.id}>.`,
    );
    return;
  }

  if (sub === 'progress') {
    const targetUser = interaction.options.getUser('member') ?? interaction.user;
    const progress = await repo.getUserProgress(interaction.guildId, targetUser.id);
    const passedCount = progress.attempts.filter((a) => a.status === 'passed').length;

    const embed = new EmbedBuilder()
      .setTitle(`◈ Learning Progress  •  ${targetUser.username}`)
      .setColor(0x5865f2)
      .addFields(
        { name: '◈ Total Learning XP', value: `**${progress.totalXp} XP**`, inline: true },
        {
          name: '▸ Modules Passed',
          value: `${passedCount} / ${progress.modules.length}`,
          inline: true,
        },
      );

    await interaction.editReply({ embeds: [embed] });
    return;
  }

  if (sub === 'reset-attempt') {
    if (!isStaffOrNightMod(interaction, guildConfig)) {
      await interaction.editReply('✕ Only authorized staff can reset learning attempts.');
      return;
    }

    const moduleId = interaction.options.getInteger('module_id', true);
    const targetUser = interaction.options.getUser('member', true);
    const reset = await repo.resetAttempt(interaction.guildId, moduleId, targetUser.id);
    await interaction.editReply(
      reset
        ? `◈ Reset attempt for <@${targetUser.id}> on Module **#${moduleId}**.`
        : `■ No attempt found for <@${targetUser.id}> on Module **#${moduleId}**.`,
    );
    return;
  }

  if (sub === 'list') {
    const modules = await repo.listModulesWithStats(interaction.guildId);
    if (modules.length === 0) {
      await interaction.editReply('No video learning modules have been published yet.');
      return;
    }

    const embed = new EmbedBuilder()
      .setTitle('◈ Video Learning Modules')
      .setColor(0x5865f2)
      .setDescription(
        modules
          .slice(0, 15)
          .map(
            (m) =>
              `**#${m.id} ${m.title}**  •  \`${m.trackTag}\` (${m.requirementType})\n` +
              `▸ +${m.xpReward} XP / +${m.bucksReward} B$  •  Passed: ${m.passedCount}/${m.totalAttempts}`,
          )
          .join('\n\n'),
      );

    await interaction.editReply({ embeds: [embed] });
  }
};

export const learnCommand: Command = {
  data: learnDefinition,
  execute: handleLearn,
};
