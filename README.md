# Cloud PC Templates

CLI tool for managing cloud PC configurations and AI operations.

SDK: [cloud-pc-templates-sdk](https://www.npmjs.com/package/cloud-pc-templates-sdk)  
Tutorial(OLD): [Watch on YouTube](https://www.youtube.com/watch?v=XMF0K9R2rD0)

---

## Installation

```bash
npm install -g cloud-pc-templates
```

---

## Commands

### Help & Launch

```bash
npx cloud-pc-templates --help
npx cloud-pc-templates launch        # opens https://cloud-pc-templates.com
```

---

### AI Login

#### Start the unified Express backend (port 3000)
```bash
npx cloud-pc-templates ai login runBackend
```
UI available at `http://localhost:3000`. When running, all login and chat commands route through it instead of separate proxy ports.

<img width="1529" height="845" alt="image" src="https://github.com/user-attachments/assets/917d6f9a-b038-49ee-b9dd-52b096edbca3" />
This also has option to see all the llm interaction logs and a button to shutdown

#### Start the MCP agents server (port 3029)
```bash
npx cloud-pc-templates ai agents runMCPAgents
```
Exposes agent tools at `http://localhost:3029/mcp` for Kiro IDE, VS Code integrations see .vscode and .kiro folders.

For the agent interaction logs there is also a dashboard at http://localhost:3029/
<img width="1700" height="845" alt="image" src="https://github.com/user-attachments/assets/ea910e8c-a379-4920-8c53-4697a98e9df3" />
There's even a /files path that shows all the files in the public directory as it is this location where all the artifacts like java/node projects are created by the agents:
<img width="1700" height="845" alt="image" src="https://github.com/user-attachments/assets/285ca2b9-1fb9-4370-bc89-b07589314393" />

#### Check health of all login modes
```bash
npx cloud-pc-templates ai login health
```

#### Login to a provider
```bash
npx cloud-pc-templates ai login loginMode <provider>
```

| Provider | Command | API Key Required |
|---|---|---|
| Hugging Face | `loginMode huggingface` | Yes |
| Ollama Cloud | `loginMode ollamacloud` | Yes |
| Ollama Local | `loginMode ollamalocal` | No |
| DeepSeek | `loginMode deepseek` | Yes |
| Sarvam | `loginMode sarvam` | Yes |
| Google Gemini | `loginMode gemini` | Yes |

**Unified route mapping (port 3000):**

| Provider | Models | Chat |
|---|---|---|
| `huggingface` | `/huggingface/v1/models` | `/huggingface/v1/chat/completions` |
| `ollamacloud` | `/ollama/v1/models` | `/ollama/v1/chat/completions` |
| `ollamalocal` | `/ollamaoffline/v1/models` | `/ollamaoffline/v1/chat/completions` |
| `deepseek` | `/deepseek/v1/models` | `/deepseek/v1/chat/completions` |
| `sarvam` | `/sarvam/v1/models` | `/sarvam/v1/chat/completions` |
| `gemini` | `/gemini/v1/models` | `/gemini/v1/chat/completions` |

**Fallback ports** (when port 3000 is unavailable): HuggingFace `3003`, Ollama Cloud `3004`, Ollama Local `3005`, DeepSeek `3006`, Sarvam `3007`, Gemini `3008`.

---

### AI Chat

```bash
npx cloud-pc-templates ai chat                          # list providers
npx cloud-pc-templates ai chat ollamalocal              # list models
npx cloud-pc-templates ai chat ollamalocal qwen3:0.6b   # start chat
```

Type `quit`, `exit`, `bye`, or `done` to end a session.

---

### AI Agents

```bash
npx cloud-pc-templates ai agents list               # list all agents
npx cloud-pc-templates ai agents "<agent-id>"       # agent details
npx cloud-pc-templates ai agents startAllOn <platform>
npx cloud-pc-templates ai agents runMCPAgents       # start MCP agents server
npx cloud-pc-templates ai agents stopMCPAgents      # stop MCP agents server
```

| Platform | Description |
|---|---|
| `linux` | Runs `setup_and_run.sh` — requires bash + Ubuntu/Debian |
| `android` | Runs `setup_and_run_in_termux.sh` for Termux |
| `docker` | Runs `devashish234073/cloud-pc-templates-agents` with ports 3005–3100 and 4200 mapped |

> On Windows, use the `docker` option.

---

## Architecture

```
cloud-pc-templates/
├── index.js
├── handlers/
│   ├── ollamacloud.js
│   ├── ollamalocal.js
│   ├── huggingface.js
│   ├── chat.js
│   ├── loginModes.js
│   ├── loginHealth.js
│   ├── agents.js
│   ├── backend.js
│   ├── mcp.js
│   └── launch.js
├── express-backend/
│   └── server.js
└── package.json
```

The `launch` command supports macOS (`open`), Linux (`xdg-open`), Windows (`start`), and Android/Termux (`termux-open`).

---

## Development

```bash
npm start            # start Express backend on port 3000
npm run start:mcp    # start MCP server on port 3029
npm test             # run unit tests
```

Tests cover login-mode mappings, provider route health, API-key state, model discovery, Gemini payload transformation, and more.

---

## License

ISC — [Devashish Priyadarshi](https://github.com/devashish234073)
