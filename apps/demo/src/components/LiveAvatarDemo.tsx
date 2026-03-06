"use client";

import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { LiveAvatarSession } from "./LiveAvatarSession";
import { SessionInteractivityMode } from "@heygen/liveavatar-web-sdk";

export type SessionMode = "FULL" | "FULL_PTT" | "LITE" | "MULTI";

export type AgentInfo = {
  id: string;
  agentId?: string; // agent_id from HeyGen API response
  status: "adding" | "added" | "error";
  error?: string;
};

export const LiveAvatarDemo = () => {
  const router = useRouter();
  const [sessionToken, setSessionToken] = useState("");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [mode, setMode] = useState<SessionMode>("FULL");
  const [error, setError] = useState<string | null>(null);
  const [agents, setAgents] = useState<AgentInfo[]>([]);

  const handleStartFullSession = async (pushToTalk: boolean = false) => {
    try {
      const res = await fetch("/api/start-session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ pushToTalk }),
      });
      if (!res.ok) {
        const error = await res.json();
        console.error("Failed to start full session", error);
        setError(error.error);
        return;
      }
      const { session_token } = await res.json();
      setSessionToken(session_token);
      setMode(pushToTalk ? "FULL_PTT" : "FULL");
    } catch (error: unknown) {
      setError((error as Error).message);
    }
  };

  const handleStartMultiAvatarSession = async () => {
    try {
      const res = await fetch("/api/start-session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ pushToTalk: false }),
      });
      if (!res.ok) {
        const error = await res.json();
        console.error("Failed to start multi-avatar session", error);
        setError(error.error);
        return;
      }
      const { session_token, session_id } = await res.json();
      setSessionToken(session_token);
      setSessionId(session_id);
      setMode("MULTI");
    } catch (error: unknown) {
      setError((error as Error).message);
    }
  };

  const handleStartLiteSession = async () => {
    const res = await fetch("/api/start-lite-session", {
      method: "POST",
    });
    if (!res.ok) {
      const error = await res.json();
      setError(error.error);
      return;
    }
    const { session_token } = await res.json();
    setSessionToken(session_token);
    setMode("LITE");
  };

  const onSessionStopped = () => {
    setSessionToken("");
    setSessionId(null);
    setAgents([]);
  };

  const handleAddAgent = useCallback(
    (connectedSessionId: string, context_id?: string) => {
      const agentId = crypto.randomUUID();
      setAgents((prev) => [...prev, { id: agentId, status: "adding" }]);

      fetch("/api/add-agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          session_id: connectedSessionId,
          ...(context_id && { context_id }),
        }),
      })
        .then((res) => {
          if (!res.ok) {
            return res.json().then((err) => {
              throw new Error(err.error || "Failed to add agent");
            });
          }
          return res.json();
        })
        .then((data) => {
          console.log(">>> [DIAG] add-agent response:", JSON.stringify(data));
          const heygenAgentId = data?.data?.agent_id;
          setAgents((prev) =>
            prev.map((a) =>
              a.id === agentId
                ? { ...a, status: "added", agentId: heygenAgentId }
                : a,
            ),
          );
        })
        .catch((err) => {
          console.error(">>> [DIAG] add-agent error:", err);
          setAgents((prev) =>
            prev.map((a) =>
              a.id === agentId
                ? { ...a, status: "error", error: err.message }
                : a,
            ),
          );
        });
    },
    [],
  );

  const voiceChatConfig = useMemo(() => {
    if (mode === "FULL_PTT") {
      return {
        mode: SessionInteractivityMode.PUSH_TO_TALK,
      };
    }
    return true;
  }, [mode]);

  return (
    <div className="w-full h-full flex flex-col items-center justify-center gap-4">
      {!sessionToken ? (
        <>
          {error && (
            <div className="text-red-500">
              {"Error getting session token: " + error}
            </div>
          )}
          <button
            onClick={() => handleStartFullSession(false)}
            className="w-fit bg-white text-black px-4 py-2 rounded-md"
          >
            Start Full Mode Avatar Session
          </button>

          <button
            onClick={() => handleStartFullSession(true)}
            className="w-fit bg-white text-black px-4 py-2 rounded-md"
          >
            Start Full Mode Avatar Session (Push To Talk)
          </button>

          <button
            onClick={handleStartLiteSession}
            className="w-fit bg-white text-black px-4 py-2 rounded-md"
          >
            Start Lite Mode Avatar Session
          </button>

          <button
            onClick={handleStartMultiAvatarSession}
            className="w-fit bg-white text-black px-4 py-2 rounded-md"
          >
            Start Multi-Avatar Session
          </button>

          <button
            onClick={() => router.push("/translator")}
            className="w-fit bg-white text-black px-4 py-2 rounded-md"
          >
            Start Translator
          </button>

          <button
            onClick={() => router.push("/telephone")}
            className="w-fit bg-white text-black px-4 py-2 rounded-md"
          >
            Start Translator Telephone
          </button>

          <button
            onClick={() => router.push("/rapbattle")}
            className="w-fit bg-yellow-400 text-black px-4 py-2 rounded-md font-bold"
          >
            Wayne v Wayne: Battle Rapper
          </button>

          <button
            onClick={() => router.push("/tenx")}
            className="w-fit bg-green-400 text-black px-4 py-2 rounded-md font-bold"
          >
            10xing with Wayne
          </button>

          <button
            onClick={() => router.push("/acapella")}
            className="w-fit bg-purple-400 text-black px-4 py-2 rounded-md font-bold"
          >
            Acapella Wayne
          </button>

          <button
            onClick={() => router.push("/therapy")}
            className="w-fit bg-teal-400 text-black px-4 py-2 rounded-md font-bold"
          >
            Wayne Therapy
          </button>

          <button
            disabled
            className="w-fit bg-amber-400/50 text-black/50 px-4 py-2 rounded-md font-bold cursor-not-allowed"
          >
            Shark Tank Wayne (coming soon)
          </button>

          <button
            disabled
            className="w-fit bg-orange-400/50 text-black/50 px-4 py-2 rounded-md font-bold cursor-not-allowed"
          >
            Hokage Wayne (coming soon)
          </button>

          <button
            disabled
            className="w-fit bg-red-400/50 text-black/50 px-4 py-2 rounded-md font-bold cursor-not-allowed"
          >
            Infinity War (coming soon)
          </button>

          <button
            disabled
            className="w-fit bg-indigo-400/50 text-black/50 px-4 py-2 rounded-md font-bold cursor-not-allowed"
          >
            AI Feudalism (coming soon)
          </button>

          <button
            disabled
            className="w-fit bg-pink-400/50 text-black/50 px-4 py-2 rounded-md font-bold cursor-not-allowed"
          >
            Love is Blind: Wayne ed. (coming soon)
          </button>
        </>
      ) : (
        <LiveAvatarSession
          mode={mode}
          sessionAccessToken={sessionToken}
          sessionId={sessionId}
          agents={agents}
          onAddAgent={handleAddAgent}
          voiceChatConfig={voiceChatConfig}
          onSessionStopped={onSessionStopped}
        />
      )}
    </div>
  );
};
