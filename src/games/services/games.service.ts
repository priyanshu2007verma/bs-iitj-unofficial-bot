import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  Client,
  EmbedBuilder,
  MessageFlags,
  type TextBasedChannel,
} from 'discord.js';
import { logger } from '../../shared/logger.js';
import { pickRandomTriviaQuestion } from '../data/trivia-questions.js';
import { GamesRepository } from '../repositories/games.repository.js';
import {
  decodeGameCustomId,
  DUEL_CHALLENGE_TTL_SECONDS,
  DUEL_TURN_TTL_SECONDS,
  encodeGameCustomId,
  type GamePlayerStats,
  type GameSession,
  RpsChoiceSchema,
  type RpsChoice,
  type RpsState,
  TicTacToeMoveIndexSchema,
  type TicTacToeCell,
  type TicTacToeState,
  TRIVIA_REWARD_AMOUNT,
  TRIVIA_TTL_SECONDS,
  TriviaAnswerIndexSchema,
  type TriviaState,
} from '../types.js';

let activeGamesService: GamesService | null = null;

export function getActiveGamesService(): GamesService | null {
  return activeGamesService;
}

export function setActiveGamesService(service: GamesService | null): void {
  activeGamesService = service;
}

const WINNING_LINES: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

export function checkTicTacToeWinner(board: TicTacToeCell[]): 'X' | 'O' | 'draw' | null {
  for (const [a, b, c] of WINNING_LINES) {
    const cellA = board[a];
    if (cellA && cellA === board[b] && cellA === board[c]) {
      return cellA;
    }
  }
  if (board.every((cell) => cell !== '')) {
    return 'draw';
  }
  return null;
}

export function resolveRpsWinner(
  hostChoice: RpsChoice,
  opponentChoice: RpsChoice,
): 'host' | 'opponent' | 'draw' {
  if (hostChoice === opponentChoice) {
    return 'draw';
  }
  if (
    (hostChoice === 'rock' && opponentChoice === 'scissors') ||
    (hostChoice === 'paper' && opponentChoice === 'rock') ||
    (hostChoice === 'scissors' && opponentChoice === 'paper')
  ) {
    return 'host';
  }
  return 'opponent';
}

export interface RenderedGameMessage {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
}

export class GamesService {
  private readonly repo: GamesRepository;
  private sweeperInterval: NodeJS.Timeout | null = null;
  private isSweeping = false;

  constructor(repo: GamesRepository = new GamesRepository()) {
    this.repo = repo;
  }

  // ---------------------------------------------------------------------------
  // Session Creation
  // ---------------------------------------------------------------------------

  async createDuelChallenge(params: {
    guildId: string;
    channelId: string;
    gameType: 'tictactoe' | 'rps';
    hostUserId: string;
    opponentUserId: string;
    betAmount: bigint;
  }): Promise<{ session: GameSession; message: RenderedGameMessage }> {
    const expiresAt = new Date(Date.now() + DUEL_CHALLENGE_TTL_SECONDS * 1000);
    const initialState: TicTacToeState | RpsState =
      params.gameType === 'tictactoe'
        ? {
            board: ['', '', '', '', '', '', '', '', ''],
            hostSymbol: 'X',
            opponentSymbol: 'O',
          }
        : {
            hostChoice: null,
            opponentChoice: null,
          };

    const session = await this.repo.createSession({
      guildId: params.guildId,
      channelId: params.channelId,
      gameType: params.gameType,
      status: 'pending',
      hostUserId: params.hostUserId,
      opponentUserId: params.opponentUserId,
      currentTurnUserId: null,
      betAmount: params.betAmount,
      state: initialState,
      expiresAt,
    });

    return {
      session,
      message: this.renderChallengeMessage(session),
    };
  }

  async createTriviaSession(params: {
    guildId: string;
    channelId: string;
    hostUserId: string;
  }): Promise<{ session: GameSession; message: RenderedGameMessage }> {
    const q = pickRandomTriviaQuestion();
    const expiresAt = new Date(Date.now() + TRIVIA_TTL_SECONDS * 1000);
    const state: TriviaState = {
      questionId: q.id,
      question: q.question,
      options: q.options,
      correctIndex: q.correctIndex,
      category: q.category,
      attemptedUserIds: [],
    };

    const session = await this.repo.createSession({
      guildId: params.guildId,
      channelId: params.channelId,
      gameType: 'trivia',
      status: 'active',
      hostUserId: params.hostUserId,
      opponentUserId: null,
      currentTurnUserId: null,
      betAmount: 0n,
      state,
      expiresAt,
    });

    return {
      session,
      message: this.renderTriviaMessage(session),
    };
  }

  async attachMessageId(sessionId: string, messageId: string): Promise<void> {
    await this.repo.updateSessionMessageId(sessionId, messageId);
  }

  async getPlayerStats(guildId: string, userId: string): Promise<GamePlayerStats | null> {
    return this.repo.getPlayerStats(guildId, userId);
  }

  // ---------------------------------------------------------------------------
  // Button Interaction Router
  // ---------------------------------------------------------------------------

  async handleButtonInteraction(interaction: ButtonInteraction): Promise<void> {
    const decoded = decodeGameCustomId(interaction.customId);
    if (!decoded) {
      return;
    }

    if (!interaction.guildId) {
      await interaction.reply({
        content: 'Games can only be played inside a server.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const { gameType, sessionId, action } = decoded;

    if (action === 'accept' || action === 'decline') {
      await this.handleChallengeResponse(interaction, sessionId, action);
      return;
    }

    if (gameType === 'tictactoe') {
      await this.handleTicTacToeMove(interaction, sessionId, action);
      return;
    }

    if (gameType === 'rps') {
      await this.handleRpsChoice(interaction, sessionId, action);
      return;
    }

    if (gameType === 'trivia') {
      await this.handleTriviaAnswer(interaction, sessionId, action);
    }
  }

  private async handleChallengeResponse(
    interaction: ButtonInteraction,
    sessionId: string,
    action: 'accept' | 'decline',
  ): Promise<void> {
    const client = await this.repo.getPool().connect();
    try {
      await client.query('BEGIN');
      const session = await this.repo.lockSessionForUpdate(client, sessionId);

      if (!session) {
        await client.query('ROLLBACK');
        await interaction.reply({
          content: '❌ This game session no longer exists.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (session.status !== 'pending') {
        await client.query('ROLLBACK');
        await interaction.reply({
          content: `This challenge is already **${session.status}**.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (session.expiresAt.getTime() <= Date.now()) {
        const settled = await this.repo.settleMatchAndRecordStats(client, {
          session,
          outcome: 'expired',
          winnerUserId: null,
          state: session.state,
        });
        await client.query('COMMIT');
        const expiredView = this.renderExpiredMessage(settled.session);
        await interaction.update(expiredView);
        return;
      }

      if (action === 'decline') {
        const canDecline =
          interaction.user.id === session.opponentUserId ||
          interaction.user.id === session.hostUserId;
        if (!canDecline) {
          await client.query('ROLLBACK');
          await interaction.reply({
            content: 'Only the challenged player or host can decline this match.',
            flags: MessageFlags.Ephemeral,
          });
          return;
        }

        const settled = await this.repo.settleMatchAndRecordStats(client, {
          session,
          outcome: 'cancelled',
          winnerUserId: null,
          state: session.state,
        });
        await client.query('COMMIT');
        await interaction.update(this.renderCancelledMessage(settled.session, interaction.user.id));
        return;
      }

      // action === 'accept'
      if (interaction.user.id !== session.opponentUserId) {
        await client.query('ROLLBACK');
        await interaction.reply({
          content: `Only <@${session.opponentUserId}> can accept this challenge.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      // Lock escrow if bet > 0
      const escrowResult = await this.repo.lockEscrowForDuel(client, session);
      if (!escrowResult.ok) {
        await client.query('ROLLBACK');
        await interaction.reply({
          content: `❌ <@${escrowResult.insufficientUserId}> does not have enough Bucks (**B$${session.betAmount}**) to cover the wager.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const nextExpiresAt = new Date(Date.now() + DUEL_TURN_TTL_SECONDS * 1000);
      const updated = await this.repo.updateSessionProgress(client, session.id, {
        status: 'active',
        currentTurnUserId: session.gameType === 'tictactoe' ? session.hostUserId : null,
        expiresAt: nextExpiresAt,
        escrowLocked: session.betAmount > 0n,
      });

      await client.query('COMMIT');

      const view =
        updated.gameType === 'tictactoe'
          ? this.renderTicTacToeMessage(updated)
          : this.renderRpsMessage(updated);
      await interaction.update(view);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  private async handleTicTacToeMove(
    interaction: ButtonInteraction,
    sessionId: string,
    action: string,
  ): Promise<void> {
    const parsedIndex = TicTacToeMoveIndexSchema.safeParse(action);
    if (!parsedIndex.success) {
      await interaction.reply({
        content: 'Invalid Tic-Tac-Toe move.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const cellIndex = parsedIndex.data;

    const client = await this.repo.getPool().connect();
    try {
      await client.query('BEGIN');
      const session = await this.repo.lockSessionForUpdate(client, sessionId);

      if (!session || session.gameType !== 'tictactoe') {
        await client.query('ROLLBACK');
        await interaction.reply({
          content: '❌ Game session not found.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (session.status !== 'active') {
        await client.query('ROLLBACK');
        await interaction.reply({
          content: `This game is already **${session.status}**.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (session.expiresAt.getTime() <= Date.now()) {
        const settled = await this.repo.settleMatchAndRecordStats(client, {
          session,
          outcome: 'expired',
          winnerUserId: null,
          state: session.state,
        });
        await client.query('COMMIT');
        await interaction.update(this.renderExpiredMessage(settled.session));
        return;
      }

      if (
        interaction.user.id !== session.hostUserId &&
        interaction.user.id !== session.opponentUserId
      ) {
        await client.query('ROLLBACK');
        await interaction.reply({
          content: 'You are not a participant in this match.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (interaction.user.id !== session.currentTurnUserId) {
        await client.query('ROLLBACK');
        await interaction.reply({
          content: `It is currently <@${session.currentTurnUserId}>'s turn!`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const state = { ...(session.state as TicTacToeState), board: [...(session.state as TicTacToeState).board] };
      if (state.board[cellIndex] !== '') {
        await client.query('ROLLBACK');
        await interaction.reply({
          content: 'That square is already taken!',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const symbol: TicTacToeCell =
        interaction.user.id === session.hostUserId ? state.hostSymbol : state.opponentSymbol;
      state.board[cellIndex] = symbol;

      const result = checkTicTacToeWinner(state.board);
      if (result === 'X' || result === 'O') {
        const winnerUserId =
          result === state.hostSymbol ? session.hostUserId : session.opponentUserId;
        const settled = await this.repo.settleMatchAndRecordStats(client, {
          session,
          outcome: 'win',
          winnerUserId,
          state,
        });
        await client.query('COMMIT');
        await interaction.update(this.renderTicTacToeMessage(settled.session, settled.awardedBucks));
        return;
      }

      if (result === 'draw') {
        const settled = await this.repo.settleMatchAndRecordStats(client, {
          session,
          outcome: 'draw',
          winnerUserId: null,
          state,
        });
        await client.query('COMMIT');
        await interaction.update(this.renderTicTacToeMessage(settled.session));
        return;
      }

      const nextTurnUserId =
        interaction.user.id === session.hostUserId ? session.opponentUserId : session.hostUserId;
      const updated = await this.repo.updateSessionProgress(client, session.id, {
        currentTurnUserId: nextTurnUserId,
        state,
        expiresAt: new Date(Date.now() + DUEL_TURN_TTL_SECONDS * 1000),
      });
      await client.query('COMMIT');

      await interaction.update(this.renderTicTacToeMessage(updated));
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  private async handleRpsChoice(
    interaction: ButtonInteraction,
    sessionId: string,
    action: string,
  ): Promise<void> {
    const parsedChoice = RpsChoiceSchema.safeParse(action);
    if (!parsedChoice.success) {
      await interaction.reply({
        content: 'Invalid Rock-Paper-Scissors choice.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const choice = parsedChoice.data;

    const client = await this.repo.getPool().connect();
    try {
      await client.query('BEGIN');
      const session = await this.repo.lockSessionForUpdate(client, sessionId);

      if (!session || session.gameType !== 'rps') {
        await client.query('ROLLBACK');
        await interaction.reply({
          content: '❌ Game session not found.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (session.status !== 'active') {
        await client.query('ROLLBACK');
        await interaction.reply({
          content: `This match is already **${session.status}**.`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (session.expiresAt.getTime() <= Date.now()) {
        const settled = await this.repo.settleMatchAndRecordStats(client, {
          session,
          outcome: 'expired',
          winnerUserId: null,
          state: session.state,
        });
        await client.query('COMMIT');
        await interaction.update(this.renderExpiredMessage(settled.session));
        return;
      }

      const isHost = interaction.user.id === session.hostUserId;
      const isOpponent = interaction.user.id === session.opponentUserId;
      if (!isHost && !isOpponent) {
        await client.query('ROLLBACK');
        await interaction.reply({
          content: 'You are not a participant in this match.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const state: RpsState = { ...(session.state as RpsState) };
      if ((isHost && state.hostChoice) || (isOpponent && state.opponentChoice)) {
        await client.query('ROLLBACK');
        await interaction.reply({
          content: 'You have already locked in your choice!',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (isHost) {
        state.hostChoice = choice;
      } else {
        state.opponentChoice = choice;
      }

      if (state.hostChoice && state.opponentChoice) {
        const outcome = resolveRpsWinner(state.hostChoice, state.opponentChoice);
        const winnerUserId =
          outcome === 'host'
            ? session.hostUserId
            : outcome === 'opponent'
              ? session.opponentUserId
              : null;
        const settled = await this.repo.settleMatchAndRecordStats(client, {
          session,
          outcome: outcome === 'draw' ? 'draw' : 'win',
          winnerUserId,
          state,
        });
        await client.query('COMMIT');
        await interaction.update(this.renderRpsMessage(settled.session, settled.awardedBucks));
        return;
      }

      const updated = await this.repo.updateSessionProgress(client, session.id, { state });
      await client.query('COMMIT');

      await interaction.update(this.renderRpsMessage(updated));
      await interaction.followUp({
        content: `🔒 Locked in **${choice.toUpperCase()}**. Waiting for your opponent!`,
        flags: MessageFlags.Ephemeral,
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  private async handleTriviaAnswer(
    interaction: ButtonInteraction,
    sessionId: string,
    action: string,
  ): Promise<void> {
    const parsedIndex = TriviaAnswerIndexSchema.safeParse(action);
    if (!parsedIndex.success) {
      await interaction.reply({
        content: 'Invalid trivia answer.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const answerIndex = parsedIndex.data;

    const client = await this.repo.getPool().connect();
    try {
      await client.query('BEGIN');
      const session = await this.repo.lockSessionForUpdate(client, sessionId);

      if (!session || session.gameType !== 'trivia') {
        await client.query('ROLLBACK');
        await interaction.reply({
          content: '❌ Trivia session not found.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (session.status !== 'active') {
        await client.query('ROLLBACK');
        await interaction.reply({
          content: `This trivia round has already ended (**${session.status}**).`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (session.expiresAt.getTime() <= Date.now()) {
        const settled = await this.repo.settleMatchAndRecordStats(client, {
          session,
          outcome: 'expired',
          winnerUserId: null,
          state: session.state,
        });
        await client.query('COMMIT');
        await interaction.update(this.renderExpiredMessage(settled.session));
        return;
      }

      const state = {
        ...(session.state as TriviaState),
        attemptedUserIds: [...(session.state as TriviaState).attemptedUserIds],
      };

      if (state.attemptedUserIds.includes(interaction.user.id)) {
        await client.query('ROLLBACK');
        await interaction.reply({
          content: 'You already used your one guess for this trivia question!',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      state.attemptedUserIds.push(interaction.user.id);

      if (answerIndex === state.correctIndex) {
        const settled = await this.repo.settleMatchAndRecordStats(client, {
          session,
          outcome: 'trivia_win',
          winnerUserId: interaction.user.id,
          state,
          soloRewardAmount: TRIVIA_REWARD_AMOUNT,
        });
        await client.query('COMMIT');
        await interaction.update(
          this.renderTriviaMessage(settled.session, settled.awardedBucks, settled.dailyCapReached),
        );
        return;
      }

      await this.repo.updateSessionProgress(client, session.id, { state });
      await client.query('COMMIT');

      await interaction.reply({
        content: `❌ Incorrect! You only get one guess per trivia question.`,
        flags: MessageFlags.Ephemeral,
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  // ---------------------------------------------------------------------------
  // Renderers
  // ---------------------------------------------------------------------------

  renderChallengeMessage(session: GameSession): RenderedGameMessage {
    const title =
      session.gameType === 'tictactoe' ? '❌⭕ Tic-Tac-Toe Challenge' : '🪨📄✂️ Rock-Paper-Scissors Challenge';
    const betLine =
      session.betAmount > 0n
        ? `\n💰 **Wager:** **B$${session.betAmount}** each (Winner takes **B$${session.betAmount * 2n}**)`
        : '\n🎮 **Friendly Match** (No wager)';

    const embed = new EmbedBuilder()
      .setTitle(title)
      .setColor(0x5865f2)
      .setDescription(
        `<@${session.hostUserId}> has challenged <@${session.opponentUserId}>!${betLine}\n\nExpires <t:${Math.floor(session.expiresAt.getTime() / 1000)}:R>.`,
      )
      .setTimestamp();

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(encodeGameCustomId(session.gameType, session.id, 'accept'))
        .setLabel('Accept Challenge')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(encodeGameCustomId(session.gameType, session.id, 'decline'))
        .setLabel('Decline')
        .setStyle(ButtonStyle.Danger),
    );

    return { embeds: [embed], components: [row] };
  }

  renderTicTacToeMessage(session: GameSession, awardedBucks?: bigint): RenderedGameMessage {
    const state = session.state as TicTacToeState;
    const isCompleted = session.status === 'completed';

    let description = `❌ <@${session.hostUserId}> vs ⭕ <@${session.opponentUserId}>`;
    if (session.betAmount > 0n) {
      description += `\n💰 Pot: **B$${session.betAmount * 2n}**`;
    }

    if (isCompleted) {
      if (session.winnerUserId) {
        description += `\n\n🏆 **<@${session.winnerUserId}> wins!**`;
        if (awardedBucks && awardedBucks > 0n) {
          description += ` (+**B$${awardedBucks}**)`;
        }
      } else {
        description += `\n\n🤝 **It's a draw!**`;
        if (session.betAmount > 0n) {
          description += ` Wagers of **B$${session.betAmount}** refunded to both players.`;
        }
      }
    } else {
      description += `\n\nCurrent Turn: <@${session.currentTurnUserId}> (${session.currentTurnUserId === session.hostUserId ? '❌' : '⭕'})`;
    }

    const embed = new EmbedBuilder()
      .setTitle('❌⭕ Tic-Tac-Toe')
      .setColor(isCompleted ? (session.winnerUserId ? 0x2ecc71 : 0xf1c40f) : 0x5865f2)
      .setDescription(description)
      .setTimestamp();

    const rows: ActionRowBuilder<ButtonBuilder>[] = [];
    for (let r = 0; r < 3; r++) {
      const row = new ActionRowBuilder<ButtonBuilder>();
      for (let c = 0; c < 3; c++) {
        const idx = r * 3 + c;
        const cell = state.board[idx] ?? '';
        const label = cell === 'X' ? 'X' : cell === 'O' ? 'O' : '\u200b';
        const style =
          cell === 'X'
            ? ButtonStyle.Danger
            : cell === 'O'
              ? ButtonStyle.Primary
              : ButtonStyle.Secondary;

        row.addComponents(
          new ButtonBuilder()
            .setCustomId(encodeGameCustomId('tictactoe', session.id, String(idx)))
            .setLabel(label)
            .setStyle(style)
            .setDisabled(isCompleted || cell !== ''),
        );
      }
      rows.push(row);
    }

    return { embeds: [embed], components: rows };
  }

  renderRpsMessage(session: GameSession, awardedBucks?: bigint): RenderedGameMessage {
    const state = session.state as RpsState;
    const isCompleted = session.status === 'completed';

    let description = `<@${session.hostUserId}> vs <@${session.opponentUserId}>`;
    if (session.betAmount > 0n) {
      description += `\n💰 Pot: **B$${session.betAmount * 2n}**`;
    }

    if (isCompleted) {
      description += `\n\n<@${session.hostUserId}> chose **${state.hostChoice?.toUpperCase()}**\n<@${session.opponentUserId}> chose **${state.opponentChoice?.toUpperCase()}**`;
      if (session.winnerUserId) {
        description += `\n\n🏆 **<@${session.winnerUserId}> wins!**`;
        if (awardedBucks && awardedBucks > 0n) {
          description += ` (+**B$${awardedBucks}**)`;
        }
      } else {
        description += `\n\n🤝 **Draw!**`;
        if (session.betAmount > 0n) {
          description += ` Wagers of **B$${session.betAmount}** refunded to both players.`;
        }
      }
    } else {
      const hostStatus = state.hostChoice ? '🔒 Locked' : '⏳ Choosing...';
      const oppStatus = state.opponentChoice ? '🔒 Locked' : '⏳ Choosing...';
      description += `\n\n<@${session.hostUserId}>: ${hostStatus}\n<@${session.opponentUserId}>: ${oppStatus}`;
    }

    const embed = new EmbedBuilder()
      .setTitle('🪨📄✂️ Rock-Paper-Scissors')
      .setColor(isCompleted ? (session.winnerUserId ? 0x2ecc71 : 0xf1c40f) : 0x5865f2)
      .setDescription(description)
      .setTimestamp();

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(encodeGameCustomId('rps', session.id, 'rock'))
        .setLabel('Rock')
        .setEmoji('🪨')
        .setStyle(ButtonStyle.Primary)
        .setDisabled(isCompleted),
      new ButtonBuilder()
        .setCustomId(encodeGameCustomId('rps', session.id, 'paper'))
        .setLabel('Paper')
        .setEmoji('📄')
        .setStyle(ButtonStyle.Primary)
        .setDisabled(isCompleted),
      new ButtonBuilder()
        .setCustomId(encodeGameCustomId('rps', session.id, 'scissors'))
        .setLabel('Scissors')
        .setEmoji('✂️')
        .setStyle(ButtonStyle.Primary)
        .setDisabled(isCompleted),
    );

    return { embeds: [embed], components: [row] };
  }

  renderTriviaMessage(
    session: GameSession,
    awardedBucks?: bigint,
    dailyCapReached = false,
  ): RenderedGameMessage {
    const state = session.state as TriviaState;
    const isCompleted = session.status === 'completed';
    const labels = ['A', 'B', 'C', 'D'] as const;

    const optionsText = state.options.map((opt, idx) => `**${labels[idx]}.** ${opt}`).join('\n');

    let description = `**Category:** ${state.category}\n\n**${state.question}**\n\n${optionsText}`;

    if (isCompleted && session.winnerUserId) {
      const correctOption = state.options[state.correctIndex];
      description += `\n\n🏆 **<@${session.winnerUserId}> answered first!** Correct answer: **${labels[state.correctIndex]}. ${correctOption}**`;
      if (awardedBucks && awardedBucks > 0n) {
        description += `\n💰 Reward: **+B$${awardedBucks}**`;
      } else if (dailyCapReached) {
        description += `\nℹ️ Daily solo game cap (**200 B$/day**) reached.`;
      }
    } else {
      description += `\n\nFirst correct click wins **B$${TRIVIA_REWARD_AMOUNT}**! One guess per player.\nExpires <t:${Math.floor(session.expiresAt.getTime() / 1000)}:R>.`;
    }

    const embed = new EmbedBuilder()
      .setTitle('🧠 Rapid Trivia')
      .setColor(isCompleted ? 0x2ecc71 : 0x9b59b6)
      .setDescription(description)
      .setTimestamp();

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      state.options.map((_, idx) =>
        new ButtonBuilder()
          .setCustomId(encodeGameCustomId('trivia', session.id, String(idx)))
          .setLabel(labels[idx]!)
          .setStyle(
            isCompleted && idx === state.correctIndex
              ? ButtonStyle.Success
              : ButtonStyle.Secondary,
          )
          .setDisabled(isCompleted),
      ),
    );

    return { embeds: [embed], components: [row] };
  }

  renderCancelledMessage(session: GameSession, cancelledByUserId: string): RenderedGameMessage {
    const embed = new EmbedBuilder()
      .setTitle('🚫 Game Cancelled')
      .setColor(0x95a5a6)
      .setDescription(
        `The **${session.gameType}** challenge was declined/cancelled by <@${cancelledByUserId}>.`,
      )
      .setTimestamp();

    return { embeds: [embed], components: [] };
  }

  renderExpiredMessage(session: GameSession): RenderedGameMessage {
    let description = `This **${session.gameType}** session expired due to inactivity.`;
    if (session.betAmount > 0n && session.opponentUserId) {
      description += ` Any locked wagers (**B$${session.betAmount}**) have been refunded.`;
    }
    if (session.gameType === 'trivia') {
      const state = session.state as TriviaState;
      const labels = ['A', 'B', 'C', 'D'] as const;
      description = `⏰ **Time's up!** Nobody answered **${state.question}** in time.\nCorrect answer: **${labels[state.correctIndex]}. ${state.options[state.correctIndex]}**`;
    }

    const embed = new EmbedBuilder()
      .setTitle('⏰ Game Expired')
      .setColor(0xe67e22)
      .setDescription(description)
      .setTimestamp();

    return { embeds: [embed], components: [] };
  }

  // ---------------------------------------------------------------------------
  // Background Expiration Sweeper
  // ---------------------------------------------------------------------------

  startExpirationSweeper(client: Client, intervalMs = 30_000): void {
    if (this.sweeperInterval) {
      clearInterval(this.sweeperInterval);
    }

    this.sweeperInterval = setInterval(() => {
      void this.sweepExpiredSessions(client);
    }, intervalMs);

    if (this.sweeperInterval.unref) {
      this.sweeperInterval.unref();
    }

    logger.info('[GAMES] Expiration sweeper started', { intervalMs });
  }

  stopExpirationSweeper(): void {
    if (this.sweeperInterval) {
      clearInterval(this.sweeperInterval);
      this.sweeperInterval = null;
      logger.info('[GAMES] Expiration sweeper stopped');
    }
  }

  async sweepExpiredSessions(client: Client): Promise<number> {
    if (this.isSweeping) {
      return 0;
    }
    this.isSweeping = true;

    try {
      const expiredSessions = await this.repo.expireStaleSessions();
      for (const session of expiredSessions) {
        if (!session.messageId) continue;
        try {
          const channel = await client.channels.fetch(session.channelId);
          if (channel && 'messages' in channel) {
            const textChannel = channel as TextBasedChannel & {
              messages: { fetch: (id: string) => Promise<{ edit: (data: RenderedGameMessage) => Promise<unknown> }> };
            };
            const msg = await textChannel.messages.fetch(session.messageId);
            await msg.edit(this.renderExpiredMessage(session));
          }
        } catch (editErr) {
          logger.debug('[GAMES] Could not update expired game message', {
            sessionId: session.id,
            error: editErr instanceof Error ? editErr.message : String(editErr),
          });
        }
      }
      return expiredSessions.length;
    } catch (err) {
      logger.error('[GAMES] Error sweeping expired game sessions', {
        error: err instanceof Error ? err.message : String(err),
      });
      return 0;
    } finally {
      this.isSweeping = false;
    }
  }
}
