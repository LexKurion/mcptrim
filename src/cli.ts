import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { auditConfigs, discoverConfigs, renderBarChart, syncCanonicalConfig, type ClientId } from "./index.ts";

const BOOLEAN_FLAGS = new Set(["json", "help", "h", "dry-run", "no-backup"]);

function parseArgs(args: string[]) {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith("--")) { positional.push(a); continue; }
    const eq = a.indexOf("=");
    if (eq > 2) flags.set(a.slice(2, eq), a.slice(eq + 1));
    else if (!BOOLEAN_FLAGS.has(a.slice(2)) && args[i + 1] && !args[i + 1]!.startsWith("--")) flags.set(a.slice(2), args[++i]!);
    else flags.set(a.slice(2), true);
  }
  return { positional, flags };
}

function targetPath(client: ClientId, home: string, cwd: string): string {
  switch (client) {
    case "claude": return join(cwd, ".mcp.json");
    case "cursor": return join(home, ".cursor", "mcp.json");
    case "windsurf": return join(home, ".codeium", "windsurf", "mcp_config.json");
    case "vscode": return join(cwd, ".vscode", "mcp.json");
    case "antigravity": return join(home, ".gemini", "config", "mcp_config.json");
    default: throw new Error(`Sync currently supports JSON clients (claude, cursor, windsurf, vscode, antigravity); got ${client}`);
  }
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const { positional, flags } = parseArgs(args);
  const cmd = positional[0] ?? "audit";
  const home = typeof flags.get("home") === "string" ? (flags.get("home") as string) : homedir();
  const cwd = typeof flags.get("dir") === "string" ? resolve(flags.get("dir") as string) : process.cwd();

  if (cmd === "help" || flags.has("help") || flags.has("h")) {
    process.stdout.write(
      "Usage:\n" +
      "  mcptrim audit [--dir path] [--home path] [--budget tokens] [--json]\n" +
      "  mcptrim sync <canonical.json> --to claude,cursor,antigravity [--dry-run] [--no-backup]\n" +
      "  mcptrim init [--out mcptrim.json]\n"
    );
    return;
  }

  if (cmd === "init") {
    const out = typeof flags.get("out") === "string" ? (flags.get("out") as string) : "mcptrim.json";
    const starter = {
      mcpServers: {
        filesystem: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "."] },
      },
    };
    writeFileSync(out, `${JSON.stringify(starter, null, 2)}\n`, "utf8");
    process.stdout.write(`Created ${out}\n`);
    return;
  }

  if (cmd === "sync") {
    const canonical = positional[1];
    const toRaw = flags.get("to");
    if (!canonical || typeof toRaw !== "string") {
      throw new Error("Usage: mcptrim sync <canonical.json> --to claude,cursor,antigravity [--dry-run]");
    }
    const clients = toRaw.split(",").map(s => s.trim() as ClientId).filter(Boolean);
    const results = syncCanonicalConfig(
      canonical,
      clients.map(client => ({ client, path: targetPath(client, home, cwd) })),
      { dryRun: flags.has("dry-run"), backup: !flags.has("no-backup") },
    );
    if (flags.has("json")) process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
    else for (const r of results) process.stdout.write(`${r.wrote ? "Synced" : "Dry-run"} ${r.client} (${r.serverCount} servers) -> ${r.path}\n`);
    return;
  }

  const budgetRaw = flags.get("budget");
  const budgetTokens = typeof budgetRaw === "string" ? Number(budgetRaw) : undefined;
  if (budgetTokens !== undefined && (!Number.isFinite(budgetTokens) || budgetTokens < 0)) {
    throw new Error("--budget must be a non-negative number");
  }
  const configs = discoverConfigs(home, cwd);
  const report = auditConfigs(configs, { budgetTokens });
  if (flags.has("json")) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else process.stdout.write(renderBarChart(report));
  if (report.overBudget || report.secretFindings.length > 0 || report.parseErrors.length > 0) process.exitCode = 1;
}
