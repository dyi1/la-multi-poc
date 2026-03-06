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

const WAYNE_CONTEXT_ID = "756507b8-bb05-4646-9eeb-0a6017d8240b";

const WAYNE_LABELS = ["Wayne 1", "Wayne 2", "Wayne 3", "Wayne 4"];

type AgentInfo = {
  id: string;
  label: string;
  agentId?: string;
  status: "adding" | "added" | "error";
  error?: string;
};

const TenXSessionComponent: React.FC<{
  onSessionStopped: () => void;
}> = ({ onSessionStopped }) => {
  const {
    sessionState,
    isStreamReady,
    startSession,
    stopSession,
    attachElement,
  } = useSession();
  const { sessionRef, isAvatarTalking, connectionQuality } =
    useLiveAvatarContext();
  const { sendMessage } = useTextChat("FULL");
  const { isMuted, mute, isActive, start: startVoiceChat } = useVoiceChat();

  const videoRef = useRef<HTMLVideoElement>(null);

  // Multi-avatar state
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [agentParticipants, setAgentParticipants] = useState<string[]>([]);
  const agentVideoRefs = useRef<Map<string, HTMLVideoElement>>(new Map());
  const pendingTracks = useRef<Map<string, any[]>>(new Map());
  const agentsRef = useRef<AgentInfo[]>([]);
  const agentsAddedRef = useRef(false);

  // Brainstorm state
  const [ideaSubmitted, setIdeaSubmitted] = useState(false);
  const ideaSubmittedRef = useRef(false);
  const [currentSpeaker, setCurrentSpeaker] = useState<number | null>(null);
  const currentSpeakerRef = useRef<number | null>(null);
  const [ideaLog, setIdeaLog] = useState<{ wayne: string; text: string }[]>([]);
  const [ideaInput, setIdeaInput] = useState("");
  const lastAvatarTranscriptionRef = useRef("");
  // Track the turn number each Wayne last spoke at — lower = spoke longer ago
  const turnCounterRef = useRef(0);
  const lastSpokeTurnRef = useRef<number[]>([0, 0, 0, 0]);

  const logEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    agentsRef.current = agents;
  }, [agents]);

  useEffect(() => {
    currentSpeakerRef.current = currentSpeaker;
  }, [currentSpeaker]);

  useEffect(() => {
    ideaSubmittedRef.current = ideaSubmitted;
  }, [ideaSubmitted]);

  // Auto-scroll log
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [ideaLog]);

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

  // Start voice chat then immediately mute (spectator mode)
  useEffect(() => {
    if (sessionState === SessionState.CONNECTED && !isActive) {
      startVoiceChat().then(() => mute());
    }
  }, [sessionState, isActive, startVoiceChat, mute]);

  // Add Wayne 2–6 as additional agents once connected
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
    console.log("[TenX] SDK session ID:", activeSessionId);

    if (sessionRef.current) {
      sessionRef.current.suppressDisconnect = true;
    }

    (async () => {
      for (let i = 1; i <= 3; i++) {
        const localId = crypto.randomUUID();
        const label = WAYNE_LABELS[i] ?? `Wayne ${i + 1}`;
        setAgents((prev) => [
          ...prev,
          { id: localId, label, status: "adding" as const },
        ]);

        try {
          const res = await fetch("/api/add-agent", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              session_id: activeSessionId,
              context_id: WAYNE_CONTEXT_ID,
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
          console.log(`[TenX] Agent ${WAYNE_LABELS[i]} added:`, heygenAgentId);
          setAgents((prev) =>
            prev.map((a) =>
              a.id === localId
                ? { ...a, status: "added", agentId: heygenAgentId }
                : a,
            ),
          );
        } catch (err) {
          console.error(`[TenX] Error adding ${WAYNE_LABELS[i]}:`, err);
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

      console.log("[TenX] TrackSubscribed:", identity, track.kind);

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

  // Brainstorm orchestration:
  // AVATAR_TRANSCRIPTION captures current speaker's text.
  // AVATAR_SPEAK_ENDED fires → log response → randomly pick a different Wayne → send message.
  useEffect(() => {
    if (!sessionRef.current) return;
    const session = sessionRef.current;

    const handleAvatarTranscription = (event: {
      text: string;
      agent_id?: string;
    }) => {
      console.log(
        "[TenX] AVATAR_TRANSCRIPTION (speaker=" +
          currentSpeakerRef.current +
          "):",
        event.text,
      );
      lastAvatarTranscriptionRef.current = event.text;
    };

    const handleSpeakEnded = () => {
      if (!ideaSubmittedRef.current) return;

      const currentAgents = agentsRef.current;
      const transcription = lastAvatarTranscriptionRef.current;
      const speakerIdx = currentSpeakerRef.current;

      console.log(
        "[TenX] AVATAR_SPEAK_ENDED speaker:",
        speakerIdx,
        "transcription:",
        transcription,
      );

      if (!transcription || speakerIdx === null) return;

      // Log the response and record this speaker's turn
      turnCounterRef.current += 1;
      lastSpokeTurnRef.current[speakerIdx] = turnCounterRef.current;

      const speakerLabel =
        WAYNE_LABELS[speakerIdx] ?? `Wayne ${speakerIdx + 1}`;
      setIdeaLog((prev) => [
        ...prev,
        { wayne: speakerLabel, text: transcription },
      ]);
      lastAvatarTranscriptionRef.current = "";

      // Weighted random pick — Waynes who haven't spoken recently get higher weight
      const currentTurn = turnCounterRef.current;
      const otherIndices = [0, 1, 2, 3].filter((i) => i !== speakerIdx);
      const weights = otherIndices.map(
        (i) => currentTurn - lastSpokeTurnRef.current[i]! + 1,
      );
      const totalWeight = weights.reduce((a, b) => a + b, 0);
      let roll = Math.random() * totalWeight;
      let nextIdx = otherIndices[0]!;
      for (let j = 0; j < otherIndices.length; j++) {
        roll -= weights[j]!;
        if (roll <= 0) {
          nextIdx = otherIndices[j]!;
          break;
        }
      }

      const nextLabel = WAYNE_LABELS[nextIdx] ?? `Wayne ${nextIdx + 1}`;
      console.log("[TenX] Forwarding to", nextLabel, ":", transcription);

      currentSpeakerRef.current = nextIdx;
      setCurrentSpeaker(nextIdx);

      if (nextIdx === 0) {
        // Main agent — no agentId needed
        sendMessage(transcription);
      } else {
        // Added agents — index 1-5 maps to agents[0]-agents[4]
        const agent = currentAgents[nextIdx - 1];
        if (agent?.agentId) {
          sendMessage(transcription, agent.agentId);
        }
      }
    };

    session.on(AgentEventsEnum.AVATAR_TRANSCRIPTION, handleAvatarTranscription);
    session.on(AgentEventsEnum.AVATAR_SPEAK_ENDED, handleSpeakEnded);

    return () => {
      session.off(
        AgentEventsEnum.AVATAR_TRANSCRIPTION,
        handleAvatarTranscription,
      );
      session.off(AgentEventsEnum.AVATAR_SPEAK_ENDED, handleSpeakEnded);
    };
  }, [sessionRef, sendMessage]);

  // Send idea to Wayne 1
  const handleSendIdea = () => {
    const idea = ideaInput.trim();
    if (!idea) return;

    setIdeaSubmitted(true);
    ideaSubmittedRef.current = true;
    setIdeaLog([{ wayne: "You", text: idea }]);
    lastAvatarTranscriptionRef.current = "";
    turnCounterRef.current = 0;
    lastSpokeTurnRef.current = [0, 0, 0, 0];
    currentSpeakerRef.current = 0;
    setCurrentSpeaker(0);
    setIdeaInput("");

    console.log("[TenX] Sending idea to Wayne 1:", idea);
    sendMessage(idea);
  };

  const handleStop = () => {
    setIdeaSubmitted(false);
    ideaSubmittedRef.current = false;
    currentSpeakerRef.current = null;
    setCurrentSpeaker(null);
    stopSession();
  };

  const allAgentsReady =
    agents.filter((a) => a.status === "added").length === 3 &&
    sessionState === SessionState.CONNECTED;

  return (
    <div className="w-[1080px] max-w-full h-full flex flex-col items-center justify-center gap-4 py-4">
      {/* Idea input */}
      <div className="w-full max-w-2xl flex gap-2">
        <input
          type="text"
          value={ideaInput}
          onChange={(e) => setIdeaInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") handleSendIdea();
          }}
          placeholder={
            allAgentsReady
              ? "Type your idea and hit Send..."
              : "Waiting for all Waynes to connect..."
          }
          disabled={!allAgentsReady}
          className="flex-1 px-4 py-2 rounded-md bg-gray-800 text-white border border-gray-600 focus:border-green-400 focus:outline-none disabled:opacity-50"
        />
        <button
          onClick={handleSendIdea}
          disabled={!allAgentsReady || !ideaInput.trim()}
          className={`px-6 py-2 rounded-md font-bold ${
            allAgentsReady && ideaInput.trim()
              ? "bg-green-400 text-black hover:bg-green-300"
              : "bg-gray-600 text-gray-400 cursor-not-allowed"
          }`}
        >
          Send Idea
        </button>
      </div>

      {/* 3x2 grid for 6 Waynes */}
      <div
        className="relative w-full overflow-hidden"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(2, 1fr)",
          gap: "4px",
        }}
      >
        {/* Wayne 1 — main agent */}
        <div
          className={`relative aspect-video flex items-center justify-center bg-black ${
            currentSpeaker === 0 ? "ring-4 ring-green-400" : ""
          }`}
        >
          <video
            ref={videoRef}
            autoPlay
            playsInline
            className="w-full h-full object-contain"
          />
          <span
            className={`absolute top-2 left-2 text-xs px-2 py-1 rounded ${
              currentSpeaker === 0
                ? "bg-green-400 text-black font-bold"
                : "bg-black/60 text-white"
            }`}
          >
            {WAYNE_LABELS[0]}
            {currentSpeaker === 0 ? " (speaking)" : ""}
          </span>
        </div>

        {/* Wayne 2–6 — additional agents */}
        {Array.from({ length: 3 }).map((_, i) => {
          const wayneIdx = i + 1;
          const participantIdentity = agentParticipants[i];

          if (participantIdentity) {
            return (
              <div
                key={participantIdentity}
                className={`relative aspect-video flex items-center justify-center bg-black ${
                  currentSpeaker === wayneIdx ? "ring-4 ring-green-400" : ""
                }`}
              >
                <video
                  ref={getAgentVideoRef(participantIdentity)}
                  autoPlay
                  playsInline
                  className="w-full h-full object-contain"
                />
                <span
                  className={`absolute top-2 left-2 text-xs px-2 py-1 rounded ${
                    currentSpeaker === wayneIdx
                      ? "bg-green-400 text-black font-bold"
                      : "bg-black/60 text-white"
                  }`}
                >
                  {WAYNE_LABELS[wayneIdx]}
                  {currentSpeaker === wayneIdx ? " (speaking)" : ""}
                </span>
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
          className={`px-4 py-2 rounded-md font-bold ${
            isMuted
              ? "bg-gray-600 text-white"
              : "bg-red-500 text-white hover:bg-red-400"
          }`}
          onClick={() => mute()}
        >
          Mic Muted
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
        <p>Avatar talking: {isAvatarTalking ? "true" : "false"}</p>
        <p>
          Agents: {agents.filter((a) => a.status === "added").length} / 3
          connected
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
        {currentSpeaker !== null && (
          <p className="text-green-300 font-bold">
            Current speaker: {WAYNE_LABELS[currentSpeaker]}
          </p>
        )}
      </div>

      {/* Brainstorm log */}
      {ideaLog.length > 0 && (
        <div className="w-full max-w-2xl mt-2 border border-gray-700 rounded p-3 max-h-80 overflow-y-auto">
          <p className="text-xs text-gray-400 mb-2">Brainstorm Log:</p>
          {ideaLog.map((entry, i) => (
            <div key={i} className="mb-2">
              <span className="text-green-400 font-bold text-sm">
                {entry.wayne}:
              </span>{" "}
              <span className="text-white text-sm">{entry.text}</span>
            </div>
          ))}
          <div ref={logEndRef} />
        </div>
      )}
    </div>
  );
};

export const TenXDemo: React.FC = () => {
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
            context_id: WAYNE_CONTEXT_ID,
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
        <p className="text-white text-lg">Starting 10xing session...</p>
      </div>
    );
  }

  return (
    <LiveAvatarContextProvider
      sessionAccessToken={sessionToken}
      voiceChatConfig={false}
    >
      <TenXSessionComponent onSessionStopped={handleSessionStopped} />
    </LiveAvatarContextProvider>
  );
};
