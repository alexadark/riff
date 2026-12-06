import { fail, parseOptions } from '../core/cli.mjs';
import { HOME_VARIABLE, installVersion } from '../install/versions.mjs';

export const usage = [
  `riff install   (copy this RIFF into <riff home>/versions/<version>; the home is ~/.riff unless ${HOME_VARIABLE} is set)`,
];

function cmdInstall(tokens) {
  parseOptions(tokens);
  let result;
  try { result = installVersion(); } catch (error) { fail(error.message); }
  process.stdout.write(result.created
    ? `Installed RIFF ${result.version} in ${result.dir}.\nProjects use it after riff init, riff use ${result.version} or riff relink.\n`
    : `RIFF ${result.version} is already installed in ${result.dir} with the same content; nothing changed.\n`);
}

export const main = cmdInstall;
