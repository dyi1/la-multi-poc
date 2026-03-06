import { NextRequest } from "next/server";
import {
  API_KEY,
  API_URL,
  AVATAR_ID,
  VOICE_ID,
  CONTEXT_ID,
  LANGUAGE,
  IS_SANDBOX,
} from "../secrets";

interface AddAgentRequestBody {
  session_id: string;
  context_id?: string;
}

export async function POST(request: NextRequest) {
  try {
    const body: AddAgentRequestBody = await request.json();
    const { session_id, context_id } = body;

    if (!session_id) {
      return new Response(JSON.stringify({ error: "session_id is required" }), {
        status: 400,
      });
    }

    const contextId = context_id || CONTEXT_ID;
    const res = await fetch(`${API_URL}/v1/sessions/add_agent`, {
      method: "POST",
      headers: {
        "X-API-KEY": API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        session_id,
        avatar_id: AVATAR_ID,
        avatar_persona: {
          voice_id: VOICE_ID,
          context_id: contextId,
          language: LANGUAGE,
        },
        is_sandbox: IS_SANDBOX,
      }),
    });

    console.log(">>> [DIAG] HeyGen add_agent response status:", res.status);
    const rawBody = await res.text();
    console.log(">>> [DIAG] HeyGen add_agent response body:", rawBody);

    // Re-parse since we consumed the body with .text()
    let parsedBody: any;
    try {
      parsedBody = JSON.parse(rawBody);
    } catch {
      parsedBody = null;
    }

    if (!res.ok) {
      let errorMessage = "Failed to add agent";

      if (parsedBody) {
        if (parsedBody.data && parsedBody.data.length > 0) {
          errorMessage = parsedBody.data[0].message;
        } else if (parsedBody.error) {
          errorMessage = parsedBody.error;
        } else if (parsedBody.message) {
          errorMessage = parsedBody.message;
        }
      } else {
        errorMessage = rawBody || errorMessage;
      }

      return new Response(JSON.stringify({ error: errorMessage }), {
        status: res.status,
      });
    }

    return new Response(JSON.stringify(parsedBody ?? rawBody), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
      },
    });
  } catch (error) {
    console.error("Error adding agent:", error);
    return new Response(JSON.stringify({ error: (error as Error).message }), {
      status: 500,
    });
  }
}
