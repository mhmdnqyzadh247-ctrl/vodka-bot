
const express = require("express");

const app = express();
const PORT = process.env.PORT || 3000;
const TOKEN = process.env.RUBIKA_TOKEN;

app.use(express.json());

const API = "https://messengerg2b1.iranlms.ir/v3";

async function rubika(method, data = {}) {
  if (!TOKEN) throw new Error("RUBIKA_TOKEN missing");

  const response = await fetch(
    `${API}/${TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(20000)
    }
  );

  const result = await response.json();

  if (!response.ok || result.status !== "OK") {
    throw new Error(JSON.stringify(result));
  }

  return result.data;
}

app.get("/", (req, res) => {
  res.send("VODKA BOT - ROYAL EDITION 👑");
});

app.get("/status", (req, res) => {
  res.json({ bot: "VODKA BOT", server: "online" });
});

app.get("/test-rubika", async (req, res) => {
  try {
    const bot = await rubika("getMe");
    res.json({
      status: "success",
      message: "Rubika connected",
      bot
    });
  } catch (error) {
    res.status(502).json({
      status: "error",
      message: error.message
    });
  }
});

let offsetId = null;
let polling = false;

const sleep = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

async function startPolling() {
  if (polling || !TOKEN) return;
  polling = true;

  console.log("VODKA BOT polling started");

  while (true) {
    try {
      const data = { limit: 10 };
      if (offsetId) data.offset_id = offsetId;

      const result = await rubika("getUpdates", data);

      for (const update of result.updates || []) {
        const msg = update.new_message;

        if (msg) {
          console.log("New message received", {
            chat_id: update.chat_id || msg.chat_id,
            message_id: msg.message_id,
            sender_id: msg.sender_id,
            text: msg.text
          });
        }
      }

      offsetId = result.next_offset_id || offsetId;
      await sleep(1500);

    } catch (error) {
      console.error("Polling error:", {
  message: error.message,
  cause: error.cause?.message,
  code: error.cause?.code
});
      await sleep(5000);
    }
  }
}

app.listen(PORT, "0.0.0.0", () => {
  console.log("VODKA BOT server started on port " + PORT);
  startPolling();
});
