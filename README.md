# Cloud PC Templates

Cloud PC Templates is a command-line tool for managing cloud PC configurations and AI operations.

## For sdk please visit: https://www.npmjs.com/package/cloud-pc-templates-sdk

## Installation

```bash
npm install -g cloud-pc-templates
```
## Video Tutorial

For a step-by-step guide on using Cloud PC Templates, watch this video tutorial:

[![Cloud PC Templates Tutorial](https://img.youtube.com/vi/XMF0K9R2rD0/0.jpg)](https://www.youtube.com/watch?v=XMF0K9R2rD0)

[Click here to watch on YouTube](https://www.youtube.com/watch?v=XMF0K9R2rD0)


## Usage

### Basic Commands

Display help information:
```bash
npx cloud-pc-templates
npx cloud-pc-templates help
npx cloud-pc-templates --help
```

### Launch Website

Open the Cloud PC Templates website in your default browser:
```bash
npx cloud-pc-templates launch
```

This command will open `https://cloud-pc-templates.com` in your browser.

### AI Operations

#### AI Login

The AI module provides login functionality for different cloud providers.

##### Unified Express Backend

The CLI first checks `http://localhost:3000/health` for the unified Express backend:

```bash
npm start
```
or
```bash
npx cloud-pc-templates ai login runBackend
```

When the Express backend is running, login and chat commands prefer it instead of running the Marketplace proxy services which each runs on distinct ports.

This mode is more user-friendly as a UI to enable each login mode is running at http://localhost:3000

- Login activates the matching route through `POST /api/routes/:id/enable`.
- DeepSeek, Hugging Face, Google Gemini, Ollama Cloud, and Sarvam require API keys; the CLI prompts for the key with masked input and enables the route.
- Ollama Local does not require an API key and enables the `ollamaoffline` route.
- API keys may also be supplied through the Express dashboard or environment variables.
- Chat model discovery and chat completions use the unified route prefixes on port `3000`.
- If the unified backend is unavailable, the CLI falls back to the existing separate Marketplace proxy ports.

Unified route mapping:

| Login mode | Unified route | Models endpoint | Chat endpoint |
|---|---|---|---|
| `huggingface` | `/huggingface` | `/huggingface/v1/models` | `/huggingface/v1/chat/completions` |
| `ollamacloud` | `/ollama` | `/ollama/v1/models` | `/ollama/v1/chat/completions` |
| `ollamalocal` | `/ollamaoffline` | `/ollamaoffline/v1/models` | `/ollamaoffline/v1/chat/completions` |
| `deepseek` | `/deepseek` | `/deepseek/v1/models` | `/deepseek/v1/chat/completions` |
| `sarvam` | `/sarvam` | `/sarvam/v1/models` | `/sarvam/v1/chat/completions` |
| `gemini` | `/gemini` | `/gemini/v1/models` | `/gemini/v1/chat/completions` |

##### MCP Agents Server

Start the MCP agents server on port 3029:

```bash
npm run start:mcp
```
or
```bash
npx cloud-pc-templates ai login runMCPAgents
```

The MCP server exposes the agent tools over HTTP at `http://localhost:3029/mcp`, which is the endpoint configured in `.kiro/settings/mcp.json` for Kiro IDE integration.

- If the server is already running, the command confirms it and prints the endpoints.
- If port 3029 is occupied by a different process, the command exits with an error rather than overwriting it.

**Example:**
```bash
$ npx cloud-pc-templates ai login runMCPAgents
✓ MCP agents server started
  - Health endpoint: http://localhost:3029/health
  - MCP endpoint: http://localhost:3029/mcp
```

##### Login Health

Check which login mode proxy ports are currently available:
```bash
npx cloud-pc-templates ai login health
```

**What it does:**
1. Checks `http://localhost:3000/health` to detect the unified Express backend.
2. When the backend is available, checks each unified route health prefix on port `3000`.
3. When the backend is unavailable, checks the existing Marketplace proxy ports.
4. Displays the endpoint status without starting a proxy or prompting for API keys.

**Unified ports and paths:**
- Hugging Face: `http://localhost:3000/huggingface/health`
- Ollama Cloud: `http://localhost:3000/ollama/health`
- Ollama Local: `http://localhost:3000/ollamaoffline/health`
- DeepSeek: `http://localhost:3000/deepseek/health`
- Sarvam: `http://localhost:3000/sarvam/health`
- Google Gemini: `http://localhost:3000/gemini/health`

**Marketplace fallback ports:**
- Hugging Face: `http://localhost:3003/health`
- Ollama Cloud: `http://localhost:3004/health`
- Ollama Local: `http://localhost:3005/health`
- DeepSeek: `http://localhost:3006/health`
- Sarvam: `http://localhost:3007/health`
- Google Gemini: `http://localhost:3008/health`

##### Ollama Cloud Login

Connect to Ollama Cloud:
```bash
npx cloud-pc-templates ai login loginMode ollamacloud
```

**What it does:**
1. If port `3000` is healthy, activates `/ollama` in the unified Express backend and prompts only if no API key is configured.
2. If port `3000` is unavailable, starts or checks the Ollama Cloud Marketplace proxy on port `3004`.

**Unified backend example:**
```bash
$ npx cloud-pc-templates ai login loginMode ollamacloud
Enter Ollama Cloud API Key: **************************
✓ Logged in
  - Unified Express backend: http://localhost:3000/ollama
```

**Marketplace fallback example:**
```bash
$ npx cloud-pc-templates ai login loginMode ollamacloud
Enter API Key: **************************
✓ Logged in
  - Endpoint checked: http://localhost:3004/health
```

##### Ollama Local Login

Connect to Ollama Local models:
```bash
npx cloud-pc-templates ai login loginMode ollamalocal
```

**What it does:**
1. Runs a wrapper service to connect to ollama local models

**Example (with Ollama running):**
```bash
$ npx cloud-pc-templates ai login loginMode ollamalocal
🔍 Checking if Ollama is running...
✓ Ollama is running on localhost:11434

🚀 Starting Ollama Offline Proxy...
✓ Logged in
  - Endpoint checked: http://localhost:3005/health
  - Ollama running on: localhost:11434
```

**Features:**
- No API key required
- Checks for local Ollama installation
- Helpful warnings with installation instructions
- Runs proxy on port 3005

##### Hugging Face Login

Connect to Hugging Face services:
```bash
npx cloud-pc-templates ai login loginMode huggingface
```

**What it does:**
1. Runs a wrapper service over huggingface cloud models and it requires huggingface api key

**Example:**
```bash
$ npx cloud-pc-templates ai login loginMode huggingface
Enter Hugging Face API Key: ****************************
✓ Logged in
  - Endpoint checked: http://localhost:3003/health
```

##### Google Gemini Login

Connect to Google Gemini:
```bash
npx cloud-pc-templates ai login loginMode gemini
```

The unified route uses `GEMINI_API_KEY` or `GOOGLE_API_KEY` when configured in the environment. Otherwise, the CLI prompts for the key and enables `/gemini`.

Gemini chat requests are OpenAI-compatible at the SDK-facing endpoint:
```text
/gemini/v1/chat/completions
```
The route translates OpenAI messages, temperature, top-p, stop, and token settings into Gemini `contents`, `systemInstruction`, and `generationConfig` payload fields.

#### AI Chat

List available chat login modes:
```bash
npx cloud-pc-templates ai chat
```

List models for one login mode:
```bash
npx cloud-pc-templates ai chat ollamalocal
```

Validate a model name and start interactive chat:
```bash
npx cloud-pc-templates ai chat ollamalocal qwen3:0.6b
```

**What it does:**
1. `ai chat` shows the currently supported login modes.
2. `ai chat <loginmode>` calls that login mode's `/v1/models` endpoint and lists model IDs from the response `data` array.
3. `ai chat <loginmode> <model-name>` checks that login mode's `/v1/models` endpoint and starts an interactive chat when the model exists.
4. Each question is sent to `/v1/chat/completions` with the full in-memory conversation history.
5. Enter `quit`, `exit`, `bye`, or `done` to leave interactive chat.

**Example model listing:**
```bash
$ npx cloud-pc-templates ai chat ollamalocal
Available models for ollamalocal:
Endpoint: http://localhost:3005/v1/models

  - qwen3:0.6b

Run: npx cloud-pc-templates ai chat ollamalocal <model-name>
```

**Example interactive chat:**
```bash
$ npx cloud-pc-templates ai chat ollamalocal qwen3:0.6b
✓ Model "qwen3:0.6b" is available for ollamalocal.

Interactive chat started for ollamalocal/qwen3:0.6b.
Type quit, exit, bye, or done to end.

You: HI
Assistant: Hi there! How can I assist you today? 😊
You: done
Chat ended.
```

#### AI Agents

Manage and explore available AI agents from the registry.

**Agent Registry URL:**
```
https://raw.githubusercontent.com/devashish234073/cloud-pc-templates-marketplace/refs/heads/main/JS-AGENTS/agent-registry.json
```

##### List All Agents

Display all available agents with their IDs, names, and ports:
```bash
npx cloud-pc-templates ai agents list
```

**Example output:**
```bash
$ npx cloud-pc-templates ai agents list

Available Agents

────────────────────────────────────────────────────────────────────────────────
ID: playwright connector
Name: Playwright Connector
Port: 3036
────────────────────────────────────────────────────────────────────────────────
ID: mysql connector
Name: MySQL Connector
Port: 3037
────────────────────────────────────────────────────────────────────────────────
ID: angular connector
Name: Angular Connector
Port: 3034
────────────────────────────────────────────────────────────────────────────────
```

##### Get Agent Details

Display complete information for a specific agent:
```bash
npx cloud-pc-templates ai agents "agent-id"
```

##### Start All Agents

Download, set up, and start all agents on a supported platform:

```bash
npx cloud-pc-templates ai agents startAllOn <platform>
```

**Supported platforms:**

| Platform  | Command | Description |
|-----------|---------|-------------|
| `linux`   | `npx cloud-pc-templates ai agents startAllOn linux` | Downloads and runs `setup_and_run.sh`. Requires `bash` and an Ubuntu/Debian-based system. |
| `android` | `npx cloud-pc-templates ai agents startAllOn android` | Downloads and runs `setup_and_run_in_termux.sh` for Termux on Android. Requires `bash`. |
| `docker`  | `npx cloud-pc-templates ai agents startAllOn docker` | Runs the pre-built Docker image `devashish234073/cloud-pc-templates-agents` with ports 3005–3100 and 4200 mapped. Requires `docker`. |

**Linux example:**
```bash
$ npx cloud-pc-templates ai agents startAllOn linux
✓ bash found. Downloading and running setup_and_run.sh...

==========================================
Cloud PC Templates Agents Setup
==========================================
...
```

**Docker example:**
```bash
$ npx cloud-pc-templates ai agents startAllOn docker
✓ docker found. Starting agents container...
```

> **Note:** If you are on an unsupported platform (e.g. Windows), use the `docker` option to run the agents via a container.

### Command Discovery

The CLI features intelligent command discovery. If you don't provide all required arguments, it shows available options:

```bash
$ npx cloud-pc-templates ai
Available options for: npx cloud-pc-templates ai

  login                - Login to AI service
  chat                 - List or validate AI chat models
  agents               - Manage AI agents

$ npx cloud-pc-templates ai login
Available options for: npx cloud-pc-templates ai login

  health              - Check available login mode ports
  runBackend          - Start the unified Express backend
  runMCPAgents        - Start the MCP agents server
  loginMode           - Specify login mode

$ npx cloud-pc-templates ai login loginMode
Available options for: npx cloud-pc-templates ai login loginMode

  huggingface         - Connect to Hugging Face
  ollamacloud         - Connect to Ollama Cloud
  ollamalocal         - Connect to Ollama Local
```
## Architecture

The project follows a modular handler-based architecture:

```
cloud-pc-templates/
├── index.js                 # Main entry point, command tree, and CLI routing
├── handlers/
│   ├── ollamacloud.js      # Ollama Cloud login functionality
│   ├── ollamalocal.js      # Ollama Local login functionality
│   ├── huggingface.js      # Hugging Face login functionality
│   ├── chat.js             # AI chat model listing and validation
│   ├── loginModes.js       # Shared login mode configuration
│   ├── loginHealth.js      # Login mode health checks
│   ├── agents.js           # AI agents registry management
│   ├── backend.js          # Unified Express backend launcher (port 3000)
│   ├── mcp.js              # MCP agents server launcher (port 3029)
│   └── launch.js           # Website launcher
├── package.json            # Project metadata and bin configuration
└── README.md               # This file
```
### Cross-Platform Support for the launch command
The launch command works on:
- macOS (uses `open` command)
- Linux (uses `xdg-open` command)
- Windows (uses `start` command)
- Android/Termux (uses `termux-open` with fallback to `xdg-open`)

### Health Check System
The login commands include automatic health checking:
- `ai login health` first checks `http://localhost:3000/health` for the unified Express backend
- When unified, it checks `/huggingface`, `/ollama`, `/ollamaoffline`, `/deepseek`, and `/sarvam` route health
- When unavailable, it checks the Marketplace proxy ports 3003 through 3007
- Login commands enable unified routes or validate the fallback proxy server before completing login
- API-key routes prompt with masked input when the unified route or fallback proxy needs a key
- Endpoint information is printed for debugging
- Proxy process output is shown when a login command starts a fallback service

### Chat Model Discovery
The chat command discovers models through the active login mode proxy:
- `ai chat` lists supported login modes from the shared login mode configuration
- When port `3000` is healthy, model discovery and completion use the corresponding `/huggingface`, `/ollama`, `/ollamaoffline`, `/deepseek`, or `/sarvam` prefix
- When port `3000` is unavailable, `ai chat <loginmode>` reads `http://localhost:<fallback-port>/v1/models`
- `ai chat <loginmode> <model-name>` validates the model and sends questions to the active mode's `/v1/chat/completions` endpoint

### Intelligent Command Discovery
The CLI provides helpful feedback when commands are incomplete:
- Shows available options at each level
- Supports `--help` flag at any point
- Clear, formatted output with descriptions

## Development

### File Structure
```
handlers/
├── chat.js                # AI chat model listing and validation
├── loginModes.js          # Shared login mode configuration
├── ollamacloud.js         # Ollama Cloud specific logic
├── loginHealth.js         # Login health check logic
└── launch.js              # Launch specific logic
```

Each handler is a separate module that can be:
- Independently tested
- Updated without affecting other modules
- Extended with new features
- Reused in other projects

### Quick Verification

Run the unit test suite before and after changes:

```bash
npm test
```

The suite covers login-mode mappings and fallback ports, provider route health and disabled-route behavior, API-key and local-route state, Sarvam model discovery, Ollama web-search validation, OpenAI-compatible model parsing, Gemini payload transformation, and Gemini response extraction.

### NPM Script

The project is configured with a binary entrypoint in `package.json`:

```json
{
  "bin": {
    "cloud-pc-templates": "index.js"
  }
}
```

This enables the `npx cloud-pc-templates` command globally.

## License

ISC

## Author

Devashish Priyadarshi
