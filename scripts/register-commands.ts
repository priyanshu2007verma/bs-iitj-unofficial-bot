import { REST, Routes } from 'discord.js';
import { loadConfig } from '../src/config/index.js';
import { getCommandDefinitions } from '../src/commands/index.js';
import { logger, setLogLevel } from '../src/shared/logger.js';

export async function registerCommands(): Promise<void> {
  const config = loadConfig();
  setLogLevel(config.LOG_LEVEL);

  const commandsPayload = getCommandDefinitions(config).map((cmd) => cmd.toJSON());

  logger.info(
    `Started refreshing ${commandsPayload.length} application (/) commands for development guild.`,
    {
      applicationId: config.DISCORD_APPLICATION_ID,
      guildId: config.DISCORD_DEVELOPMENT_GUILD_ID,
      commandNames: commandsPayload.map((cmd) => cmd.name),
    },
  );

  const rest = new REST({ version: '10' }).setToken(config.DISCORD_BOT_TOKEN);

  try {
    const route = Routes.applicationGuildCommands(
      config.DISCORD_APPLICATION_ID,
      config.DISCORD_DEVELOPMENT_GUILD_ID,
    );

    const data = (await rest.put(route, {
      body: commandsPayload,
    })) as unknown[];

    logger.info(
      `Successfully reloaded ${data.length} application (/) commands for development guild.`,
    );
  } catch (error) {
    logger.error('Failed to register application commands to development guild', error);
    throw error;
  }
}

// Execute directly if run as a script
if (process.argv[1]?.includes('register-commands')) {
  registerCommands()
    .then(() => {
      logger.info('Command registration completed successfully.');
      process.exit(0);
    })
    .catch((error) => {
      logger.error('Command registration failed', error);
      process.exit(1);
    });
}
