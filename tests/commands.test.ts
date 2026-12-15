import { describe, it, expect, vi } from 'vitest';
import { type ChatInputCommandInteraction, MessageFlags } from 'discord.js';
import { pingDefinition, handlePing } from '../src/commands/ping.js';
import { helpDefinition, handleHelp } from '../src/commands/help.js';
import {
  commandMap,
  commandDefinitions,
  safeSyncApplicationCommandsOnStartup,
  syncApplicationCommands,
} from '../src/commands/index.js';

describe('Slash Commands', () => {
  describe('Command Definitions', () => {
    it('defines /ping with proper name and description', () => {
      const json = pingDefinition.toJSON();
      expect(json.name).toBe('ping');
      expect(json.description).toBeTruthy();
    });

    it('defines /help with proper name and description', () => {
      const json = helpDefinition.toJSON();
      expect(json.name).toBe('help');
      expect(json.description).toBeTruthy();
    });

    it('aggregates all commands in commandMap and commandDefinitions', () => {
      expect(commandMap.has('ping')).toBe(true);
      expect(commandMap.has('help')).toBe(true);
      expect(commandMap.has('subjects')).toBe(true);
      expect(commandMap.has('resources')).toBe(true);
      expect(commandMap.has('search')).toBe(true);
      expect(commandMap.has('resource-add')).toBe(true);
      expect(commandMap.has('resource-remove')).toBe(true);
      expect(commandMap.has('class-add')).toBe(true);
      expect(commandMap.has('test-add')).toBe(true);
      expect(commandMap.has('schedule-remove')).toBe(true);
      expect(commandMap.has('schedule-edit')).toBe(true);
      expect(commandMap.has('schedule-status')).toBe(true);
      expect(commandMap.has('resource-panel-setup')).toBe(true);
      expect(commandMap.has('resource-review')).toBe(true);
      expect(commandMap.has('resource-recover')).toBe(true);
      expect(commandMap.has('classes')).toBe(true);
      expect(commandMap.has('tests')).toBe(true);
      expect(commandMap.has('schedule')).toBe(true);
      expect(commandMap.has('reminders')).toBe(true);
      expect(commandMap.has('announcement-create')).toBe(true);
      expect(commandMap.has('announcement-status')).toBe(true);
      expect(commandMap.has('announcement-retry')).toBe(true);
      expect(commandMap.has('my-dashboard')).toBe(true);
      expect(commandMap.has('calendar-sync')).toBe(true);
      expect(commandMap.has('balance')).toBe(true);
      expect(commandMap.has('daily')).toBe(true);
      expect(commandMap.has('work')).toBe(true);
      expect(commandMap.has('pay')).toBe(true);
      expect(commandMap.has('leaderboard')).toBe(true);
      expect(commandMap.has('shop')).toBe(true);
      expect(commandMap.has('buy')).toBe(true);
      expect(commandMap.has('inventory')).toBe(true);
      expect(commandMap.has('use')).toBe(true);
      expect(commandMap.has('bucks-history')).toBe(true);
      expect(commandMap.has('bucks-admin')).toBe(true);
      expect(commandMap.has('punish')).toBe(true);
      expect(commandMap.has('punish-status')).toBe(true);
      expect(commandMap.has('punish-stop')).toBe(true);
      expect(commandMap.has('punish-resume')).toBe(true);
      expect(commandMap.has('punish-list')).toBe(true);
      expect(commandMap.has('classes-clear')).toBe(true);
      expect(commandMap.has('membership-campaign')).toBe(true);
      expect(commandMap.has('say')).toBe(true);
      expect(commandMap.has('game')).toBe(true);
      expect(commandMap.has('cipher')).toBe(true);
      expect(commandMap.has('mod')).toBe(true);
      expect(commandMap.has('sticky')).toBe(true);
      expect(commandMap.has('reactionrole')).toBe(true);
      expect(commandMap.has('proxy')).toBe(true);
      expect(commandMap.has('learn')).toBe(true);
      expect(commandMap.has('socials')).toBe(true);
      expect(commandMap.has('projects')).toBe(true);
      expect(commandMap.has('rank')).toBe(true);
      expect(commandMap.has('xp')).toBe(true);
      expect(commandMap.has('warn')).toBe(true);
      expect(commandMap.has('nuke')).toBe(true);
      expect(commandMap.has('temprole')).toBe(true);
      expect(commandDefinitions).toHaveLength(80);
      expect(commandDefinitions.map((c) => c.name)).toEqual([
        'ping',
        'help',
        'subjects',
        'resources',
        'search',
        'resource-add',
        'resource-remove',
        'resource-panel-setup',
        'resource-review',
        'resource-recover',
        'class-add',
        'test-add',
        'schedule-remove',
        'schedule-edit',
        'schedule-status',
        'classes',
        'tests',
        'schedule',
        'reminders',
        'announcement-create',
        'announcement-status',
        'announcement-retry',
        'my-dashboard',
        'calendar-sync',
        'balance',
        'daily',
        'work',
        'pay',
        'leaderboard',
        'shop',
        'buy',
        'inventory',
        'use',
        'bucks-history',
        'bucks-admin',
        'punish',
        'punish-status',
        'punish-stop',
        'punish-resume',
        'punish-list',
        'classes-clear',
        'membership-campaign',
        'say',
        'game',
        'cipher',
        'mod',
        'sticky',
        'reactionrole',
        'proxy',
        'learn',
        'socials',
        'projects',
        'rank',
        'xp',
        'warn',
        'warnings',
        'delwarn',
        'clearwarns',
        'timeout',
        'mute',
        'untimeout',
        'unmute',
        'kick',
        'ban',
        'unban',
        'softban',
        'tempban',
        'purge',
        'slowmode',
        'lock',
        'unlock',
        'nuke',
        'case',
        'reason',
        'history',
        'note',
        'notes',
        'vkick',
        'vmove',
        'temprole',
      ]);
    });
  });

  describe('Ping Command Execution', () => {
    it('defers reply promptly, computes latencies, and edits with embed', async () => {
      const deferReplyMock = vi.fn().mockResolvedValue(undefined);
      const editReplyMock = vi.fn().mockResolvedValue(undefined);

      const fakeInteraction = {
        client: {
          ws: {
            ping: 25,
          },
        },
        deferReply: deferReplyMock,
        editReply: editReplyMock,
      } as unknown as ChatInputCommandInteraction;

      await handlePing(fakeInteraction);

      expect(deferReplyMock).toHaveBeenCalledTimes(1);
      expect(editReplyMock).toHaveBeenCalledTimes(1);
      const editCallArg = editReplyMock.mock.calls[0]?.[0];
      expect(editCallArg.embeds).toBeDefined();
      expect(editCallArg.embeds).toHaveLength(1);

      const embedData = editCallArg.embeds[0].data;
      expect(embedData.title).toBe('🏓 Pong!');
      expect(embedData.fields).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Gateway Latency', value: '25ms' }),
          expect.objectContaining({
            name: 'REST Roundtrip',
            value: expect.stringMatching(/^\d+ms$/),
          }),
          expect.objectContaining({ name: 'Status', value: '🟢 Operational' }),
        ]),
      );
    });

    it('reports Gateway Latency as Calculating... when ws.ping is negative', async () => {
      const deferReplyMock = vi.fn().mockResolvedValue(undefined);
      const editReplyMock = vi.fn().mockResolvedValue(undefined);

      const fakeInteraction = {
        client: {
          ws: {
            ping: -1,
          },
        },
        deferReply: deferReplyMock,
        editReply: editReplyMock,
      } as unknown as ChatInputCommandInteraction;

      await handlePing(fakeInteraction);

      expect(deferReplyMock).toHaveBeenCalledTimes(1);
      expect(editReplyMock).toHaveBeenCalledTimes(1);
      const editCallArg = editReplyMock.mock.calls[0]?.[0];
      const embedData = editCallArg.embeds[0].data;
      expect(embedData.fields).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'Gateway Latency', value: 'Calculating...' }),
        ]),
      );
    });
  });

  describe('Help Command Execution', () => {
    it('replies ephemerally with an embed detailing current phase commands', async () => {
      const replyMock = vi.fn().mockResolvedValue(undefined);

      const fakeInteraction = {
        reply: replyMock,
      } as unknown as ChatInputCommandInteraction;

      await handleHelp(fakeInteraction);

      expect(replyMock).toHaveBeenCalledTimes(1);
      const replyCallArg = replyMock.mock.calls[0]?.[0];
      expect(replyCallArg.flags === MessageFlags.Ephemeral || replyCallArg.ephemeral === true).toBe(
        true,
      );
      expect(replyCallArg.embeds).toBeDefined();

      const embedData = replyCallArg.embeds[0].data;
      expect(embedData.title).toContain('BS IITJ Unofficial Bot');
      expect(embedData.fields).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: '🤖 Core Commands' }),
          expect.objectContaining({ name: '📚 Academic Resource Hub' }),
          expect.objectContaining({ name: '🛡️ Staff Commands' }),
        ]),
      );
      // Ensure it does not advertise unreleased future features
      const allText = JSON.stringify(embedData);
      expect(allText).not.toContain('Supabase');
      expect(allText).not.toContain('announcements');
      expect(allText).not.toContain('AI');
    });
  });

  describe('Slash Command Auto-Sync', () => {
    it('syncApplicationCommands registers all commands including /reactionrole and /proxy', async () => {
      const putMock = vi.fn().mockImplementation(async (_route: string, opts: { body: unknown[] }) => {
        return opts.body;
      });

      const res = await syncApplicationCommands({
        applicationId: '1558854087108464670',
        botToken: 'test-token',
        guildId: '1538571109430075432',
        config: {} as never,
        restClient: { put: putMock },
      });

      expect(putMock).toHaveBeenCalledTimes(1);
      expect(res.scope).toBe('guild');
      expect(res.guildId).toBe('1538571109430075432');
      expect(res.syncedCount).toBe(commandDefinitions.length);
      expect(res.commandNames).toContain('reactionrole');
      expect(res.commandNames).toContain('proxy');
    });

    it('syncApplicationCommands targets global route when guildId is omitted', async () => {
      const putMock = vi.fn().mockResolvedValue([{ name: 'ping' }]);
      const res = await syncApplicationCommands({
        applicationId: '1558854087108464670',
        botToken: 'test-token',
        guildId: '',
        config: {} as never,
        restClient: { put: putMock },
      });

      expect(putMock).toHaveBeenCalledWith(
        expect.stringContaining('/applications/1558854087108464670/commands'),
        expect.objectContaining({ body: expect.any(Array) }),
      );
      expect(res.scope).toBe('global');
    });

    it('safeSyncApplicationCommandsOnStartup catches REST errors without crashing startup', async () => {
      const putMock = vi.fn().mockRejectedValue(new Error('429 Too Many Requests'));
      const result = await safeSyncApplicationCommandsOnStartup({
        applicationId: '1558854087108464670',
        botToken: 'test-token',
        guildId: '1538571109430075432',
        config: {} as never,
        restClient: { put: putMock },
      });

      expect(result).toBeNull();
    });
  });
});
