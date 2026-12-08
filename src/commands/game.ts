import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import {
  GamesService,
  getActiveGamesService,
  MAX_GAME_BET,
} from '../games/index.js';
import { EconomyService } from '../economy/services/economy.service.js';

export const gameDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('game')
  .setDescription('Play interactive mini-games and wager Chancellor Shiba Bucks (B$)')
  .addSubcommand((sub) =>
    sub
      .setName('tictactoe')
      .setDescription('Challenge a classmate to Tic-Tac-Toe')
      .addUserOption((opt) =>
        opt.setName('opponent').setDescription('The member to challenge').setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('bet')
          .setDescription('Optional wager in Chancellor Shiba Bucks (B$)')
          .setRequired(false)
          .setMinValue(0)
          .setMaxValue(Number(MAX_GAME_BET)),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('rps')
      .setDescription('Challenge a classmate to Rock-Paper-Scissors')
      .addUserOption((opt) =>
        opt.setName('opponent').setDescription('The member to challenge').setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('bet')
          .setDescription('Optional wager in Chancellor Shiba Bucks (B$)')
          .setRequired(false)
          .setMinValue(0)
          .setMaxValue(Number(MAX_GAME_BET)),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName('trivia').setDescription('Start a Rapid CS/IITJ Trivia round (first correct wins 25 B$)'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('stats')
      .setDescription('View mini-game stats and win streaks')
      .addUserOption((opt) =>
        opt.setName('member').setDescription('Member to inspect (defaults to you)').setRequired(false),
      ),
  );

export const handleGame: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'The `/game` command can only be used inside a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const subcommand = interaction.options.getSubcommand(true);

  if (subcommand === 'tictactoe' || subcommand === 'rps') {
    const opponent = interaction.options.getUser('opponent', true);
    const betInput = interaction.options.getInteger('bet') ?? 0;

    if (opponent.id === interaction.user.id) {
      await interaction.reply({
        content: '❌ You cannot challenge yourself!',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (opponent.bot) {
      await interaction.reply({
        content: '🤖 You cannot challenge a bot!',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (betInput < 0 || BigInt(betInput) > MAX_GAME_BET) {
      await interaction.reply({
        content: `❌ Bet must be between **0** and **B$${MAX_GAME_BET}**.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply();

    try {
      const betAmount = BigInt(betInput);
      if (betAmount > 0n) {
        const economyService = new EconomyService();
        const hostBalance = await economyService.getBalance(interaction.guildId, interaction.user.id);
        if (hostBalance.balance < betAmount) {
          await interaction.editReply({
            content: `❌ You need at least **B$${betAmount}** to place this wager (your balance: **B$${hostBalance.balance}**).`,
          });
          return;
        }
      }

      const gamesService = getActiveGamesService() ?? new GamesService();
      const { session, message } = await gamesService.createDuelChallenge({
        guildId: interaction.guildId,
        channelId: interaction.channelId,
        gameType: subcommand,
        hostUserId: interaction.user.id,
        opponentUserId: opponent.id,
        betAmount,
      });

      const replyMsg = await interaction.editReply({
        content: `<@${opponent.id}>`,
        embeds: message.embeds,
        components: message.components,
      });
      await gamesService.attachMessageId(session.id, replyMsg.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start game challenge.';
      await interaction.editReply({ content: `❌ ${msg}` });
    }
    return;
  }

  if (subcommand === 'trivia') {
    await interaction.deferReply();

    try {
      const gamesService = getActiveGamesService() ?? new GamesService();
      const { session, message } = await gamesService.createTriviaSession({
        guildId: interaction.guildId,
        channelId: interaction.channelId,
        hostUserId: interaction.user.id,
      });

      const replyMsg = await interaction.editReply({
        embeds: message.embeds,
        components: message.components,
      });
      await gamesService.attachMessageId(session.id, replyMsg.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start trivia round.';
      await interaction.editReply({ content: `❌ ${msg}` });
    }
    return;
  }

  if (subcommand === 'stats') {
    await interaction.deferReply();

    try {
      const target = interaction.options.getUser('member') ?? interaction.user;
      const gamesService = getActiveGamesService() ?? new GamesService();
      const stats = await gamesService.getPlayerStats(interaction.guildId, target.id);

      const gamesPlayed = stats?.gamesPlayed ?? 0;
      const gamesWon = stats?.gamesWon ?? 0;
      const winRate = gamesPlayed > 0 ? ((gamesWon / gamesPlayed) * 100).toFixed(1) : '0.0';

      const embed = new EmbedBuilder()
        .setTitle(`🎮 Game Stats — ${target.username}`)
        .setColor(0x5865f2)
        .addFields(
          { name: 'Games Played', value: String(gamesPlayed), inline: true },
          { name: 'Games Won', value: String(gamesWon), inline: true },
          { name: 'Win Rate', value: `${winRate}%`, inline: true },
          { name: 'Current Streak', value: String(stats?.currentStreak ?? 0), inline: true },
          { name: 'Best Streak', value: String(stats?.bestStreak ?? 0), inline: true },
          { name: 'Total Bucks Won', value: `B$${stats?.totalBucksWon ?? 0n}`, inline: true },
        )
        .setTimestamp();

      await interaction.editReply({ embeds: [embed] });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to fetch game stats.';
      await interaction.editReply({ content: `❌ ${msg}` });
    }
  }
};

export const gameCommand: Command = {
  data: gameDefinition,
  execute: handleGame,
};
