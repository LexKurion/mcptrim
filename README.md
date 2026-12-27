<p align="center">
  <img src="https://raw.githubusercontent.com/LexKurion/.github/main/assets/icons/mcptrim.svg" width="76" height="76" alt="MCPTrim icon" />
</p>

<h1 align="center">MCPTrim</h1>

<p align="center">Audit startup MCP token bloat across Claude Code, Cursor, Codex, Windsurf, VS Code & Antigravity, catch plaintext secrets, and sync one clean config.</p>

<p align="center">
  <a href="https://github.com/LexKurion/mcptrim/actions/workflows/ci.yml"><img src="https://github.com/LexKurion/mcptrim/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/@lexkurion/mcptrim"><img src="https://img.shields.io/npm/v/@lexkurion/mcptrim?style=flat-square&color=0ea5e9" alt="npm" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Node-%3E%3D22.18-1d4ed8?style=flat-square&logo=node.js&logoColor=white" alt="Node >=22.18" />
  <img src="https://img.shields.io/badge/Dependencies-0%20runtime-0f172a?style=flat-square" alt="Zero Dependencies" />
  <a href="https://github.com/sponsors/lexkurion"><img src="https://img.shields.io/badge/Sponsor-LexKurion-ea4aaa?style=flat-square&logo=githubsponsors&logoColor=white" alt="Sponsor LexKurion" /></a>
</p>

---

<p align="center">
  <img src="./assets/demo.svg" width="820" alt="MCPTrim startup token-tax audit demo" />
</p>

> Browser companions (zero bytes uploaded): **[MCP Token Inspector](https://www.lexkurion.com/mcp-token-inspector.html)** · **[MCP Config Converter](https://www.lexkurion.com/mcp-config-converter.html)** · **[LLM Cost Calculator](https://www.lexkurion.com/llm-token-cost-calculator.html)** · VS Code: **[LexKurion AI Guard](https://marketplace.visualstudio.com/items?itemName=lexkurion.lexkurion-ai-guard)**

### Run instantly with `npx`

```bash
npx -y @lexkurion/mcptrim audit --budget 12000
```

## Why It Exists

Connecting 10+ MCP servers silently consumes **15,000–40,000 context tokens before you type a single prompt**, while every AI client stores configs in a different file format. **MCPTrim** gives you instant visibility and one-command config hygiene with zero dependencies.

## Quickstart

Requires **Node.js >=22.18.0**.

```bash
npm install
npm run build

# Scan all installed AI clients & render a token-tax bar chart
node dist/bin/mcptrim.js audit --budget 12000

# Export structured JSON for CI or scripts
node dist/bin/mcptrim.js audit --json

# Create a canonical config & sync it cleanly across clients (each run keeps a new timestamped .bak backup)
node dist/bin/mcptrim.js init --out mcptrim.json
node dist/bin/mcptrim.js sync mcptrim.json --to claude,cursor,antigravity --dry-run
```

## Supported Clients

- **Claude Code** (`~/.claude.json`, `.mcp.json`)
- **Cursor** (`~/.cursor/mcp.json`, `.cursor/mcp.json`)
- **OpenAI Codex** (`~/.codex/config.toml`)
- **Windsurf** (`~/.codeium/windsurf/mcp_config.json`)
- **VS Code** (`.vscode/mcp.json`)
- **Antigravity / Gemini** (`~/.gemini/config/mcp_config.json`)

## Security

Flags literal secrets in `env` and `args` fields while **never echoing secret values** in stdout or JSON output. Exits `1` on budget overrun, secret findings, or a config that cannot be parsed, `0` when clean.

---

## Part of the LexKurion Open-Source Suite

Built by **[LexKurion Technology](https://lexkurion.com)** — zero-dependency, MIT-licensed production infrastructure.

- Browse all 18 tools: **[github.com/LexKurion](https://github.com/LexKurion)** · **[lexkurion.com/open-source.html](https://lexkurion.com/open-source.html)**
- Live zero-server workbench: **[lexkurion.com/lab.html](https://lexkurion.com/lab.html)**
- Back ongoing maintenance: **[GitHub Sponsors](https://github.com/sponsors/lexkurion)**
