#!/usr/bin/env node
// Argument parsing and dispatch only. Each command is a file in riff/lib/commands, found by listing the folder.
import { fail, listModules, setVersion } from '../lib/core/cli.mjs';

const VERSION = '0.5.0';
const COMMANDS = new URL('../lib/commands/', import.meta.url);

setVersion(VERSION);
const [command, ...tokens] = process.argv.slice(2);
if (!command || command === '--help' || command === '-h') await (await import(new URL('help.mjs', COMMANDS))).main();
else if (command === '--version' || command === '-v') process.stdout.write(`${VERSION}\n`);
else if (!listModules(COMMANDS).includes(command)) fail(`unknown command ${command}; run riff --help`);
else await (await import(new URL(`${command}.mjs`, COMMANDS))).main(tokens);
