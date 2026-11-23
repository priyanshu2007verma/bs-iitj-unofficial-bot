import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import {
  ChatInputCommandInteraction,
  ButtonInteraction,
  Guild,
  GuildMember,
  PermissionFlagsBits,
  User,
  Client,
} from 'discord.js';
import {
  parseMembershipVerificationCustomId,
  buildMembershipVerificationCustomId,
  parseCampaignLaunchCustomId,
  buildCampaignLaunchCustomId,
  CAMPAIGN_LAUNCH_EXPIRY_MS,
  clearActiveGuildLaunchesForTest,
  MembershipCampaignRepository,
  MembershipCampaignService,
  CAMPAIGN_ANNOUNCEMENT_CHANNEL_NAME,
  MembershipCampaign,
  MembershipCampaignMember,
} from '../src/membership-campaign/index.js';
import {
  membershipCampaignDefinition,
  handleMembershipCampaign,
} from '../src/commands/membership-campaign.js';
import * as poolModule from '../src/database/pool.js';
import * as permissionsModule from '../src/shared/permissions.js';
import type { Config } from '../src/config/index.js';

describe('7-Day Membership Verification Campaign Test Suite', () => {
  const sampleGuildId = '1538571109430075432';
  const sampleOwnerId = '111111111111111111';
  const sampleBotOwnerId = '222222222222222222';
  const sampleMemberId = '333333333333333333';
  const sampleCampaignId = '77777777-7777-7777-7777-777777777777';

  let mockPool: { query: ReturnType<typeof vi.fn>; connect: ReturnType<typeof vi.fn> };
  let repo: MembershipCampaignRepository;
  let service: MembershipCampaignService;

  beforeEach(() => {
    vi.restoreAllMocks();

    mockPool = {
      query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
      connect: vi.fn(),
    };
    vi.spyOn(poolModule, 'getPool').mockReturnValue(mockPool as unknown as Pool);

    repo = new MembershipCampaignRepository(mockPool as unknown as Pool);
    service = new MembershipCampaignService(mockPool as unknown as Pool, repo, {
      BOT_OWNER_ID: sampleBotOwnerId,
    } as unknown as Config);
  });

  describe('1. Custom ID Parsing and Building', () => {
    it('builds and parses membership verification custom IDs correctly', () => {
      const stayId = buildMembershipVerificationCustomId('stay', sampleCampaignId, sampleMemberId);
      expect(stayId).toBe(`mv:stay:${sampleCampaignId}:${sampleMemberId}`);

      const parsedStay = parseMembershipVerificationCustomId(stayId);
      expect(parsedStay).toEqual({
        action: 'stay',
        campaignId: sampleCampaignId,
        targetUserId: sampleMemberId,
      });

      const leaveConfirmId = buildMembershipVerificationCustomId(
        'leave_confirm',
        sampleCampaignId,
        sampleMemberId,
      );
      const parsedLeaveConfirm = parseMembershipVerificationCustomId(leaveConfirmId);
      expect(parsedLeaveConfirm).toEqual({
        action: 'leave_confirm',
        campaignId: sampleCampaignId,
        targetUserId: sampleMemberId,
      });

      expect(parseMembershipVerificationCustomId('invalid_id')).toBeNull();
      expect(parseMembershipVerificationCustomId('mv:unknown:c1:u1')).toBeNull();
    });

    it('builds and parses campaign launch confirmation custom IDs correctly', () => {
      const now = 1732350000000;
      const confirmId = buildCampaignLaunchCustomId('confirm', sampleOwnerId, now);
      expect(confirmId).toBe(`mc:launch:confirm:${sampleOwnerId}:${now}`);

      const parsedConfirm = parseCampaignLaunchCustomId(confirmId);
      expect(parsedConfirm).toEqual({
        action: 'confirm',
        actorId: sampleOwnerId,
        timestamp: now,
      });

      const cancelId = buildCampaignLaunchCustomId('cancel', sampleOwnerId, now);
      expect(cancelId).toBe(`mc:launch:cancel:${sampleOwnerId}:${now}`);

      const parsedCancel = parseCampaignLaunchCustomId(cancelId);
      expect(parsedCancel).toEqual({
        action: 'cancel',
        actorId: sampleOwnerId,
        timestamp: now,
      });

      expect(parseCampaignLaunchCustomId('invalid')).toBeNull();
      expect(parseCampaignLaunchCustomId('mc:launch:unknown:user:123')).toBeNull();
      expect(parseCampaignLaunchCustomId('mc:launch:confirm:user:not-a-number')).toBeNull();
    });
  });

  describe('2. Member Exemption Rules', () => {
    const mockGuild = {
      id: sampleGuildId,
      ownerId: sampleOwnerId,
    } as Guild;

    it('exempts bot accounts', () => {
      const botMember = {
        id: '999999999999999999',
        user: { bot: true },
        permissions: { has: vi.fn().mockReturnValue(false) },
        roles: { cache: new Map() },
      } as unknown as GuildMember;

      const result = service.isMemberExempt(botMember, mockGuild);
      expect(result.isExempt).toBe(true);
      expect(result.reason).toBe('bot_account');
    });

    it('exempts the guild owner', () => {
      const ownerMember = {
        id: sampleOwnerId,
        user: { bot: false },
        permissions: { has: vi.fn().mockReturnValue(true) },
        roles: { cache: new Map() },
      } as unknown as GuildMember;

      const result = service.isMemberExempt(ownerMember, mockGuild);
      expect(result.isExempt).toBe(true);
      expect(result.reason).toBe('server_owner');
    });

    it('exempts the bot owner', () => {
      const botOwnerMember = {
        id: sampleBotOwnerId,
        user: { bot: false },
        permissions: { has: vi.fn().mockReturnValue(false) },
        roles: { cache: new Map() },
      } as unknown as GuildMember;

      const result = service.isMemberExempt(botOwnerMember, mockGuild);
      expect(result.isExempt).toBe(true);
      expect(result.reason).toBe('bot_owner');
    });

    it('exempts administrators and server managers', () => {
      const adminMember = {
        id: '444444444444444444',
        user: { bot: false },
        permissions: {
          has: vi.fn((perm) => perm === PermissionFlagsBits.Administrator),
        },
        roles: { cache: new Map() },
      } as unknown as GuildMember;

      const result = service.isMemberExempt(adminMember, mockGuild);
      expect(result.isExempt).toBe(true);
      expect(result.reason).toBe('administrator');
    });

    it('does not exempt regular members', () => {
      const regularMember = {
        id: sampleMemberId,
        user: { bot: false },
        permissions: { has: vi.fn().mockReturnValue(false) },
        roles: { cache: new Map() },
      } as unknown as GuildMember;

      const result = service.isMemberExempt(regularMember, mockGuild);
      expect(result.isExempt).toBe(false);
      expect(result.reason).toBeNull();
    });
  });

  describe('3. Public Channel Setup & Safety', () => {
    it('creates #membership-update with read-only permissions for @everyone', async () => {
      const mockChannel = {
        name: CAMPAIGN_ANNOUNCEMENT_CHANNEL_NAME,
        type: 0,
      };

      const createChannelMock = vi.fn().mockResolvedValue(mockChannel);
      const mockGuild = {
        id: sampleGuildId,
        name: 'Test Guild',
        channels: {
          cache: {
            find: vi.fn().mockReturnValue(undefined),
          },
          create: createChannelMock,
        },
        roles: {
          everyone: { id: 'everyone-role-id' },
          cache: new Map(),
        },
      } as unknown as Guild;

      const mockClientUser = { id: 'bot-client-id' } as User;

      const result = await service.ensureAnnouncementChannel(mockGuild, mockClientUser);
      expect(result.channel).toBe(mockChannel);
      expect(result.created).toBe(true);
      expect(createChannelMock).toHaveBeenCalledWith(
        expect.objectContaining({
          name: CAMPAIGN_ANNOUNCEMENT_CHANNEL_NAME,
          permissionOverwrites: expect.arrayContaining([
            expect.objectContaining({
              id: 'everyone-role-id',
              deny: expect.arrayContaining([
                PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.AddReactions,
              ]),
            }),
          ]),
        }),
      );
    });

    it('reuses existing #membership-update channel without creating duplicates', async () => {
      const existingChannel = {
        id: 'existing-chan-id',
        name: CAMPAIGN_ANNOUNCEMENT_CHANNEL_NAME,
        type: 0,
        permissionOverwrites: {
          edit: vi.fn().mockResolvedValue(undefined),
        },
      };

      const createChannelMock = vi.fn();
      const mockGuild = {
        id: sampleGuildId,
        name: 'Test Guild',
        channels: {
          cache: {
            find: vi.fn().mockReturnValue(existingChannel),
          },
          create: createChannelMock,
        },
        roles: {
          everyone: { id: 'everyone-role-id' },
          cache: new Map(),
        },
      } as unknown as Guild;

      const mockClientUser = { id: 'bot-client-id' } as User;

      const result = await service.ensureAnnouncementChannel(mockGuild, mockClientUser);
      expect(result.channel).toBe(existingChannel);
      expect(result.created).toBe(false);
      expect(createChannelMock).not.toHaveBeenCalled();
      expect(existingChannel.permissionOverwrites.edit).toHaveBeenCalled();
    });
  });

  describe('4. Button Interaction Handling (Private DMs)', () => {
    it('rejects button interactions intended for a different user', async () => {
      const replyMock = vi.fn().mockResolvedValue(undefined);
      const interaction = {
        user: { id: 'intruder-id' },
        reply: replyMock,
      } as unknown as ButtonInteraction;

      await service.handleButtonInteraction(
        interaction,
        {
          action: 'stay',
          campaignId: sampleCampaignId,
          targetUserId: sampleMemberId,
        },
        {} as unknown as Client,
      );

      expect(replyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('issued for another member'),
          ephemeral: true,
        }),
      );
    });

    it('confirms membership when member clicks Stay, updates DM and announces in BOTH #general and #membership-update', async () => {
      vi.spyOn(repo, 'getCampaignById').mockResolvedValue({
        id: sampleCampaignId,
        guildId: sampleGuildId,
        status: 'active',
        generalChannelId: 'general-channel-id',
        announcementChannelId: 'ann-chan-id',
      } as unknown as MembershipCampaign);

      vi.spyOn(repo, 'getMember').mockResolvedValue({
        id: 'member-row-1',
        campaignId: sampleCampaignId,
        userId: sampleMemberId,
        status: 'pending',
      } as unknown as MembershipCampaignMember);

      const confirmMemberSpy = vi
        .spyOn(repo, 'confirmMember')
        .mockResolvedValue({} as unknown as MembershipCampaignMember);
      const tryLockSpy = vi.spyOn(repo, 'tryLockMemberGeneralAnnouncement').mockResolvedValue(true);

      const updateMock = vi.fn().mockResolvedValue(undefined);
      const interaction = {
        user: { id: sampleMemberId },
        update: updateMock,
      } as unknown as ButtonInteraction;

      const generalSendMock = vi.fn().mockResolvedValue({ id: 'gen-msg-1' });
      const updateChanSendMock = vi.fn().mockResolvedValue({ id: 'update-msg-1' });

      const mockGeneralChannel = {
        id: 'general-channel-id',
        send: generalSendMock,
      };
      const mockUpdateChannel = {
        id: 'ann-chan-id',
        send: updateChanSendMock,
        messages: {
          fetch: vi.fn().mockResolvedValue([]),
        },
      };

      const mockClient = {
        guilds: {
          fetch: vi.fn().mockResolvedValue({
            channels: {
              fetch: vi.fn((id) => {
                if (id === 'general-channel-id') return Promise.resolve(mockGeneralChannel);
                if (id === 'ann-chan-id') return Promise.resolve(mockUpdateChannel);
                return Promise.resolve(null);
              }),
            },
          }),
        },
      } as unknown as Client;

      await service.handleButtonInteraction(
        interaction,
        {
          action: 'stay',
          campaignId: sampleCampaignId,
          targetUserId: sampleMemberId,
        },
        mockClient,
      );

      expect(confirmMemberSpy).toHaveBeenCalledWith(sampleCampaignId, sampleMemberId);
      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          components: [], // All buttons removed
        }),
      );
      expect(tryLockSpy).toHaveBeenCalledWith(sampleCampaignId, sampleMemberId);
      expect(generalSendMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining(`Welcome, <@${sampleMemberId}>! You've secured your place in our private community. 👑`),
        }),
      );
      expect(updateChanSendMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining(`Welcome, <@${sampleMemberId}>! You've secured your place in our private community. 👑`),
        }),
      );
    });

    it('prevents duplicate announcements in both channels upon repeated confirmation clicks', async () => {
      vi.spyOn(repo, 'getCampaignById').mockResolvedValue({
        id: sampleCampaignId,
        guildId: sampleGuildId,
        status: 'active',
        generalChannelId: 'general-channel-id',
        announcementChannelId: 'ann-chan-id',
      } as unknown as MembershipCampaign);

      vi.spyOn(repo, 'getMember').mockResolvedValue({
        id: 'member-row-1',
        campaignId: sampleCampaignId,
        userId: sampleMemberId,
        status: 'confirmed',
      } as unknown as MembershipCampaignMember);

      // tryLock returns false because it was already locked/announced
      vi.spyOn(repo, 'tryLockMemberGeneralAnnouncement').mockResolvedValue(false);
      service.announcedInUpdateCache.add(`${sampleCampaignId}:${sampleMemberId}`);

      const generalSendMock = vi.fn();
      const updateChanSendMock = vi.fn();

      const mockGeneralChannel = {
        id: 'general-channel-id',
        send: generalSendMock,
      };
      const mockUpdateChannel = {
        id: 'ann-chan-id',
        send: updateChanSendMock,
        messages: {
          fetch: vi.fn().mockResolvedValue([]),
        },
      };

      const mockClient = {
        guilds: {
          fetch: vi.fn().mockResolvedValue({
            channels: {
              fetch: vi.fn((id) => {
                if (id === 'general-channel-id') return Promise.resolve(mockGeneralChannel);
                if (id === 'ann-chan-id') return Promise.resolve(mockUpdateChannel);
                return Promise.resolve(null);
              }),
            },
          }),
        },
      } as unknown as Client;

      const replyMock = vi.fn().mockResolvedValue(undefined);
      const interaction = {
        user: { id: sampleMemberId },
        reply: replyMock,
      } as unknown as ButtonInteraction;

      await service.handleButtonInteraction(
        interaction,
        {
          action: 'stay',
          campaignId: sampleCampaignId,
          targetUserId: sampleMemberId,
        },
        mockClient,
      );

      expect(generalSendMock).not.toHaveBeenCalled();
      expect(updateChanSendMock).not.toHaveBeenCalled();
      expect(replyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('already confirmed'),
          ephemeral: true,
        }),
      );
    });

    it('allows safe retry when posting in #general fails without duplicating in #membership-update', async () => {
      const unlockSpy = vi.spyOn(repo, 'unlockMemberGeneralAnnouncement').mockResolvedValue(undefined);
      const campaign = {
        id: sampleCampaignId,
        guildId: sampleGuildId,
        status: 'active',
        generalChannelId: 'general-channel-id',
        announcementChannelId: 'ann-chan-id',
      } as unknown as MembershipCampaign;

      // First run: general fails, update succeeds
      vi.spyOn(repo, 'tryLockMemberGeneralAnnouncement').mockResolvedValueOnce(true);

      const generalSendMock = vi.fn().mockRejectedValueOnce(new Error('Discord 50035 error'));
      const updateChanSendMock = vi.fn().mockResolvedValue({ id: 'update-msg-1' });

      const mockGeneralChannel = { id: 'general-channel-id', send: generalSendMock };
      const mockUpdateChannel = {
        id: 'ann-chan-id',
        send: updateChanSendMock,
        messages: { fetch: vi.fn().mockResolvedValue([]) },
      };

      const mockClient = {
        guilds: {
          fetch: vi.fn().mockResolvedValue({
            channels: {
              fetch: vi.fn((id) => {
                if (id === 'general-channel-id') return Promise.resolve(mockGeneralChannel);
                if (id === 'ann-chan-id') return Promise.resolve(mockUpdateChannel);
                return Promise.resolve(null);
              }),
            },
          }),
        },
      } as unknown as Client;

      const result1 = await service.publishMemberConfirmationToChannels(
        campaign,
        sampleMemberId,
        mockClient,
      );

      expect(result1.generalSuccess).toBe(false);
      expect(result1.updateSuccess).toBe(true);
      expect(unlockSpy).toHaveBeenCalledWith(sampleCampaignId, sampleMemberId);
      expect(service.announcedInUpdateCache.has(`${sampleCampaignId}:${sampleMemberId}`)).toBe(true);

      // Retry: general succeeds, update is skipped (already sent)
      vi.spyOn(repo, 'tryLockMemberGeneralAnnouncement').mockResolvedValueOnce(true);
      generalSendMock.mockResolvedValueOnce({ id: 'gen-msg-retry' });

      const result2 = await service.publishMemberConfirmationToChannels(
        campaign,
        sampleMemberId,
        mockClient,
      );

      expect(result2.generalSuccess).toBe(true);
      expect(result2.updateSuccess).toBe(true);
      expect(generalSendMock).toHaveBeenCalledTimes(2);
      expect(updateChanSendMock).toHaveBeenCalledTimes(1); // update channel was NOT duplicated!
    });

    it('shows confirmation step when member clicks Leave, and kicks only after leave_confirm', async () => {
      vi.spyOn(repo, 'getCampaignById').mockResolvedValue({
        id: sampleCampaignId,
        guildId: sampleGuildId,
        status: 'active',
      } as unknown as MembershipCampaign);

      vi.spyOn(repo, 'getMember').mockResolvedValue({
        id: 'member-row-1',
        campaignId: sampleCampaignId,
        userId: sampleMemberId,
        status: 'pending',
      } as unknown as MembershipCampaignMember);

      const updateMock = vi.fn().mockResolvedValue(undefined);
      const interaction = {
        user: { id: sampleMemberId },
        update: updateMock,
      } as unknown as ButtonInteraction;

      // 1. Initial Leave click -> shows confirmation prompt
      await service.handleButtonInteraction(
        interaction,
        {
          action: 'leave',
          campaignId: sampleCampaignId,
          targetUserId: sampleMemberId,
        },
        {} as unknown as Client,
      );

      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          components: expect.arrayContaining([expect.anything()]),
        }),
      );

      // 2. Click Confirm Leave -> kicks member and updates status
      const declineMemberSpy = vi
        .spyOn(repo, 'declineMember')
        .mockResolvedValue({} as unknown as MembershipCampaignMember);
      const recordRemovalSpy = vi.spyOn(repo, 'recordRemovalResult').mockResolvedValue(undefined);

      const kickMock = vi.fn().mockResolvedValue(undefined);
      const mockGuildMember = { kick: kickMock };
      const mockClient = {
        guilds: {
          fetch: vi.fn().mockResolvedValue({
            members: {
              fetch: vi.fn().mockResolvedValue(mockGuildMember),
            },
          }),
        },
      } as unknown as Client;

      await service.handleButtonInteraction(
        interaction,
        {
          action: 'leave_confirm',
          campaignId: sampleCampaignId,
          targetUserId: sampleMemberId,
        },
        mockClient,
      );

      expect(declineMemberSpy).toHaveBeenCalledWith(sampleCampaignId, sampleMemberId);
      expect(kickMock).toHaveBeenCalledWith(expect.stringContaining('user opted out'));
      expect(recordRemovalSpy).toHaveBeenCalledWith(
        sampleCampaignId,
        sampleMemberId,
        'success',
        undefined,
        'declined',
      );
    });
  });

  describe('5. Daily Reminders & Idempotency', () => {
    it('publishes due reminders only to the public announcement channel and marks them published', async () => {
      vi.spyOn(repo, 'getDuePendingReminders').mockResolvedValue([
        {
          id: 'rem-1',
          campaignId: sampleCampaignId,
          guildId: sampleGuildId,
          dayIndex: 1,
          scheduledAt: new Date(),
          publishedAt: null,
          messageId: null,
          status: 'pending',
          errorMessage: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);

      vi.spyOn(repo, 'getCampaignById').mockResolvedValue({
        id: sampleCampaignId,
        guildId: sampleGuildId,
        status: 'active',
        announcementChannelId: 'ann-chan-id',
      } as unknown as MembershipCampaign);

      const markPublishedSpy = vi.spyOn(repo, 'markReminderPublished').mockResolvedValue(undefined);

      const sendMock = vi.fn().mockResolvedValue({ id: 'msg-rem-1' });
      const mockChannel = {
        id: 'ann-chan-id',
        send: sendMock,
      };

      const mockClient = {
        guilds: {
          fetch: vi.fn().mockResolvedValue({
            channels: {
              fetch: vi.fn().mockResolvedValue(mockChannel),
            },
          }),
        },
        user: { id: 'bot-id' },
      } as unknown as Client;

      const publishedCount = await service.processScheduledReminders(mockClient);
      expect(publishedCount).toBe(1);
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.arrayContaining([
            expect.objectContaining({
              data: expect.objectContaining({
                title: expect.stringContaining('6 DAYS REMAINING'),
              }),
            }),
          ]),
        }),
      );
      expect(markPublishedSpy).toHaveBeenCalledWith('rem-1', 'msg-rem-1');
    });
  });

  describe('6. Deadline Processing & Non-Response Kicks', () => {
    it('kicks unconfirmed members whose DMs were delivered, but NEVER kicks members with failed DMs', async () => {
      vi.spyOn(repo, 'getCampaignById').mockResolvedValue({
        id: sampleCampaignId,
        guildId: sampleGuildId,
        status: 'active',
      } as unknown as MembershipCampaign);

      vi.spyOn(repo, 'updateCampaign').mockResolvedValue({} as unknown as MembershipCampaign);

      // Members with delivered DMs -> to be kicked
      vi.spyOn(repo, 'getMembersForDeadlineRemoval').mockResolvedValue([
        {
          id: 'm1',
          campaignId: sampleCampaignId,
          guildId: sampleGuildId,
          userId: 'deliv-user-1',
          userTag: 'DeliveredUser#0001',
          isExempt: false,
          dmDeliveryStatus: 'delivered',
          status: 'pending',
        } as unknown as MembershipCampaignMember,
      ]);

      // Members with failed DMs -> Admin Review list (NEVER kicked)
      vi.spyOn(repo, 'getMembersWithFailedDms').mockResolvedValue([
        {
          id: 'm2',
          campaignId: sampleCampaignId,
          guildId: sampleGuildId,
          userId: 'failed-dm-user-1',
          userTag: 'ClosedDmUser#0002',
          isExempt: false,
          dmDeliveryStatus: 'failed',
          status: 'pending',
        } as unknown as MembershipCampaignMember,
      ]);

      vi.spyOn(repo, 'getCampaignStats').mockResolvedValue({
        totalEligible: 2,
        totalExempt: 1,
        totalConfirmed: 0,
        totalDeclined: 0,
        totalRemovedNonResponse: 1,
        totalFailedDms: 1,
        totalFailedRemovals: 0,
      });

      const kickDeliveredMock = vi.fn().mockResolvedValue(undefined);
      const mockDeliveredMember = {
        id: 'deliv-user-1',
        user: { bot: false },
        permissions: { has: vi.fn().mockReturnValue(false) },
        roles: { cache: new Map() },
        kick: kickDeliveredMock,
      };

      const recordRemovalSpy = vi.spyOn(repo, 'recordRemovalResult').mockResolvedValue(undefined);

      const mockClient = {
        guilds: {
          fetch: vi.fn().mockResolvedValue({
            id: sampleGuildId,
            members: {
              fetch: vi.fn((uid) => {
                if (uid === 'deliv-user-1') return Promise.resolve(mockDeliveredMember);
                return Promise.reject(new Error('User not found'));
              }),
            },
            channels: {
              fetch: vi.fn().mockResolvedValue(null),
            },
          }),
        },
      } as unknown as Client;

      const result = await service.processDeadlineRemovals(mockClient, sampleCampaignId);
      expect(result.removedCount).toBe(1);
      expect(result.reviewCount).toBe(1); // 1 in review list
      expect(kickDeliveredMock).toHaveBeenCalledWith(
        expect.stringContaining('non-response by deadline'),
      );
      expect(recordRemovalSpy).toHaveBeenCalledWith(
        sampleCampaignId,
        'deliv-user-1',
        'success',
        undefined,
        'removed_non_response',
      );
    });
  });

  describe('7. Slash Command (/membership-campaign)', () => {
    it('validates slash command definition has ManageGuild permission and 6 subcommands', () => {
      const json = membershipCampaignDefinition.toJSON();
      expect(json.name).toBe('membership-campaign');
      expect(json.default_member_permissions).toBe(String(PermissionFlagsBits.ManageGuild));
      const subcommands = json.options?.map((o) => o.name);
      expect(subcommands).toContain('setup');
      expect(subcommands).toContain('preview');
      expect(subcommands).toContain('launch');
      expect(subcommands).toContain('status');
      expect(subcommands).toContain('review');
      expect(subcommands).toContain('archive');
    });

    it('executes setup subcommand: creates channel without launching campaign', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);

      const deferReplyMock = vi.fn().mockResolvedValue(undefined);
      const editReplyMock = vi.fn().mockResolvedValue(undefined);

      const mockChannel = {
        id: 'new-setup-chan-id',
        name: CAMPAIGN_ANNOUNCEMENT_CHANNEL_NAME,
      };

      vi.spyOn(MembershipCampaignService.prototype, 'ensureAnnouncementChannel').mockResolvedValue({
        channel: mockChannel as unknown as TextChannel,
        created: true,
      });

      const interaction = {
        guildId: sampleGuildId,
        guild: {} as Guild,
        options: {
          getSubcommand: vi.fn().mockReturnValue('setup'),
        },
        client: {
          user: { id: 'bot-id' },
        },
        deferReply: deferReplyMock,
        editReply: editReplyMock,
      } as unknown as ChatInputCommandInteraction;

      await handleMembershipCampaign(interaction);

      expect(deferReplyMock).toHaveBeenCalledWith({ flags: expect.anything() });
      expect(editReplyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('Successfully created temporary announcement channel'),
        }),
      );
    });

    it('executes setup subcommand: reuses existing channel and confirms', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);

      const deferReplyMock = vi.fn().mockResolvedValue(undefined);
      const editReplyMock = vi.fn().mockResolvedValue(undefined);

      const mockChannel = {
        id: 'existing-setup-chan-id',
        name: CAMPAIGN_ANNOUNCEMENT_CHANNEL_NAME,
      };

      vi.spyOn(MembershipCampaignService.prototype, 'ensureAnnouncementChannel').mockResolvedValue({
        channel: mockChannel as unknown as TextChannel,
        created: false,
      });

      const interaction = {
        guildId: sampleGuildId,
        guild: {} as Guild,
        options: {
          getSubcommand: vi.fn().mockReturnValue('setup'),
        },
        client: {
          user: { id: 'bot-id' },
        },
        deferReply: deferReplyMock,
        editReply: editReplyMock,
      } as unknown as ChatInputCommandInteraction;

      await handleMembershipCampaign(interaction);

      expect(editReplyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('Reused existing channel'),
        }),
      );
    });

    it('rejects unauthorized users who lack staff permissions', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockImplementation(() => {
        throw new Error('Unauthorized');
      });

      const interaction = {
        guildId: sampleGuildId,
        guild: {} as Guild,
      } as unknown as ChatInputCommandInteraction;

      await expect(handleMembershipCampaign(interaction)).rejects.toThrow('Unauthorized');
    });

    it('executes launch subcommand: blocks launch if active campaign already exists', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);
      vi.spyOn(MembershipCampaignRepository.prototype, 'getActiveCampaign').mockResolvedValue({
        id: sampleCampaignId,
        status: 'active',
      } as MembershipCampaign);

      const deferReplyMock = vi.fn().mockResolvedValue(undefined);
      const editReplyMock = vi.fn().mockResolvedValue(undefined);

      const interaction = {
        guildId: sampleGuildId,
        guild: {} as Guild,
        user: { id: sampleOwnerId },
        options: {
          getSubcommand: vi.fn().mockReturnValue('launch'),
        },
        deferReply: deferReplyMock,
        editReply: editReplyMock,
      } as unknown as ChatInputCommandInteraction;

      await handleMembershipCampaign(interaction);

      expect(editReplyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('already running in this server'),
        }),
      );
    });

    it('executes launch subcommand: displays confirmation embed with persistent buttons and 15-minute expiration without waiting on a collector', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);
      vi.spyOn(MembershipCampaignRepository.prototype, 'getActiveCampaign').mockResolvedValue(null);
      vi.spyOn(MembershipCampaignService.prototype, 'previewCampaign').mockResolvedValue({
        guildId: sampleGuildId,
        totalMembers: 10,
        exemptCount: 2,
        eligibleCount: 8,
        exemptBreakdown: {
          serverOwner: 1,
          botOwner: 0,
          bots: 1,
          staffRoles: 0,
          administrators: 0,
        },
        eligibleUserIds: ['u1', 'u2'],
      });

      const deferReplyMock = vi.fn().mockResolvedValue(undefined);
      const editReplyMock = vi.fn().mockResolvedValue(undefined);

      const interaction = {
        guildId: sampleGuildId,
        guild: {} as Guild,
        user: { id: sampleOwnerId },
        options: {
          getSubcommand: vi.fn().mockReturnValue('launch'),
        },
        deferReply: deferReplyMock,
        editReply: editReplyMock,
      } as unknown as ChatInputCommandInteraction;

      await handleMembershipCampaign(interaction);

      expect(deferReplyMock).toHaveBeenCalledWith({ flags: expect.anything() });
      expect(editReplyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.arrayContaining([
            expect.objectContaining({
              data: expect.objectContaining({
                title: expect.stringContaining('CONFIRM CAMPAIGN LAUNCH'),
                description: expect.stringContaining('This confirmation prompt is valid until'),
              }),
            }),
          ]),
          components: expect.arrayContaining([
            expect.objectContaining({
              components: expect.arrayContaining([
                expect.objectContaining({
                  data: expect.objectContaining({
                    custom_id: expect.stringMatching(new RegExp(`^mc:launch:confirm:${sampleOwnerId}:\\d+$`)),
                  }),
                }),
                expect.objectContaining({
                  data: expect.objectContaining({
                    custom_id: expect.stringMatching(new RegExp(`^mc:launch:cancel:${sampleOwnerId}:\\d+$`)),
                  }),
                }),
              ]),
            }),
          ]),
        }),
      );
    });
  });

  describe('8. Persistent Launch Button Handling (handleLaunchConfirmationInteraction)', () => {
    let mockClient: Client;
    let mockGuild: Guild;

    beforeEach(() => {
      clearActiveGuildLaunchesForTest();
      mockGuild = {
        id: sampleGuildId,
        name: 'Test University Server',
      } as unknown as Guild;

      mockClient = {
        guilds: {
          fetch: vi.fn().mockResolvedValue(mockGuild),
        },
        user: { id: 'bot-id' },
      } as unknown as Client;
    });

    it('successfully confirms and launches campaign when authorized actor confirms within 15 minutes', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);
      vi.spyOn(MembershipCampaignRepository.prototype, 'getActiveCampaign').mockResolvedValue(null);

      const launchedCampaign: MembershipCampaign = {
        id: sampleCampaignId,
        guildId: sampleGuildId,
        status: 'active',
        announcementChannelId: 'ann-chan-1',
        announcementMessageId: 'ann-msg-1',
        generalChannelId: 'gen-chan-1',
        startedAt: new Date(),
        deadlineAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
        completedAt: null,
        createdBy: sampleOwnerId,
        totalEligible: 5,
        totalExempt: 2,
        totalConfirmed: 0,
        totalDeclined: 0,
        totalRemovedNonResponse: 0,
        totalFailedDms: 0,
        totalFailedRemovals: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.spyOn(service, 'launchCampaign').mockResolvedValue(launchedCampaign);

      const updateMock = vi.fn().mockResolvedValue(undefined);
      const editReplyMock = vi.fn().mockResolvedValue(undefined);

      const interaction = {
        guildId: sampleGuildId,
        guild: mockGuild,
        user: { id: sampleOwnerId },
        update: updateMock,
        editReply: editReplyMock,
      } as unknown as ButtonInteraction;

      const parsed = {
        action: 'confirm' as const,
        actorId: sampleOwnerId,
        timestamp: Date.now() - 30000, // 30 seconds ago
      };

      await service.handleLaunchConfirmationInteraction(interaction, parsed, mockClient);

      // Promptly acknowledges interaction
      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('Initializing campaign'),
          components: [],
        }),
      );

      // Verifies launchCampaign was called
      expect(service.launchCampaign).toHaveBeenCalledWith(mockGuild, sampleOwnerId, mockClient);

      // Edits reply with success embed
      expect(editReplyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: null,
          embeds: expect.arrayContaining([
            expect.objectContaining({
              data: expect.objectContaining({
                title: expect.stringContaining('7-DAY MEMBERSHIP CAMPAIGN LAUNCHED'),
              }),
            }),
          ]),
        }),
      );
    });

    it('cancels campaign launch cleanly when administrator clicks cancel', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);

      const updateMock = vi.fn().mockResolvedValue(undefined);
      const launchSpy = vi.spyOn(service, 'launchCampaign');

      const interaction = {
        guildId: sampleGuildId,
        guild: mockGuild,
        user: { id: sampleOwnerId },
        update: updateMock,
      } as unknown as ButtonInteraction;

      const parsed = {
        action: 'cancel' as const,
        actorId: sampleOwnerId,
        timestamp: Date.now() - 10000,
      };

      await service.handleLaunchConfirmationInteraction(interaction, parsed, mockClient);

      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('Campaign launch has been cancelled. No changes were made.'),
          components: [],
        }),
      );
      expect(launchSpy).not.toHaveBeenCalled();
    });

    it('rejects confirmation if confirmation prompt expired (> 15 minutes)', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);

      const updateMock = vi.fn().mockResolvedValue(undefined);
      const launchSpy = vi.spyOn(service, 'launchCampaign');

      const interaction = {
        guildId: sampleGuildId,
        guild: mockGuild,
        user: { id: sampleOwnerId },
        update: updateMock,
      } as unknown as ButtonInteraction;

      const parsed = {
        action: 'confirm' as const,
        actorId: sampleOwnerId,
        timestamp: Date.now() - (CAMPAIGN_LAUNCH_EXPIRY_MS + 5000), // expired 5 seconds ago
      };

      await service.handleLaunchConfirmationInteraction(interaction, parsed, mockClient);

      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('Campaign launch confirmation has expired (valid for 15 minutes). No campaign was launched. You can rerun `/membership-campaign launch` when ready.'),
          components: [],
        }),
      );
      expect(launchSpy).not.toHaveBeenCalled();
    });

    it('rejects button click if clicking user is not the initiating administrator', async () => {
      const replyMock = vi.fn().mockResolvedValue(undefined);

      const interaction = {
        guildId: sampleGuildId,
        guild: mockGuild,
        user: { id: 'different-user-id' },
        reply: replyMock,
      } as unknown as ButtonInteraction;

      const parsed = {
        action: 'confirm' as const,
        actorId: sampleOwnerId,
        timestamp: Date.now() - 5000,
      };

      await service.handleLaunchConfirmationInteraction(interaction, parsed, mockClient);

      expect(replyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('Only the administrator who initiated this launch command can confirm or cancel it'),
        }),
      );
    });

    it('rejects button click if user no longer has staff authorization', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockImplementation(() => {
        throw new Error('Unauthorized');
      });

      const replyMock = vi.fn().mockResolvedValue(undefined);

      const interaction = {
        guildId: sampleGuildId,
        guild: mockGuild,
        user: { id: sampleOwnerId },
        reply: replyMock,
      } as unknown as ButtonInteraction;

      const parsed = {
        action: 'confirm' as const,
        actorId: sampleOwnerId,
        timestamp: Date.now() - 5000,
      };

      await service.handleLaunchConfirmationInteraction(interaction, parsed, mockClient);

      expect(replyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('You do not have permission to execute this staff command'),
        }),
      );
    });

    it('prevents concurrent double clicks for the same guild', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);
      vi.spyOn(MembershipCampaignRepository.prototype, 'getActiveCampaign').mockResolvedValue(null);

      // Simulate a long-running launchCampaign
      let finishLaunch: (c: MembershipCampaign) => void = () => {};
      const launchPromise = new Promise<MembershipCampaign>((resolve) => {
        finishLaunch = resolve;
      });
      vi.spyOn(service, 'launchCampaign').mockReturnValue(launchPromise);

      const updateMock1 = vi.fn().mockResolvedValue(undefined);
      const editReplyMock1 = vi.fn().mockResolvedValue(undefined);

      const interaction1 = {
        guildId: sampleGuildId,
        guild: mockGuild,
        user: { id: sampleOwnerId },
        update: updateMock1,
        editReply: editReplyMock1,
      } as unknown as ButtonInteraction;

      const parsed = {
        action: 'confirm' as const,
        actorId: sampleOwnerId,
        timestamp: Date.now() - 1000,
      };

      // Start first click
      const firstCallPromise = service.handleLaunchConfirmationInteraction(interaction1, parsed, mockClient);

      // Second click while first is still in progress
      const replyMock2 = vi.fn().mockResolvedValue(undefined);
      const interaction2 = {
        guildId: sampleGuildId,
        guild: mockGuild,
        user: { id: sampleOwnerId },
        reply: replyMock2,
      } as unknown as ButtonInteraction;

      await service.handleLaunchConfirmationInteraction(interaction2, parsed, mockClient);

      expect(replyMock2).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('already currently in progress for this server'),
        }),
      );

      // Finish first click
      finishLaunch({
        id: sampleCampaignId,
        guildId: sampleGuildId,
        status: 'active',
        announcementChannelId: 'c1',
        announcementMessageId: 'm1',
        generalChannelId: 'g1',
        startedAt: new Date(),
        deadlineAt: new Date(),
        completedAt: null,
        createdBy: sampleOwnerId,
        totalEligible: 1,
        totalExempt: 0,
        totalConfirmed: 0,
        totalDeclined: 0,
        totalRemovedNonResponse: 0,
        totalFailedDms: 0,
        totalFailedRemovals: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await firstCallPromise;
      expect(editReplyMock1).toHaveBeenCalled();
    });

    it('rejects confirmation if active campaign already exists in DB', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);
      vi.spyOn(MembershipCampaignRepository.prototype, 'getActiveCampaign').mockResolvedValue({
        id: sampleCampaignId,
        status: 'active',
      } as MembershipCampaign);

      const updateMock = vi.fn().mockResolvedValue(undefined);
      const launchSpy = vi.spyOn(service, 'launchCampaign');

      const interaction = {
        guildId: sampleGuildId,
        guild: mockGuild,
        user: { id: sampleOwnerId },
        update: updateMock,
      } as unknown as ButtonInteraction;

      const parsed = {
        action: 'confirm' as const,
        actorId: sampleOwnerId,
        timestamp: Date.now() - 5000,
      };

      await service.handleLaunchConfirmationInteraction(interaction, parsed, mockClient);

      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('already running in this server'),
          components: [],
        }),
      );
      expect(launchSpy).not.toHaveBeenCalled();
    });
  });
});

