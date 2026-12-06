#!/usr/bin/env node
// Argument parsing and dispatch only. Each command is a file in riff/lib/commands, found by listing the folder.
// Inside a project linked to another RIFF copy, the command runs that copy, so editing a working checkout never
// changes what a project runs; install, use and relink always run the copy they were called from. A command
// given --project-root runs the copy of the project it names, when that project has a framework link.
// Before a command runs, one call refreshes the heartbeat of the run when the command comes from its driver's session.
import { pathToFileURL } from 'node:url';
// The one file of this copy loaded before a hand-over: it imports Node's own modules only, so a broken file of
// this copy can't stop a project that runs another one.
import { linkedCli } from '../lib/core/linked-copy.mjs';

const VERSION = '0.5.0';
const COMMANDS = new URL('../lib/commands/', import.meta.url);
const OWN_COPY = ['install', 'use', 'relink'];
const [command, ...tokens] = process.argv.slice(2);

// The linked copy runs in this process, so the caller seen by hooks and runs stays the same; it finds itself
// through the same link and never hands the command on again.
const linked = OWN_COPY.includes(command) ? null : linkedCli(tokens);
if (linked) await import(pathToFileURL(linked).href);
else {
  const { fail, listModules, setVersion } = await import('../lib/core/cli.mjs');
  setVersion(VERSION);
  if (!command || command === '--help' || command === '-h') await (await import(new URL('help.mjs', COMMANDS))).main();
  else if (command === '--version' || command === '-v') process.stdout.write(`${VERSION}\n`);
  else if (!listModules(COMMANDS).includes(command)) fail(`unknown command ${command}; run riff --help`);
  else {
    (await import('../lib/run.mjs')).heartbeat();
    await (await import(new URL(`${command}.mjs`, COMMANDS))).main(tokens);
  }
}
