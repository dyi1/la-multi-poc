"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  LiveAvatarContextProvider,
  useLiveAvatarContext,
  useSession,
  useTextChat,
  useVoiceChat,
} from "../liveavatar";
import {
  SessionState,
  RoomEvent,
  AgentEventsEnum,
} from "@heygen/liveavatar-web-sdk";
// Main session uses this context directly (no add-agent needed)
const MAIN_AGENT = {
  label: "Chinese",
  contextId: "d5b2e10f-5b9e-4370-bd6d-8770eb14b5a8",
};

// These are added as additional agents after the session connects
const ADDITIONAL_AGENTS = [
  { label: "Spanish", contextId: "f97c022c-2408-48d9-bfa4-efffa301a7e9" },
  { label: "Japanese", contextId: "ab2749ef-c006-4da6-9968-ab6cb255b92c" },
];

type AgentInfo = {
  id: string;
  label: string;
  agentId?: string;
  status: "adding" | "added" | "error";
  error?: string;
};

const TranslatorSessionComponent: React.FC<{
  onSessionStopped: () => void;
}> = ({ onSessionStopped }) => {
  const {
    sessionState,
    isStreamReady,
    startSession,
    stopSession,
    attachElement,
  } = useSession();
  const { sessionRef, isUserTalking, isAvatarTalking, connectionQuality } =
    useLiveAvatarContext();
  const { sendMessage } = useTextChat("FULL");
  const { isActive, start: startVoiceChat } = useVoiceChat();

  const videoRef = useRef<HTMLVideoElement>(null);

  // Multi-avatar state
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [agentParticipants, setAgentParticipants] = useState<string[]>([]);
  const agentVideoRefs = useRef<Map<string, HTMLVideoElement>>(new Map());
  const pendingTracks = useRef<Map<string, any[]>>(new Map());

  // Pipeline: Chinese → Spanish → Japanese
  // Each agent has its own queue. Pipeline stage tracks who we're waiting on.
  type PipelineStage = "idle" | "spanish" | "japanese";
  const chineseQueueRef = useRef<string[]>([]);
  const spanishQueueRef = useRef<string[]>([]);
  const japaneseQueueRef = useRef<string[]>([]);
  const stageRef = useRef<PipelineStage>("idle");
  const [stage, setStage] = useState<PipelineStage>("idle");
  const [pipelineStatus, setPipelineStatus] = useState("");
  const [queueLengths, setQueueLengths] = useState([0, 0, 0]);
  const agentsRef = useRef<AgentInfo[]>([]);

  const syncQueueDisplay = useCallback(() => {
    setQueueLengths([
      chineseQueueRef.current.length,
      spanishQueueRef.current.length,
      japaneseQueueRef.current.length,
    ]);
  }, []);

  useEffect(() => {
    agentsRef.current = agents;
  }, [agents]);

  const agentsAddedRef = useRef(false);

  // Suppress disconnect while any add-agent call is in flight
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

  // Start voice chat once connected
  useEffect(() => {
    if (sessionState === SessionState.CONNECTED && !isActive) {
      startVoiceChat();
    }
  }, [sessionState, isActive, startVoiceChat]);

  // Add translator agents sequentially once connected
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
    console.log("[Translator] SDK session ID:", activeSessionId);

    // Suppress disconnect during add-agent calls
    if (sessionRef.current) {
      sessionRef.current.suppressDisconnect = true;
    }

    (async () => {
      for (const config of ADDITIONAL_AGENTS) {
        const localId = crypto.randomUUID();
        setAgents((prev) => [
          ...prev,
          { id: localId, label: config.label, status: "adding" },
        ]);

        try {
          const res = await fetch("/api/add-agent", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              session_id: activeSessionId,
              context_id: config.contextId,
            }),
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
          console.log(
            `[Translator] Agent ${config.label} added:`,
            heygenAgentId,
          );
          setAgents((prev) =>
            prev.map((a) =>
              a.id === localId
                ? { ...a, status: "added", agentId: heygenAgentId }
                : a,
            ),
          );
        } catch (err) {
          console.error(`[Translator] Error adding ${config.label}:`, err);
          setAgents((prev) =>
            prev.map((a) =>
              a.id === localId
                ? { ...a, status: "error", error: String(err) }
                : a,
            ),
          );
        }
      }

      // All agents added, release suppress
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

      console.log("[Translator] TrackSubscribed:", identity, track.kind);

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

  // Pipeline orchestration:
  // - USER_TRANSCRIPTION → push to chineseQueue
  // - AVATAR_SPEAK_ENDED while idle → Chinese finished, dequeue → push to spanishQueue → fire Spanish
  // - AVATAR_SPEAK_ENDED while spanish → Spanish finished, dequeue → push to japaneseQueue → fire Japanese
  // - AVATAR_SPEAK_ENDED while japanese → Japanese finished, dequeue → go idle → drain chineseQueue if more
  useEffect(() => {
    if (!sessionRef.current) return;
    const session = sessionRef.current;

    const handleUserTranscription = (event: {
      text: string;
      agent_id?: string;
    }) => {
      // Only accept user transcriptions when pipeline is idle (avoids audio feedback from agents)
      if (stageRef.current !== "idle") {
        console.log(
          "[Translator] Ignoring USER_TRANSCRIPTION during pipeline:",
          event.text,
        );
        return;
      }
      console.log("[Translator] USER_TRANSCRIPTION:", event.text);
      chineseQueueRef.current.push(event.text);
      syncQueueDisplay();
    };

    const handleSpeakEnded = () => {
      const currentAgents = agentsRef.current;
      const readyAgents = currentAgents.filter(
        (a) => a.status === "added" && a.agentId,
      );
      const spanishAgent = readyAgents[0];
      const japaneseAgent = readyAgents[1];

      console.log(
        "[Translator] AVATAR_SPEAK_ENDED stage:",
        stageRef.current,
        "queues: cn=",
        chineseQueueRef.current.length,
        "es=",
        spanishQueueRef.current.length,
        "ja=",
        japaneseQueueRef.current.length,
      );

      if (stageRef.current === "idle") {
        // Chinese just finished — dequeue and send to Spanish
        const text = chineseQueueRef.current.shift();
        syncQueueDisplay();
        if (!text || !spanishAgent) return;

        spanishQueueRef.current.push(text);
        syncQueueDisplay();
        const spanishText = spanishQueueRef.current[0]!;
        stageRef.current = "spanish";
        setStage("spanish");
        setPipelineStatus(`${spanishAgent.label} translating...`);
        console.log("[Translator] Sending to Spanish:", spanishText);
        sendMessage(spanishText, spanishAgent.agentId);
      } else if (stageRef.current === "spanish") {
        // Spanish just finished — dequeue and send to Japanese
        const text = spanishQueueRef.current.shift();
        syncQueueDisplay();
        if (!text || !japaneseAgent) {
          stageRef.current = "idle";
          setStage("idle");
          setPipelineStatus("");
          return;
        }

        japaneseQueueRef.current.push(text);
        syncQueueDisplay();
        const japaneseText = japaneseQueueRef.current[0]!;
        stageRef.current = "japanese";
        setStage("japanese");
        setPipelineStatus(`${japaneseAgent.label} translating...`);
        console.log("[Translator] Sending to Japanese:", japaneseText);
        sendMessage(japaneseText, japaneseAgent.agentId);
      } else if (stageRef.current === "japanese") {
        // Japanese just finished — pipeline complete for this text
        japaneseQueueRef.current.shift();
        syncQueueDisplay();
        console.log("[Translator] Pipeline complete for one text");

        // Check if Chinese queue has more to drain
        const nextText = chineseQueueRef.current.shift();
        syncQueueDisplay();
        if (nextText && spanishAgent) {
          spanishQueueRef.current.push(nextText);
          syncQueueDisplay();
          stageRef.current = "spanish";
          setStage("spanish");
          setPipelineStatus(`${spanishAgent.label} translating...`);
          console.log(
            "[Translator] Draining queue, sending to Spanish:",
            nextText,
          );
          sendMessage(nextText, spanishAgent.agentId);
        } else {
          stageRef.current = "idle";
          setStage("idle");
          setPipelineStatus("Pipeline complete");
        }
      }
    };

    session.on(AgentEventsEnum.USER_TRANSCRIPTION, handleUserTranscription);
    session.on(AgentEventsEnum.AVATAR_SPEAK_ENDED, handleSpeakEnded);

    return () => {
      session.off(AgentEventsEnum.USER_TRANSCRIPTION, handleUserTranscription);
      session.off(AgentEventsEnum.AVATAR_SPEAK_ENDED, handleSpeakEnded);
    };
  }, [sessionRef, sendMessage, syncQueueDisplay]);

  // Grid layout
  const addingCount = agents.filter((a) => a.status === "adding").length;
  const pendingSlots = Math.max(0, addingCount - agentParticipants.length);
  const totalSlots = 1 + agentParticipants.length + pendingSlots;
  const gridCols = totalSlots > 1 ? Math.ceil(Math.sqrt(totalSlots)) : 1;

  return (
    <div className="w-[1080px] max-w-full h-full flex flex-col items-center justify-center gap-4 py-4">
      <div
        className="relative w-full overflow-hidden"
        style={{
          display: "grid",
          gridTemplateColumns: `repeat(${gridCols}, 1fr)`,
          gap: "2px",
        }}
      >
        {/* Primary avatar */}
        <div className="relative aspect-video flex items-center justify-center bg-black">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            className="w-full h-full object-contain"
          />
          <span className="absolute top-2 left-2 text-white text-xs bg-black/60 px-2 py-1 rounded">
            {MAIN_AGENT.label}
          </span>
        </div>

        {/* Connected translator agent avatars */}
        {agentParticipants.map((identity, i) => (
          <div
            key={identity}
            className="relative aspect-video flex items-center justify-center bg-black"
          >
            <video
              ref={getAgentVideoRef(identity)}
              autoPlay
              playsInline
              className="w-full h-full object-contain"
            />
            <span className="absolute top-2 left-2 text-white text-xs bg-black/60 px-2 py-1 rounded">
              {agents[i]?.label || `Agent ${i + 1}`}
            </span>
          </div>
        ))}

        {/* Loading placeholders */}
        {Array.from({ length: pendingSlots }).map((_, i) => (
          <div
            key={`pending-${i}`}
            className="relative aspect-video flex items-center justify-center bg-black/50"
          >
            <span className="text-white text-lg">Adding avatar...</span>
          </div>
        ))}

        <button
          className="absolute bottom-2 right-2 z-10 bg-white text-black px-4 py-2 rounded-md"
          onClick={() => stopSession()}
        >
          Stop
        </button>
      </div>

      <div className="flex flex-col items-center gap-2">
        <p>Session: {sessionState}</p>
        <p>Connection quality: {connectionQuality}</p>
        <p>User talking: {isUserTalking ? "true" : "false"}</p>
        <p>Avatar talking: {isAvatarTalking ? "true" : "false"}</p>
        <p>
          Agents: {agents.filter((a) => a.status === "added").length} /{" "}
          {ADDITIONAL_AGENTS.length} connected
          {agents.filter((a) => a.status === "adding").length > 0 &&
            `, ${agents.filter((a) => a.status === "adding").length} adding`}
        </p>
        {agents
          .filter((a) => a.status === "error")
          .map((a) => (
            <p key={a.id} className="text-red-500 text-sm">
              {a.label} error: {a.error}
            </p>
          ))}
        {pipelineStatus && <p className="text-yellow-300">{pipelineStatus}</p>}
        <p className="text-sm text-gray-500">
          Stage: {stage} | Queues: CN={queueLengths[0]} ES={queueLengths[1]} JA=
          {queueLengths[2]}
        </p>
      </div>
    </div>
  );
};

export const TranslatorDemo: React.FC = () => {
  const router = useRouter();
  const [sessionToken, setSessionToken] = useState("");
  const [started, setStarted] = useState(false);

  // Auto-fetch session token on mount
  useEffect(() => {
    if (started) return;
    setStarted(true);

    (async () => {
      try {
        const res = await fetch("/api/start-session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            pushToTalk: false,
            context_id: MAIN_AGENT.contextId,
          }),
        });
        if (!res.ok) {
          console.error("Failed to get session token");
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
        <p className="text-white text-lg">Starting translator session...</p>
      </div>
    );
  }

  return (
    <LiveAvatarContextProvider
      sessionAccessToken={sessionToken}
      voiceChatConfig={true}
    >
      <TranslatorSessionComponent onSessionStopped={handleSessionStopped} />
    </LiveAvatarContextProvider>
  );
};
