"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  LiveAvatarContextProvider,
  useLiveAvatarContext,
  useSession,
} from "../liveavatar";
import { SessionState, RoomEvent } from "@heygen/liveavatar-web-sdk";

const WAYNE_LABELS = ["Wayne 1", "Wayne 2", "Wayne 3"];

const TRACK_URLS = [
  "/acapella/track1.mp3",
  "/acapella/track2.mp3",
  "/acapella/track3.mp3",
];

type AgentInfo = {
  id: string;
  label: string;
  agentId?: string;
  wsUrl?: string;
  status: "adding" | "added" | "error";
  error?: string;
};

async function audioFileToPcmBase64(url: string): Promise<string> {
  const resp = await fetch(url);
  const arrayBuf = await resp.arrayBuffer();
  const ctx = new AudioContext({ sampleRate: 24000 });
  const decoded = await ctx.decodeAudioData(arrayBuf);
  const float32 = decoded.getChannelData(0);
  const pcm16 = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    pcm16[i] = Math.max(
      -32768,
      Math.min(32767, Math.round(float32[i]! * 32767)),
    );
  }
  const bytes = new Uint8Array(pcm16.buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++)
    binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

function sendAudioOverWs(ws: WebSocket, base64Audio: string): void {
  // Split base64 string into chunks the same way the SDK does:
  // splitPcm24kStringToChunks uses 960-char slices of the input string
  const bytesPerChunk = 960;
  const eventId = crypto.randomUUID();
  for (let i = 0; i < base64Audio.length; i += bytesPerChunk) {
    ws.send(
      JSON.stringify({
        type: "agent.speak",
        event_id: eventId,
        audio: base64Audio.slice(i, i + bytesPerChunk),
      }),
    );
  }
  ws.send(
    JSON.stringify({
      type: "agent.speak_end",
      event_id: eventId,
    }),
  );
}

const AcapellaSessionComponent: React.FC<{
  onSessionStopped: () => void;
}> = ({ onSessionStopped }) => {
  const {
    sessionState,
    isStreamReady,
    startSession,
    stopSession,
    attachElement,
  } = useSession();
  const { sessionRef, connectionQuality } = useLiveAvatarContext();

  const videoRef = useRef<HTMLVideoElement>(null);

  // Multi-avatar state
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [agentParticipants, setAgentParticipants] = useState<string[]>([]);
  const agentVideoRefs = useRef<Map<string, HTMLVideoElement>>(new Map());
  const pendingTracks = useRef<Map<string, any[]>>(new Map());
  const agentsRef = useRef<AgentInfo[]>([]);
  const agentsAddedRef = useRef(false);

  // Agent WebSocket connections (one per added agent)
  const agentWsRefs = useRef<Map<string, WebSocket>>(new Map());

  // Audio state
  const [playing, setPlaying] = useState(false);
  const [audioLoaded, setAudioLoaded] = useState(false);
  const [mutedWaynes, setMutedWaynes] = useState([false, false, false]);
  const pcmDataRef = useRef<string[]>([]);

  useEffect(() => {
    agentsRef.current = agents;
  }, [agents]);

  // Open a WebSocket for each added agent that has a wsUrl
  useEffect(() => {
    for (const agent of agents) {
      if (
        agent.status === "added" &&
        agent.agentId &&
        agent.wsUrl &&
        !agentWsRefs.current.has(agent.agentId)
      ) {
        console.log(
          `[Acapella] Opening WebSocket for ${agent.label}:`,
          agent.wsUrl,
        );
        const ws = new WebSocket(agent.wsUrl);
        ws.onopen = () =>
          console.log(`[Acapella] WebSocket open for ${agent.label}`);
        ws.onerror = (e) =>
          console.error(`[Acapella] WebSocket error for ${agent.label}:`, e);
        ws.onclose = () =>
          console.log(`[Acapella] WebSocket closed for ${agent.label}`);
        agentWsRefs.current.set(agent.agentId, ws);
      }
    }
  }, [agents]);

  // Cleanup agent WebSockets on unmount
  useEffect(() => {
    return () => {
      for (const [, ws] of agentWsRefs.current) {
        ws.close();
      }
      agentWsRefs.current.clear();
    };
  }, []);

  // Suppress disconnect while add-agent calls are in flight
  useEffect(() => {
    if (!sessionRef.current) return;
    const anyAdding = agents.some((a) => a.status === "adding");
    sessionRef.current.suppressDisconnect = anyAdding;
  }, [agents, sessionRef]);

  // Start the SDK session when component mounts
  useEffect(() => {
    if (sessionState === SessionState.INACTIVE) {
      startSession();
    }
  }, [startSession, sessionState]);

  // Attach video when stream is ready
  useEffect(() => {
    if (isStreamReady && videoRef.current) {
      attachElement(videoRef.current);
    }
  }, [attachElement, isStreamReady]);

  // Handle disconnect
  useEffect(() => {
    if (sessionState === SessionState.DISCONNECTED) {
      onSessionStopped();
    }
  }, [sessionState, onSessionStopped]);

  // Add Wayne 2–3 as additional agents once connected
  useEffect(() => {
    if (
      sessionState !== SessionState.CONNECTED ||
      !sessionRef.current?.sessionId ||
      agentsAddedRef.current
    ) {
      return;
    }
    agentsAddedRef.current = true;

    const activeSessionId = sessionRef.current.sessionId;
    console.log("[Acapella] SDK session ID:", activeSessionId);

    if (sessionRef.current) {
      sessionRef.current.suppressDisconnect = true;
    }

    (async () => {
      for (let i = 1; i <= 2; i++) {
        const localId = crypto.randomUUID();
        const label = WAYNE_LABELS[i]!;
        setAgents((prev) => [
          ...prev,
          { id: localId, label, status: "adding" as const },
        ]);

        try {
          const res = await fetch("/api/add-agent", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ session_id: activeSessionId }),
          });
          if (!res.ok) {
            const err = await res.json();
            setAgents((prev) =>
              prev.map((a) =>
                a.id === localId
                  ? { ...a, status: "error", error: err.error }
                  : a,
              ),
            );
            continue;
          }
          const data = await res.json();
          const heygenAgentId = data?.data?.agent_id;
          const wsUrl = data?.data?.ws_url;
          console.log(
            `[Acapella] Agent ${label} added:`,
            heygenAgentId,
            "ws_url:",
            wsUrl,
          );
          setAgents((prev) =>
            prev.map((a) =>
              a.id === localId
                ? { ...a, status: "added", agentId: heygenAgentId, wsUrl }
                : a,
            ),
          );
        } catch (err) {
          console.error(`[Acapella] Error adding ${label}:`, err);
          setAgents((prev) =>
            prev.map((a) =>
              a.id === localId
                ? { ...a, status: "error", error: String(err) }
                : a,
            ),
          );
        }
      }

      if (sessionRef.current) {
        sessionRef.current.suppressDisconnect = false;
      }
    })();
  }, [sessionState, sessionRef]);

  // Listen for agent tracks (non-heygen participants)
  useEffect(() => {
    if (!sessionRef.current) return;
    const room = sessionRef.current.liveKitRoom;
    if (!room) return;

    const handleTrackSubscribed = (
      track: any,
      _publication: any,
      participant: any,
    ) => {
      const identity: string = participant.identity;
      if (identity.startsWith("heygen")) return;
      if (track.kind !== "video" && track.kind !== "audio") return;

      console.log("[Acapella] TrackSubscribed:", identity, track.kind);

      if (track.kind === "video") {
        setAgentParticipants((prev) => {
          if (prev.includes(identity)) return prev;
          return [...prev, identity];
        });
      }

      const el = agentVideoRefs.current.get(identity);
      if (el) {
        track.attach(el);
      } else {
        const pending = pendingTracks.current.get(identity) || [];
        pending.push(track);
        pendingTracks.current.set(identity, pending);
      }
    };

    room.on(RoomEvent.TrackSubscribed, handleTrackSubscribed);
    return () => {
      room.off(RoomEvent.TrackSubscribed, handleTrackSubscribed);
    };
  }, [sessionRef, sessionState]);

  // Callback ref factory for agent video elements
  const getAgentVideoRef = useCallback(
    (identity: string) => (el: HTMLVideoElement | null) => {
      if (el) {
        agentVideoRefs.current.set(identity, el);
        const pending = pendingTracks.current.get(identity);
        if (pending) {
          pending.forEach((track) => track.attach(el));
          pendingTracks.current.delete(identity);
        }
      } else {
        agentVideoRefs.current.delete(identity);
      }
    },
    [],
  );

  // Pre-load and decode audio files once connected
  useEffect(() => {
    if (sessionState !== SessionState.CONNECTED || audioLoaded) return;

    (async () => {
      try {
        console.log("[Acapella] Decoding audio tracks...");
        const results = await Promise.all(
          TRACK_URLS.map((url) => audioFileToPcmBase64(url)),
        );
        pcmDataRef.current = results;
        setAudioLoaded(true);
        console.log("[Acapella] Audio tracks decoded and ready");
      } catch (err) {
        console.error("[Acapella] Error decoding audio:", err);
      }
    })();
  }, [sessionState, audioLoaded]);

  // Apply mute state to video elements
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.muted = mutedWaynes[0]!;
    }
    agentParticipants.forEach((identity, i) => {
      const el = agentVideoRefs.current.get(identity);
      if (el) {
        el.muted = mutedWaynes[i + 1]!;
      }
    });
  }, [mutedWaynes, agentParticipants]);

  const toggleMute = (wayneIdx: number) => {
    setMutedWaynes((prev) => {
      const next = [...prev];
      next[wayneIdx] = !next[wayneIdx];
      return next;
    });
  };

  const handlePlay = async () => {
    if (!sessionRef.current || pcmDataRef.current.length < 3) return;

    const session = sessionRef.current;
    const currentAgents = agentsRef.current;

    setPlaying(true);
    console.log("[Acapella] Playing all 3 tracks simultaneously");

    try {
      // Wayne 1: use SDK repeatAudio (its WebSocket works natively)
      session.repeatAudio(pcmDataRef.current[0]!);

      // Wayne 2: send directly over agent's own WebSocket
      if (currentAgents[0]?.agentId) {
        const ws2 = agentWsRefs.current.get(currentAgents[0].agentId);
        if (ws2 && ws2.readyState === WebSocket.OPEN) {
          sendAudioOverWs(ws2, pcmDataRef.current[1]!);
        } else {
          console.warn(
            "[Acapella] Wayne 2 WebSocket not open, state:",
            ws2?.readyState,
          );
        }
      }

      // Wayne 3: send directly over agent's own WebSocket
      if (currentAgents[1]?.agentId) {
        const ws3 = agentWsRefs.current.get(currentAgents[1].agentId);
        if (ws3 && ws3.readyState === WebSocket.OPEN) {
          sendAudioOverWs(ws3, pcmDataRef.current[2]!);
        } else {
          console.warn(
            "[Acapella] Wayne 3 WebSocket not open, state:",
            ws3?.readyState,
          );
        }
      }
    } catch (err) {
      console.error("[Acapella] Error playing audio:", err);
    }

    setPlaying(false);
  };

  const handleStop = () => {
    setPlaying(false);
    // Close all agent WebSockets
    for (const [, ws] of agentWsRefs.current) {
      ws.close();
    }
    agentWsRefs.current.clear();
    stopSession();
  };

  const allAgentsReady =
    agents.filter((a) => a.status === "added").length === 2 &&
    sessionState === SessionState.CONNECTED;

  const canPlay = allAgentsReady && audioLoaded && !playing;

  return (
    <div className="w-[1200px] max-w-full h-full flex flex-col items-center justify-center gap-4 py-4">
      <h1 className="text-2xl font-bold text-purple-400">Acapella Wayne</h1>

      {/* 3x1 grid for 3 Waynes */}
      <div
        className="relative w-full overflow-hidden"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(3, 1fr)",
          gap: "4px",
        }}
      >
        {/* Wayne 1 — main agent */}
        <div className="relative aspect-video flex items-center justify-center bg-black">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            className="w-full h-full object-contain"
          />
          <span className="absolute top-2 left-2 text-xs px-2 py-1 rounded bg-purple-500/80 text-white font-bold">
            {WAYNE_LABELS[0]}
          </span>
          <button
            onClick={() => toggleMute(0)}
            className={`absolute bottom-2 left-1/2 -translate-x-1/2 px-3 py-1 rounded text-sm font-bold ${
              mutedWaynes[0]
                ? "bg-red-500 text-white"
                : "bg-white/80 text-black"
            }`}
          >
            {mutedWaynes[0] ? "Muted" : "Unmuted"}
          </button>
        </div>

        {/* Wayne 2–3 — additional agents */}
        {Array.from({ length: 2 }).map((_, i) => {
          const wayneIdx = i + 1;
          const participantIdentity = agentParticipants[i];

          if (participantIdentity) {
            return (
              <div
                key={participantIdentity}
                className="relative aspect-video flex items-center justify-center bg-black"
              >
                <video
                  ref={getAgentVideoRef(participantIdentity)}
                  autoPlay
                  playsInline
                  className="w-full h-full object-contain"
                />
                <span className="absolute top-2 left-2 text-xs px-2 py-1 rounded bg-purple-500/80 text-white font-bold">
                  {WAYNE_LABELS[wayneIdx]}
                </span>
                <button
                  onClick={() => toggleMute(wayneIdx)}
                  className={`absolute bottom-2 left-1/2 -translate-x-1/2 px-3 py-1 rounded text-sm font-bold ${
                    mutedWaynes[wayneIdx]
                      ? "bg-red-500 text-white"
                      : "bg-white/80 text-black"
                  }`}
                >
                  {mutedWaynes[wayneIdx] ? "Muted" : "Unmuted"}
                </button>
              </div>
            );
          }

          return (
            <div
              key={`pending-${i}`}
              className="relative aspect-video flex items-center justify-center bg-black/50"
            >
              <span className="text-white text-lg">
                {agents[i]?.status === "adding"
                  ? `Adding ${WAYNE_LABELS[wayneIdx]}...`
                  : agents[i]?.status === "error"
                    ? `Error: ${WAYNE_LABELS[wayneIdx]}`
                    : `Waiting for ${WAYNE_LABELS[wayneIdx]}...`}
              </span>
            </div>
          );
        })}
      </div>

      {/* Controls */}
      <div className="flex gap-3">
        <button
          onClick={handlePlay}
          disabled={!canPlay}
          className={`px-6 py-2 rounded-md font-bold ${
            canPlay
              ? "bg-purple-400 text-black hover:bg-purple-300"
              : "bg-gray-600 text-gray-400 cursor-not-allowed"
          }`}
        >
          {playing ? "Playing..." : "Play"}
        </button>
        <button
          className="bg-red-500 text-white px-4 py-2 rounded-md font-bold hover:bg-red-400"
          onClick={handleStop}
        >
          Stop
        </button>
      </div>

      {/* Status info */}
      <div className="flex flex-col items-center gap-1 text-sm">
        <p>Session: {sessionState}</p>
        <p>Connection quality: {connectionQuality}</p>
        <p>
          Agents: {agents.filter((a) => a.status === "added").length} / 2
          connected
          {agents.filter((a) => a.status === "adding").length > 0 &&
            `, ${agents.filter((a) => a.status === "adding").length} adding`}
        </p>
        <p>Audio: {audioLoaded ? "ready" : "loading..."}</p>
        {agents
          .filter((a) => a.status === "error")
          .map((a) => (
            <p key={a.id} className="text-red-500 text-sm">
              {a.label} error: {a.error}
            </p>
          ))}
      </div>
    </div>
  );
};

export const AcapellaDemo: React.FC = () => {
  const router = useRouter();
  const [sessionToken, setSessionToken] = useState("");
  const [started, setStarted] = useState(false);

  useEffect(() => {
    if (started) return;
    setStarted(true);

    (async () => {
      try {
        const res = await fetch("/api/start-lite-session", {
          method: "POST",
        });
        if (!res.ok) {
          console.error("Failed to get LITE session token");
          return;
        }
        const { session_token } = await res.json();
        setSessionToken(session_token);
      } catch (err) {
        console.error("Error fetching session token:", err);
      }
    })();
  }, [started]);

  const handleSessionStopped = useCallback(() => {
    setSessionToken("");
    setStarted(false);
    router.push("/");
  }, [router]);

  if (!sessionToken) {
    return (
      <div className="w-full h-full flex items-center justify-center">
        <p className="text-white text-lg">Starting Acapella session...</p>
      </div>
    );
  }

  return (
    <LiveAvatarContextProvider
      sessionAccessToken={sessionToken}
      voiceChatConfig={false}
    >
      <AcapellaSessionComponent onSessionStopped={handleSessionStopped} />
    </LiveAvatarContextProvider>
  );
};
