"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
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
  VoiceChatConfig,
} from "@heygen/liveavatar-web-sdk";
import { useAvatarActions } from "../liveavatar/useAvatarActions";
import { SessionMode, AgentInfo } from "./LiveAvatarDemo";

const Button: React.FC<{
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}> = ({ onClick, disabled, children }) => {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="bg-white text-black px-4 py-2 rounded-md"
    >
      {children}
    </button>
  );
};

const LiveAvatarSessionComponent: React.FC<{
  mode: SessionMode;
  sessionId?: string | null;
  agents: AgentInfo[];
  onAddAgent?: (sessionId: string) => void;
  onSessionStopped: () => void;
}> = ({ mode, sessionId, agents, onAddAgent, onSessionStopped }) => {
  const [message, setMessage] = useState("");
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const {
    sessionState,
    isStreamReady,
    startSession,
    stopSession,
    connectionQuality,
    keepAlive,
    attachElement,
  } = useSession();
  const { sessionRef } = useLiveAvatarContext();
  const [liveKitMeetUrl, setLiveKitMeetUrl] = useState<string | null>(null);

  // Dynamic multi-avatar state
  const [agentParticipants, setAgentParticipants] = useState<string[]>([]);
  const agentVideoRefs = useRef<Map<string, HTMLVideoElement>>(new Map());
  const pendingTracks = useRef<Map<string, any[]>>(new Map());
  const onSessionConnectedCalledRef = useRef(false);

  const {
    isAvatarTalking,
    isUserTalking,
    isMuted,
    isActive,
    isLoading,
    start,
    stop,
    mute,
    unmute,
    startPushToTalk,
    stopPushToTalk,
    error: voiceChatError,
  } = useVoiceChat();

  // For useAvatarActions, treat FULL_PTT and MULTI as FULL since they share the same API
  const avatarActionsMode =
    mode === "FULL_PTT" || mode === "MULTI" ? "FULL" : mode;
  const { interrupt, repeat, startListening, stopListening } =
    useAvatarActions(avatarActionsMode);

  // For useTextChat, treat FULL_PTT and MULTI as FULL since they share the same API
  const textChatMode = mode === "FULL_PTT" || mode === "MULTI" ? "FULL" : mode;
  const { sendMessage } = useTextChat(textChatMode);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (sessionState === SessionState.DISCONNECTED) {
      onSessionStopped();
    }
  }, [sessionState, onSessionStopped]);

  useEffect(() => {
    if (isStreamReady && videoRef.current) {
      attachElement(videoRef.current);
    }
  }, [attachElement, isStreamReady]);

  useEffect(() => {
    if (sessionState === SessionState.INACTIVE) {
      startSession();
    }
  }, [startSession, sessionState]);

  // Effect: Build LiveKit Meet URL when session is connected
  useEffect(() => {
    if (
      sessionState !== SessionState.CONNECTED ||
      !sessionRef.current?.livekitUrl ||
      !sessionRef.current?.livekitClientToken
    ) {
      return;
    }
    const url = sessionRef.current.livekitUrl;
    const token = sessionRef.current.livekitClientToken;
    const meetUrl = `https://meet.livekit.io/custom?liveKitUrl=${encodeURIComponent(url)}&token=${encodeURIComponent(token)}`;
    setLiveKitMeetUrl(meetUrl);
  }, [sessionState, sessionRef]);

  // Effect: Suppress disconnect while any add-agent call is in flight
  useEffect(() => {
    if (mode !== "MULTI" || !sessionRef.current) return;
    const anyAdding = agents.some((a) => a.status === "adding");
    sessionRef.current.suppressDisconnect = anyAdding;
  }, [mode, agents, sessionRef]);

  // Effect: Trigger first add-agent when MULTI mode connects
  useEffect(() => {
    if (
      mode !== "MULTI" ||
      sessionState !== SessionState.CONNECTED ||
      !sessionId ||
      onSessionConnectedCalledRef.current ||
      !onAddAgent
    ) {
      return;
    }
    onSessionConnectedCalledRef.current = true;
    // Suppress disconnect before the first add-agent call
    if (sessionRef.current) {
      sessionRef.current.suppressDisconnect = true;
    }
    onAddAgent(sessionId);
  }, [mode, sessionState, sessionId, onAddAgent, sessionRef]);

  // Effect: Listen for non-heygen participant tracks in MULTI mode
  useEffect(() => {
    if (mode !== "MULTI" || !sessionRef.current) return;
    const room = sessionRef.current.liveKitRoom;
    if (!room) return;

    const handleTrackSubscribed = (
      track: any,
      _publication: any,
      participant: any,
    ) => {
      const identity: string = participant.identity;
      // Skip the primary heygen participant
      if (identity.startsWith("heygen")) return;
      if (track.kind !== "video" && track.kind !== "audio") return;

      console.log(">>> [DIAG] Agent TrackSubscribed:", identity, track.kind);

      // Only register a video slot when we see a video track
      if (track.kind === "video") {
        setAgentParticipants((prev) => {
          if (prev.includes(identity)) return prev;
          return [...prev, identity];
        });
      }

      // Try to attach to existing video element
      const el = agentVideoRefs.current.get(identity);
      if (el) {
        track.attach(el);
      } else {
        // Store pending track — will attach when video ref mounts
        const pending = pendingTracks.current.get(identity) || [];
        pending.push(track);
        pendingTracks.current.set(identity, pending);
      }
    };

    room.on(RoomEvent.TrackSubscribed, handleTrackSubscribed);
    return () => {
      room.off(RoomEvent.TrackSubscribed, handleTrackSubscribed);
    };
  }, [mode, sessionRef, sessionState]);

  // Callback ref factory: attaches pending tracks when a video element mounts
  const getAgentVideoRef = useCallback(
    (identity: string) => (el: HTMLVideoElement | null) => {
      if (el) {
        agentVideoRefs.current.set(identity, el);
        // Attach any tracks that arrived before the element mounted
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

  // The resolved agentId to send with commands (undefined = all/default)
  const targetAgentId = selectedAgentId || undefined;

  // Agents available for targeting in the dropdown
  const readyAgents = agents.filter((a) => a.status === "added" && a.agentId);

  // Calculate how many loading placeholders to show
  const addingCount = agents.filter((a) => a.status === "adding").length;
  const pendingSlots = Math.max(0, addingCount - agentParticipants.length);

  // Total video slots = primary + connected agents + pending placeholders
  const totalSlots = 1 + agentParticipants.length + pendingSlots;
  // Square grid: columns = ceil(sqrt(total))
  const gridCols =
    mode === "MULTI" && totalSlots > 1 ? Math.ceil(Math.sqrt(totalSlots)) : 1;

  const VoiceChatComponents = (
    <>
      <p>Voice Chat Active: {isActive ? "true" : "false"}</p>
      <p>Voice Chat Loading: {isLoading ? "true" : "false"}</p>
      {voiceChatError && (
        <p className="text-red-500">Voice Chat Error: {voiceChatError}</p>
      )}
      {isActive && <p>Muted: {isMuted ? "true" : "false"}</p>}
      <Button
        onClick={() => {
          if (isActive) {
            stop();
          } else {
            start();
          }
        }}
        disabled={isLoading}
      >
        {isActive ? "Stop Voice Chat" : "Start Voice Chat"}
      </Button>
      {isActive && (
        <Button
          onClick={() => {
            if (isMuted) {
              unmute();
            } else {
              mute();
            }
          }}
        >
          {isMuted ? "Unmute" : "Mute"}
        </Button>
      )}
      <div className="flex flex-row items-center justify-center gap-4">
        <Button onClick={() => startListening(targetAgentId)}>
          Start Listening
        </Button>
        <Button onClick={() => stopListening(targetAgentId)}>
          Stop Listening
        </Button>
      </div>
    </>
  );

  const PushToTalkComponents = (
    <div className="flex flex-row items-center justify-center gap-4">
      <Button
        onClick={() => {
          startListening(targetAgentId);
          startPushToTalk();
        }}
      >
        Start Push to Talk
      </Button>
      <Button
        onClick={() => {
          stopPushToTalk();
          stopListening(targetAgentId);
        }}
      >
        Stop Push to Talk
      </Button>
    </div>
  );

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
        </div>

        {/* Connected agent avatars */}
        {mode === "MULTI" &&
          agentParticipants.map((identity) => (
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
            </div>
          ))}

        {/* Loading placeholders for agents being added */}
        {mode === "MULTI" &&
          Array.from({ length: pendingSlots }).map((_, i) => (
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
      <div className="w-full h-full flex flex-col items-center justify-center gap-4">
        {liveKitMeetUrl && (
          <a
            href={liveKitMeetUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-400 hover:text-blue-300 underline break-all"
          >
            Open in LiveKit Meet
          </a>
        )}
        <p>Session state: {sessionState}</p>
        <p>Connection quality: {connectionQuality}</p>
        {mode === "MULTI" && (
          <p>
            Agents: {agentParticipants.length} connected
            {addingCount > 0 && `, ${addingCount} adding`}
          </p>
        )}
        {(mode === "FULL" || mode === "FULL_PTT" || mode === "MULTI") && (
          <p>User talking: {isUserTalking ? "true" : "false"}</p>
        )}
        <p>Avatar talking: {isAvatarTalking ? "true" : "false"}</p>

        {/* Agent target selector — MULTI mode only */}
        {mode === "MULTI" && readyAgents.length > 0 && (
          <div className="flex flex-row items-center gap-2">
            <label className="text-sm">Target:</label>
            <select
              value={selectedAgentId}
              onChange={(e) => setSelectedAgentId(e.target.value)}
              className="bg-white text-black px-3 py-2 rounded-md text-sm"
            >
              <option value="">Main Agent</option>
              {readyAgents.map((agent, i) => (
                <option key={agent.agentId} value={agent.agentId}>
                  Agent {i + 1} ({agent.agentId})
                </option>
              ))}
            </select>
          </div>
        )}

        {(mode === "FULL" || mode === "MULTI") && VoiceChatComponents}
        {mode === "FULL_PTT" && PushToTalkComponents}
        <div className="flex flex-row items-center justify-center gap-4">
          <Button onClick={() => keepAlive()}>Keep Alive</Button>
          {mode === "MULTI" && sessionId && (
            <Button
              onClick={() => onAddAgent?.(sessionId)}
              disabled={addingCount > 0}
            >
              + Add Agent
            </Button>
          )}
        </div>
        <div className="w-full h-full flex flex-row items-center justify-center gap-4">
          <Button onClick={() => interrupt(targetAgentId)}>Interrupt</Button>
        </div>
        <div className="w-full h-full flex flex-row items-center justify-center gap-4">
          <input
            type="text"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="w-[400px] bg-white text-black px-4 py-2 rounded-md"
          />
          <Button
            onClick={() => {
              sendMessage(message, targetAgentId);
              setMessage("");
            }}
          >
            Send
          </Button>
          <Button
            onClick={() => {
              repeat(message, targetAgentId);
              setMessage("");
            }}
          >
            Repeat
          </Button>
        </div>
      </div>
    </div>
  );
};

export const LiveAvatarSession: React.FC<{
  mode: SessionMode;
  sessionAccessToken: string;
  sessionId?: string | null;
  agents: AgentInfo[];
  onAddAgent?: (sessionId: string) => void;
  onSessionStopped: () => void;
  voiceChatConfig?: boolean | VoiceChatConfig;
}> = ({
  mode,
  sessionAccessToken,
  sessionId,
  agents,
  onAddAgent,
  onSessionStopped,
  voiceChatConfig = true,
}) => {
  return (
    <LiveAvatarContextProvider
      sessionAccessToken={sessionAccessToken}
      voiceChatConfig={voiceChatConfig}
    >
      <LiveAvatarSessionComponent
        mode={mode}
        sessionId={sessionId}
        agents={agents}
        onAddAgent={onAddAgent}
        onSessionStopped={onSessionStopped}
      />
    </LiveAvatarContextProvider>
  );
};
