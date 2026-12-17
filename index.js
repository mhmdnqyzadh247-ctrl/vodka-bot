
const express = require("express");

const app = express();
const PORT = process.env.PORT || 3000;
const TOKEN = process.env.RUBIKA_TOKEN;

app.get("/", (req, res) => {
  res.send("VODKA BOT - ROYAL EDITION");
});

app.get("/status", (req, res) => {
  res.json({
    bot: "VODKA BOT",
    status: "online"
  });
});

app.get("/test-bot", async (req, res) => {
  try {
    if (!TOKEN) {
      return res.status(500).json({
        status: "error",
        message: "RUBIKA_TOKEN is missing"
      });
    }

    const response = await fetch(
      `https://messengerg2b1.iranlms.ir/v3/${TOKEN}/getMe`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({})
      }
    );

    const data = await response.json();

    res.json({
      status: "checked",
      result: data
    });

  } catch (error) {
    res.status(500).json({
      status: "error",
      message: "Connection failed"
    });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("VODKA BOT server started");
});
