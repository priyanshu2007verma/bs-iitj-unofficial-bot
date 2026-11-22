import { getCommandDefinitions, baseCommandDefinitions } from '../src/commands/index.js';
import { loadConfig } from '../src/config/index.js';

const config = loadConfig();
const commands = getCommandDefinitions(config);

console.log('Base commands:', baseCommandDefinitions.length);
console.log('Active commands:', commands.length);

const names = new Set<string>();
let hasError = false;

for (const cmd of commands) {
  const json = cmd.toJSON();
  if (names.has(json.name)) {
    console.error('DUPLICATE COMMAND NAME:', json.name);
    hasError = true;
  }
  names.add(json.name);

  if (!/^[-_\p{L}\p{N}]{1,32}$/u.test(json.name)) {
    console.error('INVALID COMMAND NAME:', json.name);
    hasError = true;
  }

  if (!json.description || json.description.length < 1 || json.description.length > 100) {
    console.error('INVALID DESCRIPTION LENGTH:', json.name, json.description?.length);
    hasError = true;
  }

  try {
    const serialized = JSON.stringify(json);
    if (serialized.length > 4000) {
      console.warn('LARGE COMMAND PAYLOAD:', json.name, serialized.length);
    }
  } catch (err) {
    console.error('SERIALIZATION FAILED:', json.name, err);
    hasError = true;
  }
}

if (hasError) {
  console.error('VALIDATION FAILED');
  process.exitCode = 1;
} else {
  console.log('ALL COMMAND DEFINITIONS VALIDATED SUCCESSFULLY!');
  console.log('Command names:', [...names].join(', '));
}
