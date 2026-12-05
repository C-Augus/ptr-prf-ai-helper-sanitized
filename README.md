# PRF – Autoatendimento com IA (eDAT por voz)

Agente de voz em tempo real que conduz o registro da Declaração de Acidente de Trânsito (eDAT) seguindo um roteiro fixo ([server/prompt.mjs](server/prompt.mjs)). Não há base de conhecimento: o comportamento vem inteiramente do roteiro. Uso demonstrativo.

## Arquitetura

```
Navegador (Next.js exportado estático)
   │  áudio PCM16 24 kHz + comandos de turno (push-to-talk)
   ▼
Container App  ── server/server.mjs
   │  • entrega o front estático (./out)
   │  • WebSocket /realtime: injeta roteiro, voz e transcrição e repassa ao Azure OpenAI
   │  • autentica com managed identity (sem chaves no navegador nem no servidor)
   ▼
Azure OpenAI (eastus2) ── API Realtime GA /openai/v1/realtime
   • gpt-realtime-2.1          → conversa por voz
   • gpt-4o-mini-transcribe    → transcrição da fala do usuário
```

O servidor só repassa ao modelo os eventos de áudio e turno vindos do navegador (`input_audio_buffer.*`, `response.create` e `response.cancel`). Assim, o cliente não consegue trocar o roteiro.

### Por que a versão anterior parou

- O modelo `gpt-4o-realtime-preview` foi aposentado pela Azure, e deployments com ele ficam `Disabled`.
- O protocolo *preview* (`/openai/realtime?api-version=2024-10-01-preview`, usado pelo `rt-client` 0.5) foi substituído pela API GA (`/openai/v1/realtime`). Ela muda o formato da sessão (`session.type`, `audio.input`/`audio.output`) e o nome dos eventos (`response.output_audio.delta`, `response.output_audio_transcript.delta` etc.).
- A API key ia embutida no bundle do navegador (`NEXT_PUBLIC_API_KEY`). Agora a autenticação é por managed identity, feita no servidor.

## Deploy (azd)

Pré-requisitos: [Azure Developer CLI](https://aka.ms/azd) e acesso de Owner no grupo de recursos. Não precisa de Docker local, porque o build da imagem roda no ACR.

```bash
azd auth login
azd env new <nome-do-ambiente> --subscription <SUBSCRIPTION_ID> --location eastus
azd env set AZURE_RESOURCE_GROUP <nome-do-resource-group>
azd up
```

Ao final, o `azd` mostra a URL pública (`WEB_URI`). O deploy é feito no escopo do grupo de recursos, que já precisa existir.

Recursos criados no RG: Log Analytics, Container Registry (Basic), Container Apps Environment + Container App, identidade gerenciada e Azure OpenAI (em `eastus2`, porque `eastus` não oferece os modelos realtime).

### Configuração (`azd env set NOME valor`, depois `azd provision`)

| Variável | Padrão | Uso |
|---|---|---|
| `AZURE_OPENAI_LOCATION` | `eastus2` | Região do Azure OpenAI (`eastus2` ou `swedencentral`) |
| `AZURE_OPENAI_REALTIME_MODEL` / `_VERSION` | `gpt-realtime-2.1` / `2026-07-07` | Modelo de conversa |
| `AZURE_OPENAI_REALTIME_DEPLOYMENT_CAPACITY` | `10` | Capacidade do deployment realtime |
| `AZURE_OPENAI_TRANSCRIPTION_MODEL` / `_VERSION` | `gpt-4o-mini-transcribe` / `2025-12-15` | Transcrição da fala do usuário |
| `AZURE_OPENAI_REALTIME_VOICE` | `marin` | Voz do agente (`cedar` é a alternativa masculina) |
| `AZURE_CONTAINER_APP_MIN_REPLICAS` | `1` | `0` reduz custo, com cold start no primeiro acesso |
| `NEXT_PUBLIC_REDIRECT_URL` | (vazio) | URL para onde o usuário é redirecionado ao fim do roteiro (ex.: agente de avatar D-ID). Lida no build do front |

Os modelos são aposentados periodicamente. Confira a [agenda de aposentadoria](https://learn.microsoft.com/azure/foundry/openai/concepts/model-retirement-schedule) e, quando for preciso, troque o modelo pelas variáveis acima.

## Desenvolvimento local

```bash
npm install
azd env get-values > .env   # endpoint e nomes dos deployments (veja .env.example)
npm run build               # gera ./out
npm start                   # http://localhost:3000
```

Localmente, o servidor autentica com a sessão do `azd auth login`. O provisionamento dá ao seu usuário o papel *Cognitive Services OpenAI User* no Azure OpenAI. `npm run dev` sobe só a interface (sem o `/realtime`).

## Estrutura

```
server/server.mjs      # servidor HTTP + proxy WebSocket /realtime
server/prompt.mjs      # roteiro do agente
src/app/chat-interface.tsx
src/lib/realtime.ts    # cliente do protocolo Realtime GA (via proxy)
src/lib/audio.ts       # captura e reprodução PCM16 24 kHz
public/audio-processor.js
infra/                 # Bicep (escopo de grupo de recursos)
azure.yaml
```
