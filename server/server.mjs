// Servidor do agente: entrega o front estático (gerado por `next build` em ./out) e faz a ponte
// do WebSocket /realtime com a API Realtime GA do Azure OpenAI. As credenciais e o roteiro
// ficam aqui no servidor; o navegador só envia áudio e comandos de turno.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { DefaultAzureCredential, ManagedIdentityCredential } from "@azure/identity";
import { WebSocket, WebSocketServer } from "ws";
import { prompt } from "./prompt.mjs";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const staticDir = join(rootDir, "out");

// Em desenvolvimento as variáveis vêm do .env gerado com `azd env get-values > .env`
try {
  process.loadEnvFile(join(rootDir, ".env"));
} catch {
  // sem .env: variáveis já estão no ambiente (Container App)
}

const port = Number(process.env.PORT ?? 3000);
const endpoint = requireEnv("AZURE_OPENAI_ENDPOINT").replace(/\/+$/, "");
const realtimeDeployment = requireEnv("AZURE_OPENAI_REALTIME_DEPLOYMENT");
const transcriptionDeployment = requireEnv("AZURE_OPENAI_TRANSCRIPTION_DEPLOYMENT");
const voice = process.env.AZURE_OPENAI_REALTIME_VOICE || "alloy";
const tokenScope = "https://cognitiveservices.azure.com/.default";

const credential = process.env.AZURE_CLIENT_ID
  ? new ManagedIdentityCredential({ clientId: process.env.AZURE_CLIENT_ID })
  : new DefaultAzureCredential();

const realtimeUrl =
  endpoint.replace(/^http/, "ws") + "/openai/v1/realtime?model=" + encodeURIComponent(realtimeDeployment);

const sessionUpdate = JSON.stringify({
  type: "session.update",
  session: {
    type: "realtime",
    instructions: prompt,
    output_modalities: ["audio"],
    audio: {
      input: {
        format: { type: "audio/pcm", rate: 24000 },
        transcription: {
          model: transcriptionDeployment,
          language: "pt",
          prompt: "Transcreva com precisão falas em português do Brasil.",
        },
        // Push-to-talk: o navegador faz o commit do áudio e o servidor não detecta turnos sozinho
        turn_detection: null,
      },
      output: {
        format: { type: "audio/pcm", rate: 24000 },
        voice,
      },
    },
  },
});

// Só estes eventos do navegador chegam ao modelo; instruções e ferramentas não podem ser trocadas pelo cliente
const allowedClientEvents = new Set([
  "input_audio_buffer.append",
  "input_audio_buffer.commit",
  "input_audio_buffer.clear",
  "response.create",
  "response.cancel",
]);

function requireEnv(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`Variável de ambiente obrigatória ausente: ${name}`);
    process.exit(1);
  }
  return value;
}

function filterClientEvent(raw) {
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!allowedClientEvents.has(event?.type)) return null;
  if (event.type === "response.create") return JSON.stringify({ type: "response.create" });
  return raw;
}

async function bridge(client) {
  const pending = [];
  let upstream = null;

  client.on("message", (data, isBinary) => {
    if (isBinary) return;
    const message = filterClientEvent(data.toString());
    if (!message) return;
    if (upstream?.readyState === WebSocket.OPEN) upstream.send(message);
    else pending.push(message);
  });
  client.on("close", () => upstream?.close());

  let token;
  try {
    ({ token } = await credential.getToken(tokenScope));
  } catch (error) {
    console.error("Falha ao obter token do Azure OpenAI:", error.message);
    client.close(1011, "Falha de autenticação");
    return;
  }
  if (client.readyState !== WebSocket.OPEN) return;

  upstream = new WebSocket(realtimeUrl, { headers: { Authorization: `Bearer ${token}` } });

  upstream.on("open", () => {
    upstream.send(sessionUpdate);
    for (const message of pending.splice(0)) upstream.send(message);
  });
  upstream.on("message", (data) => {
    const text = data.toString();
    if (text.slice(0, 40).includes('"error"')) console.error("Erro do Azure OpenAI:", text);
    if (client.readyState === WebSocket.OPEN) client.send(text);
  });
  upstream.on("unexpected-response", (_request, response) => {
    let body = "";
    response.on("data", (chunk) => (body += chunk));
    response.on("end", () => {
      console.error(`Azure OpenAI recusou a conexão (${response.statusCode}): ${body}`);
      client.close(1011, "Azure OpenAI indisponível");
    });
  });
  upstream.on("error", (error) => {
    console.error("Erro no WebSocket do Azure OpenAI:", error.message);
    client.close(1011, "Erro no Azure OpenAI");
  });
  upstream.on("close", () => {
    if (client.readyState === WebSocket.OPEN) client.close(1000);
  });
}

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

async function resolveStaticFile(pathname) {
  const candidates = pathname.endsWith("/")
    ? [pathname + "index.html"]
    : [pathname, pathname + ".html"];
  for (const candidate of candidates) {
    const filePath = resolve(staticDir, "." + candidate);
    if (!filePath.startsWith(staticDir + sep)) continue;
    const info = await stat(filePath).catch(() => null);
    if (info?.isFile()) return filePath;
  }
  return null;
}

const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url ?? "/", "http://localhost");
  if (pathname === "/healthz") {
    response.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
    return;
  }
  try {
    const filePath = await resolveStaticFile(decodeURIComponent(pathname));
    const status = filePath ? 200 : 404;
    const file = filePath ?? join(staticDir, "404.html");
    response.writeHead(status, {
      "Content-Type": contentTypes[extname(file)] ?? "application/octet-stream",
      "Cache-Control": pathname.startsWith("/_next/static/") ? "public, max-age=31536000, immutable" : "no-cache",
    });
    response.end(await readFile(file));
  } catch (error) {
    console.error("Erro ao servir", pathname, error.message);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
});

const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (request, socket, head) => {
  const { pathname } = new URL(request.url ?? "/", "http://localhost");
  if (pathname !== "/realtime") {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(request, socket, head, (client) => bridge(client));
});

server.listen(port, () => {
  console.log(`Servidor ouvindo em http://localhost:${port} (deployment ${realtimeDeployment})`);
});
