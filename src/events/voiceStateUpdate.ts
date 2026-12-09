import { Client, Events, VoiceState } from 'discord.js';
import { getActivePunishmentService } from '../punishment/index.js';
import { isPoolInitialized } from '../database/pool.js';
import { AuditLogService } from '../server-ops/index.js';
import { TempVoiceService } from '../temp-voice/index.js';
import { logger } from '../shared/logger.js';

export function registerVoiceStateUpdateEvent(client: Client): void {
  const auditLog = new AuditLogService();
  const tempVoice = new TempVoiceService();

  client.on(Events.VoiceStateUpdate, async (oldState: VoiceState, newState: VoiceState) => {
    try {
      const punishmentService = getActivePunishmentService();
      await punishmentService.handleVoiceStateUpdate(oldState, newState);
    } catch (err) {
      logger.error('Error handling VoiceStateUpdate event in PunishmentService', {
        userId: newState.id ?? oldState.id,
        err: err instanceof Error ? err.message : String(err),
      });
    }

    try {
      if (isPoolInitialized()) {
        await auditLog.onVoiceStateUpdate(oldState, newState);
      }
    } catch (err) {
      logger.error('Error handling VoiceStateUpdate event in AuditLogService', {
        userId: newState.id ?? oldState.id,
        err: err instanceof Error ? err.message : String(err),
      });
    }

    try {
      if (isPoolInitialized()) {
        await tempVoice.handleVoiceStateUpdate(oldState, newState);
      }
    } catch (err) {
      logger.error('Error handling VoiceStateUpdate event in TempVoiceService', {
        userId: newState.id ?? oldState.id,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
