import { existsSync } from 'node:fs';
import { readRoadmap } from '../roadmap.mjs';

export const order = 40;

export function check(context) {
  const { root, files, add } = context;
  if (existsSync(files.roadmap)) {
    try { const roadmap = readRoadmap(root); add('ok', 'roadmap', `${roadmap.phases.length} phases parse correctly`); }
    catch (error) { add('error', 'roadmap', error.message); }
  } else add('ok', 'roadmap', 'not created yet; run the start skill');
}
