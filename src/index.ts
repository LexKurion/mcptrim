import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, constants } from "node:fs";
import { dirname, join, resolve } from "node:path";

export type ClientId = "claude" | "cursor" | "codex" | "windsurf" | "vscode" | "antigravity";

export interface McpServerConfig {
  name: string;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  tools?: unknown[];
  disabled?: boolean;
  /** Belongs to another project in ~/.claude.json: checked for secrets, not counted. */
  otherProject?: boolean;
  raw: Record<string, unknown>;
}

export interface DiscoveredConfig {
  client: ClientId;
  path: string;
  format: "json" | "toml";
  servers: McpServerConfig[];
  parseError?: string;
}

export interface SecretFinding {
  client: ClientId;
  path: string;
  server: string;
  field: string;
  reason: string;
}

export interface ServerAudit {
  client: ClientId;
  path: string;
  name: string;
  estimatedTokens: number;
  source: "schema" | "heuristic";
  missingExecutable: boolean;
  disabled: boolean;
}

export interface AuditReport {
  configsScanned: number;
  totalServers: number;
  activeServers: number;
  totalEstimatedTokens: number;
  budgetTokens?: number;
  overBudget: boolean;
  servers: ServerAudit[];
  duplicates: Array<{ name: string; clients: ClientId[]; count: number }>;
  secretFindings: SecretFinding[];
  parseErrors: Array<{ client: ClientId; path: string }>;
}

const SECRET_KEY_RE = /(TOKEN|KEY|SECRET|PASSWORD|PASSWD|CREDENTIALS?|AUTH)/i;
const SECRET_VALUE_RE = /(?<![A-Za-z0-9_./-])(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{30,}|gho_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{16,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{12,}|eyJ[A-Za-z0-9_-]{15,}\.)/;
const SAFE_REF_RE = /^(\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*|env:[A-Za-z_][A-Za-z0-9_]*|secret:\/\/|<[^>]+>|YOUR_)/;

export function candidatePaths(homeDir: string, cwd: string): Array<{ client: ClientId; path: string; format: "json" | "toml" }> {
  return [
    { client: "claude", path: join(homeDir, ".claude.json"), format: "json" },
    { client: "claude", path: join(cwd, ".mcp.json"), format: "json" },
    { client: "cursor", path: join(homeDir, ".cursor", "mcp.json"), format: "json" },
    { client: "cursor", path: join(cwd, ".cursor", "mcp.json"), format: "json" },
    { client: "codex", path: join(homeDir, ".codex", "config.toml"), format: "toml" },
    { client: "windsurf", path: join(homeDir, ".codeium", "windsurf", "mcp_config.json"), format: "json" },
    { client: "vscode", path: join(cwd, ".vscode", "mcp.json"), format: "json" },
    { client: "antigravity", path: join(homeDir, ".gemini", "config", "mcp_config.json"), format: "json" },
  ];
}

export function parseTomlMcpServers(content: string): McpServerConfig[] {
  const servers = new Map<string, McpServerConfig>();
  let current: string | null = null;
  let inEnv = false;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const section = line.match(/^\[mcp_servers\.([^\].]+)(\.env)?\]$/);
    if (section) {
      current = section[1]!.replace(/^["']|["']$/g, "");
      inEnv = Boolean(section[2]);
      if (!servers.has(current)) {
        servers.set(current, { name: current, raw: {} });
      }
      continue;
    }
    if (line.startsWith("[")) {
      current = null;
      inEnv = false;
      continue;
    }
    if (!current) continue;

    const kv = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (!kv) continue;
    const key = kv[1]!;
    const rawVal = kv[2]!.trim();
    const server = servers.get(current)!;

    if (!inEnv && (key === "env" || key === "http_headers") && rawVal.startsWith("{")) {
      const table: Record<string, string> = {};
      for (const [, name, value] of rawVal.matchAll(/([A-Za-z0-9_-]+|"[^"]*")\s*=\s*("[^"]*"|'[^']*')/g)) {
        table[stripQuotes(name!)] = stripQuotes(value!);
      }
      if (key === "env") server.env = { ...server.env, ...table };
      else server.raw.headers = table;
      continue;
    }
    if (inEnv) {
      server.env ??= {};
      server.env[key] = stripQuotes(rawVal);
      continue;
    }
    if (key === "command") server.command = stripQuotes(rawVal);
    else if (key === "url") server.url = stripQuotes(rawVal);
    else if (key === "enabled" && rawVal === "false") server.disabled = true;
    else if (key === "disabled" && rawVal === "true") server.disabled = true;
    else if (key === "args" && rawVal.startsWith("[") && rawVal.endsWith("]")) {
      try {
        const parsed = JSON.parse(rawVal);
        if (Array.isArray(parsed)) server.args = parsed.map(String);
      } catch {
        server.args = rawVal
          .slice(1, -1)
          .split(",")
          .map(s => stripQuotes(s.trim()))
          .filter(Boolean);
      }
    }
  }
  return [...servers.values()];
}

function stripQuotes(val: string): string {
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    return val.slice(1, -1);
  }
  return val;
}

export function parseJsonMcpServers(content: string, cwd?: string): McpServerConfig[] {
  const parsed = JSON.parse(content) as Record<string, unknown>;
  const root =
    (isRecord(parsed.mcpServers) && parsed.mcpServers) ||
    (isRecord(parsed.servers) && parsed.servers) ||
    {};
  const entries = Object.entries(root).map(([name, value]) => ({ name, value, otherProject: false }));
  // Claude Code keeps local-scope servers under projects.<dir>.mcpServers.
  for (const [dir, project] of Object.entries(isRecord(parsed.projects) ? parsed.projects : {})) {
    if (!isRecord(project) || !isRecord(project.mcpServers)) continue;
    for (const [name, value] of Object.entries(project.mcpServers)) {
      entries.push({ name, value, otherProject: dir !== cwd });
    }
  }
  const out: McpServerConfig[] = [];
  for (const { name, value, otherProject } of entries) {
    if (!isRecord(value)) continue;
    const env: Record<string, string> = {};
    if (isRecord(value.env)) {
      for (const [k, v] of Object.entries(value.env)) env[k] = String(v);
    }
    out.push({
      name,
      command: typeof value.command === "string" ? value.command : undefined,
      args: Array.isArray(value.args) ? value.args.map(String) : undefined,
      url: typeof value.url === "string" ? value.url : undefined,
      env: Object.keys(env).length ? env : undefined,
      tools: Array.isArray(value.tools) ? value.tools : undefined,
      disabled: value.disabled === true || value.enabled === false,
      otherProject,
      raw: value,
    });
  }
  return out;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function discoverConfigs(homeDir: string, cwd = process.cwd()): DiscoveredConfig[] {
  const found: DiscoveredConfig[] = [];
  for (const cand of candidatePaths(homeDir, cwd)) {
    if (!existsSync(cand.path)) continue;
    try {
      const content = readFileSync(cand.path, "utf8");
      const servers = cand.format === "toml" ? parseTomlMcpServers(content) : parseJsonMcpServers(content, resolve(cwd));
      found.push({ client: cand.client, path: cand.path, format: cand.format, servers });
    } catch (error) {
      found.push({
        client: cand.client,
        path: cand.path,
        format: cand.format,
        servers: [],
        parseError: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return found;
}

/** Estimate startup context token tax (~4 chars per token for JSON schemas). */
export function estimateServerTokens(server: McpServerConfig): { tokens: number; source: "schema" | "heuristic" } {
  if (server.disabled) return { tokens: 0, source: "heuristic" };
  if (server.tools && server.tools.length > 0) {
    const serialized = JSON.stringify(server.tools);
    return { tokens: Math.max(1, Math.ceil(serialized.length / 4)), source: "schema" };
  }
  // Realistic startup tool-schema overhead baseline by common server profiles.
  const id = `${server.name} ${(server.args ?? []).join(" ")}`.toLowerCase();
  if (/github|gitlab|notion|linear|slack|jira/.test(id)) return { tokens: 3800, source: "heuristic" };
  if (/playwright|browser|chrome|puppeteer/.test(id)) return { tokens: 3200, source: "heuristic" };
  if (/postgres|supabase|mysql|sqlite|bigquery|database/.test(id)) return { tokens: 2400, source: "heuristic" };
  if (/cloudflare|vercel|aws|docker|kubernetes|k8s/.test(id)) return { tokens: 2900, source: "heuristic" };
  return { tokens: 1600, source: "heuristic" };
}

function looksMissingExecutable(command: string | undefined): boolean {
  if (!command) return false;
  // Only check explicit absolute or relative paths; skip PATH binaries like npx/node/uvx.
  if (!command.startsWith("/") && !command.startsWith("./") && !command.startsWith("../")) return false;
  return !existsSync(command);
}

export function auditConfigs(configs: DiscoveredConfig[], options: { budgetTokens?: number } = {}): AuditReport {
  const servers: ServerAudit[] = [];
  const secretFindings: SecretFinding[] = [];
  const byName = new Map<string, Set<ClientId>>();

  for (const cfg of configs) {
    for (const srv of cfg.servers) {
      const est = estimateServerTokens(srv);
      if (!srv.otherProject) servers.push({
        client: cfg.client,
        path: cfg.path,
        name: srv.name,
        estimatedTokens: est.tokens,
        source: est.source,
        missingExecutable: looksMissingExecutable(srv.command),
        disabled: Boolean(srv.disabled),
      });

      if (!srv.disabled && !srv.otherProject) {
        if (!byName.has(srv.name)) byName.set(srv.name, new Set());
        byName.get(srv.name)!.add(cfg.client);
      }

      if (srv.env) {
        for (const [k, v] of Object.entries(srv.env)) {
          if (!v || SAFE_REF_RE.test(v)) continue;
          if (SECRET_VALUE_RE.test(v) || (SECRET_KEY_RE.test(k) && v.length >= 12)) {
            secretFindings.push({
              client: cfg.client,
              path: cfg.path,
              server: srv.name,
              field: `env.${k}`,
              reason: SECRET_VALUE_RE.test(v)
                ? "Matches known credential token prefix (value redacted)"
                : "Sensitive env var name holds a literal value (use ${ENV_VAR} reference)",
            });
          }
        }
      }
      const headers = isRecord(srv.raw.headers) ? srv.raw.headers : {};
      for (const [k, v] of Object.entries(headers)) {
        const value = String(v).replace(/^(?:bearer|basic|token)\s+/i, "");
        if (!value || SAFE_REF_RE.test(value) || value.includes("${")) continue;
        if (SECRET_VALUE_RE.test(value) || (SECRET_KEY_RE.test(k) && value.length >= 12)) {
          secretFindings.push({
            client: cfg.client,
            path: cfg.path,
            server: srv.name,
            field: `headers.${k}`,
            reason: "HTTP header holds a literal credential (value redacted)",
          });
        }
      }
      for (let i = 0; i < (srv.args ?? []).length; i++) {
        const arg = srv.args![i]!;
        if (SAFE_REF_RE.test(arg)) continue;
        if (SECRET_VALUE_RE.test(arg)) {
          secretFindings.push({
            client: cfg.client,
            path: cfg.path,
            server: srv.name,
            field: `args[${i}]`,
            reason: "CLI argument matches known credential token prefix (value redacted)",
          });
        }
      }
    }
  }

  servers.sort((a, b) => b.estimatedTokens - a.estimatedTokens);
  const totalEstimatedTokens = servers.reduce((acc, s) => acc + s.estimatedTokens, 0);
  const duplicates = [...byName.entries()]
    .filter(([, clients]) => clients.size > 1)
    .map(([name, clients]) => ({ name, clients: [...clients].sort(), count: clients.size }));

  const budgetTokens = options.budgetTokens;
  return {
    configsScanned: configs.length,
    totalServers: servers.length,
    activeServers: servers.filter(s => !s.disabled).length,
    totalEstimatedTokens,
    budgetTokens,
    overBudget: budgetTokens !== undefined && totalEstimatedTokens > budgetTokens,
    servers,
    duplicates,
    secretFindings,
    parseErrors: configs.filter(c => c.parseError !== undefined).map(c => ({ client: c.client, path: c.path })),
  };
}

export function renderBarChart(report: AuditReport, width = 22): string {
  const lines: string[] = [];
  const maxTokens = Math.max(1, ...report.servers.map(s => s.estimatedTokens));
  lines.push(`MCPTrim Token-Tax Audit — ${report.configsScanned} config(s), ${report.activeServers}/${report.totalServers} active server(s)`);
  lines.push(`Estimated startup overhead: ${report.totalEstimatedTokens.toLocaleString("en-US")} tokens` + (report.budgetTokens ? ` / ${report.budgetTokens.toLocaleString("en-US")} budget` : ""));
  lines.push("");

  for (const s of report.servers) {
    const filled = s.estimatedTokens === 0 ? 0 : Math.max(1, Math.round((s.estimatedTokens / maxTokens) * width));
    const bar = "█".repeat(filled) + "░".repeat(width - filled);
    const label = `${s.name} (${s.client})`.slice(0, 28).padEnd(28);
    const flag = s.disabled ? " [disabled]" : s.missingExecutable ? " [missing bin]" : "";
    const tok = `${s.estimatedTokens.toLocaleString("en-US").padStart(6)} tok`;
    lines.push(`  ${label} ${bar} ${tok}${flag}`);
  }

  if (report.duplicates.length) {
    lines.push("");
    lines.push("Duplicates across clients:");
    for (const d of report.duplicates) lines.push(`  - ${d.name}: ${d.clients.join(", ")}`);
  }
  if (report.secretFindings.length) {
    lines.push("");
    lines.push(`Secret warnings (${report.secretFindings.length}):`);
    for (const f of report.secretFindings) {
      lines.push(`  ! [${f.client}] ${f.server}.${f.field}: ${f.reason}`);
    }
  }
  if (report.parseErrors.length) {
    lines.push("");
    lines.push("Configs that could not be parsed (not audited):");
    for (const e of report.parseErrors) lines.push(`  ! [${e.client}] ${e.path}`);
  }
  if (report.overBudget) {
    lines.push("");
    lines.push(`BLOCKED: Estimated tokens (${report.totalEstimatedTokens}) exceed budget (${report.budgetTokens}).`);
  }
  return lines.join("\n") + "\n";
}

export interface SyncResult {
  client: ClientId;
  path: string;
  serverCount: number;
  backupPath?: string;
  wrote: boolean;
}

export function syncCanonicalConfig(
  canonicalPath: string,
  targets: Array<{ client: ClientId; path: string }>,
  options: { dryRun?: boolean; backup?: boolean } = {},
): SyncResult[] {
  const canonical = JSON.parse(readFileSync(resolve(canonicalPath), "utf8")) as Record<string, unknown>;
  const serverMap = isRecord(canonical.mcpServers) ? canonical.mcpServers : canonical;
  if (!isRecord(serverMap)) throw new Error("Canonical config must contain a JSON object or { mcpServers: { ... } }");
  const serverCount = Object.keys(serverMap).length;
  const results: SyncResult[] = [];

  for (const target of targets) {
    let backupPath: string | undefined;
    if (!options.dryRun) {
      mkdirSync(dirname(target.path), { recursive: true });
      if (options.backup !== false && existsSync(target.path)) {
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        backupPath = `${target.path}.${stamp}.bak`;
        for (let n = 1; existsSync(backupPath); n++) backupPath = `${target.path}.${stamp}-${n}.bak`;
        copyFileSync(target.path, backupPath, constants.COPYFILE_EXCL);
      }
      const existing = existsSync(target.path) ? (JSON.parse(readFileSync(target.path, "utf8")) as Record<string, unknown>) : {};
      const key = target.client === "vscode" ? "servers" : "mcpServers";
      const next = { ...existing, [key]: serverMap };
      writeFileSync(target.path, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    }
    results.push({ client: target.client, path: target.path, serverCount, backupPath, wrote: !options.dryRun });
  }
  return results;
}
