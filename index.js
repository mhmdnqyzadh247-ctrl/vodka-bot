
const express = require("express");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

app.get("/", (req, res) => {
  res.send("VODKA BOT - ROYAL EDITION 👑");
});

app.get("/status", (req, res) => {
  res.json({
    bot: "VODKA BOT",
    server: "online"
  });
});

// Test Rubika connection
app.get("/test-rubika", async (req, res) => {
  const token = process.env.RUBIKA_TOKEN;

  if (!token) {
    return res.status(500).json({
      status: "error",
      message: "RUBIKA_TOKEN موجود نیست"
    });
  }

  try {
    const response = await fetch(
      `https://messengerg2b1.iranlms.ir/v3/${token}/getMe`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({})
      }
    );

    const result = await response.json();

    if (response.ok && result.status === "OK") {
      return res.json({
        status: "success",
        message: "اتصال به روبیکا موفق بود 👑",
        bot: result.data
      });
    }

    return res.status(502).json({
      status: "error",
      message: "روبیکا درخواست را تأیید نکرد",
      http_status: response.status,
      rubika_response: result
    });

  } catch (error) {
    return res.status(502).json({
      status: "error",
      message: "خطا در ارتباط با روبیکا",
      detail: error.message
    });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("VODKA BOT server started on port " + PORT);
});
