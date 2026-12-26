import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditConfigs, discoverConfigs, parseTomlMcpServers, renderBarChart, syncCanonicalConfig } from "../src/index.ts";

test("discovers JSON and TOML MCP configs across multiple AI clients", () => {
  const root = mkdtempSync(join(tmpdir(), "mcptrim-"));
  const home = join(root, "home");
  const cwd = join(root, "proj");
  mkdirSync(join(home, ".cursor"), { recursive: true });
  mkdirSync(join(home, ".codex"), { recursive: true });
  mkdirSync(cwd, { recursive: true });

  writeFileSync(join(home, ".cursor", "mcp.json"), JSON.stringify({
    mcpServers: { github: { command: "npx", args: ["-y", "github-mcp"] } },
  }));
  writeFileSync(join(home, ".codex", "config.toml"), `
[mcp_servers.github]
command = "npx"
args = ["-y", "github-mcp"]

[mcp_servers.localdb]
command = "node"
args = ["db.js"]
enabled = false
`);

  const configs = discoverConfigs(home, cwd);
  assert.equal(configs.length, 2);
  const report = auditConfigs(configs, { budgetTokens: 5000 });
  assert.equal(report.totalServers, 3);
  assert.equal(report.activeServers, 2);
  assert.equal(report.overBudget, true);
  assert.equal(report.duplicates.length, 1);
  assert.equal(report.duplicates[0]!.name, "github");
});

test("flags plaintext secrets without echoing secret values", () => {
  const secret = "sk-ant-api03-abcdefghijklmnop123456";
  const report = auditConfigs([{
    client: "claude",
    path: "/tmp/.mcp.json",
    format: "json",
    servers: [{ name: "custom", command: "node", env: { ANTHROPIC_API_KEY: secret }, raw: {} }],
  }]);
  assert.equal(report.secretFindings.length, 1);
  const text = renderBarChart(report);
  assert.equal(text.includes(secret), false);
  assert.equal(JSON.stringify(report).includes(secret), false);
});

test("estimates exact token cost when tool schemas are supplied", () => {
  const tools = [{ name: "search", description: "Search docs", inputSchema: { type: "object", properties: { q: { type: "string" } } } }];
  const report = auditConfigs([{
    client: "antigravity",
    path: "/tmp/mcp_config.json",
    format: "json",
    servers: [{ name: "docs", command: "node", tools, raw: {} }],
  }]);
  assert.equal(report.servers[0]!.source, "schema");
  assert.equal(report.servers[0]!.estimatedTokens, Math.ceil(JSON.stringify(tools).length / 4));
});

test("parses TOML env sections cleanly", () => {
  const servers = parseTomlMcpServers(`
[mcp_servers.api]
command = "uvx"
args = ["api-mcp"]
[mcp_servers.api.env]
API_TOKEN = "\${API_TOKEN}"
`);
  assert.equal(servers.length, 1);
  assert.equal(servers[0]!.env?.API_TOKEN, "${API_TOKEN}");
});

test("syncs canonical config with dry-run and backup support", () => {
  const root = mkdtempSync(join(tmpdir(), "mcptrim-sync-"));
  const canonical = join(root, "mcptrim.json");
  const target = join(root, "cursor", "mcp.json");
  mkdirSync(join(root, "cursor"), { recursive: true });
  writeFileSync(canonical, JSON.stringify({ mcpServers: { docs: { command: "npx", args: ["-y", "docs-mcp"] } } }));
  writeFileSync(target, JSON.stringify({ existingFlag: true, mcpServers: { old: { command: "node" } } }));

  const dry = syncCanonicalConfig(canonical, [{ client: "cursor", path: target }], { dryRun: true });
  assert.equal(dry[0]!.wrote, false);
  assert.ok(readFileSync(target, "utf8").includes("old"));

  const real = syncCanonicalConfig(canonical, [{ client: "cursor", path: target }], { dryRun: false, backup: true });
  assert.equal(real[0]!.wrote, true);
  assert.equal(existsSync(`${target}.bak`), true);
  const parsed = JSON.parse(readFileSync(target, "utf8"));
  assert.equal(parsed.existingFlag, true);
  assert.ok(parsed.mcpServers.docs);
});
