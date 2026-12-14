// The panels' Messages inbox (esp32-c6-control ARCHITECTURE.md §6.4).
// Pull model: a panel learns the newest message id from a
//   { componentId: "device", action: "messages", value: "<id>" }
// command (sent when it comes online and when a message arrives) and shows
// unread past the last id it opened. Opening the inbox asks:
//   task "messages"            -> { last, items: [{ id, lv, ti, ago }] }  newest first
//   task "message" { id }      -> { id, lv, ti, tx, ago }
// Kept small: a panel's MQTT buffer is 2 KB.
import { getMessage, latestId, listMessages, onMessage } from "../../messages/store.js";

const LIST_MAX = 8;

const ascii = (s, max) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\x20-\x7e\n]/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim()
    .slice(0, max);

function ago(iso) {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (m < 1) return "now";
  if (m < 60) return `${m} min`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h`;
  return `${Math.round(m / 1440)} d`;
}

const brief = (m) => ({ id: m.id, lv: m.level === "warning" ? "w" : "i", ti: ascii(m.title, 40), ago: ago(m.at) });

let ctx = null;

// Tells panels the newest id: every online one, or just `ids`.
export async function notifyPanels(ids) {
  if (!ctx) return;
  for (const clientId of ids) {
    await ctx.commands
      .dispatch({ clientId, componentId: "device", action: "messages", value: String(latestId()) })
      .catch((err) => ctx.logger.warn(`[messages] not sent to ${clientId}: ${err.message}`));
  }
}

const messages = {
  manifest: {
    id: "messages",
    version: "0.1.0",
    displayName: "Messages",
    permissions: { stateRead: true, commandDispatch: true },
    entryPoint: "src/extensions/messages/index.js",
  },

  onEnable(c) {
    ctx = c;
    onMessage(() => notifyPanels(c.onlinePanels?.() ?? []));
  },

  async onStateChanged(event, c) {
    if (event.eventType !== "task") return;
    const { taskId, payload = {} } = event.metadata ?? {};
    if (taskId !== "messages" && taskId !== "message") return;
    let result;
    if (taskId === "messages") {
      const items = listMessages().slice(0, LIST_MAX).map(brief);
      result = { status: "ok", message: `${items.length} message(s)`, last: latestId(), items };
    } else {
      const m = getMessage(payload.id);
      result = m
        ? { status: "ok", message: ascii(m.title, 40), ...brief(m), tx: ascii(m.text, 600) }
        : { status: "error", message: "Message deleted" };
    }
    await c.commands.dispatch({
      clientId: event.clientId,
      componentId: event.componentId,
      action: "task_result",
      value: result.status,
      correlationId: event.value,
      result,
    });
  },
};

export default messages;
