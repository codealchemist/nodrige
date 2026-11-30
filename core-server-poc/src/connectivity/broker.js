import { stateEngine } from "../state/stateEngine.js";

// Wire payload -> canonical CoreEvent (ch. 5, §5.3)
export function normalizeInbound(msg) {
  const body = JSON.parse(msg.payload.toString()); // { componentId, eventType, value }
  return { clientId: msg.clientId, ...body, timestamp: msg.receivedAt };
}

// `local(cmd)` may claim a command for a client that isn't on MQTT (the
// Core's own controllers, src/controllers): true means handled here.
export function wireBroker(adapter, logger = console) {
  let local = () => false;
  return {
    setLocalHandler: (fn) => {
      local = fn;
    },
    onDeviceMessage: (msg) => {
      try {
        stateEngine.upsert(normalizeInbound(msg));
      } catch (err) {
        logger.error(`[broker] failed to normalize inbound message on ${msg.topic}`, err.message);
      }
    },
    dispatchCommand: (cmd) =>
      local(cmd) ? Promise.resolve() : adapter.sendOutbound({
        clientId: cmd.clientId,
        payload: Buffer.from(JSON.stringify(cmd)),
      }),
  };
}
