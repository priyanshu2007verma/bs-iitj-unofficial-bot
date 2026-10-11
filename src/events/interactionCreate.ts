import { Client, Events, Interaction } from 'discord.js';
import { commandMap } from '../commands/index.js';
import { logger } from '../shared/logger.js';

export function registerInteractionCreateEvent(client: Client): void {
  client.on(Events.InteractionCreate, async (interaction: Interaction) => {
    if (!interaction.isChatInputCommand()) {
      return;
    }

    const command = commandMap.get(interaction.commandName);

    if (!command) {
      logger.warn(`No command matching "${interaction.commandName}" was found.`, {
        commandName: interaction.commandName,
        userId: interaction.user.id,
      });
      await interaction.reply({
        content: `Unknown command: \`/${interaction.commandName}\``,
        ephemeral: true,
      });
      return;
    }

    try {
      logger.debug(`Executing command "/${interaction.commandName}"`, {
        commandName: interaction.commandName,
        userId: interaction.user.id,
        guildId: interaction.guildId ?? 'DM',
      });

      await command.execute(interaction);
    } catch (error) {
      logger.error(`Error executing command "/${interaction.commandName}"`, error);

      const errorMessage = 'There was an error while executing this command. Please try again.';
      try {
        if (interaction.replied || interaction.deferred) {
          await interaction.followUp({ content: errorMessage, ephemeral: true });
        } else {
          await interaction.reply({ content: errorMessage, ephemeral: true });
        }
      } catch (replyError) {
        logger.error('Failed to send error response to interaction', replyError);
      }
    }
  });
}
