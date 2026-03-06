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

// Wayne v Wayne — both use the same Wayne context
const WAYNE_CONTEXT_ID = "a5de6d3e-a9ad-422b-96fb-e060c13948b8";

// Main agent created during session start
const RAPPER_1 = {
  label: "Wayne A",
  contextId: WAYNE_CONTEXT_ID,
};

// Added as additional agent after session connects
const RAPPER_2 = {
  label: "Wayne B",
  contextId: WAYNE_CONTEXT_ID,
};

type AgentInfo = {
  id: string;
  label: string;
  agentId?: string;
  status: "adding" | "added" | "error";
  error?: string;
};

type CurrentTurn = "rapper1" | "rapper2" | null;

const RapBattleSessionComponent: React.FC<{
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
  const {
    isMuted,
    mute,
    unmute,
    isActive,
    start: startVoiceChat,
  } = useVoiceChat();

  const videoRef = useRef<HTMLVideoElement>(null);

  // Multi-avatar state
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [agentParticipants, setAgentParticipants] = useState<string[]>([]);
  const agentVideoRefs = useRef<Map<string, HTMLVideoElement>>(new Map());
  const pendingTracks = useRef<Map<string, any[]>>(new Map());
  const agentsRef = useRef<AgentInfo[]>([]);
  const agentsAddedRef = useRef(false);

  // Battle state
  const [battleStarted, setBattleStarted] = useState(false);
  const battleStartedRef = useRef(false);
  const [currentTurn, setCurrentTurn] = useState<CurrentTurn>(null);
  const currentTurnRef = useRef<CurrentTurn>(null);
  const [battleLog, setBattleLog] = useState<
    { rapper: string; text: string }[]
  >([]);
  const lastAvatarTranscriptionRef = useRef("");

  const logEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    agentsRef.current = agents;
  }, [agents]);

  useEffect(() => {
    currentTurnRef.current = currentTurn;
  }, [currentTurn]);

  useEffect(() => {
    battleStartedRef.current = battleStarted;
  }, [battleStarted]);

  // Auto-scroll battle log
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [battleLog]);

  // Suppress disconnect while add-agent call is in flight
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

  // Start voice chat then immediately mute — ensures mic is acquired but silent
  useEffect(() => {
    if (sessionState === SessionState.CONNECTED && !isActive) {
      startVoiceChat().then(() => mute());
    }
  }, [sessionState, isActive, startVoiceChat, mute]);

  // Add RAPPER_2 as additional agent once connected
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
    console.log("[RapBattle] SDK session ID:", activeSessionId);

    if (sessionRef.current) {
      sessionRef.current.suppressDisconnect = true;
    }

    (async () => {
      const localId = crypto.randomUUID();
      setAgents((prev) => [
        ...prev,
        { id: localId, label: RAPPER_2.label, status: "adding" },
      ]);

      try {
        const res = await fetch("/api/add-agent", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            session_id: activeSessionId,
            context_id: RAPPER_2.contextId,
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
        } else {
          const data = await res.json();
          const heygenAgentId = data?.data?.agent_id;
          console.log("[RapBattle] Agent RAPPER_2 added:", heygenAgentId);
          setAgents((prev) =>
            prev.map((a) =>
              a.id === localId
                ? { ...a, status: "added", agentId: heygenAgentId }
                : a,
            ),
          );
        }
      } catch (err) {
        console.error("[RapBattle] Error adding RAPPER_2:", err);
        setAgents((prev) =>
          prev.map((a) =>
            a.id === localId
              ? { ...a, status: "error", error: String(err) }
              : a,
          ),
        );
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

      console.log("[RapBattle] TrackSubscribed:", identity, track.kind);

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

  // Rap battle orchestration:
  //
  // AVATAR_TRANSCRIPTION fires while an avatar speaks — capture it.
  // AVATAR_SPEAK_ENDED fires when an avatar finishes speaking.
  //   → If rapper1 just finished, forward transcription to rapper2, flip turn.
  //   → If rapper2 just finished, forward transcription to rapper1, flip turn.
  //   → This loops infinitely until the user stops the session.
  useEffect(() => {
    if (!sessionRef.current) return;
    const session = sessionRef.current;

    const handleAvatarTranscription = (event: {
      text: string;
      agent_id?: string;
    }) => {
      console.log(
        "[RapBattle] AVATAR_TRANSCRIPTION (turn=" +
          currentTurnRef.current +
          "):",
        event.text,
      );
      lastAvatarTranscriptionRef.current = event.text;
    };

    const handleSpeakEnded = () => {
      if (!battleStartedRef.current) return;

      const currentAgents = agentsRef.current;
      const rapper2Agent = currentAgents.find(
        (a) => a.status === "added" && a.agentId,
      );
      const transcription = lastAvatarTranscriptionRef.current;

      console.log(
        "[RapBattle] AVATAR_SPEAK_ENDED turn:",
        currentTurnRef.current,
        "transcription:",
        transcription,
      );

      if (!transcription) return;

      if (currentTurnRef.current === "rapper1") {
        // Rapper 1 just finished — log it and forward to Rapper 2
        setBattleLog((prev) => [
          ...prev,
          { rapper: RAPPER_1.label, text: transcription },
        ]);
        lastAvatarTranscriptionRef.current = "";
        currentTurnRef.current = "rapper2";
        setCurrentTurn("rapper2");

        if (rapper2Agent?.agentId) {
          console.log("[RapBattle] Forwarding to Rapper 2:", transcription);
          sendMessage(transcription, rapper2Agent.agentId);
        }
      } else if (currentTurnRef.current === "rapper2") {
        // Rapper 2 just finished — log it and forward to Rapper 1 (main agent)
        setBattleLog((prev) => [
          ...prev,
          { rapper: RAPPER_2.label, text: transcription },
        ]);
        lastAvatarTranscriptionRef.current = "";
        currentTurnRef.current = "rapper1";
        setCurrentTurn("rapper1");

        console.log("[RapBattle] Forwarding to Rapper 1:", transcription);
        // Main agent — no agentId needed (or pass undefined)
        sendMessage(transcription);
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

  // Start the battle: randomly pick who goes first
  const handleStartBattle = () => {
    const rapper2Agent = agentsRef.current.find(
      (a) => a.status === "added" && a.agentId,
    );
    if (!rapper2Agent?.agentId) {
      console.warn("[RapBattle] Rapper 2 not ready yet");
      return;
    }

    setBattleStarted(true);
    setBattleLog([]);
    lastAvatarTranscriptionRef.current = "";

    const goesFirst = Math.random() < 0.5 ? "rapper1" : "rapper2";
    currentTurnRef.current = goesFirst;
    setCurrentTurn(goesFirst);

    const prompt = "You are first to rap. Spit some bars!";

    if (goesFirst === "rapper1") {
      console.log("[RapBattle] Rapper 1 goes first");
      sendMessage(prompt);
    } else {
      console.log("[RapBattle] Rapper 2 goes first");
      sendMessage(prompt, rapper2Agent.agentId);
    }
  };

  const handleStop = () => {
    setBattleStarted(false);
    currentTurnRef.current = null;
    setCurrentTurn(null);
    stopSession();
  };

  const rapper2Ready =
    agents.some((a) => a.status === "added" && a.agentId) &&
    sessionState === SessionState.CONNECTED;

  return (
    <div className="w-[1080px] max-w-full h-full flex flex-col items-center justify-center gap-4 py-4">
      {/* Two-column grid for the two rappers */}
      <div
        className="relative w-full overflow-hidden"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(2, 1fr)",
          gap: "4px",
        }}
      >
        {/* Rapper 1 — main agent */}
        <div
          className={`relative aspect-video flex items-center justify-center bg-black ${
            currentTurn === "rapper1" ? "ring-4 ring-yellow-400" : ""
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
              currentTurn === "rapper1"
                ? "bg-yellow-400 text-black font-bold"
                : "bg-black/60 text-white"
            }`}
          >
            {RAPPER_1.label}
            {currentTurn === "rapper1" ? " (rapping)" : ""}
          </span>
        </div>

        {/* Rapper 2 — additional agent */}
        {agentParticipants.length > 0 && agentParticipants[0] ? (
          <div
            className={`relative aspect-video flex items-center justify-center bg-black ${
              currentTurn === "rapper2" ? "ring-4 ring-yellow-400" : ""
            }`}
          >
            <video
              ref={getAgentVideoRef(agentParticipants[0])}
              autoPlay
              playsInline
              className="w-full h-full object-contain"
            />
            <span
              className={`absolute top-2 left-2 text-xs px-2 py-1 rounded ${
                currentTurn === "rapper2"
                  ? "bg-yellow-400 text-black font-bold"
                  : "bg-black/60 text-white"
              }`}
            >
              {RAPPER_2.label}
              {currentTurn === "rapper2" ? " (rapping)" : ""}
            </span>
          </div>
        ) : (
          <div className="relative aspect-video flex items-center justify-center bg-black/50">
            <span className="text-white text-lg">
              {agents.some((a) => a.status === "adding")
                ? "Adding Rapper 2..."
                : agents.some((a) => a.status === "error")
                  ? "Error adding Rapper 2"
                  : "Waiting for connection..."}
            </span>
          </div>
        )}
      </div>

      {/* Controls */}
      <div className="flex gap-3">
        {!battleStarted ? (
          <button
            className={`px-6 py-3 rounded-md font-bold text-lg ${
              rapper2Ready
                ? "bg-yellow-400 text-black hover:bg-yellow-300"
                : "bg-gray-600 text-gray-400 cursor-not-allowed"
            }`}
            onClick={handleStartBattle}
            disabled={!rapper2Ready}
          >
            Start Battle
          </button>
        ) : (
          <button
            className="bg-red-500 text-white px-6 py-3 rounded-md font-bold text-lg hover:bg-red-400"
            onClick={handleStop}
          >
            Stop Battle
          </button>
        )}
        <button
          className={`px-4 py-3 rounded-md font-bold text-lg ${
            isMuted
              ? "bg-gray-600 text-white"
              : "bg-red-500 text-white hover:bg-red-400"
          }`}
          onClick={() => (isMuted ? unmute() : mute())}
        >
          {isMuted ? "Mic Muted" : "Mute Mic"}
        </button>
      </div>

      {/* Status info */}
      <div className="flex flex-col items-center gap-1 text-sm">
        <p>Session: {sessionState}</p>
        <p>Connection quality: {connectionQuality}</p>
        <p>Avatar talking: {isAvatarTalking ? "true" : "false"}</p>
        <p>
          Rapper 2:{" "}
          {agents.find((a) => a.status === "added")
            ? "connected"
            : agents.find((a) => a.status === "adding")
              ? "adding..."
              : agents.find((a) => a.status === "error")
                ? "error"
                : "waiting"}
        </p>
        {agents
          .filter((a) => a.status === "error")
          .map((a) => (
            <p key={a.id} className="text-red-500 text-sm">
              {a.label} error: {a.error}
            </p>
          ))}
        {currentTurn && (
          <p className="text-yellow-300 font-bold">
            Current turn:{" "}
            {currentTurn === "rapper1" ? RAPPER_1.label : RAPPER_2.label}
          </p>
        )}
      </div>

      {/* Battle log */}
      {battleLog.length > 0 && (
        <div className="w-full max-w-2xl mt-2 border border-gray-700 rounded p-3 max-h-80 overflow-y-auto">
          <p className="text-xs text-gray-400 mb-2">Battle Log:</p>
          {battleLog.map((entry, i) => (
            <div key={i} className="mb-2">
              <span className="text-yellow-400 font-bold text-sm">
                {entry.rapper}:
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

export const RapBattleDemo: React.FC = () => {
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
            context_id: RAPPER_1.contextId,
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
        <p className="text-white text-lg">Starting rap battle session...</p>
      </div>
    );
  }

  return (
    <LiveAvatarContextProvider
      sessionAccessToken={sessionToken}
      voiceChatConfig={false}
    >
      <RapBattleSessionComponent onSessionStopped={handleSessionStopped} />
    </LiveAvatarContextProvider>
  );
};
