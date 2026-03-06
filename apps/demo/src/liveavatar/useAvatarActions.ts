import { useCallback } from "react";
import { useLiveAvatarContext } from "./context";

export const useAvatarActions = (mode: "FULL" | "LITE") => {
  const { sessionRef } = useLiveAvatarContext();

  const interrupt = useCallback(
    (agentId?: string) => {
      return sessionRef.current.interrupt(agentId);
    },
    [sessionRef],
  );

  const repeat = useCallback(
    async (message: string, agentId?: string) => {
      if (mode === "FULL") {
        return sessionRef.current.repeat(message, agentId);
      } else if (mode === "LITE") {
        const res = await fetch("/api/elevenlabs-text-to-speech", {
          method: "POST",
          body: JSON.stringify({ text: message }),
        });
        const { audio } = await res.json();
        return sessionRef.current.repeatAudio(audio, agentId);
      }
    },
    [sessionRef, mode],
  );

  const startListening = useCallback(
    (agentId?: string) => {
      return sessionRef.current.startListening(agentId);
    },
    [sessionRef],
  );

  const stopListening = useCallback(
    (agentId?: string) => {
      return sessionRef.current.stopListening(agentId);
    },
    [sessionRef],
  );

  return {
    interrupt,
    repeat,
    startListening,
    stopListening,
  };
};
