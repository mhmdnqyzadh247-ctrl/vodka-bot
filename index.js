const express = require("express");

const app = express();
const PORT = process.env.PORT || 3000;

app.get("/", (req, res) => {
  res.send("VODKA BOT - ROYAL EDITION");
});

app.get("/status", (req, res) => {
  res.json({
    bot: "VODKA BOT",
    status: "online"
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("VODKA BOT server started");
});
