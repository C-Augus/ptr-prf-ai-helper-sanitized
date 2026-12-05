// Cliente mínimo do protocolo Realtime GA. Conecta ao proxy /realtime do nosso servidor,
// que injeta o roteiro e as credenciais antes de repassar ao Azure OpenAI.

export type ServerEvent =
  | { type: "session.updated" }
  | { type: "response.created"; response: { id: string } }
  | { type: "response.done"; response: { id: string; status: string } }
  | {
      type: "response.output_item.added";
      response_id: string;
      item: { id: string; type: string; role?: string };
    }
  | {
      type:
        | "response.output_audio.delta"
        | "response.output_audio_transcript.delta"
        | "response.output_text.delta";
      response_id: string;
      item_id: string;
      delta: string;
    }
  | { type: "input_audio_buffer.committed"; item_id: string }
  | {
      type: "conversation.item.input_audio_transcription.completed";
      item_id: string;
      transcript: string;
    }
  | { type: "conversation.item.input_audio_transcription.failed"; item_id: string }
  | { type: "error"; error: { type: string; code?: string; message: string } };

export class RealtimeSession {
  private ws: WebSocket | null = null;

  constructor(
    private readonly onEvent: (event: ServerEvent) => void,
    private readonly onClose: () => void
  ) {}

  // Resolve quando o servidor confirma a sessão configurada com o roteiro
  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const protocol = window.location.protocol === "https:" ? "wss" : "ws";
      const ws = new WebSocket(`${protocol}://${window.location.host}/realtime`);
      let ready = false;
      this.ws = ws;

      ws.onmessage = (message) => {
        const event = JSON.parse(message.data) as ServerEvent;
        if (!ready) {
          if (event.type === "session.updated") {
            ready = true;
            resolve();
          } else if (event.type === "error") {
            reject(new Error(event.error.message));
            ws.close();
            return;
          }
        }
        this.onEvent(event);
      };
      ws.onclose = () => {
        this.ws = null;
        if (!ready) reject(new Error("Conexão com o agente encerrada"));
        this.onClose();
      };
    });
  }

  send(event: { type: string; [key: string]: unknown }) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(event));
    }
  }

  sendAudio(chunk: Uint8Array) {
    this.send({ type: "input_audio_buffer.append", audio: toBase64(chunk) });
  }

  close() {
    this.ws?.close();
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function fromBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
