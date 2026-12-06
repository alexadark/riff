#!/usr/bin/env node
// Argument parsing and dispatch only. Each command is a file in riff/lib/commands, found by listing the folder.
// Inside a project linked to another RIFF copy, the command runs that copy, so editing a working checkout never
// changes what a project runs; install, use and relink always run the copy they were called from.
// Before a command runs, one call refreshes the heartbeat of the run when the command comes from its driver's session.
import { pathToFileURL } from 'node:url';
import { fail, listModules, setVersion } from '../lib/core/cli.mjs';
import { linkedCli } from '../lib/core/paths.mjs';
import { heartbeat } from '../lib/run.mjs';

const VERSION = '0.5.0';
const COMMANDS = new URL('../lib/commands/', import.meta.url);
const OWN_COPY = ['install', 'use', 'relink'];

setVersion(VERSION);
const [command, ...tokens] = process.argv.slice(2);
// The linked copy runs in this process, so the caller seen by hooks and runs stays the same; it finds itself
// through the same link and never hands the command on again.
const linked = OWN_COPY.includes(command) ? null : linkedCli();
if (linked) await import(pathToFileURL(linked).href);
else if (!command || command === '--help' || command === '-h') await (await import(new URL('help.mjs', COMMANDS))).main();
else if (command === '--version' || command === '-v') process.stdout.write(`${VERSION}\n`);
else if (!listModules(COMMANDS).includes(command)) fail(`unknown command ${command}; run riff --help`);
else {
  heartbeat();
  await (await import(new URL(`${command}.mjs`, COMMANDS))).main(tokens);
}
