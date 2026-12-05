# PRF – AI Self-Service (Voice-Based eDAT)

A real-time voice agent that guides users through filing a traffic accident declaration (eDAT) by following a fixed script ([server/prompt.mjs](server/prompt.mjs)). There is no knowledge base: the agent's behavior is defined entirely by the script. For demonstration purposes.

## Architecture

```
Browser (statically exported Next.js app)
   │  PCM16 audio at 24 kHz + turn controls (push-to-talk)
   ▼
Container App  ── server/server.mjs
   │  • serves the static frontend (./out)
   │  • WebSocket /realtime: injects the script, voice, and transcription settings
   │    and forwards events to Azure OpenAI
   │  • authenticates using managed identity (no keys in the browser or server)
   ▼
Azure OpenAI (eastus2) ── Realtime GA API /openai/v1/realtime
   • gpt-realtime-2.1          → voice conversation
   • gpt-4o-mini-transcribe    → user speech transcription
```

The server only forwards audio and turn events from the browser to the model (`input_audio_buffer.*`, `response.create`, and `response.cancel`). This prevents the client from replacing the script.

### Why the previous version stopped working

- Azure retired the `gpt-4o-realtime-preview` model, leaving its deployments `Disabled`.
- The *preview* protocol (`/openai/realtime?api-version=2024-10-01-preview`, used by `rt-client` 0.5) was replaced by the GA API (`/openai/v1/realtime`). It changes the session format (`session.type`, `audio.input`/`audio.output`) and event names (`response.output_audio.delta`, `response.output_audio_transcript.delta`, etc.).
- The API key was embedded in the browser bundle (`NEXT_PUBLIC_API_KEY`). Authentication now takes place on the server using managed identity.

## Deployment (azd)

Prerequisites: [Azure Developer CLI](https://aka.ms/azd) and Owner access to the resource group. Docker is not required locally because the image is built in ACR.

```bash
azd auth login
azd env new <environment-name> --subscription <SUBSCRIPTION_ID> --location eastus
azd env set AZURE_RESOURCE_GROUP <resource-group-name>
azd up
```

Once deployment finishes, `azd` displays the public URL (`WEB_URI`). Deployment is scoped to the resource group, which must already exist.

Resources created in the resource group: Log Analytics, Container Registry (Basic), Container Apps Environment + Container App, managed identity, and Azure OpenAI (in `eastus2`, because `eastus` does not offer the realtime models).

### Configuration (`azd env set NAME value`, then `azd provision`)

| Variable | Default | Purpose |
|---|---|---|
| `AZURE_OPENAI_LOCATION` | `eastus2` | Azure OpenAI region (`eastus2` or `swedencentral`) |
| `AZURE_OPENAI_REALTIME_MODEL` / `_VERSION` | `gpt-realtime-2.1` / `2026-07-07` | Conversation model |
| `AZURE_OPENAI_REALTIME_DEPLOYMENT_CAPACITY` | `10` | Realtime deployment capacity |
| `AZURE_OPENAI_TRANSCRIPTION_MODEL` / `_VERSION` | `gpt-4o-mini-transcribe` / `2025-12-15` | User speech transcription |
| `AZURE_OPENAI_REALTIME_VOICE` | `marin` | Agent voice (`cedar` is the male alternative) |
| `AZURE_CONTAINER_APP_MIN_REPLICAS` | `1` | `0` reduces costs, with a cold start on the first request |
| `NEXT_PUBLIC_REDIRECT_URL` | (empty) | URL to redirect the user to at the end of the script (e.g., a D-ID avatar agent). Read at frontend build time |

Models are retired periodically. Check the [retirement schedule](https://learn.microsoft.com/azure/foundry/openai/concepts/model-retirement-schedule) and update the model using the variables above when needed.

## Local Development

```bash
npm install
azd env get-values > .env   # endpoint and deployment names (see .env.example)
npm run build              # generates ./out
npm start                  # http://localhost:3000
```

Locally, the server authenticates using the `azd auth login` session. Provisioning grants your user the *Cognitive Services OpenAI User* role on Azure OpenAI. `npm run dev` starts only the frontend (without `/realtime`).

## Project Structure

```
server/server.mjs      # HTTP server + /realtime WebSocket proxy
server/prompt.mjs      # agent script
src/app/chat-interface.tsx
src/lib/realtime.ts    # Realtime GA protocol client (via proxy)
src/lib/audio.ts       # PCM16 audio capture and playback at 24 kHz
public/audio-processor.js
infra/                # Bicep (resource group scope)
azure.yaml
```
