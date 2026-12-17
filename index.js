
const express = require("express");

const app = express();
const PORT = process.env.PORT || 3000;
const TOKEN = process.env.RUBIKA_TOKEN;

app.use(express.json());

let offsetId;
let polling = false;

app.get("/", (req, res) => {
  res.send("VODKA BOT - ROYAL EDITION 👑");
});

app.get("/status", (req, res) => {
  res.json({
    bot: "VODKA BOT",
    server: "online",
    polling
  });
});

async function rubika(method, data = {}) {
  const response = await fetch(
    `https://messengerg2b1.iranlms.ir/v3/${TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data)
    }
  );

  const result = await response.json();

  if (!response.ok || result.status !== "OK") {
    throw new Error(JSON.stringify(result));
  }

  return result.data;
}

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
            chat_id: msg.chat_id || update.chat_id,
            message_id: msg.message_id,
            sender_id: msg.sender_id,
            type: update.type
          });
        }
      }

      offsetId = result.next_offset_id || offsetId;

    } catch (error) {
      console.error("Polling error:", error.message, error.cause);
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
}

app.listen(PORT, "0.0.0.0", () => {
  console.log("VODKA BOT server started on port " + PORT);
  startPolling();
});
