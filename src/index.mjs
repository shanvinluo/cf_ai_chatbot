import { DurableObject } from "cloudflare:workers";

// ---------- Worker entrypoint ----------
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Simple chat API
    if (url.pathname === "/api/chat" && request.method === "POST") {
      let body;
      try {
        body = await request.json();
      } catch {
        return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }

      const userMessage = (body && body.message || "").trim();
      let sessionId = body && body.sessionId;

      if (!userMessage) {
        return new Response(JSON.stringify({ error: "message is required" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }

      // Create session id if not provided
      if (!sessionId) {
        sessionId = crypto.randomUUID();
      }

      // Get Durable Object stub for this session
      const id = env.CHAT_SESSIONS.idFromName(sessionId);
      const stub = env.CHAT_SESSIONS.get(id);

      // Get recent history from DO
      const context = await stub.getContext();
      const history = Array.isArray(context.history) ? context.history : [];

      const messages = [
        {
          role: "system",
          content:
            "You are an AI study coach. Be concise, helpful, and explain things clearly.",
        },
        ...history,
        { role: "user", content: userMessage },
      ];

      // Call Workers AI – Llama 3.3 70B instruct fp8 fast
      const aiResult = await env.AI.run(
        "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        { messages }
      );

      // Workers AI returns an object with a `response` string for text generation :contentReference[oaicite:5]{index=5}
      const assistantMessage =
        aiResult?.response ||
        aiResult?.choices?.[0]?.message?.content ||
        "Sorry, I had trouble generating a response.";

      // Persist updated conversation in DO
      await stub.appendMessages(userMessage, assistantMessage);

      return new Response(
        JSON.stringify({
          sessionId,
          reply: assistantMessage,
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        }
      );
    }

    // Root: serve basic HTML chat UI
    if (url.pathname === "/" && request.method === "GET") {
      return new Response(HTML_SHELL, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }

    return new Response("Not found", { status: 404 });
  },
};

// ---------- Durable Object: ChatSession ----------
export class ChatSession extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
  }

  // RPC method – called from Worker via stub.getContext()
  async getContext() {
    const history = (await this.ctx.storage.get("history")) || [];
    return { history };
  }

  // RPC method – called from Worker via stub.appendMessages()
  async appendMessages(userMessage, assistantMessage) {
    const history = (await this.ctx.storage.get("history")) || [];

    history.push({ role: "user", content: userMessage });
    history.push({ role: "assistant", content: assistantMessage });

    // keep last 10 turns (20 messages) as "short-term memory"
    const trimmed = history.slice(-20);

    await this.ctx.storage.put("history", trimmed);
    return { history: trimmed };
  }
}

// ---------- Embedded HTML UI ----------
const HTML_SHELL = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Cloudflare AI Coach</title>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>
    :root {
      color-scheme: dark;
      --bg: #0f172a;
      --card: rgba(30, 41, 59, 0.7);
      --glass: rgba(255, 255, 255, 0.06);
      --border: rgba(148, 163, 184, 0.25);
      --primary: #38bdf8;
      --accent: #22c55e;
    }

    body {
      margin: 0;
      background: var(--bg);
      font-family: system-ui, sans-serif;
      color: #e2e8f0;
      display: flex;
      justify-content: center;
      height: 100vh;
    }

    .container {
      width: 100%;
      max-width: 800px;
      height: 100%;
      display: flex;
      flex-direction: column;
      padding: 20px;
      box-sizing: border-box;
      gap: 10px;
    }

    .glass-card {
      flex: 1;
      display: flex;
      flex-direction: column;
      backdrop-filter: blur(25px);
      background: var(--glass);
      border: 1px solid var(--border);
      border-radius: 20px;
      overflow: hidden;
    }

    .header {
      padding: 16px;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .title {
      font-size: 1.2rem;
      font-weight: 600;
    }

    .badge {
      font-size: 0.65rem;
      padding: 4px 8px;
      border: 1px solid var(--primary);
      color: var(--primary);
      border-radius: 20px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }

    #messages {
      flex: 1;
      padding: 20px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .msg {
      max-width: 80%;
      padding: 12px 16px;
      border-radius: 16px;
      line-height: 1.5;
      animation: fadeIn 0.3s ease;
      white-space: pre-wrap;
    }

    .msg.user {
      margin-left: auto;
      background: linear-gradient(135deg, var(--primary), var(--accent));
      color: #0f172a;
      font-weight: 500;
    }

    .msg.assistant {
      margin-right: auto;
      background: var(--card);
      border: 1px solid var(--border);
    }

    .typing {
      display: inline-block;
      margin-left: 4px;
      animation: blink 1s infinite;
    }

    @keyframes fadeIn {
      from { opacity: 0; transform: translateY(8px); }
      to { opacity: 1; transform: translateY(0); }
    }

    @keyframes blink {
      0% {opacity: .2;}
      20% {opacity: 1;}
      100% {opacity: .2;}
    }

    .footer {
      padding: 16px;
      border-top: 1px solid var(--border);
      display: flex;
      gap: 10px;
      background: var(--glass);
      backdrop-filter: blur(25px);
      border-radius: 16px;
    }

    input {
      flex: 1;
      padding: 12px 16px;
      border-radius: 14px;
      border: 1px solid var(--border);
      background: rgba(255,255,255,0.04);
      color: #e2e8f0;
      font-size: 1rem;
      outline: none;
    }

    input:focus {
      border-color: var(--primary);
      box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.3);
    }

    button {
      padding: 12px 16px;
      border-radius: 14px;
      background: var(--primary);
      font-weight: 600;
      border: none;
      cursor: pointer;
      transition: 0.2s;
    }

    button:hover {
      background: #0ea5e9;
    }

    button:disabled {
      opacity: 0.5;
      cursor: default;
    }
  </style>
</head>

<body>
  <div class="container">
    <div class="glass-card">
      <div class="header">
        <span class="title">Cloudflare AI Coach</span>
        <span class="badge">Workers AI + Durable Objects</span>
      </div>

      <div id="messages"></div>

      <form class="footer" id="chat-form">
        <input id="chat-input" placeholder="Ask anything… (e.g., 'Explain Dijkstra algorithm')" />
        <button type="submit">Send</button>
      </form>
    </div>
  </div>

  <script>
    const messagesEl = document.getElementById("messages");
    const form = document.getElementById("chat-form");
    const input = document.getElementById("chat-input");
    const button = form.querySelector("button");

    let sessionId = localStorage.getItem("cf_ai_chat_session") || null;
    let isSending = false;

    function addMessage(role, text, isTyping = false) {
      const div = document.createElement("div");
      div.classList.add("msg", role);

      if (isTyping) {
        div.innerHTML = \`Thinking<span class="typing">...</span>\`;
      } else {
        div.textContent = text;
      }

      messagesEl.appendChild(div);
      messagesEl.scrollTop = messagesEl.scrollHeight;
      return div;
    }

    function setSendingState(sending) {
      isSending = sending;
      button.disabled = sending;
    }

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (isSending) return;

      const text = (input.value || "").trim();
      if (!text) return;

      addMessage("user", text);
      input.value = "";
      setSendingState(true);

      const thinkingBubble = addMessage("assistant", "", true);

      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId, message: text }),
        });

        const data = await res.json();
        if (!sessionId && data.sessionId) {
          sessionId = data.sessionId;
          localStorage.setItem("cf_ai_chat_session", sessionId);
        }

        thinkingBubble.remove();
        addMessage("assistant", data.reply);
      } catch (err) {
        thinkingBubble.remove();
        addMessage("assistant", "Something went wrong.");
      } finally {
        setSendingState(false);
      }
    });
  </script>
</body>
</html>`;
