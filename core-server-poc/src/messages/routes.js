// Console API for system messages and the Wi-Fi watchdog (behind the
// console's auth, like the other console routes).
import { Router } from "express";
import { addMessage, clearMessages, listMessages, removeMessage } from "./store.js";
import { wifiStatus } from "./wifi.js";

export function buildMessagesRouter() {
  const router = Router();
  router.get("/messages", (req, res) => res.json(listMessages()));
  // A test message from the console, to check the panels' inbox.
  router.post("/messages/test", (req, res) =>
    res.json(addMessage({ source: "console", title: "Test message", text: "Sent from the web console to check the Messages inbox." })),
  );
  router.delete("/messages", (req, res) => {
    clearMessages();
    res.sendStatus(204);
  });
  router.delete("/messages/:id", (req, res) => res.sendStatus(removeMessage(req.params.id) ? 204 : 404));
  router.get("/system/wifi", (req, res) => res.json(wifiStatus()));
  return router;
}
