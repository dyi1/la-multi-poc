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

const WAYNE_THERAPIST_CONTEXT_ID = "262b6641-9249-4b44-bdf2-326770df5d63";
const WAYNE_PARTNER_A_CONTEXT_ID = "cae73a52-ffa3-4153-8b9a-1217c8c587d2";
const WAYNE_PARTNER_B_CONTEXT_ID = "cae73a52-ffa3-4153-8b9a-1217c8c587d2";

const THERAPIST = { label: "Dr. Wayne", contextId: WAYNE_THERAPIST_CONTEXT_ID };
const PARTNER_A = { label: "Partner A", contextId: WAYNE_PARTNER_A_CONTEXT_ID };
const PARTNER_B = { label: "Partner B", contextId: WAYNE_PARTNER_B_CONTEXT_ID };

type AgentInfo = {
  id: string;
  label: string;
  agentId?: string;
  status: "adding" | "added" | "error";
  error?: string;
};

type CurrentTurn = "therapist" | "partnerA" | "partnerB" | null;

type LogEntry = {
  speaker: string;
  text: string;
  isInterrupt?: boolean;
};

function makeTherapistPrompt(
  topic: string,
  prevSpeaker: string,
  transcription: string,
) {
  return `[You are Dr. Wayne, a couples therapist. Your patients are fighting about "${topic}". Guide the session. Ask probing questions. Be empathetic but direct. Keep it brief — 1-2 sentences.]\n\n${prevSpeaker} just said: "${transcription}"`;
}

function makePartnerAPrompt(
  topic: string,
  prevSpeaker: string,
  transcription: string,
) {
  return `[You are a patient in couples therapy, fighting with your partner about "${topic}". You feel strongly you're right. Be passionate but listen to the therapist. Keep responses to 1-2 sentences.]\n\n${prevSpeaker} just said: "${transcription}"`;
}

function makePartnerBPrompt(
  topic: string,
  prevSpeaker: string,
  transcription: string,
) {
  return `[You are a patient in couples therapy, fighting with your partner about "${topic}". You feel misunderstood and defensive. Express your side. Keep responses to 1-2 sentences.]\n\n${prevSpeaker} just said: "${transcription}"`;
}

function makeInterruptPrompt(topic: string) {
  return `[You can't hold it in anymore! Interrupt by saying something like "That's not true!" or "You're not listening to me!" then make your point about "${topic}". Be emotional. Keep it to 1-2 sentences.]`;
}

function makeOpeningPrompt(topic: string) {
  return `[You are Dr. Wayne, a couples therapist. Your patients just sat down. They're here because they're fighting about "${topic}". Open the session — welcome them, acknowledge the tension, and ask one of them to start explaining their side. Keep it brief — 1-2 sentences.]`;
}

const TherapySessionComponent: React.FC<{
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

  // Therapy state
  const [topic, setTopic] = useState("");
  const [sessionStarted, setSessionStarted] = useState(false);
  const sessionStartedRef = useRef(false);
  const [currentTurn, setCurrentTurn] = useState<CurrentTurn>(null);
  const currentTurnRef = useRef<CurrentTurn>(null);
  const [sessionLog, setSessionLog] = useState<LogEntry[]>([]);
  const lastAvatarTranscriptionRef = useRef("");
  const topicRef = useRef("");

  // Turn alternation: therapist alternates between A and B
  const nextPartnerRef = useRef<"partnerA" | "partnerB">("partnerA");

  // Interrupt mechanic
  const interruptTimerRef = useRef<NodeJS.Timeout | null>(null);
  const wasInterruptRef = useRef(false);
  // When we call session.interrupt(), the interrupted agent fires AVATAR_SPEAK_ENDED.
  // This flag tells handleSpeakEnded to ignore that event (it's not a real turn end).
  const skipNextSpeakEndedRef = useRef(false);

  const logEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    agentsRef.current = agents;
  }, [agents]);

  useEffect(() => {
    currentTurnRef.current = currentTurn;
  }, [currentTurn]);

  useEffect(() => {
    sessionStartedRef.current = sessionStarted;
  }, [sessionStarted]);

  useEffect(() => {
    topicRef.current = topic;
  }, [topic]);

  // Auto-scroll log
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [sessionLog]);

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

  // Start voice chat then immediately mute
  useEffect(() => {
    if (sessionState === SessionState.CONNECTED && !isActive) {
      startVoiceChat().then(() => mute());
    }
  }, [sessionState, isActive, startVoiceChat, mute]);

  // Add Partner A and Partner B as additional agents once connected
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
    console.log("[Therapy] SDK session ID:", activeSessionId);

    if (sessionRef.current) {
      sessionRef.current.suppressDisconnect = true;
    }

    (async () => {
      const partnersToAdd = [PARTNER_A, PARTNER_B];
      for (const partner of partnersToAdd) {
        const localId = crypto.randomUUID();
        setAgents((prev) => [
          ...prev,
          { id: localId, label: partner.label, status: "adding" },
        ]);

        try {
          const res = await fetch("/api/add-agent", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              session_id: activeSessionId,
              context_id: partner.contextId,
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
          console.log(`[Therapy] Agent ${partner.label} added:`, heygenAgentId);
          setAgents((prev) =>
            prev.map((a) =>
              a.id === localId
                ? { ...a, status: "added", agentId: heygenAgentId }
                : a,
            ),
          );
        } catch (err) {
          console.error(`[Therapy] Error adding ${partner.label}:`, err);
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

      console.log("[Therapy] TrackSubscribed:", identity, track.kind);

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

  // Helper: get agent IDs
  const getPartnerAAgent = useCallback(() => {
    return agentsRef.current.find(
      (a) => a.label === PARTNER_A.label && a.status === "added" && a.agentId,
    );
  }, []);

  const getPartnerBAgent = useCallback(() => {
    return agentsRef.current.find(
      (a) => a.label === PARTNER_B.label && a.status === "added" && a.agentId,
    );
  }, []);

  // Helper: start interrupt timer when a partner begins speaking
  const maybeStartInterruptTimer = useCallback(
    (speakingPartner: "partnerA" | "partnerB") => {
      // Clear any existing timer
      if (interruptTimerRef.current) {
        clearTimeout(interruptTimerRef.current);
        interruptTimerRef.current = null;
      }

      // 30% chance of interrupt
      if (Math.random() >= 0.3) return;

      const session = sessionRef.current;
      if (!session) return;

      interruptTimerRef.current = setTimeout(() => {
        interruptTimerRef.current = null;

        // Determine which partner is speaking and which will interrupt
        const speakingAgent =
          speakingPartner === "partnerA"
            ? getPartnerAAgent()
            : getPartnerBAgent();
        const interruptingPartner =
          speakingPartner === "partnerA" ? "partnerB" : "partnerA";
        const interruptingAgent =
          interruptingPartner === "partnerA"
            ? getPartnerAAgent()
            : getPartnerBAgent();

        if (!speakingAgent?.agentId || !interruptingAgent?.agentId) return;

        console.log(
          `[Therapy] INTERRUPT! ${interruptingPartner} interrupts ${speakingPartner}`,
        );

        // Skip the SPEAK_ENDED event that the interrupted agent will fire
        skipNextSpeakEndedRef.current = true;

        // Interrupt the current speaker
        session.interrupt(speakingAgent.agentId);

        // Log the interruption
        setSessionLog((prev) => [
          ...prev,
          {
            speaker:
              interruptingPartner === "partnerA"
                ? PARTNER_A.label
                : PARTNER_B.label,
            text: "* interrupts *",
            isInterrupt: true,
          },
        ]);

        // Set turn to interrupting partner and send interrupt prompt
        wasInterruptRef.current = true;
        currentTurnRef.current = interruptingPartner;
        setCurrentTurn(interruptingPartner);

        sendMessage(
          makeInterruptPrompt(topicRef.current),
          interruptingAgent.agentId,
        );
      }, 5000);
    },
    [sessionRef, getPartnerAAgent, getPartnerBAgent, sendMessage],
  );

  // Therapy orchestration
  useEffect(() => {
    if (!sessionRef.current) return;
    const session = sessionRef.current;

    const handleAvatarTranscription = (event: {
      text: string;
      agent_id?: string;
    }) => {
      console.log(
        "[Therapy] AVATAR_TRANSCRIPTION (turn=" + currentTurnRef.current + "):",
        event.text,
      );
      lastAvatarTranscriptionRef.current = event.text;
    };

    const handleSpeakEnded = () => {
      if (!sessionStartedRef.current) return;

      // If this SPEAK_ENDED was caused by session.interrupt(), ignore it —
      // the interrupter is already speaking, don't forward to anyone else.
      if (skipNextSpeakEndedRef.current) {
        skipNextSpeakEndedRef.current = false;
        console.log("[Therapy] AVATAR_SPEAK_ENDED (skipped — from interrupt)");
        lastAvatarTranscriptionRef.current = "";
        return;
      }

      // Always clear interrupt timer first
      if (interruptTimerRef.current) {
        clearTimeout(interruptTimerRef.current);
        interruptTimerRef.current = null;
      }

      const transcription = lastAvatarTranscriptionRef.current;
      const turn = currentTurnRef.current;
      const currentTopic = topicRef.current;

      console.log(
        "[Therapy] AVATAR_SPEAK_ENDED turn:",
        turn,
        "transcription:",
        transcription,
      );

      if (!transcription || !turn) return;

      const partnerAAgent = getPartnerAAgent();
      const partnerBAgent = getPartnerBAgent();

      // Log what was just said
      const speakerLabel =
        turn === "therapist"
          ? THERAPIST.label
          : turn === "partnerA"
            ? PARTNER_A.label
            : PARTNER_B.label;

      setSessionLog((prev) => [
        ...prev,
        { speaker: speakerLabel, text: transcription },
      ]);
      lastAvatarTranscriptionRef.current = "";

      if (turn === "therapist") {
        // Therapist done → forward to next partner
        const nextPartner = nextPartnerRef.current;
        const nextAgent =
          nextPartner === "partnerA" ? partnerAAgent : partnerBAgent;

        if (!nextAgent?.agentId) return;

        // Alternate for next time
        nextPartnerRef.current =
          nextPartner === "partnerA" ? "partnerB" : "partnerA";

        currentTurnRef.current = nextPartner;
        setCurrentTurn(nextPartner);

        const prompt =
          nextPartner === "partnerA"
            ? makePartnerAPrompt(currentTopic, THERAPIST.label, transcription)
            : makePartnerBPrompt(currentTopic, THERAPIST.label, transcription);

        console.log(`[Therapy] Forwarding to ${nextPartner}`);
        sendMessage(prompt, nextAgent.agentId);

        // Maybe start interrupt timer
        maybeStartInterruptTimer(nextPartner);
      } else if (turn === "partnerA") {
        // Partner A done → back to therapist
        wasInterruptRef.current = false;
        currentTurnRef.current = "therapist";
        setCurrentTurn("therapist");

        const prompt = makeTherapistPrompt(
          currentTopic,
          PARTNER_A.label,
          transcription,
        );
        console.log("[Therapy] Forwarding to therapist");
        sendMessage(prompt);
      } else if (turn === "partnerB") {
        // Partner B done → back to therapist
        wasInterruptRef.current = false;
        currentTurnRef.current = "therapist";
        setCurrentTurn("therapist");

        const prompt = makeTherapistPrompt(
          currentTopic,
          PARTNER_B.label,
          transcription,
        );
        console.log("[Therapy] Forwarding to therapist");
        sendMessage(prompt);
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
  }, [
    sessionRef,
    sendMessage,
    getPartnerAAgent,
    getPartnerBAgent,
    maybeStartInterruptTimer,
  ]);

  // Start session: therapist opens
  const handleStartSession = () => {
    if (!topic.trim()) return;

    const partnerAAgent = getPartnerAAgent();
    const partnerBAgent = getPartnerBAgent();
    if (!partnerAAgent?.agentId || !partnerBAgent?.agentId) {
      console.warn("[Therapy] Partners not ready yet");
      return;
    }

    setSessionStarted(true);
    setSessionLog([]);
    lastAvatarTranscriptionRef.current = "";
    nextPartnerRef.current = "partnerA";
    wasInterruptRef.current = false;

    currentTurnRef.current = "therapist";
    setCurrentTurn("therapist");

    console.log("[Therapy] Starting session, therapist opens");
    sendMessage(makeOpeningPrompt(topic));
  };

  const handleStop = () => {
    setSessionStarted(false);
    currentTurnRef.current = null;
    setCurrentTurn(null);
    if (interruptTimerRef.current) {
      clearTimeout(interruptTimerRef.current);
      interruptTimerRef.current = null;
    }
    stopSession();
  };

  const allAgentsReady =
    agents.filter((a) => a.status === "added").length === 2 &&
    sessionState === SessionState.CONNECTED;

  return (
    <div className="w-[1200px] max-w-full h-full flex flex-col items-center justify-center gap-4 py-4">
      <h1 className="text-2xl font-bold text-teal-400">
        Wayne Therapy: Couples Counseling
      </h1>

      {/* 3-column grid for therapist + 2 partners */}
      <div
        className="relative w-full overflow-hidden"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(3, 1fr)",
          gap: "4px",
        }}
      >
        {/* Therapist — main agent */}
        <div
          className={`relative aspect-video flex items-center justify-center bg-black ${
            currentTurn === "therapist" ? "ring-4 ring-teal-400" : ""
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
              currentTurn === "therapist"
                ? "bg-teal-400 text-black font-bold"
                : "bg-black/60 text-white"
            }`}
          >
            {THERAPIST.label}
            {currentTurn === "therapist" ? " (speaking)" : ""}
          </span>
        </div>

        {/* Partner A — first added agent */}
        {agentParticipants.length > 0 && agentParticipants[0] ? (
          <div
            className={`relative aspect-video flex items-center justify-center bg-black ${
              currentTurn === "partnerA" ? "ring-4 ring-teal-400" : ""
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
                currentTurn === "partnerA"
                  ? "bg-teal-400 text-black font-bold"
                  : "bg-black/60 text-white"
              }`}
            >
              {PARTNER_A.label}
              {currentTurn === "partnerA" ? " (speaking)" : ""}
            </span>
          </div>
        ) : (
          <div className="relative aspect-video flex items-center justify-center bg-black/50">
            <span className="text-white text-lg">
              {agents.find((a) => a.label === PARTNER_A.label)?.status ===
              "adding"
                ? "Adding Partner A..."
                : agents.find((a) => a.label === PARTNER_A.label)?.status ===
                    "error"
                  ? "Error adding Partner A"
                  : "Waiting for Partner A..."}
            </span>
          </div>
        )}

        {/* Partner B — second added agent */}
        {agentParticipants.length > 1 && agentParticipants[1] ? (
          <div
            className={`relative aspect-video flex items-center justify-center bg-black ${
              currentTurn === "partnerB" ? "ring-4 ring-teal-400" : ""
            }`}
          >
            <video
              ref={getAgentVideoRef(agentParticipants[1])}
              autoPlay
              playsInline
              className="w-full h-full object-contain"
            />
            <span
              className={`absolute top-2 left-2 text-xs px-2 py-1 rounded ${
                currentTurn === "partnerB"
                  ? "bg-teal-400 text-black font-bold"
                  : "bg-black/60 text-white"
              }`}
            >
              {PARTNER_B.label}
              {currentTurn === "partnerB" ? " (speaking)" : ""}
            </span>
          </div>
        ) : (
          <div className="relative aspect-video flex items-center justify-center bg-black/50">
            <span className="text-white text-lg">
              {agents.find((a) => a.label === PARTNER_B.label)?.status ===
              "adding"
                ? "Adding Partner B..."
                : agents.find((a) => a.label === PARTNER_B.label)?.status ===
                    "error"
                  ? "Error adding Partner B"
                  : "Waiting for Partner B..."}
            </span>
          </div>
        )}
      </div>

      {/* Topic input + controls */}
      <div className="flex gap-3 items-center">
        {!sessionStarted ? (
          <>
            <input
              type="text"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="What are they fighting about?"
              className="px-4 py-3 rounded-md bg-gray-800 text-white border border-gray-600 focus:border-teal-400 focus:outline-none w-80"
              onKeyDown={(e) => {
                if (e.key === "Enter") handleStartSession();
              }}
            />
            <button
              className={`px-6 py-3 rounded-md font-bold text-lg ${
                allAgentsReady && topic.trim()
                  ? "bg-teal-400 text-black hover:bg-teal-300"
                  : "bg-gray-600 text-gray-400 cursor-not-allowed"
              }`}
              onClick={handleStartSession}
              disabled={!allAgentsReady || !topic.trim()}
            >
              Start Session
            </button>
          </>
        ) : (
          <button
            className="bg-red-500 text-white px-6 py-3 rounded-md font-bold text-lg hover:bg-red-400"
            onClick={handleStop}
          >
            Stop Session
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
          Agents: {agents.filter((a) => a.status === "added").length}/2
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
        {currentTurn && (
          <p className="text-teal-300 font-bold">
            Current turn:{" "}
            {currentTurn === "therapist"
              ? THERAPIST.label
              : currentTurn === "partnerA"
                ? PARTNER_A.label
                : PARTNER_B.label}
          </p>
        )}
      </div>

      {/* Session log */}
      {sessionLog.length > 0 && (
        <div className="w-full max-w-2xl mt-2 border border-gray-700 rounded p-3 max-h-80 overflow-y-auto">
          <p className="text-xs text-gray-400 mb-2">Session Log:</p>
          {sessionLog.map((entry, i) => (
            <div key={i} className={`mb-2 ${entry.isInterrupt ? "pl-4" : ""}`}>
              <span
                className={`font-bold text-sm ${
                  entry.isInterrupt
                    ? "text-red-400 italic"
                    : entry.speaker === THERAPIST.label
                      ? "text-teal-400"
                      : "text-green-400"
                }`}
              >
                {entry.speaker}:
              </span>{" "}
              <span
                className={`text-sm ${entry.isInterrupt ? "text-red-300 italic" : "text-white"}`}
              >
                {entry.text}
              </span>
            </div>
          ))}
          <div ref={logEndRef} />
        </div>
      )}
    </div>
  );
};

export const WayneTherapyDemo: React.FC = () => {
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
            context_id: WAYNE_THERAPIST_CONTEXT_ID,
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
        <p className="text-white text-lg">Starting therapy session...</p>
      </div>
    );
  }

  return (
    <LiveAvatarContextProvider
      sessionAccessToken={sessionToken}
      voiceChatConfig={false}
    >
      <TherapySessionComponent onSessionStopped={handleSessionStopped} />
    </LiveAvatarContextProvider>
  );
};
