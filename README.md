# warpcode

**Turbocharged Code Mode for MCP agents.** Write one block of code that batches shell commands, filesystem operations, HTTP requests and upstream MCP tools — execute it all in a single sandboxed run. One tool call instead of many agent round-trips.

```
┌─ agent context ─────────────────────────────────────────────┐
│  model writes ONE code block  ──►  ┌─ warpcode sandbox ───┐ │
│                                    │  shell · fs · fetch   │ │
│                                    │  context7 · exa       │ │
│                                    │  tavily · firecrawl   │ │
│                                    │  deepwiki · parallel  │ │
│                                    └──────────┬───────────┘ │
│  only the final result comes back ◄───────────┘             │
└─────────────────────────────────────────────────────────────┘
```

## Why?

The **Code Mode** pattern (introduced by [Cloudflare](https://blog.cloudflare.com/code-mode/), independently explored by [Anthropic](https://www.anthropic.com/engineering/code-execution-with-mcp) as "Code Execution with MCP") fixes a scaling problem with MCP: every tool definition eats context, and every intermediate result round-trips through the model.

Instead of exposing many tools, warpcode exposes exactly **two meta-tools**:

- **`search`** — discover upstream MCP tools and their schemas
- **`exec`** — run JavaScript in a sandbox where those tools are callable

Intermediate data never enters the model's context — it's processed inside the sandbox at machine speed. Only what you `return` comes back.

## What warpcode adds

warpcode is a hardened, heavily patched fork of [`codemode-mcp`](https://github.com/EliFuzz/codemode-mcp) (upstream unmaintained since early 2025, and broken on Windows). Everything below is new:

| Improvement | What it does |
|---|---|
| **Unified sandbox** | One `exec` can mix MCP tools **and** host capabilities: `exec()` shell commands, `fs.*` filesystem, `fetch`, `Buffer`, `URL`, `sleep`, `cwd` parameter |
| **Persistent connection pooling** | Upstream MCP connections are established once at startup and reused — the original reconnected *on every single tool call* (2.1× faster sequential chains, 2× faster parallel batches) |
| **Self-healing OAuth** | Auto-discovers OAuth endpoints, refreshes expired tokens, writes them back, survives token rotation races, evicts + reconnects + retries on transport/auth failures |
| **Windows support** | Fixed ESM `file://` loading bug that made upstream crash outright on Windows |
| **Auto-updater** | `update.js` updates dependencies with backup, smoke test, and automatic rollback on failure |
| Bug fixes | Timeout timer leak, zombie process cleanup, env passthrough for stdio servers |

### Measured performance

| Benchmark | Original | warpcode |
|---|---|---|
| 3 sequential MCP calls | 2753 ms | **1313 ms** |
| 3 parallel MCP calls | 1170 ms | **589 ms** |
| Warm single call | ~800+ ms | **~330 ms** |
| stdio server per call | +3–8 s (npx spawn) | **0 ms** (spawned once) |

The real-world speedup is even larger: eliminating model round-trips (seconds of inference each) dominates execution time for any workflow with 3+ chained operations.

## Quickstart

Requires Node.js ≥ 24.

```bash
git clone https://github.com/Talya1412/warpcode
cd warpcode
npm install
cp codemode-servers.example.json codemode-servers.json   # edit to taste
```

Register warpcode with your MCP client. Example for Devin (`mcp_config.json`) — adapt paths:

```json
{
  "mcpServers": {
    "codemode": {
      "command": "node",
      "args": ["C:/path/to/warpcode/build/index.js"],
      "env": {
        "CODEMODE_SERVERS": "C:/path/to/warpcode/codemode-servers.json"
      }
    }
  }
}
```

Works with any MCP client that supports stdio servers (Claude Code, Cursor, etc.) — point the command at `node build/index.js` and set `CODEMODE_SERVERS`.

### Try it

Ask your agent something like:

> Use codemode: read my package.json, look up migration docs for the three biggest dependencies, and write a summary file — in one execution.

The sandbox code it produces:

```js
const pkg = JSON.parse(await fs.readFile('package.json', 'utf8'));
const deps = Object.keys(pkg.dependencies).slice(0, 3);
const report = {};
for (const dep of deps) {
  const docs = await context7.query_docs({ libraryId: dep, query: 'migration guide' });
  report[dep] = docs.slice(0, 500);          // processed in-sandbox, zero context cost
}
await fs.writeFile('migration-notes.json', JSON.stringify(report, null, 2));
return { done: true, deps: deps.length };    // only this returns to the model
```

## Configuration

`codemode-servers.json` (copy from the example) uses standard MCP server config format:

```jsonc
{
  "servers": {
    "some-http-server": {
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer ${MY_API_KEY}" },  // env var expansion
      "oauth": "some-http-server"                             // optional: auto OAuth (token file name)
    },
    "some-stdio-server": {
      "command": "npx",
      "args": ["-y", "some-mcp-package"],
      "env": { "API_KEY": "${SOME_KEY}" }
    }
  }
}
```

Environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `CODEMODE_SERVERS` | `~/.codemode/servers.json` | Path to upstream servers config |
| `CODEMODE_EXEC_TIMEOUT_MS` | `120000` | Max execution time per `exec` call |

### Speed tip for stdio servers

Stdio servers are spawned once per session, but `npx` resolution alone costs seconds. For speed, depend on the package directly (warpcode already bundles `firecrawl-mcp`) and point straight at its entry:

```json
"firecrawl": {
  "command": "node",
  "args": ["C:/path/to/warpcode/node_modules/firecrawl-mcp/dist/index.js"]
}
```

## OAuth servers

Some hosted MCP servers (tavily, browserless) require OAuth. warpcode handles the full flow automatically:

```bash
node oauth-login.js tavily https://mcp.tavily.com/mcp/
```

This performs dynamic client registration + PKCE + a localhost callback listener. If you're already logged into the service in your browser, it completes with **zero clicks**. Tokens are stored in `oauth/` and **auto-refresh forever** — you never touch them again.

warpcode also picks up tokens already stored by Devin (`%APPDATA%/devin/mcp/oauth`) as a fallback.

## Auto-updates

```bash
node update.js
```

Updates dependencies (firecrawl-mcp, MCP SDK) with backup → smoke test → automatic rollback on failure. Safe to schedule — on Windows, create a silent VBS wrapper and register it as a weekly task:

```bat
:: run-update.vbs (one line, adjust paths)
CreateObject("Wscript.Shell").Run "cmd /c ""C:\Program Files\nodejs\node.exe"" ""C:\path\to\warpcode\update.js"" >> ""C:\path\to\warpcode\update.log"" 2>&1", 0, True

schtasks /create /tn WarpcodeAutoUpdate /tr "wscript.exe \"C:\path\to\warpcode\run-update.vbs\"" /sc weekly /d SUN /st 09:00
```

Note: the warpcode core itself is intentionally not auto-updated from upstream — upstream is abandoned and this fork carries critical patches.

## Security notice — read this

**warpcode is not a security sandbox.** Code passed to `exec` can run shell commands, read/write files, and make network requests with your user's full privileges. That is the point: it's a capability-batching tool for agents that already have those permissions (like Devin's built-in shell). Treat `exec` input with the same trust model you apply to your agent itself — do not expose it to untrusted prompt input.

## Credits

- Pattern: [Cloudflare — Code Mode](https://blog.cloudflare.com/code-mode/) · [Anthropic — Code Execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp)
- Original implementation: [EliFuzz/codemode-mcp](https://github.com/EliFuzz/codemode-mcp) (Apache-2.0) — warpcode is a fork with substantial modifications; see git history for details

## License

Apache-2.0 — same as upstream. Original copyright retained in `LICENSE`; modifications are documented and also Apache-2.0.
