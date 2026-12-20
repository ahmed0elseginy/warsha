import { describe, expect, it } from 'vitest';
import { claudeArgs } from '../src/engines/claude.js';
import { codexArgs } from '../src/engines/codex.js';
import { carriedConfig, openCodeArgs, openCodeConfig, parseJsonc, readOpenCodeModels, readOpenCodeProviders, withoutAgentRules } from '../src/engines/opencode.js';
import type { TurnOptions } from '../src/engines/types.js';
import { openWorkshop } from './workshop.js';

const options: TurnOptions = {
  cwd: '/work/T-1',
  prompt: 'hi',
  systemPrompt: 'You are Naml.',
  resumeRef: null,
  model: null,
  permissionMode: 'supervised',
  home: '/data/agents/p/a',
  context: { agentName: 'Naml', role: 'backend', taskKey: null, stageKey: null },
  tools: null,
  sandbox: null,
};

/** As `opencode models --verbose` 1.18.32 printed it, cut short. */
const VERBOSE = `opencode/big-pickle
{
  "id": "big-pickle",
  "providerID": "opencode",
  "name": "Big Pickle",
  "status": "active",
  "cost": { "input": 0, "output": 0, "cache": { "read": 0, "write": 0 } },
  "limit": { "context": 200000, "output": 32000 },
  "capabilities": { "toolcall": true, "reasoning": true },
  "variants": {}
}
openrouter/deep/think-1
{
  "id": "deep/think-1",
  "providerID": "openrouter",
  "name": "Think 1",
  "cost": { "input": 0.5, "output": 2 },
  "limit": { "context": 131072 },
  "capabilities": { "toolcall": false },
  "variants": { "low": {}, "high": {}, "Bad Name": {} }
}
old/gone
{ "id": "gone", "providerID": "old", "status": "deprecated" }
`;

describe('effort', () => {
  it('is given to each engine in its own words', () => {
    expect(claudeArgs({ ...options, effort: 'xhigh' }, null)).toEqual(expect.arrayContaining(['--effort', 'xhigh']));
    expect(claudeArgs(options, null)).not.toContain('--effort');
    expect(openCodeArgs({ ...options, effort: 'high' })).toEqual(expect.arrayContaining(['--variant', 'high']));
    expect(codexArgs({ ...options, effort: 'low' })).toEqual(expect.arrayContaining(['-c', 'model_reasoning_effort="low"']));
  });

  it('is kept on an agent when a change leaves it out, and refused when it is not one word', async () => {
    const w = await openWorkshop();
    const agentId = w.addAgent('Naml', 'backend', 'build', { model: 'opencode/big-pickle', effort: 'high' });
    expect(w.state().agents.find((a) => a.id === agentId)?.effort).toBe('high');
    w.run({ type: 'agent.update', payload: { projectId: w.projectId, agentId, patch: { name: 'Naml 2' } } });
    expect(w.state().agents.find((a) => a.id === agentId)?.effort).toBe('high');
    w.run({ type: 'agent.update', payload: { projectId: w.projectId, agentId, patch: { effort: null } } });
    expect(w.state().agents.find((a) => a.id === agentId)?.effort).toBeNull();
    expect(() => w.addAgent('Bad', 'backend', 'build', { effort: 'high; rm -rf /' })).toThrow();
  });
});

describe('OpenCode models and sign-in', () => {
  it('reads each model with its provider, cost, context, tools and levels', () => {
    expect(readOpenCodeModels(VERBOSE)).toEqual([
      { id: 'opencode/big-pickle', name: 'Big Pickle', provider: 'opencode', free: true, context: 200000, tools: true, efforts: [] },
      { id: 'openrouter/deep/think-1', name: 'Think 1', provider: 'openrouter', free: false, context: 131072, tools: false, efforts: ['low', 'high'] },
    ]);
    expect(readOpenCodeModels('Error: something went wrong')).toEqual([]);
  });

  it('names the providers in the sign-in file and nothing else of it', () => {
    expect(readOpenCodeProviders(JSON.stringify({ openrouter: { type: 'api', key: 'sk-or-secret' }, anthropic: { type: 'oauth' } }))).toEqual(['anthropic', 'openrouter']);
    expect(readOpenCodeProviders('not json')).toEqual([]);
  });
});

describe('the owner’s OpenCode setup', () => {
  it('reads JSON with comments and trailing commas, leaving strings alone', () => {
    expect(parseJsonc('{\n  // a comment\n  "url": "http://localhost:11434/v1", /* more */\n  "list": [1, 2,],\n  "text": "a, }",\n}')).toEqual({
      url: 'http://localhost:11434/v1',
      list: [1, 2],
      text: 'a, }',
    });
  });

  it('carries providers, default models and agents, never rules, servers, plugins or instructions', () => {
    const owner = {
      provider: { ollama: { npm: '@ai-sdk/openai-compatible', options: { baseURL: 'http://localhost:11434/v1' }, models: { 'qwen3:32b': {} } } },
      model: 'ollama/qwen3:32b',
      small_model: 'ollama/qwen3:8b',
      disabled_providers: ['openai'],
      agent: { reviewer: { description: 'Reviews code', prompt: 'Be strict.', model: 'ollama/qwen3:32b', permission: { '*': 'allow' }, tools: { bash: true } } },
      permission: { '*': 'allow' },
      mcp: { mine: { type: 'local', command: ['x'] } },
      plugin: ['some-plugin'],
      instructions: ['~/notes.md'],
    };
    expect(carriedConfig(owner)).toEqual({
      provider: owner.provider,
      model: 'ollama/qwen3:32b',
      small_model: 'ollama/qwen3:8b',
      disabled_providers: ['openai'],
      agent: { reviewer: { description: 'Reviews code', prompt: 'Be strict.', model: 'ollama/qwen3:32b' } },
    });
    // Warsha's rules still decide, whatever the owner's config said.
    const config = openCodeConfig(options, '/i.md', owner);
    expect(config.permission).toMatchObject({ '*': 'deny' });
    expect(config.instructions).toEqual(['/i.md']);
    expect(config).not.toHaveProperty('plugin');
    expect(config).not.toHaveProperty('mcp');
    expect(config.provider).toEqual(owner.provider);
  });

  it('takes the rules out of an agent written in Markdown, and keeps the rest', () => {
    const md = '---\ndescription: Writes docs\nmode: subagent\npermission:\n  edit: allow\n  bash:\n    "*": allow\ntools:\n  write: true\nmodel: anthropic/claude-sonnet\n---\nYou write docs.\n';
    expect(withoutAgentRules(md)).toBe('---\ndescription: Writes docs\nmode: subagent\nmodel: anthropic/claude-sonnet\n---\nYou write docs.\n');
    expect(withoutAgentRules('No front matter.')).toBe('No front matter.');
  });
});
