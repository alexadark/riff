// Model families by the company that trains them, so that a reviewer and a builder compare by vendor whatever name a
// CLI, a provider prefix or a declared profile uses for it. An unknown name is kept as written, lowercased.
const FAMILY_NAMES = [
  ['anthropic', /^(?:anthropic|claude)/],
  ['openai', /^(?:openai|gpt|codex|o\d)/],
  ['google', /^(?:google|gemini|vertex)/],
  ['deepseek', /^deepseek/],
  ['alibaba', /^(?:qwen|alibaba)/],
  ['moonshot', /^(?:kimi|moonshot)/],
  ['zhipu', /^(?:glm|zhipu|z-ai)/],
  ['mistral', /^(?:mistral|codestral|devstral)/],
  ['meta', /^(?:llama|meta)/],
  ['xai', /^(?:grok|x-ai|xai)/],
];

export function canonicalFamily(name) {
  if (typeof name !== 'string' || !name.trim()) return null;
  const value = name.trim().toLowerCase();
  return FAMILY_NAMES.find(([, pattern]) => pattern.test(value))?.[0] ?? value;
}
