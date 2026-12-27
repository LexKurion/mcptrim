import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
  assert.equal(existsSync(real[0]!.backupPath!), true);
  const parsed = JSON.parse(readFileSync(target, "utf8"));
  assert.equal(parsed.existingFlag, true);
  assert.ok(parsed.mcpServers.docs);
});

const FAKE = `ghp_${"A".repeat(36)}`;
const BIN = new URL("../bin/mcptrim.ts", import.meta.url).pathname;

function workspace(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "mcptrim-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

test("boolean flags do not swallow the next argument", () => {
  const root = workspace({ "c.json": JSON.stringify({ mcpServers: { a: { command: "x" } } }) });
  const run = spawnSync(process.execPath, [BIN, "sync", "--dry-run", join(root, "c.json"), "--to", "cursor", "--home", root], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Dry-run cursor/);
});

test("finds secrets in project scopes, inline TOML tables, headers, and --flag=value args", () => {
  const root = workspace({
    "home/.claude.json": JSON.stringify({ projects: { "/elsewhere": { mcpServers: { gh: { command: "npx", env: { GITHUB_TOKEN: FAKE } } } } } }),
    "home/.codex/config.toml": `[mcp_servers.cx]\ncommand = "npx"\nenv = { GITHUB_TOKEN = "${FAKE}" }\n`,
    "home/.cursor/mcp.json": JSON.stringify({ mcpServers: {
      web: { url: "https://example.invalid", headers: { Authorization: `Bearer ${FAKE}` } },
      cli: { command: "x", args: [`--token=${FAKE}`] },
    } }),
  });
  const report = auditConfigs(discoverConfigs(join(root, "home"), join(root, "proj")));
  assert.deepEqual(report.secretFindings.map(f => `${f.server}.${f.field}`).sort(), ["cli.args[0]", "cx.env.GITHUB_TOKEN", "gh.env.GITHUB_TOKEN", "web.headers.Authorization"]);
  // A server of another project is not part of this project's token cost.
  assert.deepEqual(report.servers.map(s => s.name).sort(), ["cli", "cx", "web"]);
  assert.equal(JSON.stringify(report).includes(FAKE), false);
});

test("placeholders and ordinary arguments are not reported as secrets", () => {
  const root = workspace({
    "home/.cursor/mcp.json": JSON.stringify({ mcpServers: { ok: {
      command: "x",
      args: ["--token=${TOKEN}", "/opt/sk-learn-mcp-server", "task-management-server-xyz", "--max-tokens=1200"],
      headers: { Authorization: "Bearer ${API_TOKEN}", "X-Api-Key": "<your-key-here>", Accept: "application/json" },
    } } }),
  });
  assert.deepEqual(auditConfigs(discoverConfigs(join(root, "home"), root)).secretFindings, []);
});

test("an unparseable config is reported and exits non-zero", () => {
  const root = workspace({ "proj/.vscode/mcp.json": `// comment\n{"servers":{"z":{"env":{"API_KEY":"${FAKE}"}}}}` });
  const run = spawnSync(process.execPath, [BIN, "audit", "--home", join(root, "home"), "--dir", join(root, "proj")], { encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /could not be parsed[\s\S]*mcp\.json/);
  assert.equal(run.stdout.includes(FAKE), false);
});

test("a second sync keeps the original backup", () => {
  const original = JSON.stringify({ mcpServers: { mine: { command: "x" } } });
  const root = workspace({ "c.json": JSON.stringify({ mcpServers: { next: { command: "y" } } }), "mcp.json": original });
  const sync = () => syncCanonicalConfig(join(root, "c.json"), [{ client: "cursor", path: join(root, "mcp.json") }])[0]!.backupPath!;
  const first = sync();
  const second = sync();
  assert.notEqual(first, second);
  assert.equal(readFileSync(first, "utf8"), original);
});

test("secret patterns stay fast on large input", () => {
  for (const text of ["\n".repeat(200_000), "a.".repeat(100_000), "eyJ-".repeat(50_000)]) {
    const start = performance.now();
    auditConfigs([{ client: "cursor", path: "p", format: "json", servers: [{ name: "n", args: [text], env: { X: text }, raw: { headers: { A: text } } }] }]);
    assert.ok(performance.now() - start < 1500);
  }
});
