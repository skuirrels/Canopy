import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

export async function withWorkspaceClient(base, test) {
  assert.equal(new URL(base).hostname, '127.0.0.1');
  const client = new Client({ name: 'browser-edit-test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../src/index.mjs', import.meta.url))],
    env: { ...process.env, PLANNER_URL: base },
    stderr: 'pipe',
  });
  try {
    await client.connect(transport);
    await test(async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError, result.content[0]?.text);
      return result.structuredContent ?? JSON.parse(result.content[0].text);
    });
  } finally {
    await client.close();
  }
}
