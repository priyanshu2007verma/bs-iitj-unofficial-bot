import type { Command, CommandDefinition } from './types.js';
import { pingCommand, pingDefinition } from './ping.js';
import { helpCommand, helpDefinition } from './help.js';
import { subjectsCommand, subjectsDefinition } from './subjects.js';
import { resourcesCommand, resourcesDefinition } from './resources.js';
import { searchCommand, searchDefinition } from './search.js';
import { resourceAddCommand, resourceAddDefinition } from './resource-add.js';
import { resourceRemoveCommand, resourceRemoveDefinition } from './resource-remove.js';
import { resourcePanelSetupCommand, resourcePanelSetupDefinition } from './resource-panel-setup.js';
import { classAddCommand, classAddDefinition } from './class-add.js';
import { testAddCommand, testAddDefinition } from './test-add.js';
import { scheduleRemoveCommand, scheduleRemoveDefinition } from './schedule-remove.js';
import { scheduleEditCommand, scheduleEditDefinition } from './schedule-edit.js';
import { scheduleStatusCommand, scheduleStatusDefinition } from './schedule-status.js';
import { classesCommand, classesDefinition } from './classes.js';
import { testsCommand, testsDefinition } from './tests.js';
import { scheduleCommand, scheduleDefinition } from './schedule.js';
import { remindersCommand, remindersDefinition } from './reminders.js';
import { reminderTestCommand, reminderTestDefinition } from './reminder-test.js';
import { announcementCreateCommand, announcementCreateDefinition } from './announcement-create.js';
import { announcementStatusCommand, announcementStatusDefinition } from './announcement-status.js';
import { announcementRetryCommand, announcementRetryDefinition } from './announcement-retry.js';
import { resourceReviewCommand, resourceReviewDefinition } from './resource-review.js';
import { resourceRecoverCommand, resourceRecoverDefinition } from './resource-recover.js';
import { resourceAuditDriveCommand, resourceAuditDriveDefinition } from './resource-audit-drive.js';
import { myDashboardCommand, myDashboardDefinition } from './my-dashboard.js';
import { calendarSyncCommand, calendarSyncDefinition } from './calendar-sync.js';
import { balanceCommand, balanceDefinition } from './balance.js';
import { dailyCommand, dailyDefinition } from './daily.js';
import { workCommand, workDefinition } from './work.js';
import { payCommand, payDefinition } from './pay.js';
import { leaderboardCommand, leaderboardDefinition } from './leaderboard.js';
import { shopCommand, shopDefinition } from './shop.js';
import { buyCommand, buyDefinition } from './buy.js';
import { inventoryCommand, inventoryDefinition } from './inventory.js';
import { useCommand, useDefinition } from './use.js';
import { bucksHistoryCommand, bucksHistoryDefinition } from './bucks-history.js';
import { bucksAdminCommand, bucksAdminDefinition } from './bucks-admin.js';
import { bucksLeaderboardCommand, bucksLeaderboardDefinition } from './bucks-leaderboard.js';
import { punishCommand, punishDefinition } from './punish.js';
import { punishStatusCommand, punishStatusDefinition } from './punish-status.js';
import { punishStopCommand, punishStopDefinition } from './punish-stop.js';
import { punishResumeCommand, punishResumeDefinition } from './punish-resume.js';
import { punishListCommand, punishListDefinition } from './punish-list.js';
import { classesClearCommand, classesClearDefinition } from './classes-clear.js';
import { membershipCampaignCommand, membershipCampaignDefinition } from './membership-campaign.js';
import { sayCommand, sayDefinition } from './say.js';
import { gameCommand, gameDefinition } from './game.js';
import { cipherCommand, cipherDefinition } from './cipher.js';
import { modCommand, modDefinition } from './mod.js';
import { stickyCommand, stickyDefinition } from './sticky.js';
import { reactionroleCommand, reactionroleDefinition } from './reactionrole.js';
import { proxyCommand, proxyDefinition } from './proxy.js';
import { learnCommand, learnDefinition } from './learn.js';
import { socialsCommand, socialsDefinition } from './socials.js';
import { projectsCommand, projectsDefinition } from './projects.js';
import { moderationCommands, moderationDefinitions } from './moderation/index.js';

export * from './types.js';
export * from './sync.js';
export * from './ping.js';
export * from './help.js';
export * from './subjects.js';
export * from './resources.js';
export * from './search.js';
export * from './resource-add.js';
export * from './resource-remove.js';
export * from './resource-panel-setup.js';
export * from './class-add.js';
export * from './test-add.js';
export * from './schedule-remove.js';
export * from './schedule-edit.js';
export * from './schedule-status.js';
export * from './classes.js';
export * from './tests.js';
export * from './schedule.js';
export * from './reminders.js';
export * from './reminder-test.js';
export * from './announcement-create.js';
export * from './announcement-status.js';
export * from './announcement-retry.js';
export * from './resource-review.js';
export * from './resource-recover.js';
export * from './resource-audit-drive.js';
export * from './my-dashboard.js';
export * from './calendar-sync.js';
export * from './balance.js';
export * from './daily.js';
export * from './work.js';
export * from './pay.js';
export * from './leaderboard.js';
export * from './shop.js';
export * from './buy.js';
export * from './inventory.js';
export * from './use.js';
export * from './bucks-history.js';
export * from './bucks-admin.js';
export * from './bucks-leaderboard.js';
export * from './punish.js';
export * from './punish-status.js';
export * from './punish-stop.js';
export * from './punish-resume.js';
export * from './punish-list.js';
export * from './classes-clear.js';
export * from './membership-campaign.js';
export * from './say.js';
export * from './game.js';
export * from './cipher.js';
export * from './mod.js';
export * from './sticky.js';
export * from './moderation/index.js';

import type { Config } from '../config/index.js';

export function isReminderTestEnabled(config?: Config): boolean {
  if (config) {
    return config.NODE_ENV === 'development' && Boolean(config.ENABLE_REMINDER_TEST_COMMAND);
  }
  return (
    process.env.NODE_ENV === 'development' &&
    String(process.env.ENABLE_REMINDER_TEST_COMMAND).trim().toLowerCase() === 'true'
  );
}

export const commands: Command[] = [
  pingCommand,
  helpCommand,
  subjectsCommand,
  resourcesCommand,
  searchCommand,
  resourceAddCommand,
  resourceRemoveCommand,
  resourcePanelSetupCommand,
  resourceReviewCommand,
  resourceRecoverCommand,
  resourceAuditDriveCommand,
  classAddCommand,
  testAddCommand,
  scheduleRemoveCommand,
  scheduleEditCommand,
  scheduleStatusCommand,
  classesCommand,
  testsCommand,
  scheduleCommand,
  remindersCommand,
  reminderTestCommand,
  announcementCreateCommand,
  announcementStatusCommand,
  announcementRetryCommand,
  myDashboardCommand,
  calendarSyncCommand,
  balanceCommand,
  dailyCommand,
  workCommand,
  payCommand,
  leaderboardCommand,
  shopCommand,
  buyCommand,
  inventoryCommand,
  useCommand,
  bucksHistoryCommand,
  bucksAdminCommand,
  bucksLeaderboardCommand,
  punishCommand,
  punishStatusCommand,
  punishStopCommand,
  punishResumeCommand,
  punishListCommand,
  classesClearCommand,
  membershipCampaignCommand,
  sayCommand,
  gameCommand,
  cipherCommand,
  modCommand,
  stickyCommand,
  reactionroleCommand,
  proxyCommand,
  learnCommand,
  socialsCommand,
  projectsCommand,
  ...moderationCommands,
];

export const baseCommandDefinitions: CommandDefinition[] = [
  pingDefinition,
  helpDefinition,
  subjectsDefinition,
  resourcesDefinition,
  searchDefinition,
  resourceAddDefinition,
  resourceRemoveDefinition,
  resourcePanelSetupDefinition,
  resourceReviewDefinition,
  resourceRecoverDefinition,
  classAddDefinition,
  testAddDefinition,
  scheduleRemoveDefinition,
  scheduleEditDefinition,
  scheduleStatusDefinition,
  classesDefinition,
  testsDefinition,
  scheduleDefinition,
  remindersDefinition,
  announcementCreateDefinition,
  announcementStatusDefinition,
  announcementRetryDefinition,
  myDashboardDefinition,
  calendarSyncDefinition,
  balanceDefinition,
  dailyDefinition,
  workDefinition,
  payDefinition,
  leaderboardDefinition,
  shopDefinition,
  buyDefinition,
  inventoryDefinition,
  useDefinition,
  bucksHistoryDefinition,
  bucksAdminDefinition,
  bucksLeaderboardDefinition,
  punishDefinition,
  punishStatusDefinition,
  punishStopDefinition,
  punishResumeDefinition,
  punishListDefinition,
  classesClearDefinition,
  membershipCampaignDefinition,
  sayDefinition,
  gameDefinition,
  cipherDefinition,
  modDefinition,
  stickyDefinition,
  reactionroleDefinition,
  proxyDefinition,
  learnDefinition,
  socialsDefinition,
  projectsDefinition,
  ...moderationDefinitions,
];

export function isResourceAuditDriveEnabled(_config?: Config): boolean {
  return (
    process.env.ENABLE_RESOURCE_AUDIT_DRIVE !== undefined &&
    String(process.env.ENABLE_RESOURCE_AUDIT_DRIVE).trim().toLowerCase() === 'true'
  );
}

export function getCommandDefinitions(config?: Config): CommandDefinition[] {
  const defs = [...baseCommandDefinitions];
  if (isReminderTestEnabled(config)) {
    defs.push(reminderTestDefinition);
  }
  if (isResourceAuditDriveEnabled(config)) {
    defs.push(resourceAuditDriveDefinition);
  }
  return defs;
}

export const commandDefinitions: CommandDefinition[] = getCommandDefinitions();

export const commandMap = new Map<string, Command>(
  commands.map((command) => [command.data.name, command]),
);
