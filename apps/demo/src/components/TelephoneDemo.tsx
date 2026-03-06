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
  { label: "English", contextId: "d48bff27-a4eb-4a36-b61f-2be9ea302df6" }, // placeholder — swap with real context
];

type AgentInfo = {
  id: string;
  label: string;
  agentId?: string;
  status: "adding" | "added" | "error";
  error?: string;
};

// Pipeline stages: idle → chinese speaking → spanish → japanese → english → idle
type PipelineStage = "idle" | "chinese" | "spanish" | "japanese" | "english";

const TelephoneSessionComponent: React.FC<{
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
  const {
    isActive,
    isMuted,
    start: startVoiceChat,
    mute,
    unmute,
  } = useVoiceChat();

  const videoRef = useRef<HTMLVideoElement>(null);

  // Multi-avatar state
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [agentParticipants, setAgentParticipants] = useState<string[]>([]);
  const agentVideoRefs = useRef<Map<string, HTMLVideoElement>>(new Map());
  const pendingTracks = useRef<Map<string, any[]>>(new Map());

  // Pipeline state
  const stageRef = useRef<PipelineStage>("idle");
  const [stage, setStage] = useState<PipelineStage>("idle");
  const [pipelineStatus, setPipelineStatus] = useState("");
  const agentsRef = useRef<AgentInfo[]>([]);

  // Telephone: capture each agent's transcription to pass to the next
  const lastAvatarTranscriptionRef = useRef("");
  const [transcriptionLog, setTranscriptionLog] = useState<
    { agent: string; text: string }[]
  >([]);

  // Queue: user texts waiting to enter the pipeline
  const userQueueRef = useRef<string[]>([]);
  const [queueLength, setQueueLength] = useState(0);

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

  // Add additional agents sequentially once connected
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
    console.log("[Telephone] SDK session ID:", activeSessionId);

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
            `[Telephone] Agent ${config.label} added:`,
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
          console.error(`[Telephone] Error adding ${config.label}:`, err);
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

      console.log("[Telephone] TrackSubscribed:", identity, track.kind);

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

  // Telephone pipeline orchestration:
  //
  // Chinese is the main agent — it responds via voice automatically.
  // AVATAR_TRANSCRIPTION fires while Chinese speaks (stage is still "idle").
  // AVATAR_SPEAK_ENDED while "idle" = Chinese just finished.
  //   → take captured transcription, log it, send to Spanish, stage → "spanish"
  // AVATAR_SPEAK_ENDED while "spanish" = Spanish just finished.
  //   → take captured transcription, send to Japanese, stage → "japanese"
  // ... and so on through English → done.
  useEffect(() => {
    if (!sessionRef.current) return;
    const session = sessionRef.current;

    const handleUserTranscription = (event: {
      text: string;
      agent_id?: string;
    }) => {
      if (stageRef.current !== "idle") {
        console.log(
          "[Telephone] Ignoring USER_TRANSCRIPTION during pipeline:",
          event.text,
        );
        return;
      }
      console.log("[Telephone] USER_TRANSCRIPTION:", event.text);
      userQueueRef.current.push(event.text);
      setQueueLength(userQueueRef.current.length);
    };

    const handleAvatarTranscription = (event: {
      text: string;
      agent_id?: string;
    }) => {
      // Always capture — Chinese speaks while stage is "idle"
      console.log(
        "[Telephone] AVATAR_TRANSCRIPTION (stage=" + stageRef.current + "):",
        event.text,
      );
      lastAvatarTranscriptionRef.current = event.text;
    };

    const handleSpeakEnded = () => {
      const currentAgents = agentsRef.current;
      const readyAgents = currentAgents.filter(
        (a) => a.status === "added" && a.agentId,
      );
      const spanishAgent = readyAgents[0];
      const japaneseAgent = readyAgents[1];
      const englishAgent = readyAgents[2];

      const transcription = lastAvatarTranscriptionRef.current;

      console.log(
        "[Telephone] AVATAR_SPEAK_ENDED stage:",
        stageRef.current,
        "transcription:",
        transcription,
      );

      if (stageRef.current === "idle") {
        // Chinese just finished responding — take its transcription → send to Spanish
        const userText = userQueueRef.current.shift();
        setQueueLength(userQueueRef.current.length);
        if (!userText || !transcription || !spanishAgent) return;

        setTranscriptionLog([
          { agent: "User", text: userText },
          { agent: MAIN_AGENT.label, text: transcription },
        ]);
        stageRef.current = "spanish";
        setStage("spanish");
        setPipelineStatus(`${spanishAgent.label} translating...`);
        lastAvatarTranscriptionRef.current = "";
        console.log("[Telephone] Sending to Spanish:", transcription);
        sendMessage(transcription, spanishAgent.agentId);
      } else if (stageRef.current === "spanish") {
        // Spanish finished — feed its transcription to Japanese
        if (!transcription || !japaneseAgent) {
          stageRef.current = "idle";
          setStage("idle");
          setPipelineStatus("");
          return;
        }
        setTranscriptionLog((prev) => [
          ...prev,
          { agent: spanishAgent!.label, text: transcription },
        ]);
        stageRef.current = "japanese";
        setStage("japanese");
        setPipelineStatus(`${japaneseAgent.label} translating...`);
        lastAvatarTranscriptionRef.current = "";
        console.log("[Telephone] Sending to Japanese:", transcription);
        sendMessage(transcription, japaneseAgent.agentId);
      } else if (stageRef.current === "japanese") {
        // Japanese finished — feed its transcription to English
        if (!transcription || !englishAgent) {
          stageRef.current = "idle";
          setStage("idle");
          setPipelineStatus("");
          return;
        }
        setTranscriptionLog((prev) => [
          ...prev,
          { agent: japaneseAgent!.label, text: transcription },
        ]);
        stageRef.current = "english";
        setStage("english");
        setPipelineStatus(`${englishAgent.label} translating...`);
        lastAvatarTranscriptionRef.current = "";
        console.log("[Telephone] Sending to English:", transcription);
        sendMessage(transcription, englishAgent.agentId);
      } else if (stageRef.current === "english") {
        // English finished — pipeline complete
        if (transcription) {
          setTranscriptionLog((prev) => [
            ...prev,
            { agent: englishAgent!.label, text: transcription },
          ]);
        }
        console.log("[Telephone] Pipeline complete");
        lastAvatarTranscriptionRef.current = "";

        // Drain queue — check if Chinese already responded to another user utterance
        // (unlikely since we ignore USER_TRANSCRIPTION during pipeline, but just in case)
        stageRef.current = "idle";
        setStage("idle");
        setPipelineStatus("Telephone complete!");
      }
    };

    session.on(AgentEventsEnum.USER_TRANSCRIPTION, handleUserTranscription);
    session.on(AgentEventsEnum.AVATAR_TRANSCRIPTION, handleAvatarTranscription);
    session.on(AgentEventsEnum.AVATAR_SPEAK_ENDED, handleSpeakEnded);

    return () => {
      session.off(AgentEventsEnum.USER_TRANSCRIPTION, handleUserTranscription);
      session.off(
        AgentEventsEnum.AVATAR_TRANSCRIPTION,
        handleAvatarTranscription,
      );
      session.off(AgentEventsEnum.AVATAR_SPEAK_ENDED, handleSpeakEnded);
    };
  }, [sessionRef, sendMessage]);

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

        {/* Connected agent avatars */}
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

        <div className="absolute bottom-2 right-2 z-10 flex gap-2">
          <button
            className={`px-4 py-2 rounded-md ${isMuted ? "bg-red-500 text-white" : "bg-white text-black"}`}
            onClick={() => (isMuted ? unmute() : mute())}
          >
            {isMuted ? "Unmute" : "Mute"}
          </button>
          <button
            className="bg-white text-black px-4 py-2 rounded-md"
            onClick={() => stopSession()}
          >
            Stop
          </button>
        </div>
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
          Stage: {stage} | Queue: {queueLength}
        </p>

        {/* Transcription log — shows the telephone chain */}
        {transcriptionLog.length > 0 && (
          <div className="w-full max-w-lg mt-2 border border-gray-700 rounded p-3">
            <p className="text-xs text-gray-400 mb-2">Telephone chain:</p>
            {transcriptionLog.map((entry, i) => (
              <p key={i} className="text-sm">
                <span className="text-gray-400">{entry.agent}:</span>{" "}
                <span className="text-white">{entry.text}</span>
              </p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export const TelephoneDemo: React.FC = () => {
  const router = useRouter();
  const [sessionToken, setSessionToken] = useState("");
  const [started, setStarted] = useState(false);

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
        <p className="text-white text-lg">
          Starting translator telephone session...
        </p>
      </div>
    );
  }

  return (
    <LiveAvatarContextProvider
      sessionAccessToken={sessionToken}
      voiceChatConfig={true}
    >
      <TelephoneSessionComponent onSessionStopped={handleSessionStopped} />
    </LiveAvatarContextProvider>
  );
};
