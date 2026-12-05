"use client";

import React, { useState, useRef, useEffect } from "react";
import { Loader2, Mic, MicOff, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AudioHandler } from "@/lib/audio";
import { RealtimeSession, ServerEvent, fromBase64 } from "@/lib/realtime";

// Blindagem de exibição: o modelo às vezes ecoava a fala do usuário como "Transcrição: ..."
const echoedTranscript = /(^|\n)\s*Transcri[çc][ãa]o\s*:\s*(“[^”]*”?|"[^"]*"?|[^\n]*)\s*/gi;

interface Message {
  id?: string;
  type: "user" | "assistant" | "status";
  content: string;
}

const ChatInterface = () => {
  const [messages, setMessages] = useState<Message[]>([
    {
      content:
        "Olá! Eu sou a Assistente da Polícia Rodoviária Federal, e estou aqui para registrar sua Declaração de Acidente de Trânsito. Por favor, como eu poderia chamá-lo(a)?",
      type: "assistant",
    },
  ]);
  const [isRecording, setIsRecording] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const sessionRef = useRef<RealtimeSession | null>(null);
  const audioHandlerRef = useRef<AudioHandler | null>(null);
  // Resposta que está tocando; áudio e texto de respostas canceladas que ainda chegam são descartados
  const activeResponseIdRef = useRef<string | null>(null);
  const isTogglingRef = useRef(false);

  const updateMessage = (id: string, update: (content: string) => string) => {
    setMessages((prevMessages) =>
      prevMessages.map((message) =>
        message.id === id
          ? { ...message, content: update(message.content) }
          : message
      )
    );
  };

  const handleServerEvent = (event: ServerEvent) => {
    switch (event.type) {
      case "response.created":
        activeResponseIdRef.current = event.response.id;
        audioHandlerRef.current?.startStreamingPlayback();
        break;
      case "response.done":
        if (activeResponseIdRef.current === event.response.id) {
          activeResponseIdRef.current = null;
        }
        break;
      case "response.output_item.added":
        if (event.response_id !== activeResponseIdRef.current) break;
        if (event.item.type === "message" && event.item.role === "assistant") {
          setMessages((prevMessages) => [
            ...prevMessages,
            { id: event.item.id, type: "assistant", content: "" },
          ]);
        }
        break;
      case "response.output_audio_transcript.delta":
      case "response.output_text.delta":
        if (event.response_id !== activeResponseIdRef.current) break;
        updateMessage(event.item_id, (content) => content + event.delta);
        break;
      case "response.output_audio.delta":
        if (event.response_id !== activeResponseIdRef.current) break;
        audioHandlerRef.current?.playChunk(fromBase64(event.delta));
        break;
      case "input_audio_buffer.committed":
        // A fala entra na conversa antes da resposta; o texto chega quando a transcrição termina
        setMessages((prevMessages) => [
          ...prevMessages,
          { id: event.item_id, type: "user", content: "…" },
        ]);
        sessionRef.current?.send({ type: "response.create" });
        break;
      case "conversation.item.input_audio_transcription.completed":
        updateMessage(event.item_id, () => event.transcript.trim() || "…");
        break;
      case "conversation.item.input_audio_transcription.failed":
        updateMessage(event.item_id, () => "(não foi possível transcrever)");
        break;
      case "error":
        console.error("Realtime error:", event.error);
        break;
    }
  };

  const handleSessionClosed = () => {
    try {
      audioHandlerRef.current?.stopRecording();
    } catch {
      // não estava gravando
    }
    sessionRef.current = null;
    activeResponseIdRef.current = null;
    setIsConnected(false);
    setIsRecording(false);
  };

  const connect = async () => {
    const session = new RealtimeSession(handleServerEvent, handleSessionClosed);
    await session.connect();
    sessionRef.current = session;
    setIsConnected(true);
  };

  const disconnect = () => {
    sessionRef.current?.close();
    sessionRef.current = null;
  };

  const handleRefresh = () => {
    window.location.reload();
  };

  const toggleRecording = async () => {
    // Evita que um clique duplo abra duas sessões ou faça dois commits
    if (isTogglingRef.current) return;
    isTogglingRef.current = true;
    try {
      await toggleRecordingOnce();
    } finally {
      isTogglingRef.current = false;
    }
  };

  const toggleRecordingOnce = async () => {
    if (!isRecording) {
      try {
        if (!sessionRef.current) {
          setIsConnecting(true);
          await connect();
        }

        if (!audioHandlerRef.current) {
          audioHandlerRef.current = new AudioHandler();
          await audioHandlerRef.current.initialize();
        }

        // O usuário pode interromper o agente a qualquer momento
        audioHandlerRef.current.stopStreamingPlayback();
        if (activeResponseIdRef.current) {
          sessionRef.current?.send({ type: "response.cancel" });
          activeResponseIdRef.current = null;
        }
        sessionRef.current?.send({ type: "input_audio_buffer.clear" });

        await audioHandlerRef.current.startRecording((chunk) => {
          sessionRef.current?.sendAudio(chunk);
        });
        setIsRecording(true);
      } catch (error) {
        console.error("Failed to start recording:", error);
      } finally {
        setIsConnecting(false);
      }
    } else if (audioHandlerRef.current) {
      try {
        await new Promise((resolve) => setTimeout(resolve, 500));
        audioHandlerRef.current.stopRecording();
        // Ao confirmar o commit, o servidor responde com input_audio_buffer.committed e pedimos a resposta
        sessionRef.current?.send({ type: "input_audio_buffer.commit" });
        setIsRecording(false);
      } catch (error) {
        console.error("Failed to stop recording:", error);
      }
    }
  };

  useEffect(() => {
    const initAudioHandler = async () => {
      const handler = new AudioHandler();
      await handler.initialize();
      audioHandlerRef.current = handler;
    };

    initAudioHandler().catch(console.error);

    return () => {
      disconnect();
      audioHandlerRef.current?.close().catch(console.error);
    };
  }, []);

  const messagesContainerRef = useRef<HTMLDivElement | null>(null);

  // Rola só a caixa de mensagens; scrollIntoView rolava a página inteira e escondia o cabeçalho
  useEffect(() => {
    const container = messagesContainerRef.current;
    container?.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    if (messages[messages.length - 1]?.content?.includes("será redirecionad")) {
      setTimeout(() => {
        // URL do agente de avatar (ex.: link de compartilhamento do D-ID), definida em NEXT_PUBLIC_REDIRECT_URL
        const redirectUrl = process.env.NEXT_PUBLIC_REDIRECT_URL;
        if (redirectUrl) window.location.href = redirectUrl;
      }, 4000);
    }
  }, [messages]);

  return (
    <div className="flex flex-col h-dvh overflow-hidden bg-[#F8F8F8] text-[#333000]">
      <header className="shrink-0 bg-[#000D4B] flex flex-row text-white w-full h-[60px] place-content-between text-lg sm:text-[28px] items-center shadow-md">
        <div className="w-[150px] px-6 h-[60px] flex items-center">
          <span className="font-semibold tracking-wider">PRF</span>
        </div>
        <p className="mr-6 tracking-wider">
          Auto<span className="font-semibold">Atendimento</span>com
          <span className="font-semibold">IA</span>
        </p>
      </header>

      {/* Área central: ocupa o espaço que sobra e só a lista de mensagens rola */}
      <main className="flex flex-col flex-1 min-h-0 w-full items-center px-4 py-4 gap-4 [@media(max-height:700px)]:py-2 [@media(max-height:700px)]:gap-2">
        <h1 className="shrink-0 text-center font-semibold text-[#272D78] tracking-wider leading-tight text-[26px] sm:text-[34px] [@media(min-height:900px)]:text-[40px] [@media(max-height:560px)]:hidden">
          Fale com a nossa <br />
          Inteligência Artificial!
        </h1>

        <section className="flex flex-col flex-1 min-h-0 w-full max-w-[720px] bg-white shadow-md rounded-[14px]">
          <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-2 border-b border-slate-200">
            <h2 className="text-xl sm:text-2xl font-light text-[#272D78] tracking-wider">
              Registrar eDAT
            </h2>
            <Button
              className="h-9 w-9 !p-1 text-slate-400 hover:text-[#272D78] hover:bg-slate-100"
              variant={"ghost"}
              disabled={!isConnected}
              onClick={handleRefresh}
              aria-label="Reiniciar atendimento"
              title="Reiniciar atendimento"
            >
              <RotateCw className="h-5 w-5" strokeWidth={2.5} />
            </Button>
          </div>
          <div
            ref={messagesContainerRef}
            className="flex flex-col flex-1 min-h-0 overflow-y-auto p-4"
          >
            {messages.map((message, index) => (
              <div
                key={index}
                className={`mb-4 p-3 rounded-md whitespace-pre-line ${
                  message.type === "user"
                    ? "bg-[#0074B0] text-white ml-auto max-w-[80%] shadow-sm"
                    : "bg-white mr-auto max-w-[80%] border-[1px] border-gray-300 shadow-sm"
                }`}
              >
                {message.type === "assistant"
                  ? message.content.replace(echoedTranscript, "$1")
                  : message.content}
              </div>
            ))}
          </div>
        </section>

        <Button
          onClick={toggleRecording}
          className={`shrink-0 h-12 w-60 rounded-md ${isRecording ? "bg-[#D32F2F] hover:bg-[#D32F2F]" : "bg-[#0074B0] hover:bg-[#0074B0]"} shadow-sm`}
          aria-label={isRecording ? "Parar gravação" : "Começar gravação"}
          disabled={isConnecting}
        >
          {isConnecting ? (
            <>
              <Loader2 className="animate-spin" />{" "}
            </>
          ) : isRecording ? (
            <MicOff className="h-8 w-8 text-white" strokeWidth={2.5} />
          ) : (
            <Mic className="h-8 w-8 text-white" strokeWidth={2.5} />
          )}
        </Button>
      </main>

      <footer className="shrink-0 w-full bg-white shadow-md text-slate-400 text-sm">
        <div className="bg-[#000D4B] text-white/90 text-center py-1.5">
          Criado com Azure OpenAI
        </div>
      </footer>
    </div>
  );
};

export default ChatInterface;
